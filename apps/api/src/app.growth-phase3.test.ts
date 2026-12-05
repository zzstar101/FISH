import { afterAll, beforeAll, expect, test } from 'bun:test'
import { CAMPUS_COMMEMORATIVE } from '@fish/contracts/growth/cosmetics'
import { GROWTH_ROUTES } from '@fish/contracts/growth/routes'
import {
  CompactPassSummarySchema,
  GrowthAppearanceSchema,
  GrowthCheckinResponseSchema,
  GrowthCosmeticsSchema,
} from '@fish/contracts/growth/schema'
import { ListingFeedResponseSchema } from '@fish/contracts/listings/schema'
import { TRANSACTION_REVIEW_ROUTES } from '@fish/contracts/transaction-reviews/routes'
import {
  TransactionReviewResponseSchema,
  TransactionReviewsResponseSchema,
} from '@fish/contracts/transaction-reviews/schema'
import { PublicUserProfileSchema } from '@fish/contracts/users/schema'
import { createDb } from '@fish/db/client'
import { applyExp, lockGrowthProfile } from '@fish/db/growth/store'
import { newId } from '@fish/db/ids'
import { userCosmeticUnlocks, userGrowthProfiles } from '@fish/db/schema/growth'
import { listings } from '@fish/db/schema/listings'
import { transactions } from '@fish/db/schema/transactions'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { loadServerEnv } from '@fish/shared/env'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import { createApp } from './app'
import { createTestUser, type TestUserSession } from './modules/auth/testing'
import { createGovernanceService } from './modules/governance/service'
import { createSqlGovernanceStore } from './modules/governance/store'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('校园通行证三期测试需要 DATABASE_URL')
const dbName = `fish_pass_projection_test_${process.pid}`
const url = new URL(databaseUrl)
url.pathname = `/${dbName}`
const admin = createDb(databaseUrl)
const db = createDb(url.toString())
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  await admin.$client.unsafe(`create database "${dbName}"`)
  await migrate(db, {
    migrationsFolder: Bun.fileURLToPath(
      new URL('../../../packages/db/src/migrations', import.meta.url),
    ),
  })
  app = createApp({ ...loadServerEnv(), DATABASE_URL: url.toString() })
})
afterAll(async () => {
  await db.$client.close()
  await admin.$client.unsafe(`drop database if exists "${dbName}" with (force)`)
  await admin.$client.close()
})

function request(path: string, actor?: TestUserSession, method = 'GET', body?: unknown) {
  return app.request(path, {
    method,
    headers: { ...(actor ? { cookie: actor.cookie } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function listing(sellerId: string, status: 'ACTIVE' | 'SOLD') {
  const id = newId()
  await db.insert(listings).values({
    id,
    listingNo: await reserveTestListingNo(db, id),
    sellerId,
    status,
    title: '三期投影测试商品',
    description: '校园自提',
    priceCents: 200,
    category: 'DIGITAL',
    condition: 'GOOD',
  })
  return id
}

test('检查穿戴槽位和解锁等级，失败不部分写入，null 恢复默认', async () => {
  const user = await createTestUser(db, { authStatus: 'VERIFIED' })
  expect((await request(GROWTH_ROUTES.cosmetics)).status).toBe(401)
  const getCosmetics = async () =>
    GrowthCosmeticsSchema.parse(await (await request(GROWTH_ROUTES.cosmetics, user)).json())
  const save = (input: unknown) => request(GROWTH_ROUTES.appearance, user, 'PATCH', input)
  const before = await getCosmetics()
  expect(before.items).toHaveLength(21)
  expect(before.items.find(({ code }) => code === 'skin_lv6')?.unlocked).toBe(false)

  for (const cardSkin of ['frame_lv1', '', 'x'.repeat(81)]) {
    const invalid = await save({ cardSkin })
    expect(invalid.status).toBe(422)
    expect(await invalid.json()).toMatchObject({ error: { code: 'INVALID_COSMETIC_CODE' } })
  }
  const locked = await save({ cardSkin: 'skin_lv1', avatarFrame: 'frame_lv6' })
  expect(locked.status).toBe(403)
  expect(await locked.json()).toMatchObject({ error: { code: 'COSMETIC_NOT_UNLOCKED' } })
  expect((await getCosmetics()).equipped).toEqual(before.equipped)
  expect((await save({})).status).toBe(422)

  const updated = await save({ cardSkin: 'skin_lv1', avatarFrame: 'frame_lv1', title: 'title_lv1' })
  expect(updated.status).toBe(200)
  expect(GrowthAppearanceSchema.parse(await updated.json()).equippedAvatarFrame).toBe('frame_lv1')
  const defaulted = await save({ cardSkin: null, avatarFrame: null })
  expect(GrowthAppearanceSchema.parse(await defaulted.json())).toMatchObject({
    equippedCardSkin: null,
    equippedAvatarFrame: null,
    equippedTitle: 'title_lv1',
  })
})

test('限定装扮逐槽位查授予记录，授予后可穿戴并返回解锁时间', async () => {
  const user = await createTestUser(db, { authStatus: 'VERIFIED' })
  const getCosmetics = async () =>
    GrowthCosmeticsSchema.parse(await (await request(GROWTH_ROUTES.cosmetics, user)).json())
  const save = () => request(GROWTH_ROUTES.appearance, user, 'PATCH', CAMPUS_COMMEMORATIVE)
  const codes = Object.values(CAMPUS_COMMEMORATIVE)
  const unlockedAt = new Date('2026-11-01T02:00:00.000Z')
  const locked = (await getCosmetics()).items.filter((item) => item.unlockMode === 'GRANT')
  expect(locked.map((item) => item.code)).toEqual(codes)
  expect(locked.every((item) => !item.unlocked && item.unlockedAt === null)).toBe(true)
  expect((await save()).status).toBe(403)

  await db.insert(userCosmeticUnlocks).values(
    codes.map((cosmeticCode) => ({
      id: newId(),
      userId: user.userId,
      cosmeticCode,
      unlockSource: 'TEST_EVENT',
      unlockedAt,
    })),
  )
  const unlocked = (await getCosmetics()).items.filter((item) => item.unlockMode === 'GRANT')
  expect(
    unlocked.every((item) => item.unlocked && item.unlockedAt === unlockedAt.toISOString()),
  ).toBe(true)
  const response = await save()
  expect(response.status).toBe(200)
  expect(GrowthAppearanceSchema.parse(await response.json())).toEqual({
    equippedCardSkin: CAMPUS_COMMEMORATIVE.cardSkin,
    equippedAvatarFrame: CAMPUS_COMMEMORATIVE.avatarFrame,
    equippedTitle: CAMPUS_COMMEMORATIVE.title,
    unlockedExtraCodes: [...codes].sort(),
  })
})

test('签到升阶回执同时返回新阶位的进度和下一阶阈值，旧回执仍可解析', async () => {
  const user = await createTestUser(db, { authStatus: 'VERIFIED' })
  await db.transaction(async (tx) => {
    const growth = await lockGrowthProfile(tx, user.userId)
    await applyExp(tx, growth, {
      sourceType: 'ADMIN_ADJUST',
      idempotencyKey: `test:${user.userId}`,
      deltaExp: 245,
    })
  })
  const res = await request(GROWTH_ROUTES.checkin, user, 'POST', {})
  expect(res.status).toBe(200)
  const result = GrowthCheckinResponseSchema.parse(await res.json())
  expect(result).toMatchObject({
    tier: 3,
    totalExp: 250,
    leveledUp: true,
    progress: {
      currentTierMinExp: 250,
      nextTierMinExp: 600,
      progressPercent: 0,
      lockedByVerification: false,
    },
  })
  expect(GrowthCheckinResponseSchema.safeParse({ ...result, progress: undefined }).success).toBe(
    true,
  )
})

test('公开主页和商品卡只输出规定字段，封禁即时撤销名仕严选，缺字段仍兼容', async () => {
  const user = await createTestUser(db, { authStatus: 'VERIFIED' })
  const moderator = await createTestUser(db, { role: 'ADMIN' })
  const id = await listing(user.userId, 'ACTIVE')
  await db.transaction(async (tx) => {
    const growth = await lockGrowthProfile(tx, user.userId)
    await applyExp(tx, growth, {
      sourceType: 'ADMIN_ADJUST',
      idempotencyKey: `test:${user.userId}`,
      deltaExp: 1300,
    })
    await tx
      .update(userGrowthProfiles)
      .set({
        completedTradeCount: 5,
        fulfillmentRateBp: 10000,
        creditLevel: 'HIGH',
        positiveReviewCount: 0,
        totalReviewCount: 3,
        equippedAvatarFrame: 'frame_lv1',
        equippedTitle: 'title_lv2',
        equippedCardSkin: 'skin_lv2',
      })
      .where(eq(userGrowthProfiles.userId, user.userId))
  })
  const publicId = encodePublicId(PUBLIC_ID_PREFIX.user, user.userId)
  const profile = await request(`/users/${publicId}/public`)
  expect(profile.status).toBe(200)
  const raw = (await profile.json()) as Record<string, unknown>
  const result = PublicUserProfileSchema.parse(raw)
  expect(result.pass).toEqual({
    tier: 5,
    avatarFrame: 'frame_lv1',
    cardSkin: 'skin_lv2',
    title: 'title_lv2',
    creditLevel: 'HIGH',
    fulfillmentRate: 100,
    goodRate: 0,
    featuredSeller: true,
  })
  for (const key of ['totalExp', 'faultCancelCount', 'campusEmail', 'phone']) {
    expect(raw).not.toHaveProperty(key)
    expect(raw.pass).not.toHaveProperty(key)
  }
  expect(PublicUserProfileSchema.safeParse({ ...result, pass: undefined }).success).toBe(true)

  const publicListing = encodePublicId(PUBLIC_ID_PREFIX.listing, id)
  const feedRes = await request('/listings')
  expect(feedRes.status).toBe(200)
  const feedRaw = (await feedRes.json()) as {
    items: Array<{ id: string; seller?: Record<string, unknown> }>
  }
  const card = ListingFeedResponseSchema.parse(feedRaw).items.find(
    (entry) => entry.id === publicListing,
  )
  expect(card?.seller?.pass).toEqual({ tier: 5, avatarFrame: 'frame_lv1', featuredSeller: true })
  const rawSeller = feedRaw.items.find(
    (entry: { id: string }) => entry.id === publicListing,
  )?.seller
  expect(Object.keys(rawSeller ?? {}).sort()).toEqual([
    'authStatus',
    'avatarUrl',
    'id',
    'nickname',
    'pass',
  ])
  expect(CompactPassSummarySchema.safeParse(undefined).success).toBe(false)
  expect(
    ListingFeedResponseSchema.safeParse({
      ...feedRaw,
      items: feedRaw.items.map((entry) => ({
        ...entry,
        seller: { ...entry.seller, pass: undefined },
      })),
    }).success,
  ).toBe(true)

  const governance = createGovernanceService({ db, store: createSqlGovernanceStore(db) })
  await governance.restrictPublish(moderator.userId, user.userId, { reason: '三期资格测试' })
  const next = PublicUserProfileSchema.parse(
    await (await request(`/users/${publicId}/public`)).json(),
  )
  expect(next.pass).toMatchObject({ creditLevel: 'RESTRICTED', featuredSeller: false })
})

test('评价发分回执与资格同源，删评后第二次回执为零', async () => {
  const buyer = await createTestUser(db)
  const seller = await createTestUser(db)
  const listingId = await listing(seller.userId, 'SOLD')
  const tradeId = newId()
  await db.insert(transactions).values({
    id: tradeId,
    listingId,
    buyerId: buyer.userId,
    sellerId: seller.userId,
    status: 'COMPLETED',
    amountCents: 200,
    completedAt: new Date(),
  })
  const id = encodePublicId(PUBLIC_ID_PREFIX.transaction, tradeId)
  const edge = TRANSACTION_REVIEW_ROUTES.reviewEdge(id)
  const canEarn = async () =>
    TransactionReviewsResponseSchema.parse(
      await (await request(TRANSACTION_REVIEW_ROUTES.ofTransaction(id), buyer)).json(),
    ).canEarnReviewExp
  expect(await canEarn()).toBe(true)
  const submit = async () => {
    const res = await request(edge, buyer, 'POST', { rating: 'POSITIVE' })
    expect(res.status).toBe(201)
    return TransactionReviewResponseSchema.parse(await res.json())
  }
  const first = await submit()
  expect(first.expAwarded).toBe(15)
  expect(
    TransactionReviewResponseSchema.safeParse({ ...first, expAwarded: undefined }).success,
  ).toBe(true)
  expect(TransactionReviewsResponseSchema.safeParse({ items: [] }).success).toBe(true)
  expect((await request(edge, buyer, 'DELETE')).status).toBe(200)
  expect(await canEarn()).toBe(false)
  expect((await submit()).expAwarded).toBe(0)
})
