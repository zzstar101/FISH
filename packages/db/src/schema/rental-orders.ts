import { sql } from 'drizzle-orm'
import {
  check,
  primaryKey as compositeKey,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { createdAt, primaryKey, timestamps, timestamptz } from './common'
import { listings } from './listings'
import { RENTAL_MAX_DAYS, RENTAL_MIN_DAYS } from './rentals'
import { users } from './users'

export const rentalOrderStatus = pgEnum('rental_order_status', [
  'REQUESTED',
  'ACCEPTED',
  'REJECTED',
  'WITHDRAWN',
  'CANCELLED',
  'EXPIRED',
  'IN_USE',
  'COMPLETED',
])

/**
 * 到期提醒类型（#711 RNT-07）。与 `rental_order_event_type` 分开：提醒不是订单里程碑，
 * 不参与聊天卡投递（见 `rental_order_reminders` 的注释）。
 */
export const rentalReminderKind = pgEnum('rental_reminder_kind', ['RETURN_DUE', 'RETURN_OVERDUE'])

export const rentalOrderEventType = pgEnum('rental_order_event_type', [
  'REQUESTED',
  'ACCEPTED',
  'REJECTED',
  'WITHDRAWN',
  'CANCELLED',
  'EXPIRED',
  'TERMS_RECONFIRMED',
  'PICKUP_CONFIRMED',
  'PICKUP_COMPLETED',
  'PICKUP_BLOCKED',
  'RETURN_STARTED',
  'RETURN_CONFIRMED',
  'RETURN_COMPLETED',
])

export const rentalOrders = pgTable(
  'rental_orders',
  {
    ...primaryKey(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    renterId: uuid('renter_id')
      .notNull()
      .references(() => users.id),
    clientRequestId: uuid('client_request_id').notNull(),
    requestedTermsVersion: integer('requested_terms_version').notNull(),
    status: rentalOrderStatus('status').notNull().default('REQUESTED'),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDateExclusive: date('end_date_exclusive', { mode: 'string' }).notNull(),
    titleSnapshot: text('title_snapshot').notNull(),
    termsVersion: integer('terms_version').notNull(),
    dailyPriceCents: integer('daily_price_cents').notNull(),
    rentCents: integer('rent_cents').notNull(),
    depositCents: integer('deposit_cents').notNull(),
    rules: text('rules'),
    minDays: integer('min_days').notNull(),
    maxDays: integer('max_days').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    acceptedAt: timestamptz('accepted_at'),
    // RNT-04 writes this under the same Listing → order lock when first pickup is confirmed.
    firstPickupConfirmedAt: timestamptz('first_pickup_confirmed_at'),
    returnStartedAt: timestamptz('return_started_at'),
    returnedAt: timestamptz('returned_at'),
    ...timestamps(),
  },
  (table) => [
    unique('rental_orders_renter_request_uq').on(table.renterId, table.clientRequestId),
    unique('rental_orders_id_listing_uq').on(table.id, table.listingId),
    index('rental_orders_renter_id_idx').on(table.renterId, table.id.desc()),
    index('rental_orders_owner_id_idx').on(table.ownerId, table.id.desc()),
    index('rental_orders_listing_status_idx').on(table.listingId, table.status),
    uniqueIndex('rental_orders_item_in_custody_uq')
      .on(table.listingId)
      .where(sql`${table.firstPickupConfirmedAt} IS NOT NULL AND ${table.returnedAt} IS NULL`),
    check(
      'rental_orders_handover_chronology',
      sql`
      (${table.returnStartedAt} IS NULL OR (${table.firstPickupConfirmedAt} IS NOT NULL AND ${table.returnStartedAt} >= ${table.firstPickupConfirmedAt}))
      AND (${table.returnedAt} IS NULL OR (${table.returnStartedAt} IS NOT NULL AND ${table.returnedAt} >= ${table.returnStartedAt}))
    `,
    ),
    check('rental_orders_distinct_parties', sql`${table.ownerId} <> ${table.renterId}`),
    check(
      'rental_orders_positive_versions',
      sql`${table.requestedTermsVersion} >= 1 AND ${table.termsVersion} >= ${table.requestedTermsVersion}`,
    ),
    check(
      'rental_orders_duration',
      sql`${table.minDays} >= ${sql.raw(String(RENTAL_MIN_DAYS))}
        AND ${table.maxDays} <= ${sql.raw(String(RENTAL_MAX_DAYS))}
        AND ${table.endDateExclusive} - ${table.startDate} BETWEEN ${table.minDays} AND ${table.maxDays}`,
    ),
    check(
      'rental_orders_amounts',
      sql`${table.dailyPriceCents} >= 0 AND ${table.depositCents} >= 0
        AND ${table.rentCents} = ${table.dailyPriceCents}::bigint * (${table.endDateExclusive} - ${table.startDate})`,
    ),
    check('rental_orders_expiry', sql`${table.expiresAt} > ${table.createdAt}`),
  ],
)

export const rentalDateOccupancies = pgTable(
  'rental_date_occupancies',
  {
    listingId: uuid('listing_id').notNull(),
    rentalDate: date('rental_date', { mode: 'string' }).notNull(),
    orderId: uuid('order_id').notNull(),
  },
  (table) => [
    compositeKey({
      name: 'rental_date_occupancies_pk',
      columns: [table.listingId, table.rentalDate],
    }),
    foreignKey({
      name: 'rental_date_occupancies_order_listing_fk',
      columns: [table.orderId, table.listingId],
      foreignColumns: [rentalOrders.id, rentalOrders.listingId],
    }),
    index('rental_date_occupancies_order_idx').on(table.orderId),
  ],
)

export const rentalOrderEvents = pgTable(
  'rental_order_events',
  {
    ...primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => rentalOrders.id),
    actorId: uuid('actor_id').references(() => users.id),
    blockedByOrderId: uuid('blocked_by_order_id').references(() => rentalOrders.id),
    type: rentalOrderEventType('type').notNull(),
    termsVersion: integer('terms_version').notNull(),
    // Pending until the messaging projection commits. Failed attempts move this time forward.
    messagingAvailableAt: timestamptz('messaging_available_at').defaultNow(),
    createdAt: createdAt(),
  },
  (table) => [
    index('rental_order_events_order_id_idx').on(table.orderId, table.id),
    index('rental_order_events_messaging_due_idx')
      .on(table.messagingAvailableAt, table.id)
      .where(sql`${table.messagingAvailableAt} IS NOT NULL`),
    unique('rental_order_events_pickup_block_uq').on(table.orderId, table.blockedByOrderId),
  ],
)

export type RentalOrderRow = typeof rentalOrders.$inferSelect

export const rentalHandoverPhase = pgEnum('rental_handover_phase', ['PICKUP', 'RETURN'])

export const rentalHandoverConfirmations = pgTable(
  'rental_handover_confirmations',
  {
    orderId: uuid('order_id')
      .notNull()
      .references(() => rentalOrders.id),
    phase: rentalHandoverPhase('phase').notNull(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (table) => [
    compositeKey({
      name: 'rental_handover_confirmations_pk',
      columns: [table.orderId, table.phase, table.actorId],
    }),
  ],
)

export const rentalHandoverEvidence = pgTable(
  'rental_handover_evidence',
  {
    ...primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => rentalOrders.id),
    phase: rentalHandoverPhase('phase').notNull(),
    uploaderId: uuid('uploader_id')
      .notNull()
      .references(() => users.id),
    objectKey: text('object_key').notNull().unique(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    contentDigest: text('content_digest').notNull(),
    // A durable reservation precedes the storage write. Only registered objects can be read.
    uploadedAt: timestamptz('uploaded_at'),
    cleanupRequestedAt: timestamptz('cleanup_requested_at'),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('rental_handover_evidence_digest_uq')
      .on(table.orderId, table.phase, table.uploaderId, table.contentDigest)
      .where(sql`${table.uploadedAt} IS NOT NULL`),
    check('rental_handover_evidence_digest_format', sql`${table.contentDigest} ~ '^[0-9a-f]{64}$'`),
    check(
      'rental_handover_evidence_mime',
      sql`${table.mimeType} IN ('image/jpeg','image/png','image/webp')`,
    ),
    check('rental_handover_evidence_size', sql`${table.sizeBytes} BETWEEN 1 AND 5242880`),
    check(
      'rental_handover_evidence_cleanup_state',
      sql`${table.uploadedAt} IS NULL OR ${table.cleanupRequestedAt} IS NULL`,
    ),
  ],
)

/**
 * 租赁到期提醒台账（#711 RNT-07）。
 *
 * ## 为什么需要一张表，而不是「扫到就写通知」
 *
 * `notifications` **没有唯一约束**（见 `notifications.ts`），所以「这单今天提醒过了吗」
 * 无法在通知表上判定。提醒是**周期扫描**派生的（worker 每轮都会把到期的单筛出来），
 * 没有台账就会每轮重复推一条。唯一约束 `(order_id, kind, reminder_date, recipient_id)`
 * 让「插入成功才写通知」成为原子判据：并发扫描 / 失败重试 / 多 worker 同时跑都只写一条。
 *
 * ## 为什么 `recipient_id` 在台账里而不是只写通知
 *
 * 到期提醒是**双方各一条**（出租人要收回、承租人该归还）。`(order_id, kind, date)` 只建
 * 一条的话，第二轮扫描会认为「这单今天提醒过了」，另一方的通知就永远补不上。
 *
 * ## 为什么单独一张表而不是给 `rental_order_events` 加行
 *
 * 事件表驱动聊天系统卡与站内通知（`messaging.ts` 的投递队列），而提醒**不是订单里程碑**：
 * 它不改状态、也不该在聊天里留一条「卡片」。混进去会让 `rental_order_events` 的
 * 「按序投递」语义被无状态的事件污染。
 *
 * `reminder_date` 是**上海自然日**（与租期同口径）：逾期提醒按天一条，跨日即可再提醒一次。
 */
export const rentalOrderReminders = pgTable(
  'rental_order_reminders',
  {
    ...primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => rentalOrders.id, { onDelete: 'cascade' }),
    kind: rentalReminderKind('kind').notNull(),
    /** 上海自然日（`YYYY-MM-DD`）；与 `kind` 一起决定「这一天提醒过没有」。 */
    reminderDate: date('reminder_date', { mode: 'string' }).notNull(),
    recipientId: uuid('recipient_id')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (table) => [
    // 幂等的唯一判据：同一单 + 同一类型 + 同一天 + 同一收件人只提醒一次。
    unique('rental_order_reminders_dedup_uq').on(
      table.orderId,
      table.kind,
      table.reminderDate,
      table.recipientId,
    ),
    // 扫描按订单聚合（排查「这单提醒了几次」），也覆盖级联删除。
    index('rental_order_reminders_order_idx').on(table.orderId, table.reminderDate),
  ],
)

export type RentalOrderReminderRow = typeof rentalOrderReminders.$inferSelect
