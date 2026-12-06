import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  primaryKey as compositeKey,
  index,
  integer,
  pgTable,
  text,
  uuid,
} from 'drizzle-orm/pg-core'
import { primaryKey, timestamps, timestamptz } from './common'
import { users } from './users'

export const nativeAdSlots = pgTable(
  'native_ad_slots',
  {
    ...primaryKey(),
    placement: text('placement', {
      enum: ['feed_card', 'hero_slide', 'intent_strip', 'pc_sidebar'],
    }).notNull(),
    imageObjectKey: text('image_object_key').notNull(),
    title: text('title').notNull(),
    subtitle: text('subtitle').notNull(),
    benefitText: text('benefit_text').notNull(),
    sponsorLabel: text('sponsor_label', {
      enum: ['校内合作 · 推广', '品牌合作', '合作商家', '推广'],
    }).notNull(),
    targetUrl: text('target_url').notNull(),
    dismissible: boolean('dismissible').notNull().default(true),
    status: text('status', { enum: ['DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED'] })
      .notNull()
      .default('DRAFT'),
    priority: integer('priority').notNull().default(0),
    startsAt: timestamptz('starts_at'),
    endsAt: timestamptz('ends_at'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    ...timestamps(),
  },
  (table) => [
    check(
      'native_ad_slots_placement',
      sql`${table.placement} IN ('feed_card', 'hero_slide', 'intent_strip', 'pc_sidebar')`,
    ),
    check('native_ad_slots_title_length', sql`char_length(${table.title}) BETWEEN 1 AND 14`),
    check('native_ad_slots_subtitle_length', sql`char_length(${table.subtitle}) BETWEEN 1 AND 18`),
    check(
      'native_ad_slots_benefit_length',
      sql`char_length(${table.benefitText}) BETWEEN 1 AND 12`,
    ),
    check(
      'native_ad_slots_sponsor_label',
      sql`${table.sponsorLabel} IN ('校内合作 · 推广', '品牌合作', '合作商家', '推广')`,
    ),
    check(
      'native_ad_slots_status',
      sql`${table.status} IN ('DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED')`,
    ),
    check(
      'native_ad_slots_time_order',
      sql`${table.endsAt} IS NULL OR ${table.startsAt} IS NULL OR ${table.endsAt} > ${table.startsAt}`,
    ),
    index('native_ad_slots_active_placement_idx')
      .on(table.placement, table.priority.desc())
      .where(sql`status = 'ACTIVE'`),
  ],
)

export const userAdDismissals = pgTable(
  'user_ad_dismissals',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    adId: uuid('ad_id')
      .notNull()
      .references(() => nativeAdSlots.id, { onDelete: 'cascade' }),
    dismissedAt: timestamptz('dismissed_at').notNull().defaultNow(),
  },
  (table) => [compositeKey({ columns: [table.userId, table.adId] })],
)
