import { and, gt, ne, sql } from 'drizzle-orm'
import { createDb, type Db } from './client'
import { reviewAward, tradeAward, verificationAward } from './growth/awards'
import { TIER_MIN_EXP } from './growth/credit'
import { applyExp, lockGrowthProfiles, recomputeLockedGrowth } from './growth/store'
import { users } from './schema/users'

function phaseOneExpFloor(sales: number) {
  if (sales >= 50) return TIER_MIN_EXP[6]
  if (sales >= 25) return TIER_MIN_EXP[5]
  if (sales >= 10) return TIER_MIN_EXP[4]
  if (sales >= 3) return TIER_MIN_EXP[3]
  return TIER_MIN_EXP[2]
}

/**
 * Keep the original cutover across retries. A post-cutover trade without a ledger row
 * can be a legitimate quota skip and must not be treated as an unprocessed historical trade.
 */
const CUTOVER_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

export async function backfillGrowth(
  db: Db,
  cutover: string,
  preserveTierThrough = cutover,
): Promise<number> {
  if (!CUTOVER_FORMAT.test(cutover) || !CUTOVER_FORMAT.test(preserveTierThrough)) {
    throw new Error('成长回填需要带时区的 ISO 时间')
  }
  // Compare and bind in PostgreSQL so a database cutover keeps its full microsecond precision.
  const [range] = await db.execute<{ invalid: boolean; extended: boolean }>(sql`
    SELECT ${preserveTierThrough}::timestamptz < ${cutover}::timestamptz AS invalid,
           ${preserveTierThrough}::timestamptz > ${cutover}::timestamptz AS extended
  `)
  if (!range || range.invalid) {
    throw new Error('一期等级保底的截止时刻须晚于或等于成长写入的切换时刻')
  }
  let processed = 0
  let cursor: string | undefined
  for (;;) {
    const accounts = await db
      .select({ id: users.id })
      .from(users)
      .where(and(ne(users.accountStatus, 'DELETED'), cursor ? gt(users.id, cursor) : undefined))
      .orderBy(users.id)
      .limit(100)
    if (accounts.length === 0) return processed
    for (const { id: userId } of accounts) {
      const applied = await db.transaction(async (tx) => {
        const growth = (await lockGrowthProfiles(tx, [userId])).get(userId)
        if (!growth) return false
        await recomputeLockedGrowth(tx, growth)
        if (growth.authStatus === 'VERIFIED') {
          await applyExp(tx, growth, verificationAward(userId))
        }

        const sales = await tx.execute<{ id: string; other_id: string }>(sql`
          SELECT id, CASE WHEN buyer_id = ${userId} THEN seller_id ELSE buyer_id END AS other_id
          FROM transactions WHERE status = 'COMPLETED' AND completed_at < ${cutover}::timestamptz
            AND (buyer_id = ${userId} OR seller_id = ${userId})
          ORDER BY completed_at, id
        `)
        for (const sale of sales) {
          await applyExp(tx, growth, {
            ...tradeAward('TX_COMPLETED', sale.id, userId, sale.other_id),
            sourceType: 'BACKFILL',
          })
        }

        const rentals = await tx.execute<{ id: string; other_id: string }>(sql`
          SELECT id, CASE WHEN owner_id = ${userId} THEN renter_id ELSE owner_id END AS other_id
          FROM rental_orders WHERE status = 'COMPLETED' AND returned_at < ${cutover}::timestamptz
            AND (owner_id = ${userId} OR renter_id = ${userId})
          ORDER BY returned_at, id
        `)
        for (const rental of rentals) {
          await applyExp(tx, growth, {
            ...tradeAward('RENTAL_COMPLETED', rental.id, userId, rental.other_id),
            sourceType: 'BACKFILL',
          })
        }

        const reviews = await tx.execute<{ id: string; transaction_id: string }>(sql`
          SELECT id, transaction_id FROM transaction_reviews
          WHERE author_id = ${userId} AND created_at < ${cutover}::timestamptz
          ORDER BY created_at, id
        `)
        for (const review of reviews) {
          await applyExp(tx, growth, reviewAward(review.transaction_id, userId, review.id))
        }

        // The old UI used completed sale counts. Preserve that tier with a one-time
        // ledger adjustment when the new weights would leave the user below its floor.
        if (growth.authStatus === 'VERIFIED') {
          const [additionalSales] = range.extended
            ? await tx.execute<{ count: number }>(sql`
                SELECT count(*)::int AS count FROM transactions
                WHERE status = 'COMPLETED' AND completed_at >= ${cutover}::timestamptz
                  AND completed_at < ${preserveTierThrough}::timestamptz AND (buyer_id = ${userId} OR seller_id = ${userId})
              `)
            : []
          const floor = phaseOneExpFloor(sales.length + (additionalSales?.count ?? 0))
          if (growth.profile.totalExp < floor) {
            await applyExp(tx, growth, {
              sourceType: 'BACKFILL',
              deltaExp: floor - growth.profile.totalExp,
              idempotencyKey: `phase1_tier:${userId}:${floor}`,
            })
          }
        }
        return true
      })
      if (applied) processed++
      cursor = userId
    }
  }
}

if (import.meta.main) {
  const databaseUrl = process.env.DATABASE_URL
  const [, , rawCutover, rawPreserveTierThrough] = process.argv
  if (!databaseUrl) throw new Error('缺少 DATABASE_URL')
  if (!rawCutover) {
    throw new Error(
      '用法：bun run db:backfill-growth <成长写入切换时间> [一期等级保底截止时间]（ISO，带时区）',
    )
  }
  const db = createDb(databaseUrl)
  try {
    const count = await backfillGrowth(db, rawCutover, rawPreserveTierThrough)
    console.log(`[growth] 已校准 ${count} 个用户的成长档案`)
  } finally {
    await db.$client.close()
  }
}
