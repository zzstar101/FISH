import { CompactPassSummarySchema, PublicPassSummarySchema } from '@fish/contracts/growth/schema'
import { CREDIT_RULES } from '@fish/db/growth/credit'
import { activeGrowthRestriction } from '@fish/db/growth/store'
import { sql } from 'drizzle-orm'

function passColumns(userTable: string) {
  const user = (col: string) => sql`${sql.identifier(userTable)}.${sql.identifier(col)}`
  const verified = sql`${user('auth_status')} = 'VERIFIED'`
  const tier = sql`CASE WHEN ${verified} THEN coalesce(nullif(user_growth_profiles.tier, 1), 2) ELSE 1 END`
  const active = activeGrowthRestriction(user('id'))
  const samples = sql`user_growth_profiles.completed_trade_count + user_growth_profiles.fault_cancel_count + user_growth_profiles.upheld_dispute_count`
  const rate = sql`user_growth_profiles.fulfillment_rate_bp`
  const high = sql`${samples} >= ${CREDIT_RULES.highSamples} AND ${rate} >= ${CREDIT_RULES.highRateBp}`
  return { user, verified, tier, active, samples, rate, high }
}

function compactFields(p: ReturnType<typeof passColumns>) {
  return sql`
    'tier', ${p.tier},
    'avatarFrame', coalesce(user_growth_profiles.equipped_avatar_frame, 'frame_lv' || (${p.tier})::text),
    'featuredSeller', coalesce((${p.tier}) >= ${CREDIT_RULES.featuredTier} AND ${p.high} AND NOT ${p.active}, false)
  `
}

/** Compact list projections return three public values; private credit counters remain in SQL. */
export function compactPassSelect(userTable = 'users') {
  const p = passColumns(userTable)
  return sql`CASE WHEN ${p.user('account_status')} <> 'DELETED'
    THEN jsonb_build_object(${compactFields(p)})::text ELSE 'null' END`
}
export function parseCompactPass(raw: unknown) {
  return raw == null || raw === 'null'
    ? undefined
    : CompactPassSummarySchema.parse(JSON.parse(String(raw)))
}
export const compactPassColumn = compactPassSelect().mapWith(parseCompactPass)

export const publicPassColumn = (() => {
  const p = passColumns('users')
  return sql`jsonb_build_object(
    ${compactFields(p)},
    'cardSkin', coalesce(user_growth_profiles.equipped_card_skin, 'skin_lv' || (${p.tier})::text),
    'title', coalesce(user_growth_profiles.equipped_title, 'title_lv' || (${p.tier})::text),
    'creditLevel', CASE
      WHEN ${p.active} THEN 'RESTRICTED'
      WHEN ${p.rate} IS NULL THEN 'NEW'
      WHEN ${p.samples} >= ${CREDIT_RULES.excellentSamples}
        AND ${p.rate} >= ${CREDIT_RULES.excellentRateBp} AND user_growth_profiles.upheld_dispute_count = 0 THEN 'EXCELLENT'
      WHEN ${p.high} THEN 'HIGH'
      WHEN ${p.verified} AND ${p.rate} >= ${CREDIT_RULES.goodRateBp} THEN 'GOOD'
      ELSE 'NORMAL' END,
    'fulfillmentRate', round(${p.rate} / 100.0),
    'goodRate', CASE WHEN user_growth_profiles.total_review_count >= ${CREDIT_RULES.minSamples}
      THEN round(user_growth_profiles.positive_review_count * 100.0 / user_growth_profiles.total_review_count) END
  )::text`.mapWith((raw: string) => PublicPassSummarySchema.parse(JSON.parse(raw)))
})()
