import { afterAll, beforeAll, expect, test } from 'bun:test'
import {
  RENTAL_HANDOVER_EVIDENCE_PER_PARTICIPANT,
  RENTAL_HANDOVER_MAX_EVIDENCE_BYTES,
  RentalHandoverEvidenceSchema,
  RentalHandoverSchema,
} from '@fish/contracts/rentals/handover'
import {
  addRentalDays,
  RentalOrderSchema,
  rentalDays,
  shanghaiRentalDate,
} from '@fish/contracts/rentals/orders'
import {
  RENTAL_HANDOVER_ROUTES as handover,
  RENTAL_ORDER_ROUTES as orderRoutes,
} from '@fish/contracts/rentals/routes'
import { ApiErrorSchema } from '@fish/contracts/system/error'
import { createDb } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { userRestrictions } from '@fish/db/schema/governance'
import { userExpLedger, userGrowthProfiles } from '@fish/db/schema/growth'
import { listings } from '@fish/db/schema/listings'
import { notifications } from '@fish/db/schema/notifications'
import {
  rentalDateOccupancies,
  rentalHandoverConfirmations,
  rentalHandoverEvidence,
  rentalOrderEvents,
  rentalOrders,
} from '@fish/db/schema/rental-orders'
import { rentalTerms } from '@fish/db/schema/rentals'
import { users } from '@fish/db/schema/users'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { loadServerEnv } from '@fish/shared/env'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import { createApp } from './app'
import { createTestUser, type TestUserSession } from './modules/auth/testing'
import { createRentalHandoverStore } from './modules/rentals/handover'
import {
  removePendingRentalEvidence,
  sweepPendingRentalEvidence,
} from './modules/rentals/handover-evidence-cleanup'
import { createRentalMessagingDelivery } from './modules/rentals/messaging'
import { readRentalClock } from './modules/rentals/order-store'
import { contentDigestOf } from './modules/uploads/dispute-media'

const env = loadServerEnv()
const name = `fish_rental_handover_test_${process.pid}`
const scratchUrl = new URL(env.DATABASE_URL)
scratchUrl.pathname = `/${name}`
const admin = createDb(env.DATABASE_URL)
const db = createDb(scratchUrl.toString())
const s3 = new Bun.S3Client({
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  accessKeyId: env.S3_ACCESS_KEY_ID,
  secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  bucket: env.S3_BUCKET,
})
const migrationsFolder = Bun.fileURLToPath(
  new URL('../../../packages/db/src/migrations', import.meta.url),
)
let app: ReturnType<typeof createApp>
let owner: TestUserSession
let renter: TestUserSession
let nextRenter: TestUserSession
let outsider: TestUserSession
let today: string

const png = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lFkAAAAASUVORK5CYII=',
    'base64',
  ),
)

beforeAll(async () => {
  await admin.$client.unsafe(`create database "${name}"`)
  await migrate(db, { migrationsFolder })
  app = createApp({ ...env, DATABASE_URL: scratchUrl.toString() })
  owner = await createTestUser(db, { authStatus: 'VERIFIED' })
  renter = await createTestUser(db, { authStatus: 'VERIFIED' })
  nextRenter = await createTestUser(db, { authStatus: 'VERIFIED' })
  outsider = await createTestUser(db, { authStatus: 'VERIFIED' })
  today = shanghaiRentalDate()
})

afterAll(async () => {
  try {
    const objects = await db
      .select({ key: rentalHandoverEvidence.objectKey })
      .from(rentalHandoverEvidence)
    await Promise.all(objects.map(({ key }) => s3.delete(key)))
  } finally {
    await db.$client.close()
    await admin.$client.unsafe(`drop database if exists "${name}" with (force)`)
    await admin.$client.close()
  }
})

async function listingId() {
  const id = newId()
  await db.insert(listings).values({
    id,
    listingNo: await reserveTestListingNo(db, id),
    sellerId: owner.userId,
    title: '交接用相机',
    description: '拍照测试',
    priceCents: 2500,
    category: 'DIGITAL',
    condition: 'GOOD',
    listingType: 'RENTAL',
    status: 'ACTIVE',
    moderationStatus: 'APPROVED',
  })
  await db
    .insert(rentalTerms)
    .values({ listingId: id, depositCents: 10000, minDays: 1, maxDays: 30 })
  return id
}

async function accepted(listing: string, from: number, to: number, actor = renter) {
  const id = newId()
  const dates = {
    startDate: addRentalDays(today, from),
    endDateExclusive: addRentalDays(today, to),
  }
  await db.transaction(async (tx) => {
    await tx.insert(rentalOrders).values({
      id,
      listingId: listing,
      ownerId: owner.userId,
      renterId: actor.userId,
      clientRequestId: crypto.randomUUID(),
      requestedTermsVersion: 1,
      status: 'ACCEPTED',
      ...dates,
      titleSnapshot: '交接用相机',
      termsVersion: 1,
      dailyPriceCents: 2500,
      rentCents: 2500 * rentalDays(dates.startDate, dates.endDateExclusive),
      depositCents: 10000,
      minDays: 1,
      maxDays: 30,
      expiresAt: new Date(Date.now() + 60_000),
      acceptedAt: new Date(),
    })
    await tx.insert(rentalDateOccupancies).values(
      Array.from({ length: to - from }, (_, index) => ({
        listingId: listing,
        orderId: id,
        rentalDate: addRentalDays(dates.startDate, index),
      })),
    )
  })
  return { id, publicId: encodePublicId(PUBLIC_ID_PREFIX.rentalOrder, id), ...dates }
}

function call(
  path: string,
  actor?: TestUserSession,
  method = 'GET',
  body?: Uint8Array<ArrayBuffer>,
) {
  const headers = new Headers()
  if (actor) headers.set('Cookie', actor.cookie)
  if (body) {
    headers.set('Content-Type', 'application/octet-stream')
    headers.set('Content-Length', String(body.length))
  }
  return Promise.resolve(app.request(path, { method, headers, body }))
}

async function action(path: string, actor: TestUserSession) {
  const response = await call(path, actor, 'POST')
  expect(response.status).toBe(200)
  return RentalHandoverSchema.parse(await response.json())
}

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(ApiErrorSchema.parse(await response.json()).error.code).toBe(code)
}

async function datesFor(orderId: string) {
  const rows = await db
    .select({ date: rentalDateOccupancies.rentalDate })
    .from(rentalDateOccupancies)
    .where(eq(rentalDateOccupancies.orderId, orderId))
    .orderBy(rentalDateOccupancies.rentalDate)
  return rows.map(({ date }) => date)
}

test('取物和归还各需双方独立确认，提前归还只释放归还日之后本单的占用', async () => {
  const listing = await listingId()
  const order = await accepted(listing, -2, 3)
  const sibling = await accepted(listing, 3, 5, nextRenter)
  const otherDates = await datesFor(sibling.id)
  const pickup = handover.pickup(order.publicId)
  const startReturn = handover.startReturn(order.publicId)
  const confirmReturn = handover.confirmReturn(order.publicId)

  await error(await call(pickup, outsider, 'POST'), 404, 'RENTAL_ORDER_NOT_FOUND')
  await error(await call(startReturn, renter, 'POST'), 409, 'RENTAL_HANDOVER_STAGE_CONFLICT')
  const first = await action(pickup, owner)
  // 单方取物后**不能**发起归还：状态仍是 ACCEPTED，双方取物确认还没齐（审查 D1）。
  expect(first).toMatchObject({ status: 'ACCEPTED', canCancel: false, canStartReturn: false })
  expect(first.pickup.renterConfirmedAt).toBeNull()
  await error(await call(startReturn, renter, 'POST'), 409, 'RENTAL_HANDOVER_STAGE_CONFLICT')
  expect(await action(pickup, owner)).toEqual(first)
  const inUse = await action(pickup, renter)
  expect(inUse.status).toBe('IN_USE')
  expect(inUse.pickup.renterConfirmedAt).not.toBeNull()
  // 双方取物确认齐备后才允许发起归还。
  expect(inUse.canStartReturn).toBe(true)
  await error(await call(confirmReturn, renter, 'POST'), 409, 'RENTAL_HANDOVER_STAGE_CONFLICT')
  const started = await action(startReturn, renter)
  expect(started.canConfirmReturn).toBe(true)
  expect(await action(startReturn, renter)).toEqual(started)
  expect((await action(confirmReturn, renter)).status).toBe('IN_USE')
  expect((await action(confirmReturn, renter)).status).toBe('IN_USE')
  expect(await datesFor(order.id)).toHaveLength(5)

  const returned = await action(confirmReturn, owner)
  expect(returned).toMatchObject({ status: 'COMPLETED', returnedOn: today, overdueDays: 0 })
  expect(returned.returnedAt).not.toBeNull()
  expect(await action(confirmReturn, owner)).toEqual(returned)
  const awards = await db
    .select({ userId: userExpLedger.userId, delta: userExpLedger.deltaExp })
    .from(userExpLedger)
    .where(and(eq(userExpLedger.refId, order.id), eq(userExpLedger.sourceType, 'RENTAL_COMPLETED')))
    .orderBy(userExpLedger.userId)
  expect(awards).toEqual(
    [owner.userId, renter.userId].sort().map((userId) => ({ userId, delta: 30 })),
  )
  for (const userId of [owner.userId, renter.userId]) {
    const [growth] = await db
      .select()
      .from(userGrowthProfiles)
      .where(eq(userGrowthProfiles.userId, userId))
    expect(growth?.completedTradeCount).toBe(1)
  }
  expect(await datesFor(order.id)).toEqual([
    addRentalDays(today, -2),
    addRentalDays(today, -1),
    today,
  ])
  expect(await datesFor(sibling.id)).toEqual(otherDates)

  const detail = RentalOrderSchema.parse(
    await (await call(orderRoutes.detail(order.publicId), renter)).json(),
  )
  expect(detail).toMatchObject({
    status: 'COMPLETED',
    startDate: order.startDate,
    endDateExclusive: order.endDateExclusive,
    rentCents: 12500,
  })
  expect(detail.terms.depositCents).toBe(10000)

  const events = await db
    .select({ type: rentalOrderEvents.type })
    .from(rentalOrderEvents)
    .where(eq(rentalOrderEvents.orderId, order.id))
    .orderBy(rentalOrderEvents.createdAt, rentalOrderEvents.id)
  expect(events.map((event) => event.type)).toEqual([
    'PICKUP_CONFIRMED',
    'PICKUP_CONFIRMED',
    'PICKUP_COMPLETED',
    'RETURN_STARTED',
    'RETURN_CONFIRMED',
    'RETURN_CONFIRMED',
    'RETURN_COMPLETED',
  ])
})

test('首次取物只能发生在左闭右开的租期，既有单受限参与人仍可归还', async () => {
  const overdueListing = await listingId()
  const unpicked = await accepted(overdueListing, -2, 0)
  await error(
    await call(handover.pickup(unpicked.publicId), owner, 'POST'),
    409,
    'RENTAL_PICKUP_OUTSIDE_PERIOD',
  )
  expect((await datesFor(unpicked.id)).length).toBe(2)
  const future = await accepted(overdueListing, 1, 3)
  await error(
    await call(handover.pickup(future.publicId), renter, 'POST'),
    409,
    'RENTAL_PICKUP_OUTSIDE_PERIOD',
  )

  const order = await accepted(await listingId(), 0, 2)
  // 双方都完成取物确认（进入 IN_USE）后资格才恶化 —— 这是本用例要验证的前提：
  // 「已有在途交接」必须能在双方任何资格变差之后仍然收尾。单方取物不构成在途交接（D1）。
  await action(handover.pickup(order.publicId), renter)
  await action(handover.pickup(order.publicId), owner)
  const requestedAt = new Date()
  await db
    .update(users)
    .set({
      accountStatus: 'DELETION_REQUESTED',
      deletionRequestedAt: requestedAt,
      purgeScheduledAt: new Date(requestedAt.getTime() + 7 * 86_400_000),
    })
    .where(eq(users.id, renter.userId))
  await db.insert(userRestrictions).values({
    userId: owner.userId,
    actorUserId: outsider.userId,
    type: 'BAN',
    reason: '验收',
  })
  try {
    /*
     * 本用例的前提是「已有在途交接」：双方取物确认已完成，因此 owner 自己的 PICKUP 已记录，
     * 再调 pickup 是幂等成功（200），不再触发资格校验 —— 这是既有设计（重放不报错）。
     * 资格恶化真正要验证的是：**归还路径**必须仍然走得通。
     */
    expect((await action(handover.startReturn(order.publicId), renter)).canConfirmReturn).toBe(true)
    await action(handover.confirmReturn(order.publicId), renter)
    expect((await action(handover.confirmReturn(order.publicId), owner)).status).toBe('COMPLETED')
  } finally {
    await db.delete(userRestrictions).where(eq(userRestrictions.userId, owner.userId))
    await db
      .update(users)
      .set({ accountStatus: 'ACTIVE', deletionRequestedAt: null, purgeScheduledAt: null })
      .where(eq(users.id, renter.userId))
  }
})

async function orderedRace(
  listing: string,
  first: () => Promise<Response>,
  next: () => Promise<Response>,
) {
  let firstResponse: Promise<Response> | undefined
  let nextResponse: Promise<Response> | undefined
  await db.transaction(async (tx) => {
    await tx
      .select({ id: listings.id })
      .from(listings)
      .where(eq(listings.id, listing))
      .for('update')
    firstResponse = first()
    let blocked = false
    const deadline = performance.now() + 2500
    for (; !blocked && performance.now() < deadline; await Bun.sleep(10)) {
      const [row] = await db.execute<{ blocked: boolean }>(sql`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = ${name}
          AND wait_event_type = 'Lock' AND query LIKE 'select %from "listings"%for update%'
        ) AS blocked
      `)
      blocked = row?.blocked ?? false
    }
    expect(blocked).toBe(true)
    nextResponse = next()
    await Bun.sleep(60)
  })
  if (!firstResponse || !nextResponse) throw new Error('Expected pickup and cancellation race')
  return Promise.all([firstResponse, nextResponse])
}

test('同商品取物与取消竞态，两种提交顺序都只有一方成功', async () => {
  for (const pickupFirst of [true, false]) {
    const listing = await listingId()
    const order = await accepted(listing, 0, 2)
    const pickup = () => call(handover.pickup(order.publicId), renter, 'POST')
    const cancel = () => call(orderRoutes.cancel(order.publicId), owner, 'POST')
    const [winner, loser] = await orderedRace(
      listing,
      pickupFirst ? pickup : cancel,
      pickupFirst ? cancel : pickup,
    )
    expect(winner.status).toBe(200)
    await error(
      loser,
      409,
      pickupFirst ? 'RENTAL_PICKUP_STARTED' : 'RENTAL_HANDOVER_STAGE_CONFLICT',
    )
    expect(
      await db.$count(
        rentalHandoverConfirmations,
        eq(rentalHandoverConfirmations.orderId, order.id),
      ),
    ).toBe(pickupFirst ? 1 : 0)
    expect(await datesFor(order.id)).toHaveLength(pickupFirst ? 2 : 0)
  }
})

test('已逾期或仅一方确认的前单保留排他性，后单留在 ACCEPTED 并能在归还后重试', async () => {
  for (const both of [false, true]) {
    const listing = await listingId()
    const previous = await accepted(listing, -5, -2)
    const followup = await accepted(listing, 0, 2, nextRenter)
    const past = new Date(Date.now() - 4 * 86_400_000)
    await db
      .update(rentalOrders)
      .set({ firstPickupConfirmedAt: past, status: both ? 'IN_USE' : 'ACCEPTED' })
      .where(eq(rentalOrders.id, previous.id))
    await db.insert(rentalHandoverConfirmations).values(
      (both ? [owner, renter] : [renter]).map((actor) => ({
        orderId: previous.id,
        actorId: actor.userId,
        phase: 'PICKUP' as const,
        createdAt: past,
      })),
    )

    const pending = RentalHandoverSchema.parse(
      await (await call(handover.detail(previous.publicId), renter)).json(),
    )
    expect(pending.overdueDays).toBe(2)
    for (const actor of [owner, nextRenter]) {
      await error(
        await call(handover.pickup(followup.publicId), actor, 'POST'),
        409,
        'RENTAL_ITEM_NOT_RETURNED',
      )
    }
    const status = RentalOrderSchema.parse(
      await (await call(orderRoutes.detail(followup.publicId), nextRenter)).json(),
    )
    expect(status.status).toBe('ACCEPTED')
    expect(await datesFor(followup.id)).toHaveLength(2)
    expect(
      await db.$count(
        rentalOrderEvents,
        and(
          eq(rentalOrderEvents.orderId, followup.id),
          eq(rentalOrderEvents.blockedByOrderId, previous.id),
          eq(rentalOrderEvents.type, 'PICKUP_BLOCKED'),
        ),
      ),
    ).toBe(1)

    /*
     * 归还资格钉在「双方取物确认」事实上（审查 D1）：
     * - `both = true`（双方已确认、状态 IN_USE）：直接可发起归还。
     * - `both = false`（只有承租人确认过）：**不能**发起归还 —— 单方取物不构成在途交接，
     *   必须先把取物确认补齐。补齐后归还路径与 `both = true` 一致。
     */
    if (!both) {
      await error(
        await call(handover.startReturn(previous.publicId), owner, 'POST'),
        409,
        'RENTAL_HANDOVER_STAGE_CONFLICT',
      )
      await action(handover.pickup(previous.publicId), owner)
    }

    // Two refused pickup attempts share one event. Only the parties to the blocked order see it.
    const deliver = createRentalMessagingDelivery(db, () => {})
    await deliver()
    await deliver()
    const blockedNotices = await db
      .select()
      .from(notifications)
      .where(sql`
      ${notifications.type} = 'RENTAL'
      AND ${notifications.payload}->>'rentalEvent' = 'PICKUP_BLOCKED'
      AND ${notifications.payload}->>'rentalOrderId' = ${followup.id}
    `)
    expect(blockedNotices).toHaveLength(2)
    expect(new Set(blockedNotices.map((notification) => notification.userId))).toEqual(
      new Set([owner.userId, nextRenter.userId]),
    )
    expect(
      blockedNotices.every(
        (notification) =>
          Object.keys(notification.payload).sort().join(',') === 'rentalEvent,rentalOrderId',
      ),
    ).toBe(true)
    await action(handover.startReturn(previous.publicId), owner)
    await action(handover.confirmReturn(previous.publicId), owner)
    const returned = await action(handover.confirmReturn(previous.publicId), renter)
    expect(returned).toMatchObject({ status: 'COMPLETED', overdueDays: 2, returnedOn: today })
    // 前单真正归还后，仍在租期内的后单可以重试取物。
    expect(
      (await action(handover.pickup(followup.publicId), nextRenter)).pickup.renterConfirmedAt,
    ).not.toBeNull()
  }
})

test('拆分交接阶段图片按订单鉴权，同字节重放只登记一次，原件被替换后读和重放均拒绝', async () => {
  const order = await accepted(await listingId(), 0, 2)
  const unrelated = await accepted(await listingId(), 0, 2)
  const pickupEvidence = handover.uploadEvidence(order.publicId, 'pickup')
  const returnEvidence = handover.uploadEvidence(order.publicId, 'return')
  await error(await call(pickupEvidence, outsider, 'POST', png), 404, 'RENTAL_ORDER_NOT_FOUND')
  await error(
    await call(returnEvidence, renter, 'POST', png),
    409,
    'RENTAL_HANDOVER_STAGE_CONFLICT',
  )
  await error(
    await call(pickupEvidence, renter, 'POST', new Uint8Array(10)),
    422,
    'RENTAL_EVIDENCE_INVALID_IMAGE',
  )
  await error(
    await call(
      pickupEvidence,
      renter,
      'POST',
      new Uint8Array(RENTAL_HANDOVER_MAX_EVIDENCE_BYTES + 1),
    ),
    413,
    'RENTAL_EVIDENCE_TOO_LARGE',
  )

  const saved = await Promise.all([
    call(pickupEvidence, renter, 'POST', png),
    call(pickupEvidence, renter, 'POST', png),
  ])
  const photos = await Promise.all(
    saved.map(async (response) => {
      expect(response.status).toBe(200)
      return RentalHandoverEvidenceSchema.parse(await response.json())
    }),
  )
  const [photo, repeated] = photos
  if (!photo || !repeated) throw new Error('Expected both evidence responses')
  expect(photo).toEqual(repeated)
  expect(photo.phase).toBe('PICKUP')
  expect(
    await db.$count(rentalHandoverEvidence, eq(rentalHandoverEvidence.orderId, order.id)),
  ).toBe(1)
  const endpoint = handover.evidence(order.publicId, photo.id)

  await error(await call(endpoint), 401, 'UNAUTHENTICATED')
  await error(await call(endpoint, outsider), 404, 'RENTAL_ORDER_NOT_FOUND')
  await error(
    await call(handover.evidence(unrelated.publicId, photo.id), renter),
    404,
    'RENTAL_EVIDENCE_NOT_FOUND',
  )
  const fetched = await call(endpoint, owner)
  expect(fetched.status).toBe(200)
  expect(fetched.headers.get('cache-control')).toBe('private, no-store')
  expect(fetched.headers.get('content-type')).toBe('image/png')
  expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(png)
  const [stored] = await db
    .select()
    .from(rentalHandoverEvidence)
    .where(eq(rentalHandoverEvidence.orderId, order.id))
  if (!stored) throw new Error('Expected stored metadata')
  const direct = await fetch(`${env.S3_PUBLIC_URL}/${stored.objectKey}`)
  expect(direct.ok).toBe(false)
  await direct.body?.cancel()

  const replacement = Uint8Array.from(png)
  const last = replacement.length - 1
  replacement[last] = (replacement[last] ?? 0) ^ 1
  await s3.write(stored.objectKey, replacement, { type: 'image/png' })
  await error(await call(endpoint, owner), 409, 'RENTAL_EVIDENCE_INTEGRITY')
  await error(await call(pickupEvidence, renter, 'POST', png), 409, 'RENTAL_EVIDENCE_INTEGRITY')

  // 归还阶段的证据要先把交接推进到 RETURN：双方取物确认 → 发起归还（D1 后不能单方跳过）。
  await action(handover.pickup(order.publicId), owner)
  await action(handover.pickup(order.publicId), renter)
  await action(handover.startReturn(order.publicId), renter)
  const response = await call(returnEvidence, owner, 'POST', png)
  expect(response.status).toBe(200)
  expect(RentalHandoverEvidenceSchema.parse(await response.json()).phase).toBe('RETURN')
})

test('上传期间允许取消，落台账时复核阶段并清除未登记对象', async () => {
  const listing = await listingId()
  const order = await accepted(listing, 0, 2)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const temporary = new Map<string, Uint8Array>()
  const store = createRentalHandoverStore(db, {
    async writeMediaBytesIfAbsent(key, bytes) {
      temporary.set(key, bytes)
      entered.resolve()
      await release.promise
      return true
    },
    async readMediaBytes(key) {
      return temporary.get(key) ?? null
    },
    async delete(key) {
      temporary.delete(key)
    },
  })
  let uploadOutcome: Promise<unknown> | undefined
  const releasedAt = await db.transaction(async (tx) => {
    await tx
      .select({ id: listings.id })
      .from(listings)
      .where(eq(listings.id, listing))
      .for('update')
    uploadOutcome = store.uploadEvidence(renter.userId, order.id, 'PICKUP', png).then(
      () => null,
      (error: unknown) => error,
    )
    const deadline = performance.now() + 1500
    let blocked = false
    for (; !blocked && performance.now() < deadline; await Bun.sleep(10)) {
      const [row] = await db.execute<{ blocked: boolean }>(sql`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = ${name}
          AND wait_event_type = 'Lock' AND query LIKE 'select %from "listings"%for update%'
        ) AS blocked
      `)
      blocked = row?.blocked ?? false
    }
    expect(blocked).toBe(true)
    await Bun.sleep(30)
    return (await readRentalClock(tx)).now
  })
  await entered.promise
  let cancelledWhileWriting: Response | null
  try {
    const [pending] = await db
      .select()
      .from(rentalHandoverEvidence)
      .where(eq(rentalHandoverEvidence.orderId, order.id))
    if (!pending) throw new Error('Expected a durable reservation before storage received bytes')
    expect(pending.uploadedAt).toBeNull()
    expect(pending.createdAt.getTime()).toBeGreaterThanOrEqual(releasedAt.getTime())
    const detail = RentalHandoverSchema.parse(
      await (await call(handover.detail(order.publicId), owner)).json(),
    )
    expect(detail.evidence).toEqual([])
    const evidenceId = encodePublicId(PUBLIC_ID_PREFIX.media, pending.id)
    await error(
      await call(handover.evidence(order.publicId, evidenceId), owner),
      404,
      'RENTAL_EVIDENCE_NOT_FOUND',
    )
    await expect(store.readEvidence(owner.userId, order.id, pending.id)).rejects.toMatchObject({
      status: 404,
      code: 'RENTAL_EVIDENCE_NOT_FOUND',
    })
    const cancel = call(orderRoutes.cancel(order.publicId), owner, 'POST')
    cancelledWhileWriting = await Promise.race([cancel, Bun.sleep(700).then(() => null)])
  } finally {
    release.resolve()
  }
  expect(cancelledWhileWriting?.status).toBe(200)
  expect(await uploadOutcome).toMatchObject({ code: 'RENTAL_HANDOVER_STAGE_CONFLICT' })
  expect(temporary.size).toBe(0)
  expect(
    await db.$count(rentalHandoverEvidence, eq(rentalHandoverEvidence.orderId, order.id)),
  ).toBe(0)
})

async function reservePendingEvidence(order: Awaited<ReturnType<typeof accepted>>, ageMs = 0) {
  const id = newId()
  const objectKey = `rental-handover-media/${order.publicId}/${encodePublicId(PUBLIC_ID_PREFIX.media, id)}`
  await db.insert(rentalHandoverEvidence).values({
    id,
    orderId: order.id,
    phase: 'PICKUP',
    uploaderId: owner.userId,
    objectKey,
    mimeType: 'image/png',
    sizeBytes: png.length,
    contentDigest: contentDigestOf(png),
    createdAt: new Date(Date.now() - ageMs),
  })
  return { id, objectKey }
}

test('清理等待登记事务提交，保留同一事务确认的证据和对象', async () => {
  const order = await accepted(await listingId(), 0, 2)
  const pending = await reservePendingEvidence(order)
  const deleted: string[] = []
  const storage = {
    async delete(key: string) {
      deleted.push(key)
    },
  }
  let cleaning: ReturnType<typeof removePendingRentalEvidence> | undefined
  await db.transaction(async (tx) => {
    await tx
      .update(rentalHandoverEvidence)
      .set({ uploadedAt: new Date() })
      .where(eq(rentalHandoverEvidence.id, pending.id))
    cleaning = removePendingRentalEvidence(db, storage, pending.id)

    let blocked = false
    const deadline = performance.now() + 1500
    for (; !blocked && performance.now() < deadline; await Bun.sleep(10)) {
      const [row] = await db.execute<{ blocked: boolean }>(sql`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = ${name}
          AND wait_event_type = 'Lock' AND query LIKE 'update "rental_handover_evidence"%'
        ) AS blocked
      `)
      blocked = row?.blocked ?? false
    }
    expect(blocked).toBe(true)
    expect(deleted).toEqual([])
  })
  expect(await cleaning).toBe('skipped')
  expect(deleted).toEqual([])
  const [registered] = await db
    .select()
    .from(rentalHandoverEvidence)
    .where(eq(rentalHandoverEvidence.id, pending.id))
  expect(registered?.uploadedAt).toBeInstanceOf(Date)
  expect(registered?.cleanupRequestedAt).toBeNull()
})

test('超期待登记证据清理可以重试，保留仍在上传窗口内的记录', async () => {
  const order = await accepted(await listingId(), 0, 2)
  const expired = await reservePendingEvidence(order, 2 * 60 * 60 * 1000)
  const active = await reservePendingEvidence(order)
  const removed: string[] = []
  let available = false
  const storage = {
    async delete(key: string) {
      if (!available) throw new Error('storage is unavailable')
      removed.push(key)
    },
  }
  expect(await sweepPendingRentalEvidence(db, storage, order.id)).toEqual({
    failed: 1,
    removed: 0,
    skipped: 0,
  })
  const [pending] = await db
    .select()
    .from(rentalHandoverEvidence)
    .where(eq(rentalHandoverEvidence.id, expired.id))
  expect(pending?.cleanupRequestedAt).toBeInstanceOf(Date)
  const notTried = await reservePendingEvidence(order, 90 * 60 * 1000)
  available = true
  expect(await sweepPendingRentalEvidence(db, storage, order.id)).toEqual({
    failed: 0,
    removed: 2,
    skipped: 0,
  })
  expect(removed).toEqual([notTried.objectKey, expired.objectKey])
  const rows = await db
    .select({ id: rentalHandoverEvidence.id })
    .from(rentalHandoverEvidence)
    .where(eq(rentalHandoverEvidence.orderId, order.id))
  expect(rows).toEqual([{ id: active.id }])
})

test('清理台账只可删除与本单和本证据匹配的对象键', async () => {
  const order = await accepted(await listingId(), 0, 2)
  const pending = await reservePendingEvidence(order)
  await db
    .update(rentalHandoverEvidence)
    .set({ objectKey: `listings/bogus-test-${newId()}.jpg` })
    .where(eq(rentalHandoverEvidence.id, pending.id))
  try {
    const deleted: string[] = []
    const result = await removePendingRentalEvidence(
      db,
      {
        async delete(key) {
          deleted.push(key)
        },
      },
      pending.id,
    )
    expect(result).toBe('failed')
    expect(deleted).toEqual([])
  } finally {
    // The afterAll cleanup only handles generated test object keys.
    await db
      .update(rentalHandoverEvidence)
      .set({ objectKey: pending.objectKey })
      .where(eq(rentalHandoverEvidence.id, pending.id))
  }
})

/**
 * 审查 D1 的核心回归：**单方取物不能发起归还**。
 *
 * 原实现用 `firstPickupConfirmedAt`（只记任一方首次确认）当判据，于是
 * 「出租人单方确认取物 → 承租人发起归还 → 双方确认归还」会跳过 `IN_USE` 直接完成，
 * 而 `pickup.renterConfirmedAt` 永远为 null —— 破坏「仅双方完成取物确认进入 IN_USE」。
 *
 * 这条用例锁住的是「归还资格钉在双方取物确认事实上」，不是「状态必须是 IN_USE」：
 * 后者会破坏「资格恶化后仍能归还」的既有需求（见上一条用例）。
 */
test('单方取物确认后不能发起归还，补齐双方确认后才允许', async () => {
  const order = await accepted(await listingId(), 0, 2)

  // 出租人单方确认取物。
  const single = await action(handover.pickup(order.publicId), owner)
  expect(single.status).toBe('ACCEPTED')
  expect(single.pickup.ownerConfirmedAt).not.toBeNull()
  expect(single.pickup.renterConfirmedAt).toBeNull()
  expect(single.canStartReturn).toBe(false)

  // 承租人发起归还必须被拒（双方都可能来试，两个视角都要挡）。
  for (const actor of [renter, owner]) {
    await error(
      await call(handover.startReturn(order.publicId), actor, 'POST'),
      409,
      'RENTAL_HANDOVER_STAGE_CONFLICT',
    )
  }

  // 补齐承租人取物确认 → 进入 IN_USE，归还才可发起。
  const both = await action(handover.pickup(order.publicId), renter)
  expect(both.status).toBe('IN_USE')
  expect(both.canStartReturn).toBe(true)
  expect((await action(handover.startReturn(order.publicId), renter)).canConfirmReturn).toBe(true)
})

/**
 * 审查 D5：证据数量上限（每阶段每人 3 张）原先零覆盖 —— 删掉 `handover.ts` 里那行守卫
 * 全部用例仍然全绿。这里投到第 4 张，必须 409 `RENTAL_EVIDENCE_LIMIT`。
 *
 * 用**不同字节**的图（末尾翻转一位）：同字节会被当成重放幂等接受，测不到上限。
 */
test('同一阶段同一人最多 3 张证据，第 4 张 409 RENTAL_EVIDENCE_LIMIT', async () => {
  const order = await accepted(await listingId(), 0, 2)
  const endpoint = handover.uploadEvidence(order.publicId, 'pickup')

  const variant = (index: number) => {
    const bytes = Uint8Array.from(png)
    // 改动尾部一个字节，保证三张互不相同（否则走重放幂等路径）。
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ (index + 1)
    return bytes
  }

  for (let i = 0; i < RENTAL_HANDOVER_EVIDENCE_PER_PARTICIPANT; i += 1) {
    expect((await call(endpoint, renter, 'POST', variant(i))).status).toBe(200)
  }
  await error(await call(endpoint, renter, 'POST', variant(9)), 409, 'RENTAL_EVIDENCE_LIMIT')
  // 另一方的额度独立计算：出租人仍可上传。
  expect((await call(endpoint, owner, 'POST', variant(4))).status).toBe(200)
})

/**
 * 审查 D6：`PICKUP_BLOCKED` 事件的「同一后单被同一前单反复挡只记一行」缺覆盖。
 *
 * 幂等去重（`onConflictDoNothing`）是为了避免每次重试都刷一行事件表；但必须保证
 * **第二次被挡仍然返回 409**，且事件表不增长 —— 否则「去重」会退化成「第一次之后就
 * 静默成功」或「每次都写一行」两种错误。
 */
test('同一后单被同一前单连续挡下两次：两次都 409，事件表只有一行', async () => {
  const listing = await listingId()
  const previous = await accepted(listing, -5, -2)
  const followup = await accepted(listing, 0, 2, nextRenter)
  const past = new Date(Date.now() - 4 * 86_400_000)
  await db
    .update(rentalOrders)
    .set({ firstPickupConfirmedAt: past, status: 'IN_USE' })
    .where(eq(rentalOrders.id, previous.id))
  await db.insert(rentalHandoverConfirmations).values(
    [owner, renter].map((actor) => ({
      orderId: previous.id,
      actorId: actor.userId,
      phase: 'PICKUP' as const,
      createdAt: past,
    })),
  )

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await error(
      await call(handover.pickup(followup.publicId), nextRenter, 'POST'),
      409,
      'RENTAL_ITEM_NOT_RETURNED',
    )
  }

  expect(
    await db.$count(
      rentalOrderEvents,
      and(
        eq(rentalOrderEvents.orderId, followup.id),
        eq(rentalOrderEvents.blockedByOrderId, previous.id),
        eq(rentalOrderEvents.type, 'PICKUP_BLOCKED'),
      ),
    ),
  ).toBe(1)
})
