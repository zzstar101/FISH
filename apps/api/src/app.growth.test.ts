import { afterAll, beforeAll, expect, test } from 'bun:test'
import { ACCOUNT_DELETION_CONFIRMATION_PHRASE } from '@fish/contracts/account-deletion/schema'
import { GROWTH_ROUTES } from '@fish/contracts/growth/routes'
import {
  GrowthCheckinResponseSchema,
  GrowthLedgerResponseSchema,
  GrowthOverviewSchema,
} from '@fish/contracts/growth/schema'
import { GROWTH_NOTIFICATION_HEADER } from '@fish/contracts/notifications/routes'
import { profileResponseSchema } from '@fish/contracts/profile/schema'
import { backfillGrowth } from '@fish/db/backfill-growth'
import { createDb } from '@fish/db/client'
import { tradeAward } from '@fish/db/growth/awards'
import {
  applyExp,
  lockGrowthProfile,
  readGrowthClock,
  recomputeGrowthProfile,
} from '@fish/db/growth/store'
import { newId } from '@fish/db/ids'
import {
  finalizeLegacyMediaAudit,
  findLegacyMediaAuditItem,
  syncLegacyMediaInventory,
} from '@fish/db/legacy-media-audit'
import { conversations } from '@fish/db/schema/conversations'
import { userExpLedger, userGrowthProfiles } from '@fish/db/schema/growth'
import { listings } from '@fish/db/schema/listings'
import { notifications } from '@fish/db/schema/notifications'
import { transactions } from '@fish/db/schema/transactions'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { loadServerEnv } from '@fish/shared/env'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, eq, type SQL, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import { createApp } from './app'
import { createTestUser, type TestUserSession } from './modules/auth/testing'
import { createVerificationStore } from './modules/auth/verification-store'
import { createGovernanceService } from './modules/governance/service'
import { createSqlGovernanceStore } from './modules/governance/store'
import { createGrowthService } from './modules/growth/service'
import { createSqlLegacyMediaAuditStore } from './modules/legacy-media/moderation-store'
import { createSqlTransactionReviewStore } from './modules/transaction-reviews/store'
import { createSqlTransactionStore } from './modules/transactions/store'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('成长积分集成测试需要 DATABASE_URL')
const name = `fish_growth_app_test_${process.pid}`
const scratchUrl = new URL(databaseUrl)
scratchUrl.pathname = `/${name}`
const admin = createDb(databaseUrl)
const db = createDb(scratchUrl.toString())
const migrationsFolder = Bun.fileURLToPath(
  new URL('../../../packages/db/src/migrations', import.meta.url),
)
const growth = createGrowthService(db)
const trade = createSqlTransactionStore(db)
const reviews = createSqlTransactionReviewStore(db)
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  await admin.$client.unsafe(`create database "${name}"`)
  await migrate(db, { migrationsFolder })
  app = createApp({ ...loadServerEnv(), DATABASE_URL: scratchUrl.toString() })
})

afterAll(async () => {
  await db.$client.close()
  await admin.$client.unsafe(`drop database if exists "${name}" with (force)`)
  await admin.$client.close()
})

function request(path: string, actor?: TestUserSession, body?: unknown) {
  return app.request(path, {
    headers: actor ? { cookie: actor.cookie, 'content-type': 'application/json' } : {},
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  })
}

async function profile(userId: string) {
  const [row] = await db
    .select()
    .from(userGrowthProfiles)
    .where(eq(userGrowthProfiles.userId, userId))
  if (!row) throw new Error('missing growth profile')
  return row
}

async function addSale(buyerId: string, sellerId: string, completedAt?: Date | SQL) {
  const listingId = newId()
  await db.insert(listings).values({
    id: listingId,
    listingNo: await reserveTestListingNo(db, listingId),
    sellerId,
    title: '成长测试商品',
    description: '面交测试',
    priceCents: 20,
    category: 'DIGITAL',
    condition: 'GOOD',
    status: completedAt ? 'SOLD' : 'RESERVED',
  })
  await db.insert(conversations).values({ listingId, buyerId, sellerId })
  const [row] = await db
    .insert(transactions)
    .values({
      listingId,
      buyerId,
      sellerId,
      amountCents: 20,
      completedAt,
      status: completedAt ? 'COMPLETED' : 'PENDING_MEETUP',
    })
    .returning({ id: transactions.id })
  if (!row) throw new Error('missing sale')
  return row.id
}

async function complete(id: string, buyerId: string, sellerId: string) {
  const first = await trade.confirm(id, buyerId, 'buyer')
  expect(first.kind).toBe('ok')
  const final = await trade.confirm(id, sellerId, 'seller')
  expect(final.kind === 'ok' && final.row.status).toBe('COMPLETED')
}

test('本人接口、并发签到和第 7 天奖励；账本按用户隔离并稳定翻页', async () => {
  expect((await request(GROWTH_ROUTES.overview)).status).toBe(401)
  expect((await request(GROWTH_ROUTES.ledger)).status).toBe(401)
  const user = await createTestUser(db, { authStatus: 'VERIFIED' })
  const other = await createTestUser(db, { authStatus: 'VERIFIED' })
  expect((await request(GROWTH_ROUTES.checkin, user, { userId: other.userId })).status).toBe(422)
  expect((await request(`${GROWTH_ROUTES.ledger}?cursor=invalid`, user)).status).toBe(422)
  expect(await growth.overview(other.userId)).toMatchObject({ tier: 2, totalExp: 0 })

  // Service calls bypass the HTTP advisory lock so both transactions contend for the growth row.
  const results = await Promise.all([growth.checkin(user.userId), growth.checkin(user.userId)])
  expect(results.map((r) => r.awardedExp).sort()).toEqual([0, 5])
  expect(results.map((r) => r.totalExp)).toEqual([5, 5])

  // Move the fixture's streak back one Shanghai day to exercise the 7-day boundary.
  await db
    .update(userGrowthProfiles)
    .set({
      lastCheckinDate: sql`(statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date - 1`,
      checkinStreak: 6,
    })
    .where(eq(userGrowthProfiles.userId, user.userId))
  await db.delete(userExpLedger).where(eq(userExpLedger.userId, user.userId))
  await recomputeGrowthProfile(db, user.userId)

  const checkedIn = await request(GROWTH_ROUTES.checkin, user, {})
  expect(checkedIn.status).toBe(200)
  expect(GrowthCheckinResponseSchema.parse(await checkedIn.json())).toMatchObject({
    awardedExp: 5,
    streakBonusExp: 15,
    totalExp: 20,
    streakDays: 7,
    tier: 2,
  })
  const overview = GrowthOverviewSchema.parse(
    await (await request(GROWTH_ROUTES.overview, user)).json(),
  )
  expect(overview.checkin).toEqual({ checkedInToday: true, streakDays: 7, todayRewardExp: 20 })
  expect(overview.lockedByVerification).toBe(false)
  expect(overview.credit.fulfillmentRate).toBeNull()
  const profileDto = profileResponseSchema.parse(await (await request('/profile', user)).json())
  expect(profileDto.growth).toEqual(overview)
  expect(profileResponseSchema.safeParse({ ...profileDto, growth: undefined }).success).toBe(true)

  const first = GrowthLedgerResponseSchema.parse(
    await (await request(`${GROWTH_ROUTES.ledger}?limit=1`, user)).json(),
  )
  expect(first.items[0]?.balanceAfter).toBe(20)
  const invalidYear = Buffer.from(
    JSON.stringify({
      id: first.items[0]?.id,
      createdAt: '0000-01-01T00:00:00.000000Z',
    }),
  ).toString('base64url')
  expect((await request(`${GROWTH_ROUTES.ledger}?cursor=${invalidYear}`, user)).status).toBe(422)
  const second = GrowthLedgerResponseSchema.parse(
    await (
      await request(`${GROWTH_ROUTES.ledger}?limit=1&cursor=${first.nextCursor}`, user)
    ).json(),
  )
  expect(second.items[0]?.balanceAfter).toBe(5)
  expect(second.nextCursor).toBeNull()
  const isolated = GrowthLedgerResponseSchema.parse(
    await (await request(GROWTH_ROUTES.ledger, other)).json(),
  )
  expect(isolated.items).toEqual([])
})

test('认证释放认证前累计 EXP，并在同一事务写入一次升阶通知', async () => {
  const user = await createTestUser(db, { authStatus: 'UNVERIFIED' })
  await db.transaction(async (tx) => {
    await applyExp(tx, await lockGrowthProfile(tx, user.userId), {
      sourceType: 'ADMIN_ADJUST',
      deltaExp: 150,
      idempotencyKey: `test:${user.userId}`,
    })
  })
  expect(await growth.overview(user.userId)).toMatchObject({ tier: 1, totalExp: 150 })
  const verification = createVerificationStore(db)
  const email = `${newId()}@example.edu.cn`
  expect(
    await db.transaction((tx) => verification.bindEmailAndVerify(tx, user.userId, email)),
  ).toBe('BOUND')
  expect(
    await db.transaction((tx) => verification.bindEmailAndVerify(tx, user.userId, email)),
  ).toBe('ALREADY_VERIFIED')
  expect(await growth.overview(user.userId)).toMatchObject({ tier: 3, totalExp: 250 })
  const notices = await db
    .select({ payload: notifications.payload })
    .from(notifications)
    .where(and(eq(notifications.userId, user.userId), eq(notifications.type, 'GROWTH')))
  expect(notices).toEqual([{ payload: { growthEvent: 'TIER_UP', fromTier: 1, toTier: 3 } }])
  const headers = { cookie: user.cookie, [GROWTH_NOTIFICATION_HEADER]: '1' }
  const notificationResponse = await app.request('/notifications', { headers })
  expect(notificationResponse.status).toBe(200)
  expect(await notificationResponse.json()).toMatchObject({
    items: [{ type: 'GROWTH', payload: { growthEvent: 'TIER_UP', fromTier: 1, toTier: 3 } }],
  })
  const unreadResponse = await app.request('/notifications/unread-count', { headers })
  expect(unreadResponse.status).toBe(200)
  expect(await unreadResponse.json()).toMatchObject({ unreadCount: 1 })
})

test('同对手并发完成三笔只有两笔发 EXP，重复确认和取消不重复记账', async () => {
  const buyer = await createTestUser(db, { authStatus: 'VERIFIED' })
  const seller = await createTestUser(db, { authStatus: 'VERIFIED' })
  const ids = await Promise.all(
    Array.from({ length: 3 }, () => addSale(buyer.userId, seller.userId)),
  )
  await Promise.all(ids.map((id) => complete(id, buyer.userId, seller.userId)))
  await Promise.all(ids.map((id) => trade.confirm(id, seller.userId, 'seller')))

  for (const actor of [buyer, seller]) {
    expect(await profile(actor.userId)).toMatchObject({ totalExp: 80, completedTradeCount: 3 })
    expect(
      await db.$count(
        userExpLedger,
        and(eq(userExpLedger.userId, actor.userId), eq(userExpLedger.sourceType, 'TX_COMPLETED')),
      ),
    ).toBe(2)
  }
  const cancelled = await addSale(buyer.userId, seller.userId)
  const cancels = await Promise.all([
    trade.cancel(cancelled, buyer.userId),
    trade.cancel(cancelled, buyer.userId),
  ])
  expect(cancels.map((result) => result.kind)).toEqual(['ok', 'ok'])
  const [row] = await db
    .select({ by: transactions.cancelledBy })
    .from(transactions)
    .where(eq(transactions.id, cancelled))
  expect(row?.by).toBe(buyer.userId)
  expect(await profile(buyer.userId)).toMatchObject({
    totalExp: 80,
    faultCancelCount: 1,
    fulfillmentRateBp: 7500,
  })
  expect(await profile(seller.userId)).toMatchObject({
    faultCancelCount: 0,
    fulfillmentRateBp: 10000,
  })

  for (const id of ids) {
    expect(
      await reviews.insertReviewWithImages({
        transactionId: id,
        authorId: buyer.userId,
        rating: 'POSITIVE',
        body: null,
        imageKeys: [],
      }),
    ).not.toBeNull()
  }
  expect((await growth.overview(seller.userId)).credit.goodRate).toBe(100)
  const [first] = ids
  if (!first) throw new Error('missing review fixture')
  await reviews.deleteOwnReview(first, buyer.userId)
  expect((await growth.overview(seller.userId)).credit.goodRate).toBeNull()
  expect(
    await reviews.insertReviewWithImages({
      transactionId: first,
      authorId: buyer.userId,
      rating: 'NEGATIVE',
      body: null,
      imageKeys: [],
    }),
  ).not.toBeNull()
  expect((await growth.overview(seller.userId)).credit.goodRate).toBe(67)
  expect(await profile(buyer.userId)).toMatchObject({ totalExp: 125 })
})

test('月限在上海月初重置，边界两侧的发奖时间保留微秒', async () => {
  const buyer = await createTestUser(db, { authStatus: 'UNVERIFIED' })
  const seller = await createTestUser(db, { authStatus: 'UNVERIFIED' })
  await db.transaction(async (tx) => {
    const profile = await lockGrowthProfile(tx, buyer.userId)
    const before = await readGrowthClock(tx, '2026-08-31T15:59:59.999999Z')
    const after = await readGrowthClock(tx, '2026-08-31T16:00:00.000000Z')
    expect([before.today, after.today]).toEqual(['2026-08-31', '2026-09-01'])
    const award = (clock: typeof before) =>
      applyExp(tx, profile, tradeAward('TX_COMPLETED', newId(), buyer.userId, seller.userId), clock)
    expect((await award(before)).awardedExp).toBe(40)
    expect((await award(before)).awardedExp).toBe(40)
    expect((await award(before)).skippedReason).toBe('PAIR_MONTHLY_CAP')
    expect((await award(after)).awardedExp).toBe(40)
  })
})

test('封禁和解除在治理事务内刷新信用，冷静期签到被拒绝', async () => {
  const actor = await createTestUser(db, { role: 'ADMIN' })
  const user = await createTestUser(db, { authStatus: 'VERIFIED' })
  const governance = createGovernanceService({ db, store: createSqlGovernanceStore(db) })
  await governance.ban(actor.userId, user.userId, { reason: '测试封禁' })
  expect((await profile(user.userId)).creditLevel).toBe('RESTRICTED')
  expect((await request(GROWTH_ROUTES.checkin, user, {})).status).toBe(403)
  await governance.liftRestriction(actor.userId, user.userId, { reason: '测试解除' })
  expect((await profile(user.userId)).creditLevel).toBe('NEW')

  expect(
    (
      await request('/me/account-deletion', user, {
        confirmation: ACCOUNT_DELETION_CONFIRMATION_PHRASE,
      })
    ).status,
  ).toBe(200)
  expect((await request(GROWTH_ROUTES.overview, user)).status).toBe(200)
  const restricted = await request(GROWTH_ROUTES.checkin, user, {})
  expect(restricted.status).toBe(403)
  expect(await restricted.json()).toMatchObject({ error: { code: 'ACCOUNT_DELETION_PENDING' } })
})

test('历史回填保住一期等级，跳过上线后的成交，重跑与单用户校准保持一致', async () => {
  const buyer = await createTestUser(db, { authStatus: 'VERIFIED' })
  const seller = await createTestUser(db, { authStatus: 'VERIFIED' })
  const historical = new Date('2025-01-01T00:00:00Z')
  const cutover = '2025-02-01T00:00:00.123900Z'
  for (let i = 0; i < 2; i++) await addSale(buyer.userId, seller.userId, historical)
  // Opposite sides of the cutover, within the same JavaScript millisecond.
  await addSale(buyer.userId, seller.userId, sql`'2025-02-01T00:00:00.123100Z'::timestamptz`)
  await addSale(buyer.userId, seller.userId, sql`'2025-02-01T00:00:00.123950Z'::timestamptz`)
  await backfillGrowth(db, cutover)

  const snapshot = await profile(buyer.userId)
  const ledger = await db
    .select()
    .from(userExpLedger)
    .where(eq(userExpLedger.userId, buyer.userId))
    .orderBy(userExpLedger.id)
  expect(ledger).toHaveLength(5) // +100, 3 × +40, +30 to preserve LV.3.
  expect(snapshot).toMatchObject({ tier: 3, totalExp: 250, completedTradeCount: 4 })
  expect(ledger.reduce((sum, award) => sum + award.deltaExp, 0)).toBe(snapshot.totalExp)
  await backfillGrowth(db, cutover)
  expect(await profile(buyer.userId)).toEqual(snapshot)
  expect(
    await db
      .select()
      .from(userExpLedger)
      .where(eq(userExpLedger.userId, buyer.userId))
      .orderBy(userExpLedger.id),
  ).toEqual(ledger)

  await db
    .update(userGrowthProfiles)
    .set({ totalExp: 0, tier: 2, completedTradeCount: 0 })
    .where(eq(userGrowthProfiles.userId, buyer.userId))
  expect(await recomputeGrowthProfile(db, buyer.userId)).toMatchObject({
    tier: 3,
    totalExp: 250,
    completedTradeCount: 4,
  })

  const displayCutover = '2025-03-01T00:00:00.123900Z'
  for (let i = 0; i < 5; i++)
    await addSale(buyer.userId, seller.userId, new Date('2025-02-03T00:00:00Z'))
  await addSale(buyer.userId, seller.userId, sql`'2025-03-01T00:00:00.123100Z'::timestamptz`)
  await backfillGrowth(db, cutover, displayCutover)
  expect(await profile(buyer.userId)).toMatchObject({
    tier: 4,
    totalExp: 600,
    completedTradeCount: 10,
  })
  expect(await db.$count(userExpLedger, eq(userExpLedger.userId, buyer.userId))).toBe(6)
})

test('旧评价图片的盘点、补审放行和人工屏蔽同步刷新好评样本', async () => {
  const buyer = await createTestUser(db, { authStatus: 'UNVERIFIED' })
  const seller = await createTestUser(db, { authStatus: 'UNVERIFIED' })
  const moderator = await createTestUser(db, { role: 'ADMIN' })
  const objectKey = `reviews/${encodePublicId(PUBLIC_ID_PREFIX.user, buyer.userId)}/${encodePublicId(PUBLIC_ID_PREFIX.media, newId())}.png`
  for (const [rating, imageKeys] of [
    ['POSITIVE', []],
    ['NEGATIVE', []],
    ['POSITIVE', [objectKey]],
  ] as const) {
    const transactionId = await addSale(buyer.userId, seller.userId, new Date())
    await reviews.insertReviewWithImages({
      transactionId,
      authorId: buyer.userId,
      rating,
      body: null,
      imageKeys: [...imageKeys],
    })
  }
  expect((await growth.overview(seller.userId)).credit.goodRate).toBe(67)
  await syncLegacyMediaInventory(db)
  expect((await growth.overview(seller.userId)).credit.goodRate).toBeNull()

  await finalizeLegacyMediaAudit(db, {
    objectKey,
    sourceKind: 'REVIEW',
    decision: 'ALLOW',
    provider: 'LOCAL',
    providerRequestId: null,
    policyVersion: null,
    suggestion: 'Pass',
    label: null,
    subLabel: null,
    score: null,
    contentDigest: 'a'.repeat(64),
    sizeBytes: 64,
    mimeType: 'image/png',
  })
  expect((await growth.overview(seller.userId)).credit.goodRate).toBe(67)

  const item = await findLegacyMediaAuditItem(db, objectKey)
  if (!item) throw new Error('missing legacy review fixture')
  const audit = createSqlLegacyMediaAuditStore(db)
  expect(
    await audit.decide({
      itemId: item.id,
      actorUserId: moderator.userId,
      decision: 'BLOCK',
      reason: '测试屏蔽补审图',
      version: item.version,
    }),
  ).toMatchObject({ outcome: 'applied' })
  expect((await growth.overview(seller.userId)).credit.goodRate).toBeNull()
})
