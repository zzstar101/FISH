import { z } from 'zod'
import {
  ExpLedgerIdSchema,
  RentalOrderIdSchema,
  ReviewIdSchema,
  TransactionIdSchema,
} from '../system/public-id'

export const GrowthTierSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
])
export const CreditLevelSchema = z.enum([
  'NEW',
  'NORMAL',
  'GOOD',
  'HIGH',
  'EXCELLENT',
  'RESTRICTED',
])
const count = z.number().int().nonnegative()
const percent = count.max(100)

export const GrowthAppearanceSchema = z.object({
  equippedCardSkin: z.string().nullable(),
  equippedAvatarFrame: z.string().nullable(),
  equippedTitle: z.string().nullable(),
  unlockedExtraCodes: z.array(z.string()),
})

const tierProgress = z.object({
  currentTierMinExp: count,
  nextTierMinExp: count.nullable(),
  progressPercent: percent,
  lockedByVerification: z.boolean(),
})

export const GrowthOverviewSchema = z.object({
  tier: GrowthTierSchema,
  totalExp: count,
  ...tierProgress.shape,
  credit: z.object({
    level: CreditLevelSchema,
    fulfillmentRate: percent.nullable(),
    goodRate: percent.nullable(),
    completedCount: count,
    sampleSufficient: z.boolean(),
  }),
  checkin: z.object({
    checkedInToday: z.boolean(),
    streakDays: count,
    todayRewardExp: count,
  }),
  appearance: GrowthAppearanceSchema,
  featuredSeller: z.boolean(),
})
export type GrowthOverview = z.infer<typeof GrowthOverviewSchema>

export const GrowthCheckinRequestSchema = z.strictObject({})
export const GrowthCheckinResponseSchema = z.object({
  alreadyCheckedIn: z.boolean(),
  awardedExp: count,
  streakBonusExp: count,
  streakDays: count,
  totalExp: count,
  tier: GrowthTierSchema,
  leveledUp: z.boolean(),
  progress: tierProgress.optional(),
})
export type GrowthCheckinResponse = z.infer<typeof GrowthCheckinResponseSchema>

export const GrowthLedgerQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(256).optional(),
})
export const ExpLedgerItemSchema = z.object({
  id: ExpLedgerIdSchema,
  sourceType: z.enum([
    'CAMPUS_VERIFY',
    'TX_COMPLETED',
    'RENTAL_COMPLETED',
    'TX_REVIEW_CREATED',
    'DAILY_CHECKIN',
    'CHECKIN_STREAK_BONUS',
    'ADMIN_ADJUST',
    'BACKFILL',
  ]),
  deltaExp: z.number().int(),
  balanceAfter: count,
  refType: z.enum(['transaction', 'rental_order', 'review', 'checkin', 'admin']).nullable(),
  refId: z.union([TransactionIdSchema, RentalOrderIdSchema, ReviewIdSchema]).nullable(),
  createdAt: z.iso.datetime(),
})
export const GrowthLedgerResponseSchema = z.object({
  items: z.array(ExpLedgerItemSchema),
  nextCursor: z.string().nullable(),
})
export type GrowthLedgerResponse = z.infer<typeof GrowthLedgerResponseSchema>

export const CompactPassSummarySchema = z.object({
  tier: GrowthTierSchema,
  avatarFrame: z.string(),
  featuredSeller: z.boolean(),
})
export type CompactPassSummary = z.infer<typeof CompactPassSummarySchema>

export const PublicPassSummarySchema = CompactPassSummarySchema.extend({
  cardSkin: z.string(),
  title: z.string(),
  creditLevel: CreditLevelSchema,
  fulfillmentRate: percent.nullable(),
  goodRate: percent.nullable(),
})
export type PublicPassSummary = z.infer<typeof PublicPassSummarySchema>

export const UpdateGrowthAppearanceSchema = z
  .strictObject({
    cardSkin: z.string().nullable().optional(),
    avatarFrame: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
  })
  .refine(
    ({ cardSkin, avatarFrame, title }) =>
      cardSkin !== undefined || avatarFrame !== undefined || title !== undefined,
    '至少提供一项穿戴设置',
  )
export type UpdateGrowthAppearance = z.infer<typeof UpdateGrowthAppearanceSchema>

const cosmetic = z.object({
  code: z.string().min(1).max(80),
  slot: z.enum(['cardSkin', 'avatarFrame', 'title']),
  name: z.string(),
  unlocked: z.boolean(),
  unlockedAt: z.iso.datetime().nullable(),
})
export const GrowthCosmeticsSchema = z.object({
  tier: GrowthTierSchema,
  equipped: GrowthAppearanceSchema,
  items: z.array(
    z.discriminatedUnion('unlockMode', [
      cosmetic.extend({ unlockMode: z.literal('TIER'), requiredTier: GrowthTierSchema }),
      cosmetic.extend({ unlockMode: z.literal('GRANT') }),
    ]),
  ),
})
