import type { Db } from '@fish/db/client'
import { rentalHandoverEvidence } from '@fish/db/schema/rental-orders'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { MediaStorage } from '../uploads/storage'

export function rentalEvidenceObjectKey(orderId: string, evidenceId: string) {
  return `rental-handover-media/${encodePublicId(PUBLIC_ID_PREFIX.rentalOrder, orderId)}/${encodePublicId(PUBLIC_ID_PREFIX.media, evidenceId)}`
}

type CleanupStorage = Pick<MediaStorage, 'delete'>

export async function removePendingRentalEvidence(
  db: Db,
  storage: CleanupStorage,
  evidenceId: string,
) {
  try {
    if (!storage.delete) throw new Error('Rental evidence storage cannot clean up')
    // The update waits for an in-flight registration and rechecks uploadedAt after its commit.
    // Once claimed, the pending row cannot register. Keep its key until storage deletion succeeds.
    const [claimed] = await db
      .update(rentalHandoverEvidence)
      .set({ cleanupRequestedAt: sql`clock_timestamp()` })
      .where(
        and(eq(rentalHandoverEvidence.id, evidenceId), isNull(rentalHandoverEvidence.uploadedAt)),
      )
      .returning({
        orderId: rentalHandoverEvidence.orderId,
        objectKey: rentalHandoverEvidence.objectKey,
      })
    if (!claimed) return 'skipped'

    if (claimed.objectKey !== rentalEvidenceObjectKey(claimed.orderId, evidenceId)) {
      throw new Error('Rental evidence object key does not match its reservation')
    }
    await storage.delete(claimed.objectKey)
    await db
      .delete(rentalHandoverEvidence)
      .where(
        and(
          eq(rentalHandoverEvidence.id, evidenceId),
          isNull(rentalHandoverEvidence.uploadedAt),
          isNotNull(rentalHandoverEvidence.cleanupRequestedAt),
        ),
      )
    return 'removed'
  } catch {
    console.warn('[rental-handover] pending evidence cleanup failed', { evidenceId })
    return 'failed'
  }
}

export async function sweepPendingRentalEvidence(db: Db, storage: CleanupStorage, orderId: string) {
  // An hour leaves room for a timed-out (30s) conditional PUT to settle before cleanup.
  const rows = await db
    .select({ id: rentalHandoverEvidence.id })
    .from(rentalHandoverEvidence)
    .where(
      and(
        eq(rentalHandoverEvidence.orderId, orderId),
        isNull(rentalHandoverEvidence.uploadedAt),
        sql`${rentalHandoverEvidence.createdAt} <= statement_timestamp() - interval '1 hour'`,
      ),
    )
    .orderBy(
      sql`${rentalHandoverEvidence.cleanupRequestedAt} ASC NULLS FIRST`,
      asc(rentalHandoverEvidence.createdAt),
      asc(rentalHandoverEvidence.id),
    )
    .limit(100)
  const counts = { removed: 0, failed: 0, skipped: 0 }
  for (const row of rows) {
    const result = await removePendingRentalEvidence(db, storage, row.id)
    counts[result] += 1
  }
  return counts
}

/**
 * 全库版的 pending 证据清扫（worker 周期任务用）。
 *
 * `sweepPendingRentalEvidence` 按单个订单清扫，只适合人工排查；但它依赖的注释
 * 「Its reservation remains for a later sweep」（`handover.ts`）前提是**有人会定期扫**。
 * 没有自动触发方时，storage 条件 PUT 超时（30s）后遗留的 pending 行与已写对象会永久堆积，
 * 而它们永远不会被登记（`uploadedAt` 一直是 null），也就永远不会出现在任何业务读路径里。
 *
 * 与按订单版的差异只有筛选维度：这里**不限定 orderId**，按 `createdAt` 升序取最早的一批，
 * 一次最多 `limit` 行（避免一轮扫全表）。其余（1 小时 age gate、cleanupRequestedAt 认领、
 * 对象键形状校验）全部复用 `removePendingRentalEvidence`，不重复实现。
 */
export async function sweepAllPendingRentalEvidence(
  db: Db,
  storage: CleanupStorage,
  options: { limit?: number } = {},
) {
  const limit = options.limit ?? 100
  const rows = await db
    .select({ id: rentalHandoverEvidence.id })
    .from(rentalHandoverEvidence)
    .where(
      and(
        isNull(rentalHandoverEvidence.uploadedAt),
        sql`${rentalHandoverEvidence.createdAt} <= statement_timestamp() - interval '1 hour'`,
      ),
    )
    .orderBy(
      sql`${rentalHandoverEvidence.cleanupRequestedAt} ASC NULLS FIRST`,
      asc(rentalHandoverEvidence.createdAt),
      asc(rentalHandoverEvidence.id),
    )
    .limit(limit)
  const counts = { removed: 0, failed: 0, skipped: 0 }
  for (const row of rows) {
    const result = await removePendingRentalEvidence(db, storage, row.id)
    counts[result] += 1
  }
  return counts
}
