import { afterAll, describe, expect, test } from 'bun:test'
import { createDb } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { listings } from '@fish/db/schema/listings'
import { rentalHandoverEvidence, rentalOrders } from '@fish/db/schema/rental-orders'
import { users } from '@fish/db/schema/users'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { eq } from 'drizzle-orm'
import type { WorkerMediaStorage } from '../media-storage'
import { cleanupPendingRentalEvidence } from './rental-evidence-cleanup'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  throw new Error('集成测试需要 DATABASE_URL：先 bun run db:up && bun run db:migrate')
}

const db = createDb(databaseUrl)

const NOW = new Date('2026-11-22T12:00:00Z')
const HOUR_MS = 60 * 60 * 1000
const created = { orders: [] as string[], users: [] as string[], listings: [] as string[] }

/** 最小可用的 RENTAL 商品：订单行要真的挂在一个存在的 `listings` 行上。 */
async function seedListing(ownerId: string): Promise<string> {
  const listingId = newId()
  await db.insert(listings).values({
    id: listingId,
    listingNo: await reserveTestListingNo(db, listingId),
    sellerId: ownerId,
    title: '证据清理测试出租',
    description: '清理任务测试夹具',
    priceCents: 1000,
    category: 'DIGITAL',
    condition: 'GOOD',
    status: 'ACTIVE',
    moderationStatus: 'APPROVED',
    listingType: 'RENTAL',
  })
  created.listings.push(listingId)
  return listingId
}

/** 只记录被删的键，不碰真实存储。 */
function fakeStorage(): { storage: Pick<WorkerMediaStorage, 'deleteObject'>; deleted: string[] } {
  const deleted: string[] = []
  return {
    deleted,
    storage: {
      deleteObject: async (key: string) => {
        deleted.push(key)
      },
    },
  }
}

async function seedEvidence(input: {
  objectKey: string
  createdHoursAgo: number
  uploaded?: boolean
}): Promise<string> {
  const userId = newId()
  created.users.push(userId)
  await db.insert(users).values({ id: userId, nickname: '证据清理测试' })

  // 订单行只需满足外键；本用例不经过业务读路径。
  const listingOwner = newId()
  created.users.push(listingOwner)
  await db.insert(users).values({ id: listingOwner, nickname: '证据清理出租人' })

  const orderId = newId()
  created.orders.push(orderId)
  await db.insert(rentalOrders).values({
    id: orderId,
    listingId: await seedListing(listingOwner),
    ownerId: listingOwner,
    renterId: userId,
    clientRequestId: newId(),
    requestedTermsVersion: 1,
    status: 'ACCEPTED',
    startDate: '2026-11-20',
    endDateExclusive: '2026-11-25',
    titleSnapshot: '证据清理',
    termsVersion: 1,
    dailyPriceCents: 1000,
    // 约束：rentCents 必须等于 日租价 × 天数（2026-11-20 ~ 11-25 = 5 天）。
    rentCents: 5000,
    depositCents: 0,
    rules: null,
    minDays: 1,
    maxDays: 5,
    /*
     * `rental_orders_expiry` 要求 `expires_at > created_at`，而 `created_at` 走 `timestamps()`
     * 的默认 `now()`（真实当前时间）。所以这里必须显式钉住 `createdAt`，否则一旦真实时间
     * 越过 `NOW + 1h`，固定字面量的 `expiresAt` 就比它小，用例会在未来某天突然变红。
     */
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + HOUR_MS),
    acceptedAt: NOW,
  })

  const evidenceId = newId()
  await db.insert(rentalHandoverEvidence).values({
    id: evidenceId,
    orderId,
    phase: 'PICKUP',
    uploaderId: userId,
    objectKey: input.objectKey,
    mimeType: 'image/png',
    sizeBytes: 10,
    contentDigest: 'a'.repeat(64),
    uploadedAt: input.uploaded ? new Date(NOW.getTime() - 2 * HOUR_MS) : null,
    createdAt: new Date(NOW.getTime() - input.createdHoursAgo * HOUR_MS),
  })
  return evidenceId
}

/** 按 (orderId, evidenceId) 推出规范键 —— 与被测实现同一公式。 */
function canonicalKey(orderId: string, evidenceId: string): string {
  return `rental-handover-media/${encodePublicId(PUBLIC_ID_PREFIX.rentalOrder, orderId)}/${encodePublicId(PUBLIC_ID_PREFIX.media, evidenceId)}`
}

async function orderIdOf(evidenceId: string): Promise<string> {
  const [row] = await db
    .select({ orderId: rentalHandoverEvidence.orderId })
    .from(rentalHandoverEvidence)
    .where(eq(rentalHandoverEvidence.id, evidenceId))
  if (!row) throw new Error('证据行不存在')
  return row.orderId
}

afterAll(async () => {
  for (const orderId of created.orders) {
    await db.delete(rentalHandoverEvidence).where(eq(rentalHandoverEvidence.orderId, orderId))
    await db.delete(rentalOrders).where(eq(rentalOrders.id, orderId))
  }
  for (const listingId of created.listings) {
    await db.delete(listings).where(eq(listings.id, listingId))
  }
  for (const userId of created.users) {
    await db.delete(users).where(eq(users.id, userId))
  }
  await db.$client.close()
})

describe('待上传交接证据的周期回收（#708）', () => {
  test('超过 age gate 且从未登记的 pending 行会被删除，对象也被删', async () => {
    // 先建行拿到 orderId，才能算出规范键。
    const placeholder = `rental-handover-media/placeholder/${newId()}`
    const evidenceId = await seedEvidence({ objectKey: placeholder, createdHoursAgo: 2 })
    const orderId = await orderIdOf(evidenceId)
    const key = canonicalKey(orderId, evidenceId)
    await db
      .update(rentalHandoverEvidence)
      .set({ objectKey: key })
      .where(eq(rentalHandoverEvidence.id, evidenceId))

    const { storage, deleted } = fakeStorage()
    const result = await cleanupPendingRentalEvidence({ db, storage, now: NOW })

    expect(deleted).toContain(key)
    expect(result.removed).toBeGreaterThanOrEqual(1)
    expect(await db.$count(rentalHandoverEvidence, eq(rentalHandoverEvidence.id, evidenceId))).toBe(
      0,
    )
  })

  test('未到 1 小时的行保留（给在途的条件 PUT 留落定时间）', async () => {
    const placeholder = `rental-handover-media/placeholder/${newId()}`
    const evidenceId = await seedEvidence({ objectKey: placeholder, createdHoursAgo: 0 })
    const orderId = await orderIdOf(evidenceId)
    const key = canonicalKey(orderId, evidenceId)
    await db
      .update(rentalHandoverEvidence)
      .set({ objectKey: key })
      .where(eq(rentalHandoverEvidence.id, evidenceId))

    const { storage, deleted } = fakeStorage()
    await cleanupPendingRentalEvidence({ db, storage, now: NOW })

    expect(deleted).not.toContain(key)
    expect(await db.$count(rentalHandoverEvidence, eq(rentalHandoverEvidence.id, evidenceId))).toBe(
      1,
    )
  })

  test('已登记（uploadedAt 非空）的行永不被这条任务碰', async () => {
    const placeholder = `rental-handover-media/placeholder/${newId()}`
    const evidenceId = await seedEvidence({
      objectKey: placeholder,
      createdHoursAgo: 5,
      uploaded: true,
    })
    const orderId = await orderIdOf(evidenceId)
    const key = canonicalKey(orderId, evidenceId)
    await db
      .update(rentalHandoverEvidence)
      .set({ objectKey: key })
      .where(eq(rentalHandoverEvidence.id, evidenceId))

    const { storage, deleted } = fakeStorage()
    await cleanupPendingRentalEvidence({ db, storage, now: NOW })

    expect(deleted).not.toContain(key)
    expect(await db.$count(rentalHandoverEvidence, eq(rentalHandoverEvidence.id, evidenceId))).toBe(
      1,
    )
  })

  test('对象键形状不符时不删对象、也不删行（脏键不拿去操作桶）', async () => {
    const bogus = `rental-handover-media/not-canonical/${newId()}`
    const evidenceId = await seedEvidence({ objectKey: bogus, createdHoursAgo: 3 })

    const { storage, deleted } = fakeStorage()
    const result = await cleanupPendingRentalEvidence({ db, storage, now: NOW })

    expect(deleted).not.toContain(bogus)
    expect(result.failed).toBeGreaterThanOrEqual(1)
    expect(await db.$count(rentalHandoverEvidence, eq(rentalHandoverEvidence.id, evidenceId))).toBe(
      1,
    )
  })

  test('对象删除失败时不清行（下一轮重试）', async () => {
    const placeholder = `rental-handover-media/placeholder/${newId()}`
    const evidenceId = await seedEvidence({ objectKey: placeholder, createdHoursAgo: 2 })
    const orderId = await orderIdOf(evidenceId)
    const key = canonicalKey(orderId, evidenceId)
    await db
      .update(rentalHandoverEvidence)
      .set({ objectKey: key })
      .where(eq(rentalHandoverEvidence.id, evidenceId))

    const result = await cleanupPendingRentalEvidence({
      db,
      storage: {
        deleteObject: async () => {
          throw new Error('storage down')
        },
      },
      now: NOW,
    })

    expect(result.failed).toBeGreaterThanOrEqual(1)
    expect(await db.$count(rentalHandoverEvidence, eq(rentalHandoverEvidence.id, evidenceId))).toBe(
      1,
    )
  })
})
