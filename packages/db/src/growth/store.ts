import { and, eq, gte, inArray, lt, type SQLWrapper, sql } from 'drizzle-orm'
import type { Db } from '../client'
import { ACTIVE_RESTRICTION_WHERE } from '../schema/governance'
import { type ExpRef, type ExpSource, userExpLedger, userGrowthProfiles } from '../schema/growth'
import { transactionReviewImages, transactionReviews } from '../schema/transaction-reviews'
import { transactions } from '../schema/transactions'
import { users } from '../schema/users'
import {
  type AuthStatus,
  type CreditCounts,
  computeTier,
  deriveCredit,
  type GrowthTier,
} from './credit'

export type GrowthTransaction = Parameters<Parameters<Db['transaction']>[0]>[0]
type GrowthProfile = typeof userGrowthProfiles.$inferSelect
type ReviewCounts = Pick<GrowthProfile, 'positiveReviewCount' | 'totalReviewCount'>
export type LockedGrowth = {
  userId: string
  authStatus: AuthStatus
  accountStatus: typeof users.$inferSelect.accountStatus
  profile: GrowthProfile
  created: boolean
}

/** Compatible with the rental account locks and foreign-key checks. */
export function lockGrowthUsers(tx: GrowthTransaction, userIds: readonly string[]) {
  return tx
    .select({ id: users.id, authStatus: users.authStatus, accountStatus: users.accountStatus })
    .from(users)
    .where(inArray(users.id, [...new Set(userIds)]))
    .orderBy(users.id)
    .for('share')
}

export function activeGrowthRestriction(userId: string | SQLWrapper) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM user_restrictions
    WHERE user_id = ${userId} AND type IN ('BAN', 'PUBLISH_RESTRICT')
      AND ${ACTIVE_RESTRICTION_WHERE}
  )`
}

async function hasActiveRestriction(tx: GrowthTransaction, userId: string): Promise<boolean> {
  const [row] = await tx
    .select({ active: activeGrowthRestriction(userId) })
    .from(users)
    .where(eq(users.id, userId))
  return row?.active ?? false
}

// The legacy fallback accepts canonical Crockford TypeIDs backed by RFC-variant UUIDv7.
const typeIdAlphabet = '[0-9a-hjkmnp-tv-z]'
const typeIdSuffix = `[0-7]${typeIdAlphabet}{9}[ef]${typeIdAlphabet}{2}[89abrstv]${typeIdAlphabet}{12}`
const publicReviewKey = `^reviews/usr_${typeIdSuffix}/med_${typeIdSuffix}[.](jpg|png|webp)$`

async function readReviewCounts(tx: GrowthTransaction, userId: string): Promise<ReviewCounts> {
  const [counts] = await tx.execute<ReviewCounts>(sql`
    SELECT (count(*) FILTER (WHERE r.rating = 'POSITIVE'))::int AS "positiveReviewCount",
           count(*)::int AS "totalReviewCount"
    FROM transactions t JOIN transaction_reviews r ON r.transaction_id = t.id
    WHERE t.status = 'COMPLETED' AND ((t.buyer_id = ${userId} AND r.author_id = t.seller_id)
        OR (t.seller_id = ${userId} AND r.author_id = t.buyer_id))
      AND NOT EXISTS (
        SELECT 1 FROM transaction_review_images i
        LEFT JOIN review_moderation_records m ON m.final_key = i.object_key
        LEFT JOIN legacy_media_audit_items l ON l.object_key = i.object_key
        WHERE i.review_id = r.id
          AND CASE
            WHEN m.id IS NOT NULL THEN coalesce(m.settled_decision, m.moderation_decision) <> 'ALLOW'
            WHEN l.id IS NOT NULL THEN (l.audit_status = 'AUDITED' AND l.decision = 'ALLOW') IS NOT TRUE
            ELSE i.object_key !~ ${publicReviewKey}
          END
      )
  `)
  if (!counts) throw new Error('Growth review counts unavailable')
  return {
    positiveReviewCount: Number(counts.positiveReviewCount),
    totalReviewCount: Number(counts.totalReviewCount),
  }
}

async function readSourceCounts(
  tx: GrowthTransaction,
  userId: string,
): Promise<CreditCounts & ReviewCounts> {
  const [counts] = await tx.execute<CreditCounts>(sql`
    SELECT
      (SELECT count(*)::int FROM transactions
       WHERE status = 'COMPLETED' AND (buyer_id = ${userId} OR seller_id = ${userId}))
        + (SELECT count(*)::int FROM rental_orders
           WHERE status = 'COMPLETED' AND (owner_id = ${userId} OR renter_id = ${userId}))
        AS "completedTradeCount",
      (SELECT count(*)::int FROM transactions WHERE cancelled_by = ${userId} AND status = 'CANCELLED')
        + (SELECT count(DISTINCT e.order_id)::int FROM rental_order_events e
           JOIN rental_orders o ON o.id = e.order_id
           WHERE e.actor_id = ${userId} AND e.type = 'CANCELLED'
             AND (o.owner_id = ${userId} OR o.renter_id = ${userId})
             AND o.status = 'CANCELLED' AND o.accepted_at IS NOT NULL)
        AS "faultCancelCount",
      (SELECT count(*)::int FROM disputes WHERE respondent_id = ${userId} AND resolution = 'UPHELD')
        + (SELECT count(*)::int FROM rental_disputes WHERE respondent_id = ${userId} AND resolution = 'UPHELD')
        AS "upheldDisputeCount"
  `)
  if (!counts) throw new Error('Growth credit counts unavailable')
  return {
    completedTradeCount: Number(counts.completedTradeCount),
    faultCancelCount: Number(counts.faultCancelCount),
    upheldDisputeCount: Number(counts.upheldDisputeCount),
    ...(await readReviewCounts(tx, userId)),
  }
}

/** Call after the business mutation. On first write the source already contains that event. */
export async function lockGrowthProfiles(tx: GrowthTransaction, userIds: readonly string[]) {
  const accounts = await lockGrowthUsers(tx, userIds)
  const locked = new Map<string, LockedGrowth>()
  for (const account of accounts) {
    if (account.accountStatus === 'DELETED') continue
    const [created] = await tx
      .insert(userGrowthProfiles)
      .values({ userId: account.id, tier: computeTier(account.authStatus, 0) })
      .onConflictDoNothing({ target: userGrowthProfiles.userId })
      .returning({ userId: userGrowthProfiles.userId })
    const [profile] = await tx
      .select()
      .from(userGrowthProfiles)
      .where(eq(userGrowthProfiles.userId, account.id))
      .for('update')
    if (!profile) throw new Error('Could not lock growth profile')
    const entry = {
      userId: account.id,
      authStatus: account.authStatus,
      accountStatus: account.accountStatus,
      profile,
      created: Boolean(created),
    }
    if (created) {
      await updateCredit(tx, entry, await readSourceCounts(tx, account.id))
    }
    locked.set(account.id, entry)
  }
  return locked
}

export async function lockGrowthProfile(
  tx: GrowthTransaction,
  userId: string,
): Promise<LockedGrowth> {
  const growth = (await lockGrowthProfiles(tx, [userId])).get(userId)
  if (!growth) throw new Error('Growth user unavailable')
  return growth
}

async function updateCredit(
  tx: GrowthTransaction,
  growth: LockedGrowth,
  counts: Partial<CreditCounts & ReviewCounts> = {},
) {
  const credit = deriveCredit(
    { ...growth.profile, ...counts },
    growth.authStatus,
    await hasActiveRestriction(tx, growth.userId),
  )
  const next = { ...counts, ...credit }
  if (Object.entries(next).every(([key, value]) => Reflect.get(growth.profile, key) === value))
    return
  await tx.update(userGrowthProfiles).set(next).where(eq(userGrowthProfiles.userId, growth.userId))
  Object.assign(growth.profile, next)
}

export async function recordCreditEvent(
  tx: GrowthTransaction,
  growth: LockedGrowth,
  counter: keyof CreditCounts,
) {
  if (!growth.created) await updateCredit(tx, growth, { [counter]: growth.profile[counter] + 1 })
}

export async function refreshCredit(tx: GrowthTransaction, growth: LockedGrowth) {
  if (!growth.created) await updateCredit(tx, growth)
}

export async function refreshReviewCounts(tx: GrowthTransaction, growth: LockedGrowth) {
  if (!growth.created) await updateCredit(tx, growth, await readReviewCounts(tx, growth.userId))
}

/** Media decisions can change whether the review contributes to the recipient's rating. */
export async function refreshReviewCountsForMedia(tx: GrowthTransaction, objectKeys: string[]) {
  if (objectKeys.length === 0) return
  const recipients = await tx
    .selectDistinct({
      userId: sql<string>`CASE WHEN ${transactionReviews.authorId} = ${transactions.buyerId}
      THEN ${transactions.sellerId} ELSE ${transactions.buyerId} END`,
    })
    .from(transactionReviewImages)
    .innerJoin(transactionReviews, eq(transactionReviewImages.reviewId, transactionReviews.id))
    .innerJoin(transactions, eq(transactionReviews.transactionId, transactions.id))
    .where(inArray(transactionReviewImages.objectKey, objectKeys))
  const profiles = await lockGrowthProfiles(
    tx,
    recipients.map(({ userId }) => userId),
  )
  for (const growth of profiles.values()) await refreshReviewCounts(tx, growth)
}

type Award = {
  sourceType: ExpSource
  deltaExp: number
  idempotencyKey: string
  refType?: ExpRef
  refId?: string
  counterpartyUserId?: string
}

export type ExpAwardResult = {
  awardedExp: number
  fromTier: GrowthTier
  toTier: GrowthTier
  duplicate?: true
  skippedReason?: 'PAIR_MONTHLY_CAP'
}

export type GrowthClock = {
  now: string
  today: string
  yesterday: string
  monthStart: string
  monthEnd: string
}

/** Capture the Shanghai period and ledger time together after acquiring the growth locks. */
export async function readGrowthClock(tx: GrowthTransaction, at?: string): Promise<GrowthClock> {
  const instant = at === undefined ? sql`statement_timestamp()` : sql`${at}::timestamptz`
  const [clock] = await tx.execute<GrowthClock>(sql`
    SELECT instant::text AS now,
           to_char(local_time, 'YYYY-MM-DD') AS today,
           to_char(local_time::date - 1, 'YYYY-MM-DD') AS yesterday,
           (date_trunc('month', local_time) AT TIME ZONE 'Asia/Shanghai')::text AS "monthStart",
           ((date_trunc('month', local_time) + interval '1 month') AT TIME ZONE 'Asia/Shanghai')::text AS "monthEnd"
    FROM (
      SELECT instant, instant AT TIME ZONE 'Asia/Shanghai' AS local_time
      FROM (SELECT ${instant} AS instant) AS clock
    ) AS shanghai
  `)
  if (!clock) throw new Error('Growth database clock unavailable')
  return {
    now: clock.now,
    today: clock.today,
    yesterday: clock.yesterday,
    monthStart: clock.monthStart,
    monthEnd: clock.monthEnd,
  }
}

/** The profile row lock serializes ledger inserts, balances and the per-pair quota. */
export async function applyExp(
  tx: GrowthTransaction,
  growth: LockedGrowth,
  award: Award,
  clock?: GrowthClock,
): Promise<ExpAwardResult> {
  const { userId, authStatus, profile } = growth
  const fromTier = growth.created && award.sourceType === 'CAMPUS_VERIFY' ? 1 : profile.tier
  const unchanged = { awardedExp: 0, fromTier, toTier: fromTier }
  const [existing] = await tx
    .select({ id: userExpLedger.id })
    .from(userExpLedger)
    .where(eq(userExpLedger.idempotencyKey, award.idempotencyKey))
  if (existing) return { ...unchanged, duplicate: true }

  const awardClock = clock ?? (await readGrowthClock(tx))
  if (award.counterpartyUserId && award.sourceType !== 'BACKFILL') {
    const count = await tx.$count(
      userExpLedger,
      and(
        eq(userExpLedger.userId, userId),
        eq(userExpLedger.counterpartyUserId, award.counterpartyUserId),
        eq(userExpLedger.sourceType, award.sourceType),
        gte(userExpLedger.createdAt, sql`${awardClock.monthStart}::timestamptz`),
        lt(userExpLedger.createdAt, sql`${awardClock.monthEnd}::timestamptz`),
      ),
    )
    if (count >= 2) return { ...unchanged, skippedReason: 'PAIR_MONTHLY_CAP' }
  }

  const totalExp = Math.max(0, profile.totalExp + award.deltaExp)
  const deltaExp = totalExp - profile.totalExp
  if (deltaExp === 0) return unchanged
  const tier = computeTier(authStatus, totalExp)
  const [inserted] = await tx
    .insert(userExpLedger)
    .values({
      ...award,
      userId,
      deltaExp,
      balanceAfter: totalExp,
      createdAt: sql`${awardClock.now}::timestamptz`,
    })
    .onConflictDoNothing({ target: userExpLedger.idempotencyKey })
    .returning({ id: userExpLedger.id })
  if (!inserted) return { ...unchanged, duplicate: true }
  await tx
    .update(userGrowthProfiles)
    .set({ totalExp, tier })
    .where(eq(userGrowthProfiles.userId, userId))
  Object.assign(profile, { totalExp, tier })
  return { awardedExp: deltaExp, fromTier, toTier: tier }
}

export async function recomputeLockedGrowth(tx: GrowthTransaction, growth: LockedGrowth) {
  const [balance] = await tx.execute<{ total: number }>(sql`
    SELECT coalesce(sum(delta_exp), 0)::int AS total FROM user_exp_ledger
    WHERE user_id = ${growth.userId}
  `)
  if (!balance) throw new Error('Growth ledger balance unavailable')
  const tier = computeTier(growth.authStatus, balance.total)
  await updateCredit(tx, growth, await readSourceCounts(tx, growth.userId))
  if (growth.profile.totalExp !== balance.total || growth.profile.tier !== tier) {
    await tx
      .update(userGrowthProfiles)
      .set({ totalExp: balance.total, tier })
      .where(eq(userGrowthProfiles.userId, growth.userId))
    Object.assign(growth.profile, { totalExp: balance.total, tier })
  }
  return growth.profile
}

export function recomputeGrowthProfile(db: Db, userId: string) {
  return db.transaction(async (tx) =>
    recomputeLockedGrowth(tx, await lockGrowthProfile(tx, userId)),
  )
}
