import type { Db } from '@fish/db/client'
import { rentalHandoverEvidence } from '@fish/db/schema/rental-orders'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { WorkerMediaStorage } from '../media-storage'

/** 交接证据的对象键（与 `apps/api/src/modules/rentals/handover-evidence-cleanup.ts` 同构）。 */
function rentalEvidenceObjectKey(orderId: string, evidenceId: string): string {
  return `rental-handover-media/${encodePublicId(PUBLIC_ID_PREFIX.rentalOrder, orderId)}/${encodePublicId(PUBLIC_ID_PREFIX.media, evidenceId)}`
}

/**
 * 「已预留、但从未完成上传」的交接证据回收（#708）。
 *
 * 证据上传是两阶段：写路径先插一行 pending（`uploadedAt` 为 null）占住对象键，再让客户端
 * 条件 PUT，最后登记 `uploadedAt`。条件 PUT 超时（30s 窗口）或客户端中途放弃时，那一行永远
 * 停在 pending，而它指向的对象可能已经被写进桶里 —— 这些垃圾**永远不会出现在任何业务读路径**
 * （所有查询都带 `isNotNull(uploadedAt)`），也就永远不会被谁顺手清掉。
 *
 * 因此必须有周期任务。API 侧那个按 `rno_…` 扫单的函数只够人工排查，不能当唯一触发方 ——
 * 本任务不限定订单，按 `createdAt` 升序取最早一批。
 *
 * 取舍：
 * - **1 小时 age gate**：给一次已经发出去、但被网络拖住的条件 PUT 留出落定时间；否则可能在
 *   对象刚写完、`uploadedAt` 还没登记时把行删掉，留下一个再也没人认领的对象。
 * - **`cleanupRequestedAt` 认领**：`UPDATE ... WHERE uploadedAt IS NULL` 命中后该行就不能再被
 *   登记（登记路径要求认领列为 null）。认领成功才删对象，删完再删行 —— 反过来的话删对象失败
 *   就再也查不到该删哪个键。
 * - **对象键形状校验**：库里的键必须与「按 (orderId, evidenceId) 推出来的键」一致，否则不删
 *   （脏键指不到真对象，删它等于拿错误输入去操作桶）。
 * - **失败按行吞掉**：一行失败不中止整轮，否则它会永远排在队头挡住后面的行。
 */
const CLEANUP_AGE_MS = 3_600_000

export type RentalEvidenceCleanupResult = { removed: number; failed: number; skipped: number }

export async function cleanupPendingRentalEvidence(input: {
  db: Db
  storage: Pick<WorkerMediaStorage, 'deleteObject'>
  now: Date
  limit?: number
}): Promise<RentalEvidenceCleanupResult> {
  const { db, storage, now } = input
  const limit = input.limit ?? 100
  const cutoff = new Date(now.getTime() - CLEANUP_AGE_MS)

  const rows = await db
    .select({ id: rentalHandoverEvidence.id })
    .from(rentalHandoverEvidence)
    .where(
      and(
        isNull(rentalHandoverEvidence.uploadedAt),
        sql`${rentalHandoverEvidence.createdAt} <= ${cutoff}`,
      ),
    )
    .orderBy(
      sql`${rentalHandoverEvidence.cleanupRequestedAt} ASC NULLS FIRST`,
      asc(rentalHandoverEvidence.createdAt),
      asc(rentalHandoverEvidence.id),
    )
    .limit(limit)

  const counts: RentalEvidenceCleanupResult = { removed: 0, failed: 0, skipped: 0 }
  for (const row of rows) {
    const [claimed] = await db
      .update(rentalHandoverEvidence)
      .set({ cleanupRequestedAt: sql`clock_timestamp()` })
      .where(and(eq(rentalHandoverEvidence.id, row.id), isNull(rentalHandoverEvidence.uploadedAt)))
      .returning({
        orderId: rentalHandoverEvidence.orderId,
        objectKey: rentalHandoverEvidence.objectKey,
      })
    if (!claimed) {
      counts.skipped += 1
      continue
    }
    if (claimed.objectKey !== rentalEvidenceObjectKey(claimed.orderId, row.id)) {
      // 形状不符：不拿脏键去操作桶。行留着，让人工排查（下一轮仍会被认领并跳过）。
      counts.failed += 1
      continue
    }
    try {
      await storage.deleteObject(claimed.objectKey)
    } catch {
      // 对象删除失败：不清行（下一轮重试）；认领标记留着，避免同一轮被反复认领。
      counts.failed += 1
      continue
    }
    await db
      .delete(rentalHandoverEvidence)
      .where(
        and(
          eq(rentalHandoverEvidence.id, row.id),
          isNull(rentalHandoverEvidence.uploadedAt),
          isNotNull(rentalHandoverEvidence.cleanupRequestedAt),
        ),
      )
    counts.removed += 1
  }
  return counts
}
