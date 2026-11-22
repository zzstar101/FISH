import type { Db } from '@fish/db/client'
import { rentalHandoverEvidence } from '@fish/db/schema/rental-orders'
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { MediaStorage } from '../uploads/storage'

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
      .returning({ objectKey: rentalHandoverEvidence.objectKey })
    if (!claimed) return 'skipped'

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
    .orderBy(asc(rentalHandoverEvidence.createdAt))
    .limit(100)
  const counts = { removed: 0, failed: 0, skipped: 0 }
  for (const row of rows) {
    const result = await removePendingRentalEvidence(db, storage, row.id)
    counts[result] += 1
  }
  return counts
}
