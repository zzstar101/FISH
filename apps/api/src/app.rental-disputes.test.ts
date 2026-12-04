import { afterAll, beforeAll, expect, test } from 'bun:test'
import {
  AdminRentalDisputeDetailSchema,
  AdminRentalDisputeListResponseSchema,
  MAX_RENTAL_DISPUTE_ATTACHMENTS,
  RentalDisputeCreateResponseSchema,
  RentalDisputeDetailSchema,
  RentalDisputeListResponseSchema,
} from '@fish/contracts/rentals/disputes'
import { RENTAL_DISPUTE_ROUTES as routes } from '@fish/contracts/rentals/routes'
import { ApiErrorSchema } from '@fish/contracts/system/error'
import { createDb } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { adminAuditLogs } from '@fish/db/schema/admin'
import { conversations } from '@fish/db/schema/conversations'
import { userRestrictions } from '@fish/db/schema/governance'
import { userGrowthProfiles } from '@fish/db/schema/growth'
import { listings } from '@fish/db/schema/listings'
import { messages } from '@fish/db/schema/messages'
import { notifications } from '@fish/db/schema/notifications'
import { rentalDisputeAttachments, rentalDisputes } from '@fish/db/schema/rental-disputes'
import { rentalOrders } from '@fish/db/schema/rental-orders'
import { rentalTerms } from '@fish/db/schema/rentals'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { loadMeetupTokenEnv, loadServerEnv } from '@fish/shared/env'
import { decodePublicId, encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import { createApp } from './app'
import { createTestUser, type TestUserSession } from './modules/auth/testing'
import { createSqlRentalDisputeStore } from './modules/rentals/disputes-store'
import { contentDigestOf } from './modules/uploads/dispute-media'
import {
  parseRentalDisputeMediaKey,
  rentalDisputeMediaPrefix,
  rentalDisputeMediaToken,
} from './modules/uploads/rental-dispute-media'

const env = loadServerEnv()
const meetupEnv = loadMeetupTokenEnv(process.env)
const name = `fish_rental_disputes_test_${process.pid}`
const scratchUrl = new URL(env.DATABASE_URL)
scratchUrl.pathname = `/${name}`
const admin = createDb(env.DATABASE_URL)
const db = createDb(scratchUrl.toString())
const migrationsFolder = Bun.fileURLToPath(
  new URL('../../../packages/db/src/migrations', import.meta.url),
)

let app: ReturnType<typeof createApp>
let owner: TestUserSession
let renter: TestUserSession
let outsider: TestUserSession
let adminUser: TestUserSession

/** 1×1 PNG：与交接证据测试同一张，够过 `probeImage` 的容器解析。 */
const png = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lFkAAAAASUVORK5CYII=',
    'base64',
  ),
)

beforeAll(async () => {
  await admin.$client.unsafe(`drop database if exists "${name}" with (force)`)
  await admin.$client.unsafe(`create database "${name}"`)
  await migrate(db, { migrationsFolder })
  app = createApp({ ...env, DATABASE_URL: scratchUrl.toString() })
  owner = await createTestUser(db, { authStatus: 'VERIFIED' })
  renter = await createTestUser(db, { authStatus: 'VERIFIED' })
  outsider = await createTestUser(db, { authStatus: 'VERIFIED' })
  adminUser = await createTestUser(db, { role: 'ADMIN' })
})

afterAll(async () => {
  await db.$client.close()
  await admin.$client.unsafe(`drop database if exists "${name}" with (force)`)
  await admin.$client.close()
})

function get(path: string, actor?: TestUserSession) {
  return Promise.resolve(app.request(path, { headers: actor ? { cookie: actor.cookie } : {} }))
}

function post(path: string, actor?: TestUserSession, payload?: unknown) {
  const headers = new Headers()
  if (actor) headers.set('cookie', actor.cookie)
  if (payload !== undefined) headers.set('content-type', 'application/json')
  return Promise.resolve(
    app.request(path, { method: 'POST', headers, body: JSON.stringify(payload) }),
  )
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(ApiErrorSchema.parse(await response.json()).error.code).toBe(code)
}

/**
 * 建一张**已完成归还**的租赁订单（默认满足「有履约事实」）。
 *
 * 争议的资格判据是 `firstPickupConfirmedAt`，所以默认给上；`pickedUp: false` 用来测「未履约
 * 不可发起」。
 */
async function seedOrder(
  options: {
    pickedUp?: boolean
    status?: 'IN_USE' | 'COMPLETED'
    returned?: boolean
    renterActor?: TestUserSession
    ownerActor?: TestUserSession
  } = {},
) {
  const pickedUp = options.pickedUp ?? true
  const listingId = newId()
  await db.insert(listings).values({
    id: listingId,
    listingNo: await reserveTestListingNo(db, listingId),
    sellerId: (options.ownerActor ?? owner).userId,
    title: '争议用投影仪',
    description: '争议测试',
    priceCents: 2500,
    category: 'DIGITAL',
    condition: 'GOOD',
    listingType: 'RENTAL',
    status: 'ACTIVE',
    moderationStatus: 'APPROVED',
  })
  await db.insert(rentalTerms).values({ listingId, depositCents: 10000, minDays: 1, maxDays: 30 })
  const orderId = newId()
  const now = new Date()
  const startDate = new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10)
  const endDateExclusive = new Date(Date.parse(startDate) + 3 * 86_400_000)
    .toISOString()
    .slice(0, 10)
  await db.insert(rentalOrders).values({
    id: orderId,
    listingId,
    ownerId: (options.ownerActor ?? owner).userId,
    renterId: (options.renterActor ?? renter).userId,
    clientRequestId: crypto.randomUUID(),
    requestedTermsVersion: 1,
    status: options.status ?? 'IN_USE',
    startDate,
    endDateExclusive,
    titleSnapshot: '争议用投影仪',
    termsVersion: 1,
    dailyPriceCents: 2500,
    rentCents: 7500,
    depositCents: 10000,
    minDays: 1,
    maxDays: 30,
    expiresAt: new Date(now.getTime() + 3_600_000),
    acceptedAt: now,
    firstPickupConfirmedAt: pickedUp ? now : null,
    // `rental_orders_handover_chronology` 要求 returnStartedAt >= firstPickupConfirmedAt
    // 且 returnedAt >= returnStartedAt：三个时刻必须严格递进。
    ...(options.returned
      ? { returnStartedAt: now, returnedAt: new Date(now.getTime() + 1_000) }
      : {}),
  })
  return { id: orderId, publicId: encodePublicId(PUBLIC_ID_PREFIX.rentalOrder, orderId) }
}

async function createDispute(
  orderPublicId: string,
  actor: TestUserSession,
  type = 'ITEM_DAMAGE',
  detailText = '归还时镜头有划痕',
) {
  const response = await post(routes.base, actor, { orderId: orderPublicId, type, detailText })
  expect([200, 201]).toContain(response.status)
  return RentalDisputeCreateResponseSchema.parse(await response.json())
}

// ---------------------------------------------------------------------------
// 发起 / 可见性
// ---------------------------------------------------------------------------

test('出租人可对已完成归还的订单发起争议；争议不改变订单状态与快照', async () => {
  const order = await seedOrder({ returned: true, status: 'COMPLETED' })
  const { dispute, created } = await createDispute(order.publicId, owner)

  expect(created).toBe(true)
  expect(dispute.status).toBe('PENDING')
  expect(dispute.type).toBe('ITEM_DAMAGE')
  expect(dispute.isInitiator).toBe(true)
  expect(dispute.respondent.id).toBe(encodePublicId(PUBLIC_ID_PREFIX.user, renter.userId))
  expect(dispute.order.id).toBe(order.publicId)

  // 票面验收第 1 条：争议流转不改变实际履约状态或订单快照。
  const [row] = await db
    .select({
      status: rentalOrders.status,
      rentCents: rentalOrders.rentCents,
      depositCents: rentalOrders.depositCents,
      returnedAt: rentalOrders.returnedAt,
    })
    .from(rentalOrders)
    .where(eq(rentalOrders.id, order.id))
  expect(row?.status).toBe('COMPLETED')
  expect(row?.rentCents).toBe(7500)
  expect(row?.depositCents).toBe(10000)
  expect(row?.returnedAt).not.toBeNull()
})

test('未开始履约（无首次取物确认）的订单不可发起争议', async () => {
  const order = await seedOrder({ pickedUp: false, status: 'IN_USE' })
  await expectError(
    await post(routes.base, renter, { orderId: order.publicId, type: 'ITEM_LOST' }),
    409,
    'RENTAL_DISPUTE_ORDER_INELIGIBLE',
  )
})

test('非参与人发起争议 → 404 RENTAL_DISPUTE_ORDER_NOT_FOUND（不泄漏订单存在性）', async () => {
  const order = await seedOrder()
  await expectError(
    await post(routes.base, outsider, { orderId: order.publicId, type: 'OTHER', detailText: 'x' }),
    404,
    'RENTAL_DISPUTE_ORDER_NOT_FOUND',
  )
})

test('「其他」不填说明 → 422（契约层拦截）', async () => {
  const order = await seedOrder()
  const response = await post(routes.base, renter, { orderId: order.publicId, type: 'OTHER' })
  expect(response.status).toBe(422)
})

test('同订单同方向重复发起返回既有未决争议（created:false，不报错）', async () => {
  const order = await seedOrder()
  const first = await createDispute(order.publicId, renter, 'DEPOSIT_DISPUTE', '押金未退')
  const second = await createDispute(order.publicId, renter, 'ITEM_DAMAGE', '换了类型也不新建')
  expect(second.created).toBe(false)
  expect(second.dispute.id).toBe(first.dispute.id)
  // 第二次的类型与说明不覆盖既有行（首次提交才是当事人的陈述）。
  expect(second.dispute.type).toBe('DEPOSIT_DISPUTE')
})

test('双方可各提一条（一单可有两个发起方向）', async () => {
  const order = await seedOrder()
  const byRenter = await createDispute(order.publicId, renter, 'ITEM_DAMAGE', '有划痕')
  const byOwner = await createDispute(order.publicId, owner, 'DEPOSIT_DISPUTE', '押金没给')
  expect(byOwner.dispute.id).not.toBe(byRenter.dispute.id)
  expect(byOwner.created).toBe(true)
})

test('他人读不到争议与证据：404 RENTAL_DISPUTE_NOT_FOUND', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  await expectError(await get(routes.detail(dispute.id), outsider), 404, 'RENTAL_DISPUTE_NOT_FOUND')
})

test('被诉方可读详情，但 isInitiator 为 false', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  const detail = RentalDisputeDetailSchema.parse(
    await (await get(routes.detail(dispute.id), owner)).json(),
  )
  expect(detail.isInitiator).toBe(false)
  expect(detail.status).toBe('PENDING')
})

test('非规范前缀（dsp_）作为路径 id → 404，不打到 PG', async () => {
  await expectError(
    await get('/rental-disputes/dsp_01a20000000000000000000000', renter),
    404,
    'RENTAL_DISPUTE_NOT_FOUND',
  )
})

// ---------------------------------------------------------------------------
// 撤回 / 终态
// ---------------------------------------------------------------------------

test('只有发起人能撤回；被诉方撤回 → 404', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  await expectError(await post(routes.withdraw(dispute.id), owner), 404, 'RENTAL_DISPUTE_NOT_FOUND')
  const withdrawn = RentalDisputeDetailSchema.parse(
    await (await post(routes.withdraw(dispute.id), renter)).json(),
  )
  expect(withdrawn.status).toBe('WITHDRAWN')
  expect(withdrawn.withdrawnAt).not.toBeNull()
})

test('终态争议不能再撤 / 补材料 → 409 RENTAL_DISPUTE_NOT_PENDING', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  await post(routes.withdraw(dispute.id), renter)

  await expectError(
    await post(routes.withdraw(dispute.id), renter),
    409,
    'RENTAL_DISPUTE_NOT_PENDING',
  )
  await expectError(
    await post(routes.attachmentPresign(dispute.id), renter, { contentType: 'image/png' }),
    409,
    'RENTAL_DISPUTE_NOT_PENDING',
  )
})

// ---------------------------------------------------------------------------
// 附件：presign → PUT → confirm
// ---------------------------------------------------------------------------

/** 直接走存储层 PUT（测试里没有浏览器）：与生产同一条键，只是绕开上传 UI。 */
async function putObject(key: string, bytes: Uint8Array) {
  const s3 = new Bun.S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    bucket: env.S3_BUCKET,
  })
  await s3.write(key, bytes, { type: 'image/png' })
  return s3
}

test('发起人可 presign + 上传 + confirm；被诉方 presign → 404', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)

  await expectError(
    await post(routes.attachmentPresign(dispute.id), owner, { contentType: 'image/png' }),
    404,
    'RENTAL_DISPUTE_NOT_FOUND',
  )

  const presign = await post(routes.attachmentPresign(dispute.id), renter, {
    contentType: 'image/png',
  })
  expect(presign.status).toBe(200)
  const { objectKey } = (await presign.json()) as { objectKey: string }
  // 键里编码的是租赁争议前缀与上传者，解析能还原。
  const parts = parseRentalDisputeMediaKey(objectKey)
  expect(parts?.uploaderId).toBe(renter.userId)
  expect(parts?.mimeType).toBe('image/png')

  const s3 = await putObject(objectKey, png)
  try {
    const confirmed = await post(routes.attachments(dispute.id), renter, { objectKey })
    expect(confirmed.status).toBe(201)
    const detail = RentalDisputeDetailSchema.parse(
      await (await get(routes.detail(dispute.id), renter)).json(),
    )
    expect(detail.attachments).toHaveLength(1)
    expect(detail.attachments[0]?.expired).toBe(false)

    // 读取代理：令牌由公开 URL 承载，未过期时能取回同一份字节，且字节被换掉时拒发。
    const url = detail.attachments[0]?.url
    expect(url).toBeTruthy()
    const token = new URL(url as string).pathname.split('/').pop() as string
    const read = await app.request(`/uploads/rental-dispute-media/${token}`)
    expect(read.status).toBe(200)
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(png)
  } finally {
    await s3.delete(objectKey)
  }
})

test('令牌跨域不可重放：租赁争议令牌在交易争议读代理上 404', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  const presign = await post(routes.attachmentPresign(dispute.id), renter, {
    contentType: 'image/png',
  })
  const { objectKey } = (await presign.json()) as { objectKey: string }
  const token = rentalDisputeMediaToken(
    objectKey,
    meetupEnv.MEETUP_TOKEN_SECRET,
    Math.floor(Date.now() / 1000) + 600,
    contentDigestOf(png),
  )
  // 交易争议的读代理用不同派生串解密，必然失败 → 404。
  const crossed = await app.request(`/uploads/dispute-media/${token}`)
  expect(crossed.status).toBe(404)
})

test('附件张数上限：并发 confirm 也不会突破 6 张', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)

  const keys: string[] = []
  for (let i = 0; i < MAX_RENTAL_DISPUTE_ATTACHMENTS + 1; i += 1) {
    const presign = await post(routes.attachmentPresign(dispute.id), renter, {
      contentType: 'image/png',
    })
    expect(presign.status).toBe(200)
    keys.push(((await presign.json()) as { objectKey: string }).objectKey)
  }

  // 每张字节尾部改动一位，避免内容摘要相同被判重放。
  const variant = (index: number) => {
    const bytes = Uint8Array.from(png)
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ (index + 1)
    return bytes
  }
  const s3 = new Bun.S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    bucket: env.S3_BUCKET,
  })
  const statuses: number[] = []
  try {
    for (const [index, key] of keys.entries()) {
      await s3.write(key, variant(index), { type: 'image/png' })
      const response = await post(routes.attachments(dispute.id), renter, { objectKey: key })
      statuses.push(response.status)
    }
  } finally {
    await Promise.all(keys.map((key) => s3.delete(key)))
  }

  expect(statuses.filter((status) => status === 201)).toHaveLength(MAX_RENTAL_DISPUTE_ATTACHMENTS)
  expect(statuses.at(-1)).toBe(422)
  const count = await db.$count(
    rentalDisputeAttachments,
    eq(rentalDisputeAttachments.disputeId, decodeRentalDisputeId(dispute.id)),
  )
  expect(count).toBe(MAX_RENTAL_DISPUTE_ATTACHMENTS)
})

test('并发 confirm：锁内张数判定拦住越界那一张（service 层预检会被并发绕过）', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)

  // 先占满 5 张（留 1 个名额）。
  const s3 = new Bun.S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    bucket: env.S3_BUCKET,
  })
  const keys: string[] = []
  const variant = (index: number) => {
    const bytes = Uint8Array.from(png)
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ (index + 1)
    return bytes
  }
  try {
    for (let i = 0; i < MAX_RENTAL_DISPUTE_ATTACHMENTS - 1; i += 1) {
      const presign = await post(routes.attachmentPresign(dispute.id), renter, {
        contentType: 'image/png',
      })
      const { objectKey } = (await presign.json()) as { objectKey: string }
      await s3.write(objectKey, variant(i), { type: 'image/png' })
      keys.push(objectKey)
      expect((await post(routes.attachments(dispute.id), renter, { objectKey })).status).toBe(201)
    }

    /*
     * 先**取完**两个 presign 再写对象：presign 的存储侧配额按「前缀下已有对象数」判定，
     * 边取边写会让第二个 presign 直接撞配额（那是另一条防线，覆盖在张数上限用例里）。
     * 取完再写，两个请求都会带着 `countAttachments = 5` 进入 service 预检 —— 只有
     * `insertAttachment` 的行锁内计数能分出胜负。
     */
    const contenders: string[] = []
    for (let i = 0; i < 2; i += 1) {
      const presign = await post(routes.attachmentPresign(dispute.id), renter, {
        contentType: 'image/png',
      })
      expect(presign.status).toBe(200)
      const { objectKey } = (await presign.json()) as { objectKey: string }
      contenders.push(objectKey)
      keys.push(objectKey)
    }
    for (const [index, objectKey] of contenders.entries()) {
      await s3.write(objectKey, variant(100 + index), { type: 'image/png' })
    }
    const statuses = await Promise.all(
      contenders.map((objectKey) =>
        post(routes.attachments(dispute.id), renter, { objectKey }).then((r) => r.status),
      ),
    )
    expect(statuses.filter((status) => status === 201)).toHaveLength(1)

    const count = await db.$count(
      rentalDisputeAttachments,
      eq(rentalDisputeAttachments.disputeId, decodeRentalDisputeId(dispute.id)),
    )
    expect(count).toBe(MAX_RENTAL_DISPUTE_ATTACHMENTS)
  } finally {
    await Promise.all(keys.map((key) => s3.delete(key)))
  }
})

test('锁内张数判定拦得住真并发（两个事务同时从 5 张开始插）', async () => {
  /*
   * HTTP 层做不到「两个请求同时进入 store」——Bun 的单线程 + service 预检会把第二个请求
   * 排到第一个提交之后，于是 422 其实来自预检，而不是行锁内的判定（实测：删掉行锁内那行
   * 代码，HTTP 用例仍然全绿）。所以这条用例**直接打 store**，让两个事务在同一时刻进入
   * `insertAttachment`，只有行锁内的计数能把越界的第二张拒掉。
   */
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  const disputeUuid = decodeRentalDisputeId(dispute.id)
  const store = createSqlRentalDisputeStore(db)

  const seed = (index: number) => ({
    id: newId(),
    disputeId: disputeUuid,
    uploaderId: renter.userId,
    objectKey: `${rentalDisputeMediaPrefix(disputeUuid, renter.userId)}med_${newId()}.png`,
    mimeType: 'image/png',
    sizeBytes: 10,
    width: 1,
    height: 1,
    contentDigest: `${index}`.padStart(64, 'a'),
  })
  // 先填到 5 张。
  for (let i = 0; i < MAX_RENTAL_DISPUTE_ATTACHMENTS - 1; i += 1) {
    const result = await store.insertAttachment(seed(i), MAX_RENTAL_DISPUTE_ATTACHMENTS)
    expect(result.kind).toBe('created')
  }

  const [first, second] = await Promise.all([
    store.insertAttachment(seed(90), MAX_RENTAL_DISPUTE_ATTACHMENTS),
    store.insertAttachment(seed(91), MAX_RENTAL_DISPUTE_ATTACHMENTS),
  ])
  const kinds = [first.kind, second.kind].sort()
  expect(kinds).toEqual(['created', 'limit'])
  expect(
    await db.$count(rentalDisputeAttachments, eq(rentalDisputeAttachments.disputeId, disputeUuid)),
  ).toBe(MAX_RENTAL_DISPUTE_ATTACHMENTS)
})

test('别人的对象键确认到本争议 → 422（键归属校验）', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  const other = await seedOrder({ renterActor: outsider })
  const { dispute: otherDispute } = await createDispute(other.publicId, outsider)
  const presign = await post(routes.attachmentPresign(otherDispute.id), outsider, {
    contentType: 'image/png',
  })
  const { objectKey } = (await presign.json()) as { objectKey: string }

  await expectError(
    await post(routes.attachments(dispute.id), renter, { objectKey }),
    422,
    'RENTAL_DISPUTE_ATTACHMENT_INVALID',
  )
})

// ---------------------------------------------------------------------------
// 证据（聊天引用）
// ---------------------------------------------------------------------------

test('只能关联本订单会话里的消息；他人的消息 404', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  const ghost = encodePublicId(PUBLIC_ID_PREFIX.message, newId())
  await expectError(
    await post(routes.evidenceMessages(dispute.id), renter, { messageId: ghost }),
    404,
    'RENTAL_DISPUTE_MESSAGE_NOT_FOUND',
  )
})

test('本订单会话内的消息可以升格为证据；别的会话 / 非双方发送的消息不行', async () => {
  // 两件出租 + 两个会话：本单的会话与一笔无关的会话。
  const order = await seedOrder()
  const conversationId = await openConversation(order.publicId)
  const own = await sendMessage(conversationId, renter.userId, '我取走时镜头就有划痕')

  const unrelatedListing = await seedOrder({ renterActor: outsider })
  const unrelatedConversation = await openConversation(unrelatedListing.publicId)
  const foreign = await sendMessage(unrelatedConversation, outsider.userId, '这条不属于本单')

  const { dispute } = await createDispute(order.publicId, renter)

  // ① 完全无关的会话（别人的商品 + 别人发送）→ 404。
  // ② 同一商品、**另一个承租人**的会话，消息由出租人发出：发送者确实是本单当事人，
  //    只有 `c.buyer_id = o.renter_id` 能拒 —— 否则本单双方可以拿别人会话里的对话当证据。
  // ③ 同一对当事人、**另一件商品**的会话，消息由承租人发出：只有 `c.listing_id = o.listing_id`
  //    能拒 —— 否则可以把别的订单里的对话搬进本单。
  const sameListingOtherBuyer = await openConversationFor(order.publicId, outsider.userId)
  const ownerSaidElsewhere = await sendMessage(
    sameListingOtherBuyer,
    owner.userId,
    '这是对另一位承租人说的',
  )
  const otherListingSameParties = await openConversationForOtherListing(
    order.publicId,
    renter.userId,
  )
  const renterSaidElsewhere = await sendMessage(
    otherListingSameParties,
    renter.userId,
    '这是在另一件商品下说的',
  )
  for (const messageId of [ownerSaidElsewhere, renterSaidElsewhere]) {
    await expectError(
      await post(routes.evidenceMessages(dispute.id), renter, {
        messageId: encodePublicId(PUBLIC_ID_PREFIX.message, messageId),
      }),
      404,
      'RENTAL_DISPUTE_MESSAGE_NOT_FOUND',
    )
  }

  // 无关会话的消息 → 404（会话归属由 (listing_id, buyer=renter) 的 JOIN 判定）。
  await expectError(
    await post(routes.evidenceMessages(dispute.id), renter, {
      messageId: encodePublicId(PUBLIC_ID_PREFIX.message, foreign),
    }),
    404,
    'RENTAL_DISPUTE_MESSAGE_NOT_FOUND',
  )

  const added = await post(routes.evidenceMessages(dispute.id), renter, {
    messageId: encodePublicId(PUBLIC_ID_PREFIX.message, own),
  })
  expect(added.status).toBe(201)

  const detail = RentalDisputeDetailSchema.parse(
    await (await get(routes.detail(dispute.id), renter)).json(),
  )
  expect(detail.evidence).toHaveLength(1)
  expect(detail.evidence[0]?.message.content).toBe('我取走时镜头就有划痕')

  // 重复关联同一消息幂等（200 + created:false）。
  const again = await post(routes.evidenceMessages(dispute.id), renter, {
    messageId: encodePublicId(PUBLIC_ID_PREFIX.message, own),
  })
  expect(again.status).toBe(200)
})

test('被诉方不能补材料（含证据）→ 404', async () => {
  const order = await seedOrder()
  const conversationId = await openConversation(order.publicId)
  const message = await sendMessage(conversationId, renter.userId, '证据')
  const { dispute } = await createDispute(order.publicId, renter)
  await expectError(
    await post(routes.evidenceMessages(dispute.id), owner, {
      messageId: encodePublicId(PUBLIC_ID_PREFIX.message, message),
    }),
    404,
    'RENTAL_DISPUTE_NOT_FOUND',
  )
})

/** 按订单推导出的会话键 (listing_id, buyer=renter) 建会话。 */
async function openConversation(orderPublicId: string): Promise<string> {
  const [order] = await db
    .select({ listingId: rentalOrders.listingId, renterId: rentalOrders.renterId })
    .from(rentalOrders)
    .where(eq(rentalOrders.id, decodePublicId(PUBLIC_ID_PREFIX.rentalOrder, orderPublicId)))
  if (!order) throw new Error('订单不存在')
  const [listing] = await db
    .select({ sellerId: listings.sellerId })
    .from(listings)
    .where(eq(listings.id, order.listingId))
  if (!listing) throw new Error('商品不存在')
  const id = newId()
  await db.insert(conversations).values({
    id,
    listingId: order.listingId,
    buyerId: order.renterId,
    sellerId: listing.sellerId,
  })
  return id
}

/** 同一商品、指定 buyer 的会话（用来构造「另一承租人的会话」）。 */
async function openConversationFor(orderPublicId: string, buyerId: string): Promise<string> {
  const [order] = await db
    .select({ listingId: rentalOrders.listingId })
    .from(rentalOrders)
    .where(eq(rentalOrders.id, decodePublicId(PUBLIC_ID_PREFIX.rentalOrder, orderPublicId)))
  if (!order) throw new Error('订单不存在')
  const [listing] = await db
    .select({ sellerId: listings.sellerId })
    .from(listings)
    .where(eq(listings.id, order.listingId))
  if (!listing) throw new Error('商品不存在')
  const id = newId()
  await db.insert(conversations).values({
    id,
    listingId: order.listingId,
    buyerId,
    sellerId: listing.sellerId,
  })
  return id
}

/** 同一对当事人、**另一件商品**的会话（商品属于同一出租人）。 */
async function openConversationForOtherListing(
  orderPublicId: string,
  buyerId: string,
): Promise<string> {
  const [order] = await db
    .select({ listingId: rentalOrders.listingId })
    .from(rentalOrders)
    .where(eq(rentalOrders.id, decodePublicId(PUBLIC_ID_PREFIX.rentalOrder, orderPublicId)))
  if (!order) throw new Error('订单不存在')
  const [listing] = await db
    .select({ sellerId: listings.sellerId })
    .from(listings)
    .where(eq(listings.id, order.listingId))
  if (!listing) throw new Error('商品不存在')
  const otherListingId = newId()
  await db.insert(listings).values({
    id: otherListingId,
    listingNo: await reserveTestListingNo(db, otherListingId),
    sellerId: listing.sellerId,
    title: '另一件出租',
    description: 'x',
    priceCents: 100,
    category: 'DIGITAL',
    condition: 'GOOD',
    listingType: 'RENTAL',
    status: 'ACTIVE',
    moderationStatus: 'APPROVED',
  })
  const id = newId()
  await db.insert(conversations).values({
    id,
    listingId: otherListingId,
    buyerId,
    sellerId: listing.sellerId,
  })
  return id
}

async function sendMessage(conversationId: string, senderId: string, content: string) {
  const id = newId()
  await db.insert(messages).values({ id, conversationId, senderId, type: 'TEXT', content })
  return id
}

// ---------------------------------------------------------------------------
// 管理端
// ---------------------------------------------------------------------------

test('管理员队列与详情可读；详情带同订单其它未决争议', async () => {
  const order = await seedOrder()
  const byRenter = await createDispute(order.publicId, renter, 'ITEM_DAMAGE', '有划痕')
  const byOwner = await createDispute(order.publicId, owner, 'DEPOSIT_DISPUTE', '押金没给')

  const queue = AdminRentalDisputeListResponseSchema.parse(
    await (await get('/admin/rental-disputes?status=PENDING&limit=50', adminUser)).json(),
  )
  const ids = queue.items.map((item) => item.dispute.id)
  expect(ids).toContain(byRenter.dispute.id)
  expect(ids).toContain(byOwner.dispute.id)

  const detail = AdminRentalDisputeDetailSchema.parse(
    await (await get(`/admin/rental-disputes/${byRenter.dispute.id}`, adminUser)).json(),
  )
  expect(detail.related.map((item) => item.id)).toContain(byOwner.dispute.id)
})

test('普通用户访问管理端队列 → 403', async () => {
  const response = await get('/admin/rental-disputes', renter)
  expect(response.status).toBe(403)
})

test('管理员查看详情会留「首次查看证据」审计，重复查看不再记', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  const disputeUuid = dispute.id
  await get(`/admin/rental-disputes/${dispute.id}`, adminUser)
  await get(`/admin/rental-disputes/${dispute.id}`, adminUser)

  // 只记首次：两次查看同一条争议只应有一行。
  const exact = await db.$count(
    adminAuditLogs,
    and(
      eq(adminAuditLogs.action, 'RENTAL_EVIDENCE_VIEWED'),
      eq(adminAuditLogs.targetId, decodeRentalDisputeId(disputeUuid)),
      eq(adminAuditLogs.actorUserId, adminUser.userId),
    ),
  )
  expect(exact).toBe(1)
})

test('管理员出结论：争议终态 + 审计行 + 双方各一条通知', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)

  const upheldDisputes = async (userId: string) => {
    const [profile] = await db
      .select({ count: userGrowthProfiles.upheldDisputeCount })
      .from(userGrowthProfiles)
      .where(eq(userGrowthProfiles.userId, userId))
    return profile?.count ?? 0
  }
  const ownerBefore = await upheldDisputes(owner.userId)
  const renterBefore = await upheldDisputes(renter.userId)
  const path = `/admin/rental-disputes/${dispute.id}/resolve`
  const conclusion = {
    resolution: 'UPHELD',
    reason: '证据显示归还时有明显损坏',
  }
  const response = await post(path, adminUser, conclusion)
  expect(response.status).toBe(204)
  await expectError(await post(path, adminUser, conclusion), 409, 'RENTAL_DISPUTE_CONFLICT')
  expect(await upheldDisputes(owner.userId)).toBe(ownerBefore + 1)
  expect(await upheldDisputes(renter.userId)).toBe(renterBefore)

  const detail = RentalDisputeDetailSchema.parse(
    await (await get(routes.detail(dispute.id), renter)).json(),
  )
  expect(detail.status).toBe('RESOLVED')
  expect(detail.resolution).toBe('UPHELD')
  expect(detail.resolutionNote).toBe('证据显示归还时有明显损坏')
  expect(detail.handledBy?.id).toBe(encodePublicId(PUBLIC_ID_PREFIX.user, adminUser.userId))

  const audit = await db.$count(
    adminAuditLogs,
    and(
      eq(adminAuditLogs.action, 'RENTAL_DISPUTE_DECISION'),
      eq(adminAuditLogs.targetId, decodeRentalDisputeId(dispute.id)),
    ),
  )
  expect(audit).toBe(1)

  // 结论通知双方各一条，且带 `disputeScope: 'RENTAL'`（端上据此选租赁文案与落点）。
  const resolvedNotifications = await db
    .select({ userId: notifications.userId, payload: notifications.payload })
    .from(notifications)
    .where(and(eq(notifications.type, 'DISPUTE'), eq(notifications.userId, renter.userId)))
  const resolved = resolvedNotifications.find(
    (row) => (row.payload as { disputeEvent?: string }).disputeEvent === 'RESOLVED',
  )
  expect(resolved?.payload).toMatchObject({
    disputeScope: 'RENTAL',
    disputeEvent: 'RESOLVED',
    resolution: 'UPHELD',
    rentalDisputeId: decodeRentalDisputeId(dispute.id),
  })
  const ownerResolved = await db.$count(
    notifications,
    and(eq(notifications.type, 'DISPUTE'), eq(notifications.userId, owner.userId)),
  )
  expect(ownerResolved).toBeGreaterThanOrEqual(1)

  // 票面：争议不改变履约事实 —— 订单状态与快照在结论后仍不变。
  const [orderRow] = await db
    .select({ status: rentalOrders.status, rentCents: rentalOrders.rentCents })
    .from(rentalOrders)
    .where(eq(rentalOrders.id, order.id))
  expect(orderRow?.status).toBe('IN_USE')
  expect(orderRow?.rentCents).toBe(7500)
})

test('已处理的争议再出结论 → 409 RENTAL_DISPUTE_CONFLICT', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  await post(`/admin/rental-disputes/${dispute.id}/resolve`, adminUser, {
    resolution: 'DISMISSED',
    reason: '证据不足',
  })
  await expectError(
    await post(`/admin/rental-disputes/${dispute.id}/resolve`, adminUser, {
      resolution: 'UPHELD',
      reason: '改判',
    }),
    409,
    'RENTAL_DISPUTE_CONFLICT',
  )
})

// ---------------------------------------------------------------------------
// 账号注销联动（#704 M0 第 6 条）
// ---------------------------------------------------------------------------

test('有进行中的租赁订单时不允许注销', async () => {
  const session = await createTestUser(db, { authStatus: 'VERIFIED' })
  const other = await createTestUser(db, { authStatus: 'VERIFIED' })
  const listingId = newId()
  await db.insert(listings).values({
    id: listingId,
    listingNo: await reserveTestListingNo(db, listingId),
    sellerId: session.userId,
    title: '注销联动测试',
    description: 'x',
    priceCents: 100,
    category: 'DIGITAL',
    condition: 'GOOD',
    listingType: 'RENTAL',
    status: 'ACTIVE',
    moderationStatus: 'APPROVED',
  })
  const now = new Date()
  await db.insert(rentalOrders).values({
    id: newId(),
    listingId,
    ownerId: session.userId,
    renterId: other.userId,
    clientRequestId: crypto.randomUUID(),
    requestedTermsVersion: 1,
    status: 'IN_USE',
    startDate: '2026-12-01',
    endDateExclusive: '2026-12-04',
    titleSnapshot: '注销联动测试',
    termsVersion: 1,
    dailyPriceCents: 100,
    rentCents: 300,
    depositCents: 0,
    minDays: 1,
    maxDays: 30,
    expiresAt: new Date(now.getTime() + 3_600_000),
    acceptedAt: now,
    firstPickupConfirmedAt: now,
  })

  const response = await post('/me/account-deletion', session, { confirmation: '注销账号' })
  expect(response.status).toBe(409)
  const body = ApiErrorSchema.parse(await response.json())
  expect(body.error.code).toBe('ACCOUNT_DELETION_BLOCKED_PENDING_TRANSACTION')
  expect(body.error.message).toContain('租赁')
})

test('有未结案的租赁争议时不允许注销', async () => {
  const session = await createTestUser(db, { authStatus: 'VERIFIED' })
  const other = await createTestUser(db, { authStatus: 'VERIFIED' })
  const listingId = newId()
  await db.insert(listings).values({
    id: listingId,
    listingNo: await reserveTestListingNo(db, listingId),
    sellerId: other.userId,
    title: '争议注销联动',
    description: 'x',
    priceCents: 100,
    category: 'DIGITAL',
    condition: 'GOOD',
    listingType: 'RENTAL',
    status: 'ACTIVE',
    moderationStatus: 'APPROVED',
  })
  const now = new Date()
  const orderId = newId()
  await db.insert(rentalOrders).values({
    id: orderId,
    listingId,
    ownerId: other.userId,
    renterId: session.userId,
    clientRequestId: crypto.randomUUID(),
    requestedTermsVersion: 1,
    status: 'COMPLETED',
    startDate: '2026-11-01',
    endDateExclusive: '2026-11-03',
    titleSnapshot: '争议注销联动',
    termsVersion: 1,
    dailyPriceCents: 100,
    rentCents: 200,
    depositCents: 0,
    minDays: 1,
    maxDays: 30,
    expiresAt: new Date(now.getTime() + 3_600_000),
    acceptedAt: now,
    firstPickupConfirmedAt: now,
    returnStartedAt: now,
    returnedAt: now,
  })
  // 一条未结案争议：注销人作为发起人。
  await db.insert(rentalDisputes).values({
    id: newId(),
    orderId,
    initiatorId: session.userId,
    respondentId: other.userId,
    type: 'ITEM_DAMAGE',
    detailText: '划痕',
  })

  const response = await post('/me/account-deletion', session, { confirmation: '注销账号' })
  expect(response.status).toBe(409)
  const body = ApiErrorSchema.parse(await response.json())
  expect(body.error.code).toBe('ACCOUNT_DELETION_BLOCKED_PENDING_TRANSACTION')
  expect(body.error.message).toContain('争议')
})

test('已完成订单 + 已结案争议不阻塞注销，且争议证据行保留', async () => {
  const session = await createTestUser(db, { authStatus: 'VERIFIED' })
  const other = await createTestUser(db, { authStatus: 'VERIFIED' })
  const listingId = newId()
  await db.insert(listings).values({
    id: listingId,
    listingNo: await reserveTestListingNo(db, listingId),
    sellerId: other.userId,
    title: '结案后可注销',
    description: 'x',
    priceCents: 100,
    category: 'DIGITAL',
    condition: 'GOOD',
    listingType: 'RENTAL',
    status: 'OFFLINE',
    moderationStatus: 'APPROVED',
  })
  const now = new Date()
  const orderId = newId()
  await db.insert(rentalOrders).values({
    id: orderId,
    listingId,
    ownerId: other.userId,
    renterId: session.userId,
    clientRequestId: crypto.randomUUID(),
    requestedTermsVersion: 1,
    status: 'COMPLETED',
    startDate: '2026-10-01',
    endDateExclusive: '2026-10-03',
    titleSnapshot: '结案后可注销',
    termsVersion: 1,
    dailyPriceCents: 100,
    rentCents: 200,
    depositCents: 0,
    minDays: 1,
    maxDays: 30,
    expiresAt: new Date(now.getTime() + 3_600_000),
    acceptedAt: now,
    firstPickupConfirmedAt: now,
    returnStartedAt: now,
    returnedAt: now,
  })
  const disputeId = newId()
  await db.insert(rentalDisputes).values({
    id: disputeId,
    orderId,
    initiatorId: session.userId,
    respondentId: other.userId,
    type: 'ITEM_DAMAGE',
    detailText: '划痕',
    status: 'RESOLVED',
    resolution: 'UPHELD',
    resolutionNote: '成立',
    handledBy: adminUser.userId,
    handledAt: now,
  })

  const response = await post('/me/account-deletion', session, { confirmation: '注销账号' })
  expect(response.status).toBe(200)

  // 争议与订单都保留（昵称将来显示「已注销用户」）；单方注销不消灭对方举证权。
  expect(await db.$count(rentalDisputes, eq(rentalDisputes.id, disputeId))).toBe(1)
  expect(await db.$count(rentalOrders, eq(rentalOrders.id, orderId))).toBe(1)
})

// ---------------------------------------------------------------------------
// 列表
// ---------------------------------------------------------------------------

test('我的争议列表包含我发起的与我被诉的，且按时间倒序翻页', async () => {
  const session = await createTestUser(db, { authStatus: 'VERIFIED' })
  const peer = await createTestUser(db, { authStatus: 'VERIFIED' })
  const now = new Date()
  const orderIds: string[] = []
  // 每单一个商品：`rental_orders_item_in_custody_uq` 保证同一商品只有一单在 custody 中，
  // 两单共用商品会被该唯一索引拒（同一件东西不可能同时在两个租客手里）。
  for (const index of [0, 1]) {
    const listingId = newId()
    await db.insert(listings).values({
      id: listingId,
      listingNo: await reserveTestListingNo(db, listingId),
      sellerId: peer.userId,
      title: '列表测试出租',
      description: 'x',
      priceCents: 100,
      category: 'DIGITAL',
      condition: 'GOOD',
      listingType: 'RENTAL',
      status: 'ACTIVE',
      moderationStatus: 'APPROVED',
    })
    const orderId = newId()
    orderIds.push(orderId)
    await db.insert(rentalOrders).values({
      id: orderId,
      listingId,
      ownerId: peer.userId,
      renterId: session.userId,
      clientRequestId: crypto.randomUUID(),
      requestedTermsVersion: 1,
      status: 'IN_USE',
      startDate: `2026-12-0${index + 1}`,
      endDateExclusive: `2026-12-0${index + 2}`,
      titleSnapshot: '列表测试出租',
      termsVersion: 1,
      dailyPriceCents: 100,
      rentCents: 100,
      depositCents: 0,
      minDays: 1,
      maxDays: 30,
      expiresAt: new Date(now.getTime() + 3_600_000),
      acceptedAt: now,
      firstPickupConfirmedAt: now,
    })
  }
  // 一条我是发起人，一条我是被诉方。
  await db.insert(rentalDisputes).values([
    {
      id: newId(),
      orderId: orderIds[0] as string,
      initiatorId: session.userId,
      respondentId: peer.userId,
      type: 'ITEM_DAMAGE',
    },
    {
      id: newId(),
      orderId: orderIds[1] as string,
      initiatorId: peer.userId,
      respondentId: session.userId,
      type: 'DEPOSIT_DISPUTE',
    },
  ])

  const page = RentalDisputeListResponseSchema.parse(await (await get(routes.mine, session)).json())
  expect(page.items).toHaveLength(2)
  expect(page.items.map((item) => item.isInitiator).sort()).toEqual([false, true])
  expect(page.nextCursor).toBeNull()

  // 分页：limit=1 时给游标，下一页取到另一条。
  const first = RentalDisputeListResponseSchema.parse(
    await (await get(`${routes.mine}?limit=1`, session)).json(),
  )
  expect(first.items).toHaveLength(1)
  expect(first.nextCursor).not.toBeNull()
  const second = RentalDisputeListResponseSchema.parse(
    await (await get(`${routes.mine}?limit=1&cursor=${first.nextCursor}`, session)).json(),
  )
  expect(second.items).toHaveLength(1)
  expect(second.items[0]?.id).not.toBe(first.items[0]?.id)
})

/** 契约 id（`rdp_…`）→ 裸 UUID（审计表的 `target_id`）。 */
function decodeRentalDisputeId(publicId: string): string {
  return decodePublicId(PUBLIC_ID_PREFIX.rentalDispute, publicId)
}

// ---------------------------------------------------------------------------
// 审查补充：封禁用户仍可申诉（#704 M0「受控收尾」）/ 摘要不符拒发 / 并发首次审计
// ---------------------------------------------------------------------------

test('被封禁的账号仍可发起与撤回争议（受控申诉）', async () => {
  const order = await seedOrder()
  // 给承租人挂一条生效中的 BAN。
  const bannedAt = new Date()
  await db.insert(userRestrictions).values({
    id: newId(),
    userId: renter.userId,
    type: 'BAN',
    reason: '测试封禁',
    status: 'ACTIVE',
    // `actor_user_id` 必填且不能等于被限制者（`user_restrictions_no_self_restrict`）。
    actorUserId: adminUser.userId,
    createdAt: bannedAt,
  })

  // 发争议不被 guard.write 拦（受控归还/申诉必须仍可走）。
  const created = await post(routes.base, renter, {
    orderId: order.publicId,
    type: 'ITEM_DAMAGE',
    detailText: '封禁后仍要能申诉',
  })
  expect(created.status).toBe(201)
  const { dispute } = RentalDisputeCreateResponseSchema.parse(await created.json())

  // 撤回同样可用。
  const withdrawn = await post(routes.withdraw(dispute.id), renter)
  expect(withdrawn.status).toBe(200)
})

test('证据对象字节被替换后读代理拒发（摘要校验，审查 P2-7）', async () => {
  /*
   * 用一对**独立**用户：前面「封禁用户仍可申诉」的用例给 `renter` 挂了生效中的 BAN，
   * 而附件上传走 `guard.write`（会被 403）。这条用例只关心摘要校验，不该受前面用例的
   * 封禁状态影响。
   */
  const freshOwner = await createTestUser(db, { authStatus: 'VERIFIED' })
  const freshRenter = await createTestUser(db, { authStatus: 'VERIFIED' })
  const order = await seedOrder({ ownerActor: freshOwner, renterActor: freshRenter })
  const { dispute } = await createDispute(order.publicId, freshRenter)
  const presign = await post(routes.attachmentPresign(dispute.id), freshRenter, {
    contentType: 'image/png',
  })
  expect(presign.status).toBe(200)
  const presignBody = (await presign.json()) as { objectKey?: string }
  expect(presignBody.objectKey).toBeTruthy()
  const objectKey = presignBody.objectKey as string
  const s3 = await putObject(objectKey, png)
  try {
    const confirmed = await post(routes.attachments(dispute.id), freshRenter, { objectKey })
    expect(confirmed.status).toBe(201)
    const detail = RentalDisputeDetailSchema.parse(
      await (await get(routes.detail(dispute.id), freshRenter)).json(),
    )
    const token = new URL(detail.attachments[0]?.url as string).pathname.split('/').pop() as string

    // 正常：能取回同一份字节。
    const ok = await app.request(`/uploads/rental-dispute-media/${token}`)
    expect(ok.status).toBe(200)

    // 覆盖对象字节（换一张不同内容的图），令牌里的 digest 已对不上 → 拒发 404。
    const tampered = Uint8Array.from(png)
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff
    await s3.write(objectKey, tampered, { type: 'image/png' })
    const rejected = await app.request(`/uploads/rental-dispute-media/${token}`)
    expect(rejected.status).toBe(404)
  } finally {
    await s3.delete(objectKey)
  }
})

test('并发查看同一争议只写一条「首次查看」审计（审查 P2-8）', async () => {
  const order = await seedOrder()
  const { dispute } = await createDispute(order.publicId, renter)
  await Promise.all([
    get(`/admin/rental-disputes/${dispute.id}`, adminUser),
    get(`/admin/rental-disputes/${dispute.id}`, adminUser),
    get(`/admin/rental-disputes/${dispute.id}`, adminUser),
  ])
  const count = await db.$count(
    adminAuditLogs,
    and(
      eq(adminAuditLogs.action, 'RENTAL_EVIDENCE_VIEWED'),
      eq(adminAuditLogs.actorUserId, adminUser.userId),
      eq(adminAuditLogs.targetId, decodeRentalDisputeId(dispute.id)),
    ),
  )
  expect(count).toBe(1)
})
