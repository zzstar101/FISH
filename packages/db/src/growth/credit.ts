export type AuthStatus = 'VERIFIED' | 'UNVERIFIED'
export type GrowthTier = 1 | 2 | 3 | 4 | 5 | 6

export const CREDIT_LEVELS = ['NEW', 'NORMAL', 'GOOD', 'HIGH', 'EXCELLENT', 'RESTRICTED'] as const
export type CreditLevel = (typeof CREDIT_LEVELS)[number]

export const TIER_MIN_EXP = { 1: 0, 2: 0, 3: 250, 4: 600, 5: 1300, 6: 2500 } as const
export const EXP_REWARDS = {
  CAMPUS_VERIFY: 100,
  TX_COMPLETED: 40,
  RENTAL_COMPLETED: 30,
  TX_REVIEW_CREATED: 15,
  DAILY_CHECKIN: 5,
  CHECKIN_STREAK_BONUS: 15,
} as const

export function computeTier(authStatus: AuthStatus, totalExp: number): GrowthTier {
  if (authStatus === 'UNVERIFIED') return 1
  if (totalExp >= TIER_MIN_EXP[6]) return 6
  if (totalExp >= TIER_MIN_EXP[5]) return 5
  if (totalExp >= TIER_MIN_EXP[4]) return 4
  if (totalExp >= TIER_MIN_EXP[3]) return 3
  return 2
}

export const CREDIT_RULES = {
  minSamples: 3,
  highSamples: 5,
  excellentSamples: 10,
  goodRateBp: 8500,
  highRateBp: 9500,
  excellentRateBp: 9800,
  featuredTier: 5,
} as const

export type CreditCounts = {
  completedTradeCount: number
  faultCancelCount: number
  upheldDisputeCount: number
}

export function deriveCredit(
  counts: CreditCounts,
  authStatus: AuthStatus,
  hasActiveRestriction: boolean,
): { creditLevel: CreditLevel; fulfillmentRateBp: number | null } {
  const { completedTradeCount, faultCancelCount, upheldDisputeCount } = counts
  const denominator = completedTradeCount + faultCancelCount + upheldDisputeCount
  const rate =
    denominator < CREDIT_RULES.minSamples
      ? null
      : Math.round((completedTradeCount * 10000) / denominator)
  let creditLevel: CreditLevel = 'NORMAL'
  if (hasActiveRestriction) creditLevel = 'RESTRICTED'
  else if (rate === null) creditLevel = 'NEW'
  else if (
    denominator >= CREDIT_RULES.excellentSamples &&
    rate >= CREDIT_RULES.excellentRateBp &&
    upheldDisputeCount === 0
  )
    creditLevel = 'EXCELLENT'
  else if (denominator >= CREDIT_RULES.highSamples && rate >= CREDIT_RULES.highRateBp)
    creditLevel = 'HIGH'
  else if (authStatus === 'VERIFIED' && rate >= CREDIT_RULES.goodRateBp) creditLevel = 'GOOD'
  return { creditLevel, fulfillmentRateBp: rate }
}

export function goodRate(positiveReviewCount: number, totalReviewCount: number): number | null {
  return totalReviewCount < CREDIT_RULES.minSamples
    ? null
    : Math.round((positiveReviewCount * 100) / totalReviewCount)
}

export function isFeaturedSeller(tier: GrowthTier, creditLevel: CreditLevel): boolean {
  return (
    tier >= CREDIT_RULES.featuredTier && (creditLevel === 'HIGH' || creditLevel === 'EXCELLENT')
  )
}
