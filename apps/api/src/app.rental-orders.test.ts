import { afterAll, beforeAll, expect, test } from 'bun:test'
import { CHAT_ROUTES } from '@fish/contracts/chat/routes'
import {
  conversationDtoSchema,
  conversationListResponseSchema,
  messageListResponseSchema,
  type RealtimeServerEvent,
  realtimeServerEventSchema,
} from '@fish/contracts/chat/schema'
import {
  NOTIFICATION_ROUTES,
  RENTAL_NOTIFICATION_HEADER,
} from '@fish/contracts/notifications/routes'
import {
  notificationDtoSchema,
  notificationListResponseSchema,
  notificationUnreadCountSchema,
} from '@fish/contracts/notifications/schema'
import {
  addRentalDays,
  RentalAvailabilityChangeResultSchema,
  RentalAvailabilitySchema,
  RentalOrderListSchema,
  RentalOrderSchema,
  RentalOwnerAvailabilitySchema,
  shanghaiRentalDate,
} from '@fish/contracts/rentals/orders'
import { RENTAL_ROUTES, RENTAL_ORDER_ROUTES as routes } from '@fish/contracts/rentals/routes'
import { RentalDetailSchema, RentalFeedResponseSchema } from '@fish/contracts/rentals/schema'
import { ApiErrorSchema } from '@fish/contracts/system/error'
import { createDb } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { conversations } from '@fish/db/schema/conversations'
import { userRestrictions } from '@fish/db/schema/governance'
import { userGrowthProfiles } from '@fish/db/schema/growth'
import { listings } from '@fish/db/schema/listings'
import { notifications } from '@fish/db/schema/notifications'
import {
  rentalDateOccupancies,
  rentalOrderEvents,
  rentalOrders,
} from '@fish/db/schema/rental-orders'
import { rentalTerms } from '@fish/db/schema/rentals'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { loadServerEnv } from '@fish/shared/env'
import { decodePublicId, encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import { createApp } from './app'
import { createTestUser, type TestUserSession } from './modules/auth/testing'
import { createSqlBlockStore } from './modules/blocks/store'
import { lockUserWrites } from './modules/governance/lock'
import { writeNotification } from './modules/notifications/writer'
import { createRentalMessagingDelivery } from './modules/rentals/messaging'
import {
  createRentalOrderStore,
  readRentalClock,
  readRentalClockAt,
} from './modules/rentals/order-store'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('租赁订单集成测试需要 DATABASE_URL')
const name = `fish_rental_orders_test_${process.pid}`
const scratchUrl = new URL(databaseUrl)
scratchUrl.pathname = `/${name}`
const admin = createDb(databaseUrl)
const db = createDb(scratchUrl.toString())
const migrationsFolder = Bun.fileURLToPath(
  new URL('../../../packages/db/src/migrations', import.meta.url),
)
let app: ReturnType<typeof createApp>
let owner: TestUserSession
let renter: TestUserSession
let otherRenter: TestUserSession
let stranger: TestUserSession

beforeAll(async () => {
  await admin.$client.unsafe(`create database "${name}"`)
  await migrate(db, { migrationsFolder })
  app = createApp({ ...loadServerEnv(), DATABASE_URL: scratchUrl.toString() })
  owner = await createTestUser(db, { authStatus: 'VERIFIED' })
  renter = await createTestUser(db, { authStatus: 'VERIFIED' })
  otherRenter = await createTestUser(db, { authStatus: 'VERIFIED' })
  stranger = await createTestUser(db, { authStatus: 'UNVERIFIED' })
})

afterAll(async () => {
  await db.$client.close()
  await admin.$client.unsafe(`drop database if exists "${name}" with (force)`)
  await admin.$client.close()
})

async function addListing(listingType: 'SALE' | 'RENTAL' = 'RENTAL') {
  const id = newId()
  await db.insert(listings).values({
    id,
    listingNo: await reserveTestListingNo(db, id),
    sellerId: owner.userId,
    title: '校园投影仪',
    description: '含遥控器',
    priceCents: 2500,
    category: 'DIGITAL',
    condition: 'GOOD',
    listingType,
    status: 'ACTIVE',
    moderationStatus: 'APPROVED',
  })
  if (listingType === 'RENTAL') {
    await db
      .insert(rentalTerms)
      .values({ listingId: id, depositCents: 10000, rules: '请当面验机', minDays: 1, maxDays: 30 })
  }
  return { id, publicId: encodePublicId(PUBLIC_ID_PREFIX.listing, id) }
}

const date = (days: number) => addRentalDays(shanghaiRentalDate(), days)
const orderUuid = (id: string) => decodePublicId(PUBLIC_ID_PREFIX.rentalOrder, id)

function get(path: string, actor?: TestUserSession) {
  return app.request(path, { headers: actor ? { cookie: actor.cookie } : {} })
}

function post(path: string, actor?: TestUserSession, payload?: unknown) {
  const headers = new Headers()
  if (actor) headers.set('cookie', actor.cookie)
  if (payload !== undefined) headers.set('content-type', 'application/json')
  return Promise.resolve(
    app.request(path, { method: 'POST', headers, body: JSON.stringify(payload) }),
  )
}

function application(start: number, end: number) {
  return {
    startDate: date(start),
    endDateExclusive: date(end),
    termsVersion: 1,
    clientRequestId: crypto.randomUUID(),
  }
}

function accept(orderId: string, actor = owner, termsVersion = 1) {
  return post(routes.accept(orderId), actor, { termsVersion })
}

async function request(listingId: string, actor: TestUserSession, start: number, end: number) {
  const response = await post(routes.request(listingId), actor, application(start, end))
  expect(response.status).toBe(201)
  return RentalOrderSchema.parse(await response.json())
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(ApiErrorSchema.parse(await response.json()).error.code).toBe(code)
}

async function occupancies(listingId: string) {
  return db
    .select()
    .from(rentalDateOccupancies)
    .where(eq(rentalDateOccupancies.listingId, listingId))
    .orderBy(rentalDateOccupancies.rentalDate)
}

async function changeDates(
  listingId: string,
  actor: TestUserSession,
  action: 'pause' | 'restore',
  days: number[],
) {
  return app.request(routes.ownerAvailability(listingId), {
    method: 'PATCH',
    headers: { cookie: actor.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ action, dates: days.map(date) }),
  })
}

function notificationRequest(path: string, actor: TestUserSession, optIn = true, method = 'GET') {
  return app.request(path, {
    method,
    headers: { cookie: actor.cookie, ...(optIn ? { [RENTAL_NOTIFICATION_HEADER]: '1' } : {}) },
  })
}

test('两笔租赁共用双人会话，每条历史与实时消息携带本单 ID，通知按客户端能力读写', async () => {
  const sale = await addListing('SALE')
  const saleResponse = await post(CHAT_ROUTES.base, renter, { listingId: sale.publicId })
  expect(saleResponse.status).toBe(201)
  const listing = await addListing()
  const first = await request(listing.publicId, renter, 2, 4)
  const second = await request(listing.publicId, renter, 4, 6)
  expect((await accept(first.id)).status).toBe(200)
  expect((await accept(second.id)).status).toBe(200)

  const pushed: { users: readonly string[]; event: RealtimeServerEvent }[] = []
  const deliver = createRentalMessagingDelivery(db, (users, event) => {
    pushed.push({ users, event: realtimeServerEventSchema.parse(event) })
  })
  await Promise.all([deliver(), deliver()])
  await deliver()

  const { items } = conversationListResponseSchema.parse(
    await (await get(CHAT_ROUTES.base, renter)).json(),
  )
  const related = items.filter((item) => item.listingId === listing.publicId)
  expect(related).toHaveLength(1)
  const [conversation] = related
  if (!conversation) throw new Error('Missing rental conversation')
  // The sale conversation is older than the rental one. The pending-proposal scanner
  // can still find it on its first page with the SALE filter.
  const mixed = conversationListResponseSchema.parse(
    await (await get(`${CHAT_ROUTES.base}?limit=1`, owner)).json(),
  )
  expect(mixed.items.map((item) => item.listingId)).toEqual([listing.publicId])
  const salesOnly = conversationListResponseSchema.parse(
    await (await get(`${CHAT_ROUTES.base}?listingType=SALE&limit=1`, owner)).json(),
  )
  expect(salesOnly.items.map((item) => item.listingId)).toEqual([sale.publicId])
  expect(salesOnly.nextCursor).toBeNull()
  expect(conversation.listingType).toBe('RENTAL')
  expect(conversation.unreadCount).toBe(4)
  expect(conversation.lastMessage?.content).toBe('租赁预约已接受')
  const history = messageListResponseSchema.parse(
    await (await get(CHAT_ROUTES.messages(conversation.id), renter)).json(),
  ).items
  const accepted = history.filter((message) => message.rental?.event === 'ACCEPTED')
  expect(accepted).toHaveLength(2)
  for (const order of [first, second]) {
    const card = accepted.find((message) => message.rental?.orderId === order.id)
    expect(card?.rental?.startDate).toBe(order.startDate)
  }
  expect(pushed).toHaveLength(4)
  for (const { users, event } of pushed) {
    expect(new Set(users)).toEqual(new Set([owner.userId, renter.userId]))
    expect(event.type).toBe('message.new')
    if (event.type !== 'message.new') throw new Error('Expected message.new')
    expect(history.find((message) => message.id === event.message.id)).toEqual(event.message)
  }

  for (const id of [first.id, second.id]) {
    const detail = await get(routes.detail(id), renter)
    expect(RentalOrderSchema.parse(await detail.json()).id).toBe(id)
    await expectError(await get(routes.detail(id), stranger), 404, 'RENTAL_ORDER_NOT_FOUND')
  }
  expect((await get(CHAT_ROUTES.messages(conversation.id), stranger)).status).toBe(404)
  const read = await post(CHAT_ROUTES.read(conversation.id), renter)
  expect(read.status).toBe(200)
  expect(conversationDtoSchema.parse(await read.json()).unreadCount).toBe(0)
  expect(
    (await post(CHAT_ROUTES.messages(conversation.id), renter, { type: 'TEXT', content: '周末见' }))
      .status,
  ).toBe(201)

  await writeNotification(db, { type: 'ACCOUNT', userId: renter.userId, payload: {} })
  const legacy = await notificationRequest(NOTIFICATION_ROUTES.base, renter, false)
  expect(
    notificationListResponseSchema.parse(await legacy.json()).items.map((item) => item.type),
  ).toEqual(['ACCOUNT'])
  const optedIn = await notificationRequest(NOTIFICATION_ROUTES.base, renter)
  const rental = notificationListResponseSchema
    .parse(await optedIn.json())
    .items.filter((item) => item.type === 'RENTAL')
  expect(rental).toHaveLength(2)
  expect(new Set(rental.map((item) => item.payload.rentalOrderId))).toEqual(
    new Set([first.id, second.id]),
  )
  expect(rental.every((item) => item.payload.rentalEvent === 'ACCEPTED')).toBe(true)
  const notice = rental[0]
  if (!notice) throw new Error('Missing rental notification')

  async function unread(optIn: boolean) {
    const res = await notificationRequest(NOTIFICATION_ROUTES.unreadCount, renter, optIn)
    return notificationUnreadCountSchema.parse(await res.json()).unreadCount
  }
  expect(await unread(false)).toBe(1)
  expect(await unread(true)).toBe(3)
  const markRead = NOTIFICATION_ROUTES.markRead(notice.id)
  expect((await notificationRequest(markRead, renter, false, 'POST')).status).toBe(404)
  expect((await notificationRequest(markRead, stranger, true, 'POST')).status).toBe(404)
  expect(await unread(true)).toBe(3)
  const marked = notificationDtoSchema.parse(
    await (await notificationRequest(markRead, renter, true, 'POST')).json(),
  )
  expect(marked.readAt).not.toBeNull()
  expect(
    notificationDtoSchema.parse(
      await (await notificationRequest(markRead, renter, true, 'POST')).json(),
    ).readAt,
  ).toBe(marked.readAt)
  expect(await unread(true)).toBe(2)
  expect(await unread(false)).toBe(1)
})

test('通知写失败不回滚预约，补投原事件且卡片和通知都只写一次', async () => {
  const listing = await addListing()
  const payload = application(2, 4)
  const order = RentalOrderSchema.parse(
    await (await post(routes.request(listing.publicId), otherRenter, payload)).json(),
  )
  const id = orderUuid(order.id)
  const deliver = createRentalMessagingDelivery(db, () => {})
  await db.execute(sql`
    ALTER TABLE notifications
      ADD CONSTRAINT rental_projection_test_failure
      CHECK (type <> 'RENTAL') NOT VALID
  `)
  try {
    const replay = await post(routes.request(listing.publicId), otherRenter, payload)
    expect(replay.status).toBe(200)
    expect(RentalOrderSchema.parse(await replay.json()).id).toBe(order.id)
    await deliver()
    expect(await db.$count(conversations, eq(conversations.listingId, listing.id))).toBe(0)
    const [event] = await db
      .select()
      .from(rentalOrderEvents)
      .where(eq(rentalOrderEvents.orderId, id))
    expect(event?.messagingAvailableAt?.getTime()).toBeGreaterThan(Date.now())
    const detail = await get(routes.detail(order.id), otherRenter)
    expect(RentalOrderSchema.parse(await detail.json()).status).toBe('REQUESTED')
  } finally {
    await db.execute(sql`ALTER TABLE notifications DROP CONSTRAINT rental_projection_test_failure`)
  }

  await db
    .update(rentalOrderEvents)
    .set({ messagingAvailableAt: new Date(0) })
    .where(eq(rentalOrderEvents.orderId, id))
  await Promise.all([deliver(), deliver()])
  expect(
    await db.$count(notifications, sql`${notifications.payload}->>'rentalOrderId' = ${id}`),
  ).toBe(1)
  const [conversation] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.listingId, listing.id))
  if (!conversation) throw new Error('Missing rental conversation after retry')
  const conversationId = encodePublicId(PUBLIC_ID_PREFIX.conversation, conversation.id)
  const history = messageListResponseSchema.parse(
    await (await get(CHAT_ROUTES.messages(conversationId), otherRenter)).json(),
  ).items
  expect(history.map((message) => message.rental?.orderId)).toEqual([order.id])
})

test('双向拉黑阻止新预约发起私聊，既有预约仍支持重放与状态通知', async () => {
  const listing = await addListing()
  const actor = await createTestUser(db, { authStatus: 'VERIFIED' })
  const blocks = createSqlBlockStore(db)
  const path = routes.request(listing.publicId)
  const payload = application(2, 4)
  const response = await post(path, actor, payload)
  expect(response.status).toBe(201)
  const first = RentalOrderSchema.parse(await response.json())

  await blocks.block(owner.userId, actor.userId)
  try {
    const replay = await post(path, actor, payload)
    expect(replay.status).toBe(200)
    expect(RentalOrderSchema.parse(await replay.json()).id).toBe(first.id)
    await expectError(await post(path, actor, application(4, 6)), 403, 'CONVERSATION_UNAVAILABLE')
    expect((await accept(first.id)).status).toBe(200)
    await createRentalMessagingDelivery(db, () => {})()
    const page = await notificationRequest(NOTIFICATION_ROUTES.base, actor)
    expect(notificationListResponseSchema.parse(await page.json()).items[0]?.payload).toMatchObject(
      {
        rentalOrderId: first.id,
        rentalEvent: 'ACCEPTED',
      },
    )
  } finally {
    await blocks.unblock(owner.userId, actor.userId)
  }

  await blocks.block(actor.userId, owner.userId)
  try {
    await expectError(await post(path, actor, application(4, 6)), 403, 'CONVERSATION_UNAVAILABLE')
  } finally {
    await blocks.unblock(actor.userId, owner.userId)
  }
  expect((await post(path, actor, application(4, 6))).status).toBe(201)
})

test('申请幂等，服务端按日计费，严格限制输入和访问权限', async () => {
  const listing = await addListing()
  const endpoint = routes.request(listing.publicId)
  const payload = application(2, 5)
  await expectError(await post(endpoint, undefined, payload), 401, 'UNAUTHENTICATED')
  await expectError(await post(endpoint, stranger, payload), 403, 'CAMPUS_VERIFICATION_REQUIRED')
  await expectError(await post(endpoint, owner, payload), 403, 'RENTAL_SELF_REQUEST')
  await expectError(
    await post(endpoint, renter, { ...payload, rentCents: 1 }),
    422,
    'VALIDATION_FAILED',
  )
  await expectError(
    await post(endpoint, renter, { ...payload, startDate: '2027-02-29' }),
    422,
    'VALIDATION_FAILED',
  )
  await expectError(
    await post(endpoint, renter, { ...payload, startDate: date(-1) }),
    422,
    'RENTAL_DATE_PASSED',
  )
  await expectError(
    await post(endpoint, renter, { ...payload, endDateExclusive: date(33) }),
    422,
    'RENTAL_DURATION_INVALID',
  )

  const responses = await Promise.all([
    post(endpoint, renter, payload),
    post(endpoint, renter, payload),
  ])
  expect(responses.map((response) => response.status).sort()).toEqual([200, 201])
  const [first, second] = await Promise.all(
    responses.map(async (response) => RentalOrderSchema.parse(await response.json())),
  )
  if (!first || !second) throw new Error('Expected both responses')
  expect(first.id).toBe(second.id)
  expect(first).toMatchObject({ status: 'REQUESTED', role: 'renter', rentCents: 7500 })
  expect(Date.parse(first.expiresAt) - Date.parse(first.createdAt)).toBe(2 * 60 * 60 * 1000)
  expect(await occupancies(listing.id)).toEqual([])
  expect(
    await db.$count(rentalOrderEvents, eq(rentalOrderEvents.orderId, orderUuid(first.id))),
  ).toBe(1)

  await expectError(
    await post(endpoint, renter, { ...payload, endDateExclusive: date(6) }),
    409,
    'IDEMPOTENCY_KEY_REUSED',
  )
  const competing = await request(listing.publicId, otherRenter, 2, 5)
  expect((await accept(competing.id)).status).toBe(200)
  const replay = await post(endpoint, renter, payload)
  expect(replay.status).toBe(200)
  expect(RentalOrderSchema.parse(await replay.json()).id).toBe(first.id)

  await expectError(await get(routes.detail(first.id), otherRenter), 404, 'RENTAL_ORDER_NOT_FOUND')
  await expectError(await accept(first.id, otherRenter), 404, 'RENTAL_ORDER_NOT_FOUND')
  await expectError(await accept(first.id, renter), 403, 'RENTAL_ORDER_ACTION_FORBIDDEN')
  await expectError(
    await post(routes.reconfirm(first.id), owner, { termsVersion: 1 }),
    403,
    'RENTAL_ORDER_ACTION_FORBIDDEN',
  )
  await expectError(
    await get(routes.detail(first.id.replace('rno_', 'txn_')), owner),
    404,
    'RENTAL_ORDER_NOT_FOUND',
  )
})

test('重叠接单只赢一单且零部分占用，相邻租期可以接单，取消只释放本单', async () => {
  const listing = await addListing()
  const first = await request(listing.publicId, renter, 10, 13)
  const second = await request(listing.publicId, otherRenter, 12, 15)
  const outcomes = await Promise.all([accept(first.id, owner), accept(second.id, owner)])
  expect(outcomes.map((response) => response.status).sort()).toEqual([200, 409])
  const winner = outcomes[0]?.status === 200 ? first : second
  const loser = winner.id === first.id ? second : first
  const conflict = outcomes.find((response) => response.status === 409)
  if (!conflict) throw new Error('Expected an occupancy conflict')
  await expectError(conflict, 409, 'RENTAL_DATES_OCCUPIED')
  expect((await occupancies(listing.id)).map((row) => row.orderId)).toEqual(
    Array(3).fill(orderUuid(winner.id)),
  )
  expect(
    await db.$count(
      rentalOrderEvents,
      and(
        eq(rentalOrderEvents.orderId, orderUuid(loser.id)),
        eq(rentalOrderEvents.type, 'ACCEPTED'),
      ),
    ),
  ).toBe(0)

  const boundary = winner.id === first.id ? 13 : 15
  const next = await request(listing.publicId, renter, boundary, boundary + 1)
  expect((await accept(next.id, owner)).status).toBe(200)
  const query = new URLSearchParams({ startDate: date(10), endDateExclusive: date(17) })
  const availability = RentalAvailabilitySchema.parse(
    await (await get(`${routes.availability(listing.publicId)}?${query}`)).json(),
  )
  expect(availability.occupiedDates).toEqual(
    Array.from({ length: 4 }, (_, index) => addRentalDays(winner.startDate, index)),
  )

  const faultCancellations = async (actor: TestUserSession) => {
    const [profile] = await db
      .select({ count: userGrowthProfiles.faultCancelCount })
      .from(userGrowthProfiles)
      .where(eq(userGrowthProfiles.userId, actor.userId))
    return profile?.count ?? 0
  }
  const ownerBefore = await faultCancellations(owner)
  const cancelled = await post(routes.cancel(winner.id), owner)
  expect(RentalOrderSchema.parse(await cancelled.json()).status).toBe('CANCELLED')
  expect((await post(routes.cancel(winner.id), owner)).status).toBe(200)
  expect(await faultCancellations(owner)).toBe(ownerBefore + 1)
  expect((await occupancies(listing.id)).map((row) => row.orderId)).toEqual([orderUuid(next.id)])
  const loserActor =
    loser.renterId === encodePublicId(PUBLIC_ID_PREFIX.user, renter.userId) ? renter : otherRenter
  const loserBefore = await faultCancellations(loserActor)
  expect(
    RentalOrderSchema.parse(await (await post(routes.withdraw(loser.id), loserActor)).json())
      .status,
  ).toBe('WITHDRAWN')
  expect(await faultCancellations(loserActor)).toBe(loserBefore)
})

test('最早可租日要求连续满足最短租期，归还当天可再次预约', async () => {
  const listing = await addListing()
  await db.update(rentalTerms).set({ minDays: 2 }).where(eq(rentalTerms.listingId, listing.id))
  const order = await request(listing.publicId, renter, 1, 3)
  expect((await accept(order.id, owner)).status).toBe(200)
  const detail = RentalDetailSchema.parse(
    await (await get(RENTAL_ROUTES.detail(listing.publicId))).json(),
  )
  expect(detail.nextAvailableDate).toBe(order.endDateExclusive)
})

test('改日租价、押金和规则均触发重确认，接单后保留确认时的快照', async () => {
  const listing = await addListing()
  const first = await request(listing.publicId, renter, 20, 23)
  let version = 1
  for (const [change, expectedRent] of [
    [{ dailyPriceCents: 2700 }, 8100],
    [{ depositCents: 12500 }, 8100],
    [{ rules: '配件一起归还' }, 8100],
  ] as const) {
    const edit = await app.request(`/rentals/${listing.publicId}`, {
      method: 'PATCH',
      headers: { cookie: owner.cookie, 'content-type': 'application/json' },
      body: JSON.stringify(change),
    })
    expect(edit.status).toBe(200)
    await expectError(await accept(first.id, owner, version), 409, 'RENTAL_TERMS_CHANGED')
    const stale = RentalOrderSchema.parse(await (await get(routes.detail(first.id), renter)).json())
    expect(stale.currentTerms).toMatchObject({ ...change, termsVersion: version + 1 })
    await expectError(
      await post(routes.reconfirm(first.id), renter, { termsVersion: version }),
      409,
      'RENTAL_TERMS_CHANGED',
    )
    version += 1
    const updated = RentalOrderSchema.parse(
      await (await post(routes.reconfirm(first.id), renter, { termsVersion: version })).json(),
    )
    expect(updated).toMatchObject({
      expiresAt: first.expiresAt,
      rentCents: expectedRent,
      currentTerms: null,
    })
    expect(updated.terms).toMatchObject({ ...change, termsVersion: version })
  }
  // The owner still has the original version open while the renter reconfirms the new one.
  await expectError(
    await accept(first.id, owner, first.terms.termsVersion),
    409,
    'RENTAL_TERMS_CHANGED',
  )
  expect(await occupancies(listing.id)).toEqual([])
  const acceptance = await accept(first.id, owner, version)
  expect(acceptance.status).toBe(200)
  const accepted = RentalOrderSchema.parse(await acceptance.json())
  await db
    .update(rentalTerms)
    .set({ rules: '新规则', termsVersion: version + 1 })
    .where(eq(rentalTerms.listingId, listing.id))
  const after = RentalOrderSchema.parse(await (await get(routes.detail(first.id), renter)).json())
  expect(after.terms).toEqual(accepted.terms)
  expect(after.rentCents).toBe(accepted.rentCents)
  expect(after.currentTerms).toBeNull()
})

test('等待商品锁期间过期，返回 409 前已提交 EXPIRED 和唯一事件', async () => {
  const listing = await addListing()
  const order = await request(listing.publicId, renter, 30, 33)
  const id = orderUuid(order.id)
  await db
    .update(rentalOrders)
    .set({ expiresAt: sql`clock_timestamp() + interval '1.5 seconds'` })
    .where(eq(rentalOrders.id, id))
  let acceptance: Promise<Response> | undefined
  await db.transaction(async (tx) => {
    await tx
      .select({ id: listings.id })
      .from(listings)
      .where(eq(listings.id, listing.id))
      .for('update')
    acceptance = accept(order.id, owner)
    const deadline = performance.now() + 1000
    let blocked = false
    while (performance.now() < deadline && !blocked) {
      const [row] = await db.execute<{ blocked: boolean }>(sql`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE datname = ${name} AND wait_event_type = 'Lock'
            AND query LIKE 'select %from "listings"%for update%'
        ) AS blocked
      `)
      blocked = row?.blocked ?? false
      if (!blocked) await Bun.sleep(10)
    }
    expect(blocked).toBe(true)
    await tx.execute(sql`
      SELECT pg_sleep(GREATEST(0, extract(epoch FROM (expires_at - clock_timestamp()))) + 0.05)
      FROM rental_orders WHERE id = ${id}
    `)
  })
  if (!acceptance) throw new Error('Expected a waiting acceptance')
  await expectError(await acceptance, 409, 'RENTAL_REQUEST_EXPIRED')
  await expectError(await accept(order.id, owner), 409, 'RENTAL_REQUEST_EXPIRED')
  expect((await db.select().from(rentalOrders).where(eq(rentalOrders.id, id)))[0]?.status).toBe(
    'EXPIRED',
  )
  expect(
    await db.$count(
      rentalOrderEvents,
      and(eq(rentalOrderEvents.orderId, id), eq(rentalOrderEvents.type, 'EXPIRED')),
    ),
  ).toBe(1)
  expect(await occupancies(listing.id)).toEqual([])
  /*
   * `requestExpired` 是端上「是否显示『申请已失效』」的唯一依据（审查 T2）。
   * 过期后必须为 true，且此时 `canCancel` 恒 false —— 终态单既不能取消也不需要提示过期。
   */
  expect(
    RentalOrderSchema.parse(await (await get(routes.detail(order.id), renter)).json()),
  ).toMatchObject({ status: 'EXPIRED', requestExpired: true, canCancel: false })
}, 10000)

test('双方按角色独立分页，接单复核治理，下架后已接单仍可查看和取消', async () => {
  const listing = await addListing()
  const first = await request(listing.publicId, renter, 40, 42)
  const second = await request(listing.publicId, renter, 42, 44)
  const third = await request(listing.publicId, otherRenter, 44, 46)
  for (const [role, actor, expected] of [
    ['renter', renter, [second.id, first.id]],
    ['owner', owner, [third.id, second.id, first.id]],
  ] as const) {
    const seen: string[] = []
    let cursor: string | null = null
    for (let i = 0; i < expected.length; i += 1) {
      const query = new URLSearchParams({ role, limit: '1', ...(cursor ? { cursor } : {}) })
      const page = RentalOrderListSchema.parse(
        await (await get(`${routes.base}?${query}`, actor)).json(),
      )
      expect(page.items[0]?.role).toBe(role)
      if (page.items[0]?.listingId === listing.publicId) seen.push(page.items[0].id)
      cursor = page.nextCursor
    }
    expect(seen).toEqual([...expected])
  }

  await db.insert(userRestrictions).values({
    userId: otherRenter.userId,
    actorUserId: owner.userId,
    type: 'PUBLISH_RESTRICT',
    reason: '验收',
  })
  try {
    await expectError(await accept(third.id, owner), 403, 'USER_RESTRICTED')
    expect(
      RentalOrderSchema.parse(await (await post(routes.reject(third.id), owner)).json()).status,
    ).toBe('REJECTED')
  } finally {
    await db.delete(userRestrictions).where(eq(userRestrictions.userId, otherRenter.userId))
  }
  expect((await accept(first.id, owner)).status).toBe(200)
  await db.update(listings).set({ status: 'OFFLINE' }).where(eq(listings.id, listing.id))
  await expectError(await accept(second.id, owner), 409, 'RENTAL_NOT_BOOKABLE')
  expect((await get(routes.detail(first.id), renter)).status).toBe(200)
  await db
    .update(rentalOrders)
    .set({ firstPickupConfirmedAt: new Date() })
    .where(eq(rentalOrders.id, orderUuid(first.id)))
  await expectError(await post(routes.cancel(first.id), renter), 409, 'RENTAL_PICKUP_STARTED')
  /*
   * `canCancel` 必须与上面那个 409 一致：它是端上「是否显示取消按钮」的唯一依据。
   * 若退化为恒真，UI 会给一个按下去必然 409 的按钮（审查 T2：ACCEPTED 单在取物确认后
   * 仍要 `canCancel === false`）。
   */
  expect(
    RentalOrderSchema.parse(await (await get(routes.detail(first.id), renter)).json()),
  ).toMatchObject({
    status: 'ACCEPTED',
    canCancel: false,
    requestExpired: false,
  })
  expect(await occupancies(listing.id)).toHaveLength(2)
  // The neighboring pending order can still be withdrawn when the listing is offline.
  expect(
    RentalOrderSchema.parse(await (await post(routes.withdraw(second.id), renter)).json()).status,
  ).toBe('WITHDRAWN')
})

test('治理锁竞争时预约让出业务连接，持锁方仍可完成商品更新', async () => {
  const listing = await addListing()
  const businessDb = createDb(scratchUrl.toString(), { max: 1 })
  const store = createRentalOrderStore(businessDb)
  let waitForRequest: ReturnType<typeof store.request> | undefined
  let updatedWhileLocked = false
  try {
    // Separate pools mirror the publish guard and the protected edit's database access.
    await db.transaction(async (guardTx) => {
      await guardTx.execute(lockUserWrites(owner.userId))
      waitForRequest = store.request(renter.userId, listing.id, application(53, 54))
      await Bun.sleep(100)
      const edit = businessDb
        .update(listings)
        .set({ title: '仍可编辑的投影仪' })
        .where(eq(listings.id, listing.id))
      updatedWhileLocked = await Promise.race([
        edit.then(() => true),
        Bun.sleep(800).then(() => false),
      ])
    })
    if (!waitForRequest) throw new Error('Expected a competing rental request')
    const result = await waitForRequest
    expect(updatedWhileLocked).toBe(true)
    expect(result.order.title).toBe('仍可编辑的投影仪')
  } finally {
    await businessDb.$client.close()
  }
})

test('承租人已受限时，合资格出租人仍会提交已超时订单的过期状态', async () => {
  const listing = await addListing()
  const order = await request(listing.publicId, renter, 50, 51)
  const id = orderUuid(order.id)
  await db
    .update(rentalOrders)
    .set({
      createdAt: sql`clock_timestamp() - interval '2 hours 1 second'`,
      expiresAt: sql`clock_timestamp() - interval '1 second'`,
    })
    .where(eq(rentalOrders.id, id))
  await db.insert(userRestrictions).values({
    userId: renter.userId,
    actorUserId: owner.userId,
    type: 'PUBLISH_RESTRICT',
    reason: '验收',
  })
  try {
    await expectError(await accept(order.id), 409, 'RENTAL_REQUEST_EXPIRED')
    expect((await db.select().from(rentalOrders).where(eq(rentalOrders.id, id)))[0]?.status).toBe(
      'EXPIRED',
    )
    expect(
      await db.$count(
        rentalOrderEvents,
        and(eq(rentalOrderEvents.orderId, id), eq(rentalOrderEvents.type, 'EXPIRED')),
      ),
    ).toBe(1)
  } finally {
    await db.delete(userRestrictions).where(eq(userRestrictions.userId, renter.userId))
  }
})

/**
 * 与上一条**对称的另一半**：受限的是**操作者自己**。
 *
 * 两条一起才能锁住「过期是订单终局，不是一次操作失败」这条口径。上面那条走的是「对方
 * 受限」（检查点在过期判定之后）；这一条走「操作者受限」——若把资格校验排到过期判定之前，
 * 本用例会拿到 403 且订单停在 REQUESTED，没有 EXPIRED 事件，对方的档期被永久占住。
 */
test('出租人自己受限时，接单已超时订单仍会提交 EXPIRED（过期判定先于资格校验）', async () => {
  const listing = await addListing()
  const order = await request(listing.publicId, renter, 60, 61)
  const id = orderUuid(order.id)
  await db
    .update(rentalOrders)
    .set({
      createdAt: sql`clock_timestamp() - interval '2 hours 1 second'`,
      expiresAt: sql`clock_timestamp() - interval '1 second'`,
    })
    .where(eq(rentalOrders.id, id))
  // `user_restrictions_no_self_restrict` 禁止自己限制自己，所以用承租人当 op 记录人。
  await db.insert(userRestrictions).values({
    userId: owner.userId,
    actorUserId: renter.userId,
    type: 'PUBLISH_RESTRICT',
    reason: '验收：操作者本人受限',
  })
  try {
    // 409 而不是 403：过期结论不取决于谁在按。
    await expectError(await accept(order.id), 409, 'RENTAL_REQUEST_EXPIRED')
    expect((await db.select().from(rentalOrders).where(eq(rentalOrders.id, id)))[0]?.status).toBe(
      'EXPIRED',
    )
    expect(
      await db.$count(
        rentalOrderEvents,
        and(eq(rentalOrderEvents.orderId, id), eq(rentalOrderEvents.type, 'EXPIRED')),
      ),
    ).toBe(1)
  } finally {
    await db.delete(userRestrictions).where(eq(userRestrictions.userId, owner.userId))
  }
})

/**
 * 清理类动作只要求账号可用（#707 审查 D3，Owner 2026-11-22 拍板）。
 *
 * 「被限制发布」不该连带禁止用户清理**自己已有**的订单：否则申请停在 REQUESTED、占用一直
 * 挂着，对方档期被永久占住。接单（新增占用）仍走完整资格校验 —— 下面第二段同时验证这一点。
 */
test('被限制发布的承租人仍能撤回自己的申请，但不能替自己接单', async () => {
  const listing = await addListing()
  const order = await request(listing.publicId, renter, 70, 71)
  await db.insert(userRestrictions).values({
    userId: renter.userId,
    actorUserId: owner.userId,
    type: 'PUBLISH_RESTRICT',
    reason: '验收：清理类操作放宽',
  })
  try {
    // 撤回成功：释放占用。
    const withdrawn = RentalOrderSchema.parse(
      await (await post(routes.withdraw(order.id), renter)).json(),
    )
    expect(withdrawn.status).toBe('WITHDRAWN')

    // 但「新增占用」仍被拦住：同一受限用户再发起申请要 403。
    // 用原始 post 而不是 `request()` 辅助：后者内部就断言 201。
    await expectError(
      await post(routes.request(listing.publicId), renter, application(72, 73)),
      403,
      'USER_RESTRICTED',
    )
  } finally {
    await db.delete(userRestrictions).where(eq(userRestrictions.userId, renter.userId))
  }
})

/**
 * 「按 Asia/Shanghai 自然日计算」这条验收不能靠「恰好跑在上海 08:00 之后」来覆盖 ——
 * 那种用例一天里 2/3 的时间是**假绿**（审查 T1：把 `AT TIME ZONE 'Asia/Shanghai'` 改成
 * `'UTC'` 后原有测试全天大部分时间仍然通过）。
 *
 * 这里用可注入瞬间的 `readRentalClockAt`：取 UTC 16:30（= 上海次日 00:30），要求上海口径
 * 已经跨到次日。这个断言与运行时刻无关，且**只要时区写错就必然红**。
 */
test('readRentalClockAt 的「今天」按 Asia/Shanghai 计算，不是 UTC', async () => {
  const probe = new Date('2026-11-21T16:30:00Z')

  const shanghai = await db.transaction(async (tx) => readRentalClockAt(tx, probe))
  // UTC 16:30 = 上海 2026-11-22 00:30：若按 UTC 算会得到 11-21。
  expect(shanghai.today).toBe('2026-11-22')
  expect(shanghai.now.toISOString()).toBe(probe.toISOString())

  // 生产路径（不注入）也必须给出合法日期，且与进程内上海时区口径一致。
  const live = await db.transaction(async (tx) => readRentalClock(tx))
  const liveShanghai = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(live.now)
  expect(live.today).toBe(liveShanghai)
})

/**
 * 同一订单的多个事件必须**按序**投递（`messaging.ts` 的 `notExists(更早未完成事件)` 守卫）。
 *
 * 为什么必须有：投递是「逐条取一条、投完置 null」，如果允许跳过尚未投递的更早事件，
 * 一次瞬时失败（投递置 +30s）就会让后来的事件先落进会话，用户看到「已接单」出现在
 * 「已申请」之前。而通知与会话卡片都靠这个顺序读，乱序在端上不可修复。
 *
 * 现有用例都是「一单一事件」，删掉这个守卫它们全绿 —— 这条专门造「一单两事件且首个被推迟」。
 */
test('同一订单的更早事件未投递成功前，不会先投递后来的事件', async () => {
  const listing = await addListing()
  const order = await request(listing.publicId, renter, 2, 4)
  const id = orderUuid(order.id)
  const deliver = createRentalMessagingDelivery(db, () => {})

  // 先让接单事件落库（REQUESTED + ACCEPTED 两个事件）。
  expect((await accept(order.id)).status).toBe(200)

  // 把更早那个事件（REQUESTED）推到未来，模拟它刚失败、正在 30 秒退避。
  const events = await db
    .select({ id: rentalOrderEvents.id, type: rentalOrderEvents.type })
    .from(rentalOrderEvents)
    .where(eq(rentalOrderEvents.orderId, id))
    .orderBy(rentalOrderEvents.id)
  expect(events.length).toBeGreaterThanOrEqual(2)
  const earliest = events[0]
  const later = events[1]
  if (!earliest || !later) throw new Error('缺少事件')
  await db
    .update(rentalOrderEvents)
    .set({ messagingAvailableAt: sql`clock_timestamp() + interval '30 seconds'` })
    .where(eq(rentalOrderEvents.id, earliest.id))
  await db
    .update(rentalOrderEvents)
    .set({ messagingAvailableAt: new Date(0) })
    .where(eq(rentalOrderEvents.id, later.id))

  // 后来的事件已到期，但更早的还在退避 —— 守卫必须让本轮什么都投不出去。
  await deliver()

  const [check] = await db
    .select({ available: rentalOrderEvents.messagingAvailableAt })
    .from(rentalOrderEvents)
    .where(eq(rentalOrderEvents.id, later.id))
  expect(check?.available).toEqual(new Date(0)) // 仍是待投，没被消费

  // 更早那条恢复可投后，两条按序投出（会话里不应出现倒序）。
  await db
    .update(rentalOrderEvents)
    .set({ messagingAvailableAt: new Date(0) })
    .where(eq(rentalOrderEvents.id, earliest.id))
  await deliver()
  await deliver()

  const ours = await db
    .select({ id: rentalOrderEvents.id, available: rentalOrderEvents.messagingAvailableAt })
    .from(rentalOrderEvents)
    .where(eq(rentalOrderEvents.orderId, id))
  expect(ours.every((row) => row.available === null)).toBe(true)
})

test('暂停档期影响预约和取物日，归还当天不占用，恢复后可接单', async () => {
  const listing = await addListing()
  await db.update(rentalTerms).set({ minDays: 2 }).where(eq(rentalTerms.listingId, listing.id))
  const pending = await request(listing.publicId, renter, 1, 3)
  const range = `?startDate=${date(0)}&endDateExclusive=${date(7)}`
  const manage = routes.ownerAvailability(listing.publicId) + range
  await expectError(await get(manage), 401, 'UNAUTHENTICATED')
  await expectError(await get(manage, renter), 404, 'RENTAL_NOT_FOUND')
  await expectError(
    await changeDates(listing.publicId, renter, 'pause', [2]),
    404,
    'RENTAL_NOT_FOUND',
  )
  await expectError(
    await changeDates(listing.publicId, owner, 'pause', [-1]),
    422,
    'RENTAL_DATE_PASSED',
  )
  const pause = await changeDates(listing.publicId, owner, 'pause', [2, 2, 0])
  expect(pause.status).toBe(200)
  expect(RentalAvailabilityChangeResultSchema.parse(await pause.json())).toEqual({
    changedDates: [date(0), date(2)],
    skippedBookedDates: [],
  })
  expect(
    RentalOwnerAvailabilitySchema.parse(await (await get(manage, owner)).json()),
  ).toMatchObject({
    pausedDates: [date(0), date(2)],
    bookedDates: [],
  })
  const publicRange = await get(routes.availability(listing.publicId) + range)
  expect(RentalAvailabilitySchema.parse(await publicRange.json()).occupiedDates).toEqual([
    date(0),
    date(2),
  ])
  const detail = await get(RENTAL_ROUTES.detail(listing.publicId))
  expect(RentalDetailSchema.parse(await detail.json()).nextAvailableDate).toBe(date(3))
  await expectError(await accept(pending.id), 409, 'RENTAL_DATES_OCCUPIED')
  await expectError(
    await post(routes.request(listing.publicId), renter, application(1, 3)),
    409,
    'RENTAL_DATES_OCCUPIED',
  )
  await changeDates(listing.publicId, owner, 'restore', [0])
  const boundary = await request(listing.publicId, otherRenter, 0, 2)
  expect((await accept(boundary.id)).status).toBe(200)
  expect((await occupancies(listing.id)).map(({ rentalDate }) => rentalDate)).toEqual([
    date(0),
    date(1),
  ])
  const conflicting = await accept(pending.id)
  expect(conflicting.status).toBe(409)
  expect(await conflicting.json()).toMatchObject({
    error: { code: 'RENTAL_DATES_OCCUPIED', message: '所选日期已有其他订单占用' },
  })
  await changeDates(listing.publicId, owner, 'restore', [2])
  expect((await accept((await request(listing.publicId, renter, 2, 4)).id)).status).toBe(200)
})

test('暂停和接单并发时，已占用与暂停日期互斥，批量返回实际变更和跳过天数', async () => {
  const listing = await addListing()
  const pending = await request(listing.publicId, renter, 3, 5)
  const [acceptance, pause] = await Promise.all([
    accept(pending.id),
    changeDates(listing.publicId, owner, 'pause', [2, 3, 4, 5]),
  ])
  expect(pause.status).toBe(200)
  const result = RentalAvailabilityChangeResultSchema.parse(await pause.json())
  if (acceptance.status === 200) {
    expect(result).toEqual({
      changedDates: [date(2), date(5)],
      skippedBookedDates: [date(3), date(4)],
    })
    expect((await occupancies(listing.id)).map(({ rentalDate }) => rentalDate)).toEqual([
      date(3),
      date(4),
    ])
  } else {
    await expectError(acceptance, 409, 'RENTAL_DATES_OCCUPIED')
    expect(result).toEqual({
      changedDates: [date(2), date(3), date(4), date(5)],
      skippedBookedDates: [],
    })
    expect(await occupancies(listing.id)).toEqual([])
  }
  const filled = await addListing()
  expect((await accept((await request(filled.publicId, renter, 3, 5)).id)).status).toBe(200)
  const afterAccept = await changeDates(filled.publicId, owner, 'pause', [2, 3, 4, 5])
  expect(RentalAvailabilityChangeResultSchema.parse(await afterAccept.json())).toEqual({
    changedDates: [date(2), date(5)],
    skippedBookedDates: [date(3), date(4)],
  })
  const replay = await changeDates(filled.publicId, owner, 'pause', [2, 3, 4, 5])
  expect(RentalAvailabilityChangeResultSchema.parse(await replay.json())).toEqual({
    changedDates: [],
    skippedBookedDates: [date(3), date(4)],
  })
})

test('详情保留 90 天取物窗口，末日仍须满足完整租期，广场按租期筛选', async () => {
  const listing = await addListing()
  const title = '远期档期测试相机'
  await db.update(listings).set({ title }).where(eq(listings.id, listing.id))
  await db.update(rentalTerms).set({ minDays: 2 }).where(eq(rentalTerms.listingId, listing.id))
  expect(
    (
      await changeDates(
        listing.publicId,
        owner,
        'pause',
        Array.from({ length: 89 }, (_, n) => n),
      )
    ).status,
  ).toBe(200)
  const detail = await get(RENTAL_ROUTES.detail(listing.publicId))
  expect(RentalDetailSchema.parse(await detail.json()).nextAvailableDate).toBe(date(89))
  expect((await changeDates(listing.publicId, owner, 'pause', [90])).status).toBe(200)
  const blocked = await get(RENTAL_ROUTES.detail(listing.publicId))
  expect(RentalDetailSchema.parse(await blocked.json()).nextAvailableDate).toBeNull()
  const laterRange = await get(
    `${routes.availability(listing.publicId)}?startDate=${date(91)}&endDateExclusive=${date(93)}`,
  )
  expect(RentalAvailabilitySchema.parse(await laterRange.json()).occupiedDates).toEqual([])
  const filtered = await get(`${RENTAL_ROUTES.base}?q=${encodeURIComponent(title)}&days=3`)
  expect(RentalFeedResponseSchema.parse(await filtered.json()).items.map(({ id }) => id)).toEqual([
    listing.publicId,
  ])
  const tooShort = await get(`${RENTAL_ROUTES.base}?q=${encodeURIComponent(title)}&days=1`)
  expect(RentalFeedResponseSchema.parse(await tooShort.json()).items).toEqual([])
})

test('我的出租从游标找回超过一页的已下架商品', async () => {
  const first = await addListing()
  await db
    .update(listings)
    .set({ status: 'OFFLINE', createdAt: new Date(0) })
    .where(eq(listings.id, first.id))
  for (let n = 0; n < 50; n++) await addListing()
  const page = RentalFeedResponseSchema.parse(await (await get(RENTAL_ROUTES.mine, owner)).json())
  expect(page.items).toHaveLength(50)
  expect(page.items.map(({ id }) => id)).not.toContain(first.publicId)
  let cursor = page.nextCursor
  expect(cursor).not.toBeNull()
  while (cursor) {
    const more = RentalFeedResponseSchema.parse(
      await (await get(`${RENTAL_ROUTES.mine}?cursor=${encodeURIComponent(cursor)}`, owner)).json(),
    )
    const found = more.items.find(({ id }) => id === first.publicId)
    if (found) {
      expect(found.ownerStatus).toBe('OFFLINE')
      return
    }
    expect(more.nextCursor).not.toBe(cursor)
    cursor = more.nextCursor
  }
  throw new Error('无法翻页找到已下架商品')
})
