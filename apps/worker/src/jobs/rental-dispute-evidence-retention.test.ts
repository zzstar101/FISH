import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { RENTAL_DISPUTE_EVIDENCE_RETENTION_DAYS } from '@fish/contracts/rentals/disputes'
import { createDb } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { listings } from '@fish/db/schema/listings'
import { rentalDisputeAttachments, rentalDisputes } from '@fish/db/schema/rental-disputes'
import { rentalOrders } from '@fish/db/schema/rental-orders'
import { rentalTerms } from '@fish/db/schema/rentals'
import { users } from '@fish/db/schema/users'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import type { WorkerMediaStorage } from '../media-storage'
import { expireRentalDisputeEvidence } from './rental-dispute-evidence-retention'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  throw new Error('集成测试需要 DATABASE_URL：先 bun run db:up && bun run db:migrate')
}

/** 独立 scratch 库：本任务扫全表，共用开发库会让断言混进别人的数据。 */
const scratchName = `fish_rental_dispute_retention_test_${process.pid}`
const scratchUrl = new URL(databaseUrl)
scratchUrl.pathname = `/${scratchName}`
const admin = createDb(databaseUrl)
const db = createDb(scratchUrl.toString())
const migrationsFolder = Bun.fileURLToPath(
  new URL('../../../../packages/db/src/migrations', import.meta.url),
)

const NOW = new Date('2026-11-23T12:00:00Z')
const DAY_MS = 24 * 60 * 60 * 1000
const RETENTION_MS = RENTAL_DISPUTE_EVIDENCE_RETENTION_DAYS * DAY_MS

beforeAll(async () => {
  await admin.$client.unsafe(`drop database if exists "${scratchName}" with (force)`)
  await admin.$client.unsafe(`create database "${scratchName}"`)
  await migrate(db, { migrationsFolder })
})

afterAll(async () => {
  await db.$client.close()
  await admin.$client.unsafe(`drop database if exists "${scratchName}" with (force)`)
  await admin.$client.close()
})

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

/**
 * 造一条争议 + 一张附件。
 *
 * `closedAt` 给 `null` = 仍未结案（PENDING）；否则争议以 RESOLVED 结案于该时刻。
 */
async function seedDisputeAttachment(options: {
  closedAt: Date | null
  withdrawn?: boolean
}): Promise<{ disputeId: string; attachmentId: string; objectKey: string }> {
  const owner = newId()
  const renter = newId()
  const handler = newId()
  for (const id of [owner, renter, handler]) {
    await db.insert(users).values({ id, nickname: '保留期测试用户' })
  }
  const listingId = newId()
  await db.insert(listings).values({
    id: listingId,
    listingNo: await reserveTestListingNo(db, listingId),
    sellerId: owner,
    title: '保留期测试出租',
    description: 'x',
    priceCents: 1000,
    category: 'DIGITAL',
    condition: 'GOOD',
    status: 'ACTIVE',
    moderationStatus: 'APPROVED',
    listingType: 'RENTAL',
  })
  await db.insert(rentalTerms).values({ listingId, depositCents: 0, minDays: 1, maxDays: 30 })
  const orderId = newId()
  await db.insert(rentalOrders).values({
    id: orderId,
    listingId,
    ownerId: owner,
    renterId: renter,
    clientRequestId: newId(),
    requestedTermsVersion: 1,
    status: 'COMPLETED',
    startDate: '2026-10-01',
    endDateExclusive: '2026-10-03',
    titleSnapshot: '保留期测试',
    termsVersion: 1,
    dailyPriceCents: 1000,
    rentCents: 2000,
    depositCents: 0,
    minDays: 1,
    maxDays: 30,
    expiresAt: new Date(NOW.getTime() - 30 * DAY_MS),
    createdAt: new Date(NOW.getTime() - 60 * DAY_MS),
    acceptedAt: new Date(NOW.getTime() - 60 * DAY_MS),
    firstPickupConfirmedAt: new Date(NOW.getTime() - 60 * DAY_MS),
    returnStartedAt: new Date(NOW.getTime() - 59 * DAY_MS),
    returnedAt: new Date(NOW.getTime() - 59 * DAY_MS),
  })

  const disputeId = newId()
  const closed = options.closedAt
  await db.insert(rentalDisputes).values({
    id: disputeId,
    orderId,
    initiatorId: owner,
    respondentId: renter,
    type: 'ITEM_DAMAGE',
    detailText: '划痕',
    ...(closed
      ? options.withdrawn
        ? { status: 'WITHDRAWN' as const, withdrawnAt: closed }
        : {
            status: 'RESOLVED' as const,
            resolution: 'UPHELD' as const,
            resolutionNote: '成立',
            handledBy: handler,
            handledAt: closed,
          }
      : {}),
  })

  const attachmentId = newId()
  const objectKey = `rental-dispute-media/${encodePublicId(PUBLIC_ID_PREFIX.rentalDispute, disputeId)}/${encodePublicId(PUBLIC_ID_PREFIX.user, owner)}/${encodePublicId(PUBLIC_ID_PREFIX.media, attachmentId)}.png`
  await db.insert(rentalDisputeAttachments).values({
    id: attachmentId,
    disputeId,
    uploaderId: owner,
    objectKey,
    mimeType: 'image/png',
    sizeBytes: 10,
    width: 1,
    height: 1,
    contentDigest: 'a'.repeat(64),
  })
  return { disputeId, attachmentId, objectKey }
}

async function removedAt(attachmentId: string): Promise<Date | null> {
  const [row] = await db
    .select({ objectRemovedAt: rentalDisputeAttachments.objectRemovedAt })
    .from(rentalDisputeAttachments)
    .where(eq(rentalDisputeAttachments.id, attachmentId))
  if (!row) throw new Error('附件不存在')
  return row.objectRemovedAt
}

describe('租赁争议证据 90 天保留期回收（#710）', () => {
  test('结案满 90 天的附件：删对象、留元数据行', async () => {
    const closedAt = new Date(NOW.getTime() - RETENTION_MS - DAY_MS)
    const { attachmentId, objectKey } = await seedDisputeAttachment({ closedAt })

    const { storage, deleted } = fakeStorage()
    const result = await expireRentalDisputeEvidence({ db, storage, now: NOW })

    expect(deleted).toContain(objectKey)
    expect(result.removed).toBeGreaterThanOrEqual(1)
    // 元数据行保留（票面：DB 元数据行用于审计追溯），只是标记已清。
    expect(await removedAt(attachmentId)).not.toBeNull()
    expect(
      await db.$count(rentalDisputeAttachments, eq(rentalDisputeAttachments.id, attachmentId)),
    ).toBe(1)
  })

  test('结案未满 90 天：不动', async () => {
    const closedAt = new Date(NOW.getTime() - RETENTION_MS + 2 * DAY_MS)
    const { attachmentId, objectKey } = await seedDisputeAttachment({ closedAt })

    const { storage, deleted } = fakeStorage()
    await expireRentalDisputeEvidence({ db, storage, now: NOW })

    expect(deleted).not.toContain(objectKey)
    expect(await removedAt(attachmentId)).toBeNull()
  })

  test('未结案（PENDING）的争议永不清理，无论多久', async () => {
    const { attachmentId, objectKey } = await seedDisputeAttachment({ closedAt: null })

    const { storage, deleted } = fakeStorage()
    await expireRentalDisputeEvidence({ db, storage, now: NOW })

    expect(deleted).not.toContain(objectKey)
    expect(await removedAt(attachmentId)).toBeNull()
  })

  test('撤回（WITHDRAWN）也属于结案：满 90 天照常回收', async () => {
    const closedAt = new Date(NOW.getTime() - RETENTION_MS - DAY_MS)
    const { attachmentId, objectKey } = await seedDisputeAttachment({ closedAt, withdrawn: true })

    const { storage, deleted } = fakeStorage()
    await expireRentalDisputeEvidence({ db, storage, now: NOW })

    expect(deleted).toContain(objectKey)
    expect(await removedAt(attachmentId)).not.toBeNull()
  })

  test('重跑不会重复删已清行（objectRemovedAt 非空即出候选）', async () => {
    const closedAt = new Date(NOW.getTime() - RETENTION_MS - DAY_MS)
    const { objectKey } = await seedDisputeAttachment({ closedAt })

    const first = fakeStorage()
    await expireRentalDisputeEvidence({ db, storage: first.storage, now: NOW })
    expect(first.deleted).toContain(objectKey)

    const second = fakeStorage()
    await expireRentalDisputeEvidence({ db, storage: second.storage, now: NOW })
    expect(second.deleted).not.toContain(objectKey)
  })

  test('对象删除失败：记 failed 并放开认领，下一轮重试成功（审查 P2-9）', async () => {
    const closedAt = new Date(NOW.getTime() - RETENTION_MS - DAY_MS)
    const { attachmentId, objectKey } = await seedDisputeAttachment({ closedAt })

    // 第一轮：存储故障 → 失败，且必须把 `object_removed_at` 放回 null（否则永不重试）。
    const first = await expireRentalDisputeEvidence({
      db,
      storage: {
        deleteObject: async () => {
          throw new Error('storage down')
        },
      },
      now: NOW,
    })
    expect(first.failed).toBeGreaterThanOrEqual(1)
    expect(await removedAt(attachmentId)).toBeNull()

    // 第二轮：存储恢复 → 同一行被重新处理并成功删除。
    const second = fakeStorage()
    const result = await expireRentalDisputeEvidence({
      db,
      storage: second.storage,
      now: NOW,
    })
    expect(second.deleted).toContain(objectKey)
    expect(result.removed).toBeGreaterThanOrEqual(1)
    expect(await removedAt(attachmentId)).not.toBeNull()
  })
})
