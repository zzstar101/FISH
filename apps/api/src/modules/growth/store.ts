import { reviewAward, tradeAward, verificationAward } from '@fish/db/growth/awards'
import {
  applyExp,
  type GrowthClock,
  type GrowthTransaction,
  type LockedGrowth,
  lockGrowthProfiles,
  readGrowthClock,
  recordCreditEvent,
  refreshCredit,
  refreshReviewCounts,
} from '@fish/db/growth/store'
import { writeNotification } from '../notifications/writer'

export async function grantExp(
  tx: GrowthTransaction,
  growth: LockedGrowth,
  award: Parameters<typeof applyExp>[2],
  clock?: GrowthClock,
) {
  const result = await applyExp(tx, growth, award, clock)
  if (result.toTier > result.fromTier) {
    await writeNotification(tx, {
      userId: growth.userId,
      type: 'GROWTH',
      payload: { growthEvent: 'TIER_UP', fromTier: result.fromTier, toTier: result.toTier },
    })
  }
  return result
}

export async function recordCampusVerification(tx: GrowthTransaction, userId: string) {
  const growth = (await lockGrowthProfiles(tx, [userId])).get(userId)
  if (!growth) return
  await grantExp(tx, growth, verificationAward(userId))
  await refreshCredit(tx, growth)
}

export async function recordTradeCompletion(
  tx: GrowthTransaction,
  source: 'TX_COMPLETED' | 'RENTAL_COMPLETED',
  id: string,
  firstId: string,
  secondId: string,
) {
  const profiles = await lockGrowthProfiles(tx, [firstId, secondId])
  if (profiles.size === 0) return
  const clock = await readGrowthClock(tx)
  for (const [userId, growth] of profiles) {
    await grantExp(
      tx,
      growth,
      tradeAward(source, id, userId, userId === firstId ? secondId : firstId),
      clock,
    )
    await recordCreditEvent(tx, growth, 'completedTradeCount')
  }
}

export async function recordGrowthCreditEvent(
  tx: GrowthTransaction,
  userId: string,
  counter: 'faultCancelCount' | 'upheldDisputeCount',
) {
  const growth = (await lockGrowthProfiles(tx, [userId])).get(userId)
  if (growth) await recordCreditEvent(tx, growth, counter)
}

export async function recordReviewCreation(
  tx: GrowthTransaction,
  transactionId: string,
  authorId: string,
  recipientId: string,
  reviewId: string,
) {
  const profiles = await lockGrowthProfiles(tx, [authorId, recipientId])
  const author = profiles.get(authorId)
  const recipient = profiles.get(recipientId)
  const award = author
    ? await grantExp(tx, author, reviewAward(transactionId, authorId, reviewId))
    : undefined
  if (recipient) await refreshReviewCounts(tx, recipient)
  return award?.awardedExp ?? 0
}

export async function recordReviewDeletion(tx: GrowthTransaction, recipientId: string) {
  const recipient = (await lockGrowthProfiles(tx, [recipientId])).get(recipientId)
  if (recipient) await refreshReviewCounts(tx, recipient)
}
