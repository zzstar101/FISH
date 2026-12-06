import { afterAll, beforeAll, expect, test } from 'bun:test'
import { ADMIN_AD_AUDIT_HEADER, ADMIN_ROUTES } from '@fish/contracts/admin/routes'
import { AdminAuditLogPageSchema } from '@fish/contracts/admin/schema'
import { ADS_ROUTES } from '@fish/contracts/ads/routes'
import {
  AdminNativeAdSchema,
  AdminNativeAdsResponseSchema,
  AdSlotsResponseSchema,
} from '@fish/contracts/ads/schema'
import { profileResponseSchema } from '@fish/contracts/profile/schema'
import { WISH_ROUTES } from '@fish/contracts/wishes/routes'
import { trendingWishesResponseSchema } from '@fish/contracts/wishes/schema'
import { createDb } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { userAdDismissals } from '@fish/db/schema/ads'
import { listingImageDeletions } from '@fish/db/schema/listing-image-deletions'
import { listingMediaObjects } from '@fish/db/schema/listing-media'
import { listings } from '@fish/db/schema/listings'
import { rentalOrders } from '@fish/db/schema/rental-orders'
import { wishes } from '@fish/db/schema/wishes'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { loadServerEnv } from '@fish/shared/env'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import { createApp } from './app'
import { createTestUser, type TestUserSession } from './modules/auth/testing'

const env = loadServerEnv()
const dbName = `fish_campus_pass_phase4_test_${process.pid}`
const url = new URL(env.DATABASE_URL)
url.pathname = `/${dbName}`
const adminDb = createDb(env.DATABASE_URL)
const db = createDb(url.toString())
const media = new Bun.S3Client({
  accessKeyId: env.S3_ACCESS_KEY_ID,
  secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  bucket: env.S3_BUCKET,
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  virtualHostedStyle: env.S3_VIRTUAL_HOSTED_STYLE,
})
const storedKeys: string[] = []
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  await adminDb.$client.unsafe(`create database "${dbName}"`)
  await migrate(db, {
    migrationsFolder: Bun.fileURLToPath(
      new URL('../../../packages/db/src/migrations', import.meta.url),
    ),
  })
  app = createApp({ ...env, DATABASE_URL: url.toString() })
})
afterAll(async () => {
  try {
    await Promise.all(storedKeys.map((key) => media.delete(key)))
  } finally {
    await db.$client.close()
    await adminDb.$client.unsafe(`drop database if exists "${dbName}" with (force)`)
    await adminDb.$client.close()
  }
})

function request(path: string, actor?: TestUserSession, method = 'GET', body?: unknown) {
  return app.request(path, {
    method,
    headers: { ...(actor ? { cookie: actor.cookie } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function image(userId: string) {
  const id = newId()
  const objectKey = `listings/${encodePublicId(PUBLIC_ID_PREFIX.user, userId)}/${encodePublicId(PUBLIC_ID_PREFIX.media, id)}.png`
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRUAAAAAASUVORK5CYII=',
    'base64',
  )
  await media.write(objectKey, bytes, { type: 'image/png' })
  storedKeys.push(objectKey)
  await db.insert(listingMediaObjects).values({
    id,
    userId,
    stagingKey: `listing-media/phase4/${id}`,
    finalKey: objectKey,
    contentDigest: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
    moderationDecision: 'ALLOW',
    provider: 'LOCAL',
  })
  return objectKey
}

test('广告使用审核图片，按位和时间窗排序，登录用户幂等隐藏，状态操作写审计', async () => {
  const admin = await createTestUser(db, { role: 'ADMIN' })
  const viewer = await createTestUser(db)
  const key = await image(admin.userId)
  const payload = {
    placement: 'feed_card',
    imageObjectKey: key,
    title: '校园服务周',
    subtitle: '生活工具预约',
    benefitText: '查看安排',
    sponsorLabel: '校内合作 · 推广',
    targetUrl: '/pages/wish/index',
  }
  const store = (override: Record<string, unknown> = {}, actor = admin) =>
    request(ADS_ROUTES.admin, actor, 'POST', { ...payload, ...override })
  const create = async (override: Record<string, unknown> = {}) => {
    const result = await store(override)
    expect(result.status).toBe(201)
    return AdminNativeAdSchema.parse(await result.json())
  }
  const activate = (id: string) =>
    request(ADS_ROUTES.adminStatus(id), admin, 'POST', { status: 'ACTIVE' })
  const visible = async (actor?: TestUserSession) => {
    const result = await request(`${ADS_ROUTES.slots}?placements=feed_card,hero_slide`, actor)
    expect(result.status).toBe(200)
    expect(result.headers.get('cache-control')).toBe('private, no-store')
    const raw = await result.json()
    expect(JSON.stringify(raw)).not.toContain('imageObjectKey')
    return AdSlotsResponseSchema.parse(raw).slots
  }

  expect((await request(ADS_ROUTES.admin)).status).toBe(401)
  const imagePreview = `${ADS_ROUTES.adminImagePreview}?${new URLSearchParams({ imageObjectKey: key })}`
  expect((await request(imagePreview)).status).toBe(401)
  expect((await request(imagePreview, viewer)).status).toBe(403)
  const approvedPreview = await request(imagePreview, admin)
  expect(approvedPreview.status).toBe(200)
  expect(approvedPreview.headers.get('cache-control')).toBe('private, no-store')
  expect(await approvedPreview.json()).toEqual({
    imageUrl: `${env.S3_PUBLIC_URL.replace(/\/+$/, '')}/${key}`,
  })
  expect((await store({}, viewer)).status).toBe(403)
  expect((await request(`${ADS_ROUTES.slots}?placements=splash`)).status).toBe(422)
  for (const override of [
    { title: '超'.repeat(15) },
    { title: `样本${String.fromCharCode(0)}活动` },
    { subtitle: '超'.repeat(19) },
    { benefitText: '超'.repeat(13) },
    { placement: 'splash' },
    { imageObjectKey: 'listing-media/pending.png' },
    { targetUrl: 'javascript:alert(1)' },
    { startsAt: '2025-01-03T00:00:00Z', endsAt: '2025-01-02T00:00:00Z' },
  ]) {
    const invalid = await store(override)
    expect(invalid.status).toBe(422)
  }
  const first = await create()
  expect(first.status).toBe('DRAFT')
  expect((await visible()).feed_card).toEqual([])
  const priority = await create({ priority: 50, dismissible: false })
  const hero = await create({ placement: 'hero_slide' })
  const expired = await create({ endsAt: '2020-01-01T00:00:00Z' })
  const future = await create({ startsAt: '2120-01-01T00:00:00Z' })
  for (const ad of [first, priority, hero, expired, future]) {
    expect((await activate(ad.id)).status).toBe(200)
  }
  expect((await activate(first.id)).status).toBe(200)
  const current = await visible()
  expect(current.feed_card?.map(({ id }) => id)).toEqual([priority.id, first.id])
  expect(current.hero_slide?.map(({ id }) => id)).toEqual([hero.id])
  expect(current.feed_card?.[0]?.imageUrl).toBe(`${env.S3_PUBLIC_URL.replace(/\/+$/, '')}/${key}`)
  const updated = await request(ADS_ROUTES.adminDetail(first.id), admin, 'PATCH', {
    title: '校园预约',
    priority: 100,
  })
  expect(updated.status).toBe(200)
  expect((await visible()).feed_card?.[0]).toMatchObject({ id: first.id, title: '校园预约' })
  expect((await request(ADS_ROUTES.dismiss(first.id), undefined, 'POST')).status).toBe(401)
  expect((await request(ADS_ROUTES.dismiss(priority.id), viewer, 'POST')).status).toBe(409)
  expect((await request(ADS_ROUTES.dismiss(first.id), viewer, 'POST')).status).toBe(204)
  expect((await request(ADS_ROUTES.dismiss(first.id), viewer, 'POST')).status).toBe(204)
  expect(await db.$count(userAdDismissals, eq(userAdDismissals.userId, viewer.userId))).toBe(1)
  expect((await visible(viewer)).feed_card?.map(({ id }) => id)).toEqual([priority.id])
  expect((await visible()).feed_card?.map(({ id }) => id)).toEqual([first.id, priority.id])

  const adminRows = AdminNativeAdsResponseSchema.parse(
    await (await request(ADS_ROUTES.admin, admin)).json(),
  )
  expect(adminRows.items).toHaveLength(5)
  const legacyAudit = await request(ADMIN_ROUTES.auditLogs, admin)
  expect(legacyAudit.status).toBe(200)
  expect(AdminAuditLogPageSchema.parse(await legacyAudit.json()).items).toEqual([])

  const capableAudit = await app.request(ADMIN_ROUTES.auditLogs, {
    headers: { cookie: admin.cookie, [ADMIN_AD_AUDIT_HEADER]: '1' },
  })
  expect(capableAudit.status).toBe(200)
  expect(capableAudit.headers.get('cache-control')).toBe('private, no-store')
  expect(AdminAuditLogPageSchema.parse(await capableAudit.json()).items).toHaveLength(5)

  const audit = await request(
    `${ADMIN_ROUTES.auditLogs}?targetType=NATIVE_AD_SLOT&targetId=${first.id}`,
    admin,
  )
  expect(audit.status).toBe(200)
  expect(AdminAuditLogPageSchema.parse(await audit.json()).items).toMatchObject([
    {
      targetId: first.id,
      action: 'AD_STATUS_CHANGED',
      before: { status: 'DRAFT' },
      after: { status: 'ACTIVE' },
    },
  ])

  await db.insert(listingImageDeletions).values({ objectKey: key, removedAt: new Date() })
  expect((await request(imagePreview, admin)).status).toBe(422)
  expect((await visible()).feed_card).toEqual([])
  expect((await visible()).hero_slide).toEqual([])
  await media.delete(key)
  await db.delete(listingImageDeletions).where(eq(listingImageDeletions.objectKey, key))
  expect((await visible()).feed_card).toEqual([])
})

test('热门求购按归一化关键词去重用户，隐藏敏感词、过期和审核中样本', async () => {
  const [one, two, three] = await Promise.all([
    createTestUser(db),
    createTestUser(db),
    createTestUser(db),
  ])
  const rows = await db
    .insert(wishes)
    .values([
      { userId: one.userId, keyword: ' ＡＢＣ　键盘 ', category: 'DIGITAL' },
      { userId: one.userId, keyword: 'abc 键盘', category: 'BOOKS' },
      { userId: two.userId, keyword: ' abc  键盘 ', category: 'DIGITAL' },
      { userId: three.userId, keyword: 'abc 键盘', category: 'DIGITAL' },
      { userId: one.userId, keyword: '重复样本', category: 'BOOKS' },
      { userId: one.userId, keyword: '重复样本', category: 'BOOKS' },
      { userId: two.userId, keyword: '重复样本', category: 'BOOKS' },
      {
        userId: three.userId,
        keyword: '重复样本',
        category: 'BOOKS',
        moderationStatus: 'PENDING_REVIEW',
      },
      {
        userId: three.userId,
        keyword: '重复样本',
        category: 'BOOKS',
        createdAt: new Date('2020-01-01'),
      },
      ...[one, two, three].map(({ userId }) => ({
        userId,
        keyword: '毒-品',
        category: 'OTHER' as const,
      })),
      ...[one, two, three].map(({ userId }) => ({
        userId,
        keyword: '电话 1234567890',
        category: 'OTHER' as const,
      })),
      ...[one, two, three].map(({ userId }) => ({
        userId,
        keyword: '联系 ١٢٣-456-٧٨٩٠',
        category: 'OTHER' as const,
      })),
      ...[one, two, three].map(({ userId }) => ({
        userId,
        keyword: '联系 1\uFE0F\u20E32\u115F34567',
        category: 'OTHER' as const,
      })),
      ...[one, two, three].map(({ userId }) => ({
        userId,
        keyword: '电话：一二三-四五六七',
        category: 'OTHER' as const,
      })),
    ])
    .returning({ id: wishes.id, userId: wishes.userId, keyword: wishes.keyword })
  const get = async () => {
    const res = await request(WISH_ROUTES.trending)
    expect(res.status).toBe(200)
    return trendingWishesResponseSchema.parse(await res.json())
  }
  const first = await get()
  expect(first.items).toEqual([{ keyword: 'abc 键盘', wisherCount: 3, category: 'DIGITAL' }])
  expect(await get()).toEqual(first)
  expect((await request(`${WISH_ROUTES.trending}?limit=0`)).status).toBe(422)

  const wish = rows.find((row) => row.userId === three.userId && row.keyword === 'abc 键盘')
  if (!wish) throw new Error('热门求购样本缺失')
  const closed = await request(
    WISH_ROUTES.close(encodePublicId(PUBLIC_ID_PREFIX.wish, wish.id)),
    three,
    'POST',
  )
  expect(closed.status).toBe(200)
  expect((await get()).items).toEqual([])
})

test('租赁档期只统计本人两种角色的活跃订单与上海日期内待交接', async () => {
  const owner = await createTestUser(db)
  const renter = await createTestUser(db)
  const outsider = await createTestUser(db)
  const id = newId()
  await db.insert(listings).values({
    id,
    listingNo: await reserveTestListingNo(db, id),
    sellerId: owner.userId,
    status: 'ACTIVE',
    title: '租赁档期验收',
    description: '校园自提',
    priceCents: 100,
    category: 'DIGITAL',
    condition: 'GOOD',
    listingType: 'RENTAL',
  })
  const [clock] = await db.execute(sql`
    SELECT ((statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date - 1)::text AS yesterday,
      (statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date::text AS today,
      ((statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date + 1)::text AS tomorrow,
      ((statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date + 2)::text AS next_day
  `)
  if (
    !clock ||
    typeof clock.tomorrow !== 'string' ||
    typeof clock.next_day !== 'string' ||
    typeof clock.today !== 'string' ||
    typeof clock.yesterday !== 'string'
  )
    throw new Error('日期样本缺失')
  const base = {
    listingId: id,
    ownerId: owner.userId,
    renterId: renter.userId,
    startDate: clock.tomorrow,
    endDateExclusive: clock.next_day,
    titleSnapshot: '租赁档期验收',
    termsVersion: 1,
    requestedTermsVersion: 1,
    dailyPriceCents: 100,
    rentCents: 100,
    depositCents: 0,
    minDays: 1,
    maxDays: 7,
    expiresAt: new Date(Date.now() + 3_600_000),
  }
  await db.insert(rentalOrders).values([
    { ...base, clientRequestId: newId(), status: 'REQUESTED' },
    { ...base, clientRequestId: newId(), status: 'ACCEPTED' },
    { ...base, clientRequestId: newId(), status: 'IN_USE' },
    {
      ...base,
      clientRequestId: newId(),
      status: 'IN_USE',
      startDate: clock.yesterday,
      endDateExclusive: clock.today,
    },
    { ...base, clientRequestId: newId(), status: 'COMPLETED' },
    {
      ...base,
      clientRequestId: newId(),
      status: 'REQUESTED',
      createdAt: new Date('2020-01-01'),
      expiresAt: new Date('2020-01-02'),
    },
    {
      ...base,
      clientRequestId: newId(),
      status: 'ACCEPTED',
      startDate: '2020-01-01',
      endDateExclusive: '2020-01-02',
    },
  ])
  for (const actor of [owner, renter, outsider]) {
    const res = await request('/profile', actor)
    expect(res.status).toBe(200)
    const profile = profileResponseSchema.parse(await res.json())
    expect(profile.rentalSummary).toEqual(
      actor === outsider
        ? { activeOrderCount: 0, upcomingHandoverCount: 0 }
        : { activeOrderCount: 5, upcomingHandoverCount: 3 },
    )
    expect(profileResponseSchema.safeParse({ ...profile, rentalSummary: undefined }).success).toBe(
      true,
    )
  }
})
