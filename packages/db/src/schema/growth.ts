import { sql } from 'drizzle-orm'
import {
  check,
  date,
  index,
  integer,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type { CreditLevel, EXP_REWARDS, GrowthTier } from '../growth/credit'
import { createdAt, primaryKey, timestamps, timestamptz } from './common'
import { users } from './users'

export type ExpSource = keyof typeof EXP_REWARDS | 'ADMIN_ADJUST' | 'BACKFILL'
export type ExpRef = 'transaction' | 'rental_order' | 'review' | 'checkin' | 'admin'

export const userGrowthProfiles = pgTable(
  'user_growth_profiles',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    totalExp: integer('total_exp').notNull().default(0),
    tier: smallint('tier').$type<GrowthTier>().notNull().default(1),
    checkinStreak: integer('checkin_streak').notNull().default(0),
    lastCheckinDate: date('last_checkin_date', { mode: 'string' }),
    equippedCardSkin: text('equipped_card_skin'),
    equippedAvatarFrame: text('equipped_avatar_frame'),
    equippedTitle: text('equipped_title'),
    completedTradeCount: integer('completed_trade_count').notNull().default(0),
    faultCancelCount: integer('fault_cancel_count').notNull().default(0),
    upheldDisputeCount: integer('upheld_dispute_count').notNull().default(0),
    positiveReviewCount: integer('positive_review_count').notNull().default(0),
    totalReviewCount: integer('total_review_count').notNull().default(0),
    fulfillmentRateBp: integer('fulfillment_rate_bp'),
    creditLevel: text('credit_level').$type<CreditLevel>().notNull().default('NEW'),
    ...timestamps(),
  },
  (table) => [
    check('user_growth_profiles_exp_nonnegative', sql`${table.totalExp} >= 0`),
    check('user_growth_profiles_tier_range', sql`${table.tier} BETWEEN 1 AND 6`),
    check('user_growth_profiles_streak_nonnegative', sql`${table.checkinStreak} >= 0`),
    check(
      'user_growth_profiles_counts_nonnegative',
      sql`
    ${table.completedTradeCount} >= 0 AND ${table.faultCancelCount} >= 0
    AND ${table.upheldDisputeCount} >= 0 AND ${table.positiveReviewCount} >= 0
    AND ${table.totalReviewCount} >= 0
  `,
    ),
    check(
      'user_growth_profiles_fulfillment_range',
      sql`${table.fulfillmentRateBp} BETWEEN 0 AND 10000`,
    ),
    check(
      'user_growth_profiles_credit_level',
      sql`
    ${table.creditLevel} IN ('NEW', 'NORMAL', 'GOOD', 'HIGH', 'EXCELLENT', 'RESTRICTED')
  `,
    ),
    check(
      'user_growth_profiles_reviews_consistent',
      sql`${table.positiveReviewCount} <= ${table.totalReviewCount}`,
    ),
    check(
      'user_growth_profiles_checkin_consistent',
      sql`(${table.checkinStreak} = 0) = (${table.lastCheckinDate} IS NULL)`,
    ),
  ],
)

export const userExpLedger = pgTable(
  'user_exp_ledger',
  {
    ...primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sourceType: text('source_type').$type<ExpSource>().notNull(),
    deltaExp: integer('delta_exp').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    counterpartyUserId: uuid('counterparty_user_id').references(() => users.id),
    refType: text('ref_type').$type<ExpRef>(),
    refId: uuid('ref_id'),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('user_exp_ledger_idempotency_uq').on(table.idempotencyKey),
    index('user_exp_ledger_user_created_idx').on(
      table.userId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index('user_exp_ledger_pair_month_idx')
      .on(table.userId, table.counterpartyUserId, table.sourceType, table.createdAt)
      .where(sql`${table.counterpartyUserId} IS NOT NULL`),
    check('user_exp_ledger_delta_nonzero', sql`${table.deltaExp} <> 0`),
    check('user_exp_ledger_balance_nonnegative', sql`${table.balanceAfter} >= 0`),
    check(
      'user_exp_ledger_source_type',
      sql`
    ${table.sourceType} IN ('CAMPUS_VERIFY', 'TX_COMPLETED', 'RENTAL_COMPLETED', 'TX_REVIEW_CREATED',
      'DAILY_CHECKIN', 'CHECKIN_STREAK_BONUS', 'ADMIN_ADJUST', 'BACKFILL')
  `,
    ),
  ],
)

export const userCosmeticUnlocks = pgTable(
  'user_cosmetic_unlocks',
  {
    ...primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cosmeticCode: text('cosmetic_code').notNull(),
    unlockSource: text('unlock_source').notNull(),
    unlockedAt: timestamptz('unlocked_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('user_cosmetic_unlocks_user_code_uq').on(table.userId, table.cosmeticCode),
  ],
)
