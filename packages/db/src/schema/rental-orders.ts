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

export const rentalOrderEventType = pgEnum('rental_order_event_type', [
  'REQUESTED',
  'ACCEPTED',
  'REJECTED',
  'WITHDRAWN',
  'CANCELLED',
  'EXPIRED',
  'TERMS_RECONFIRMED',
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
    ...timestamps(),
  },
  (table) => [
    unique('rental_orders_renter_request_uq').on(table.renterId, table.clientRequestId),
    unique('rental_orders_id_listing_uq').on(table.id, table.listingId),
    index('rental_orders_renter_id_idx').on(table.renterId, table.id.desc()),
    index('rental_orders_owner_id_idx').on(table.ownerId, table.id.desc()),
    index('rental_orders_listing_status_idx').on(table.listingId, table.status),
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
    type: rentalOrderEventType('type').notNull(),
    termsVersion: integer('terms_version').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('rental_order_events_order_id_idx').on(table.orderId, table.id)],
)

export type RentalOrderRow = typeof rentalOrders.$inferSelect
