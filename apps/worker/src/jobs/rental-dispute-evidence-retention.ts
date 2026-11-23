import { RENTAL_DISPUTE_EVIDENCE_RETENTION_DAYS } from '@fish/contracts/rentals/disputes'
import type { Db } from '@fish/db/client'
import { rentalDisputeAttachments } from '@fish/db/schema/rental-disputes'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { WorkerMediaStorage } from '../media-storage'

/**
 * 租赁争议证据的 90 天保留期回收（#710 RNT-06，#704 M0 第 5 条冻结值）。
 *
 * ## 口径（原文）
 *
 * - **结案后保留 90 天**：到期删**对象文件**，**DB 元数据行保留**用于审计追溯
 *   （`objectRemovedAt` 非空 = 已清；行本身永不删）。
 * - **未结案永不清理**：结案是清理的唯一触发点。
 * - 读侧对已清的附件返回 `expired: true`，URL 为 `null`，端上显示「证据已过保存期」。
 *
 * ## 为什么需要本任务
 *
 * `rental-dispute-media/` 是私有前缀，没有其它 GC；附件行只在「争议结案 + 满 90 天」之后
 * 才可能被回收。没有周期任务时，这些对象会永久占着存储，而契约与端上文案都承诺了
 * 「已过保存期」这一状态 —— 一个永远不会出现的状态等于承诺落空。
 *
 * ## 取舍（与 `rental-evidence-cleanup.ts` 同一套）
 *
 * - **先认领再删**：`UPDATE ... SET object_removed_at = now() WHERE object_removed_at IS NULL`
 *   认领成功才删对象。反过来的话删对象失败就再也查不到该删哪个键。
 * - **只处理已结案**：JOIN `rental_disputes` 且 `status <> 'PENDING'`，未结案的争议一张都不碰。
 * - **失败按行吞掉**：一行失败不中止整轮，否则它会永远排在队头挡住后面的行；认领标记已落，
 *   下一轮不会重复接受同一行（但对象删除失败的对象仍留着 —— 这是可接受的，对象是私有前缀，
 *   不存在对外可见的问题，而重试靠人工排查 `object_removed_at` 非空但对象仍在的键）。
 */

const RETENTION_MS = RENTAL_DISPUTE_EVIDENCE_RETENTION_DAYS * 24 * 60 * 60 * 1000

export type RentalDisputeEvidenceRetentionResult = {
  /** 本轮删除的对象数。 */
  removed: number
  /** 对象删除失败的行数（下一轮人工排查 / 重试）。 */
  failed: number
  /** 本轮没有可处理的行（提前退出）。 */
  skipped: number
}

export async function expireRentalDisputeEvidence(input: {
  db: Db
  storage: Pick<WorkerMediaStorage, 'deleteObject'>
  now: Date
  limit?: number
}): Promise<RentalDisputeEvidenceRetentionResult> {
  const { db, storage, now } = input
  const limit = input.limit ?? 100
  const cutoff = new Date(now.getTime() - RETENTION_MS)

  /*
   * 候选：对象还在（`object_removed_at IS NULL`）、所属争议**已结案**、结案时刻早于 cutoff。
   *
   * 结案时刻取 `handled_at`（RESOLVED）或 `withdrawn_at`（WITHDRAWN）—— 两者互斥，且
   * `rental_disputes` 的 CHECK 保证终态必有一个非空、PENDING 时两者都为 NULL。
   *
   * ⚠️ `d.status <> 'PENDING'` 与 `COALESCE(...) IS NOT NULL` 是**冗余的两道判据**（后者已能
   * 单独挡住 PENDING）：实测删掉前者用例仍全绿。保留它是有意的纵深防御 —— 将来若有人放宽
   * CHECK（例如允许 PENDING 带 `handled_at`），单靠 COALESCE 就会把未结案的证据清掉。
   * 这不是未被覆盖的漏洞，而是「删掉不会立刻有可见后果」的冗余条件，写在这里以免被当作死代码删掉。
   */
  const rows = await db.execute(sql`
    SELECT a.id::text AS id, a.object_key AS object_key
    FROM rental_dispute_attachments a
    JOIN rental_disputes d ON d.id = a.dispute_id
    WHERE a.object_removed_at IS NULL
      AND d.status <> 'PENDING'
      AND COALESCE(d.handled_at, d.withdrawn_at) IS NOT NULL
      AND COALESCE(d.handled_at, d.withdrawn_at) <= ${cutoff}
    ORDER BY a.created_at ASC, a.id ASC
    LIMIT ${limit}
  `)
  const candidates = rowsOf(rows) as { id: string; object_key: string }[]
  const result: RentalDisputeEvidenceRetentionResult = { removed: 0, failed: 0, skipped: 0 }
  if (candidates.length === 0) {
    result.skipped = 1
    return result
  }

  for (const row of candidates) {
    // 认领：只有从「未清」变成「已清」的那一次更新才继续删对象。
    const claimed = await db
      .update(rentalDisputeAttachments)
      .set({ objectRemovedAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(rentalDisputeAttachments.id, row.id),
          isNull(rentalDisputeAttachments.objectRemovedAt),
        ),
      )
      .returning({ id: rentalDisputeAttachments.id })
    if (claimed.length === 0) {
      result.skipped += 1
      continue
    }
    try {
      await storage.deleteObject(row.object_key)
    } catch {
      /*
       * 删对象失败**要放开认领**，下一轮重试 —— 与 `rental-evidence-cleanup` 同口径。
       *
       * 若保留认领（`object_removed_at` 非空），该行就永远出候选，而读侧已按
       * `objectRemovedAt !== null` 返回 `expired:true / url:null` —— 于是「状态说已回收、
       * 对象还在桶里」永久不一致，且没有任何自动补偿（审查 P2-9）。一次瞬时的 S3 故障
       * 不该让对象永久变孤儿。
       */
      await db
        .update(rentalDisputeAttachments)
        .set({ objectRemovedAt: null })
        .where(eq(rentalDisputeAttachments.id, row.id))
        .catch(() => undefined)
      result.failed += 1
      continue
    }
    result.removed += 1
  }
  return result
}

/**
 * `db.execute` 的原始行。bun-sql 可能返回数组，也可能返回 `{ rows }`
 * （与 `jobs/visual-embedding/enqueue.ts` 的同名 helper 同构）。
 */
function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as Record<string, unknown>[]
  }
  return []
}
