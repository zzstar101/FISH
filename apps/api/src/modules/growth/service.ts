import {
  type GrowthCheckinResponse,
  type GrowthLedgerResponse,
  type GrowthOverview,
  GrowthTierSchema,
} from '@fish/contracts/growth/schema'
import type { Db } from '@fish/db/client'
import {
  computeTier,
  deriveCredit,
  EXP_REWARDS,
  goodRate,
  isFeaturedSeller,
  TIER_MIN_EXP,
} from '@fish/db/growth/credit'
import { activeGrowthRestriction, lockGrowthProfiles, readGrowthClock } from '@fish/db/growth/store'
import { userCosmeticUnlocks, userExpLedger, userGrowthProfiles } from '@fish/db/schema/growth'
import { users } from '@fish/db/schema/users'
import {
  decodePublicId,
  encodePublicId,
  isPublicId,
  PUBLIC_ID_PREFIX,
} from '@fish/shared/public-id'
import { and, desc, eq, sql } from 'drizzle-orm'
import { isCursorTimestamp } from '../listings/cursor'
import { createAppearanceService } from './appearance'
import { GrowthAccountUnavailable } from './errors'
import { grantExp } from './store'

const todaySql = sql<string>`to_char(statement_timestamp() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')`
const yesterdaySql = sql<string>`to_char((statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date - 1, 'YYYY-MM-DD')`
const ledgerTimestamp = sql<string>`to_char(${userExpLedger.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
const refPrefixes = {
  transaction: PUBLIC_ID_PREFIX.transaction,
  rental_order: PUBLIC_ID_PREFIX.rentalOrder,
  review: PUBLIC_ID_PREFIX.review,
} as const

type LedgerCursor = { createdAt: string; id: string }

export function decodeGrowthLedgerCursor(raw: string): LedgerCursor | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const { createdAt, id } = parsed as Record<string, unknown>
  if (
    typeof createdAt !== 'string' ||
    createdAt.startsWith('0000-') ||
    !isCursorTimestamp(createdAt)
  ) {
    return null
  }
  if (!isPublicId(PUBLIC_ID_PREFIX.expLedger, id)) return null
  return { createdAt, id: decodePublicId(PUBLIC_ID_PREFIX.expLedger, id) }
}

function streakBonus(streakDays: number) {
  return streakDays > 0 && streakDays % 7 === 0 ? EXP_REWARDS.CHECKIN_STREAK_BONUS : 0
}

function growthProgress(tier: GrowthOverview['tier'], totalExp: number) {
  const lockedByVerification = tier === 1
  const nextTier = GrowthTierSchema.safeParse(tier + 1)
  const currentTierMinExp = TIER_MIN_EXP[tier]
  const nextTierMinExp = nextTier.success ? TIER_MIN_EXP[nextTier.data] : null
  const progressPercent = lockedByVerification
    ? 0
    : nextTierMinExp === null
      ? 100
      : Math.round(((totalExp - currentTierMinExp) * 100) / (nextTierMinExp - currentTierMinExp))
  return { currentTierMinExp, nextTierMinExp, progressPercent, lockedByVerification }
}

export function createGrowthService(db: Db) {
  return {
    ...createAppearanceService(db),
    async overview(userId: string): Promise<GrowthOverview> {
      const [row] = await db
        .select({
          profile: userGrowthProfiles,
          authStatus: users.authStatus,
          restricted: activeGrowthRestriction(users.id),
          today: todaySql,
          yesterday: yesterdaySql,
          unlockedExtraCodes: sql<string[]>`ARRAY(
          SELECT ${userCosmeticUnlocks.cosmeticCode} FROM ${userCosmeticUnlocks}
          WHERE ${userCosmeticUnlocks.userId} = ${users.id}
          ORDER BY ${userCosmeticUnlocks.cosmeticCode}
        )`,
        })
        .from(users)
        .leftJoin(userGrowthProfiles, eq(userGrowthProfiles.userId, users.id))
        .where(eq(users.id, userId))
      if (!row) throw new Error('Growth user unavailable')

      const { profile, authStatus, restricted, today, yesterday } = row
      const totalExp = profile?.totalExp ?? 0
      const tier = computeTier(authStatus, totalExp)
      const checkedInToday = profile?.lastCheckinDate === today
      const currentStreak =
        checkedInToday || profile?.lastCheckinDate === yesterday ? (profile?.checkinStreak ?? 0) : 0

      const completedCount = profile?.completedTradeCount ?? 0
      // Expiry is time-based, so restrictions must be evaluated at read time even without a write.
      const { creditLevel, fulfillmentRateBp } = deriveCredit(
        {
          completedTradeCount: completedCount,
          faultCancelCount: profile?.faultCancelCount ?? 0,
          upheldDisputeCount: profile?.upheldDisputeCount ?? 0,
        },
        authStatus,
        restricted,
      )

      return {
        tier,
        totalExp,
        ...growthProgress(tier, totalExp),
        credit: {
          level: creditLevel,
          fulfillmentRate: fulfillmentRateBp === null ? null : Math.round(fulfillmentRateBp / 100),
          goodRate: goodRate(profile?.positiveReviewCount ?? 0, profile?.totalReviewCount ?? 0),
          completedCount,
          sampleSufficient: fulfillmentRateBp !== null,
        },
        checkin: {
          checkedInToday,
          streakDays: currentStreak,
          todayRewardExp:
            EXP_REWARDS.DAILY_CHECKIN + streakBonus(currentStreak + (checkedInToday ? 0 : 1)),
        },
        appearance: {
          equippedCardSkin: profile?.equippedCardSkin ?? null,
          equippedAvatarFrame: profile?.equippedAvatarFrame ?? null,
          equippedTitle: profile?.equippedTitle ?? null,
          unlockedExtraCodes: row.unlockedExtraCodes,
        },
        featuredSeller: isFeaturedSeller(tier, creditLevel),
      }
    },

    async checkin(userId: string): Promise<GrowthCheckinResponse> {
      return db.transaction(async (tx) => {
        const growth = (await lockGrowthProfiles(tx, [userId])).get(userId)
        if (growth?.accountStatus !== 'ACTIVE') throw new GrowthAccountUnavailable()
        const { profile } = growth
        // Read the date after waiting for the user and profile locks.
        const day = await readGrowthClock(tx)
        if (profile.lastCheckinDate === day.today) {
          return {
            alreadyCheckedIn: true,
            awardedExp: 0,
            streakBonusExp: 0,
            streakDays: profile.checkinStreak,
            totalExp: profile.totalExp,
            tier: profile.tier,
            leveledUp: false,
            progress: growthProgress(profile.tier, profile.totalExp),
          }
        }
        const streakDays = profile.lastCheckinDate === day.yesterday ? profile.checkinStreak + 1 : 1
        const before = profile.tier
        const daily = await grantExp(
          tx,
          growth,
          {
            sourceType: 'DAILY_CHECKIN',
            deltaExp: EXP_REWARDS.DAILY_CHECKIN,
            idempotencyKey: `checkin:${userId}:${day.today}`,
            refType: 'checkin',
          },
          day,
        )
        const bonus = streakBonus(streakDays)
        const streak =
          bonus === 0
            ? null
            : await grantExp(
                tx,
                growth,
                {
                  sourceType: 'CHECKIN_STREAK_BONUS',
                  deltaExp: bonus,
                  idempotencyKey: `checkin_streak:${userId}:${day.today}`,
                  refType: 'checkin',
                },
                day,
              )
        await tx
          .update(userGrowthProfiles)
          .set({ checkinStreak: streakDays, lastCheckinDate: day.today })
          .where(eq(userGrowthProfiles.userId, userId))
        return {
          alreadyCheckedIn: false,
          awardedExp: daily.awardedExp,
          streakBonusExp: streak?.awardedExp ?? 0,
          streakDays,
          totalExp: profile.totalExp,
          tier: profile.tier,
          leveledUp: profile.tier > before,
          progress: growthProgress(profile.tier, profile.totalExp),
        }
      })
    },

    async ledger(
      userId: string,
      limit: number,
      cursor: LedgerCursor | null,
    ): Promise<GrowthLedgerResponse> {
      const rows = await db
        .select({
          id: userExpLedger.id,
          sourceType: userExpLedger.sourceType,
          deltaExp: userExpLedger.deltaExp,
          balanceAfter: userExpLedger.balanceAfter,
          refType: userExpLedger.refType,
          refId: userExpLedger.refId,
          createdAt: ledgerTimestamp,
        })
        .from(userExpLedger)
        .where(
          and(
            eq(userExpLedger.userId, userId),
            cursor
              ? sql`(${userExpLedger.createdAt}, ${userExpLedger.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(desc(userExpLedger.createdAt), desc(userExpLedger.id))
        .limit(limit + 1)
      const items = rows.slice(0, limit).map((row) => ({
        ...row,
        id: encodePublicId(PUBLIC_ID_PREFIX.expLedger, row.id),
        refId:
          row.refId && row.refType && row.refType in refPrefixes
            ? encodePublicId(refPrefixes[row.refType as keyof typeof refPrefixes], row.refId)
            : null,
      }))
      const anchor = rows.length > limit ? items.at(-1) : undefined
      const nextCursor = anchor
        ? Buffer.from(JSON.stringify({ createdAt: anchor.createdAt, id: anchor.id })).toString(
            'base64url',
          )
        : null
      return { items, nextCursor }
    },
  }
}
