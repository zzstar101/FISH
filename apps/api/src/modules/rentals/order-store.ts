import {
  addRentalDays,
  RENTAL_REQUEST_TTL_HOURS,
  type RentalAvailability,
  type RentalAvailabilityChange,
  type RentalAvailabilityChangeResult,
  type RentalAvailabilityQuery,
  type RentalOrder,
  type RentalOrderList,
  type RentalOrderListQuery,
  type RentalOrderTerms,
  type RentalOwnerAvailability,
  type RentalRequestInput,
  rentalDays,
} from '@fish/contracts/rentals/orders'
import type { RentalErrorCode } from '@fish/contracts/rentals/schema'
import type { Db } from '@fish/db/client'
import { userRestrictions } from '@fish/db/schema/governance'
import { listings } from '@fish/db/schema/listings'
import {
  type RentalOrderRow,
  rentalDateOccupancies,
  rentalOrderEvents,
  rentalOrders,
} from '@fish/db/schema/rental-orders'
import { rentalPausedDates, rentalTerms } from '@fish/db/schema/rentals'
import { users } from '@fish/db/schema/users'
import { decodePublicId, encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { createSqlBlockStore } from '../blocks/store'
import { tryLockUserWrites } from '../governance/lock'
import { ACTIVE_RESTRICTION_WHERE } from '../governance/store'
import { recordGrowthCreditEvent } from '../growth/store'
import { unavailableRentalDates } from './availability'

type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0]
type RentalListing = typeof listings.$inferSelect
type EventType = typeof rentalOrderEvents.$inferInsert.type
type Action =
  | { type: 'reject' }
  | { type: 'withdraw' }
  | { type: 'cancel' }
  | { type: 'accept'; termsVersion: number }
  | { type: 'reconfirm'; termsVersion: number }

export class RentalOrderError extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 422 | 503,
    /**
     * 收窄到契约的 `RentalErrorCodeSchema`（#707 审查 D2）：裸 `string` 会让「客户端按 code
     * 分支」这件事在类型层完全失效，新增/拼错一个码也不会有任何检查。
     */
    readonly code: RentalErrorCode,
    message: string,
  ) {
    super(message)
  }
}

const orderNotFound = () =>
  new RentalOrderError(404, 'RENTAL_ORDER_NOT_FOUND', '租赁订单不存在或不可见')
const rentalNotFound = () => new RentalOrderError(404, 'RENTAL_NOT_FOUND', '出租商品不存在或不可见')
const termsChanged = () =>
  new RentalOrderError(409, 'RENTAL_TERMS_CHANGED', '出租条款已更新，请查看最新条款后重试')
const dateOccupied = () =>
  new RentalOrderError(409, 'RENTAL_DATES_OCCUPIED', '所选日期已有其他订单占用')
const datePaused = () =>
  new RentalOrderError(409, 'RENTAL_DATES_OCCUPIED', '该预约包含暂停出租日期，请恢复档期后再接单')
const requestExpired = () => new RentalOrderError(409, 'RENTAL_REQUEST_EXPIRED', '预约申请已过期')
const invalidStatus = () =>
  new RentalOrderError(409, 'RENTAL_ORDER_STATUS_CONFLICT', '当前订单状态无法执行此操作')

const currentTermsColumns = {
  dailyPriceCents: listings.priceCents,
  depositCents: rentalTerms.depositCents,
  rules: rentalTerms.rules,
  minDays: rentalTerms.minDays,
  maxDays: rentalTerms.maxDays,
  termsVersion: rentalTerms.termsVersion,
}
const listingOwnerColumn = { ownerId: listings.sellerId }
const elapsed = sql<boolean>`${rentalOrders.status} = 'REQUESTED' AND ${rentalOrders.expiresAt} <= statement_timestamp()`

function isPublicRental(listing: RentalListing): boolean {
  return (
    listing.listingType === 'RENTAL' &&
    listing.category === 'DIGITAL' &&
    listing.status === 'ACTIVE' &&
    listing.moderationStatus === 'APPROVED' &&
    listing.governanceDelistedAt === null
  )
}

function assertBookable(
  listing: RentalListing,
  terms: RentalOrderTerms | undefined,
): RentalOrderTerms {
  if (!isPublicRental(listing) || !terms) {
    throw new RentalOrderError(409, 'RENTAL_NOT_BOOKABLE', '该商品当前无法预约')
  }
  return terms
}

function toOrder(
  order: RentalOrderRow,
  actorId: string,
  listingTerms?: RentalOrderTerms | null,
  expired = false,
): RentalOrder {
  const { termsVersion, dailyPriceCents, depositCents, rules, minDays, maxDays } = order
  return {
    id: encodePublicId(PUBLIC_ID_PREFIX.rentalOrder, order.id),
    listingId: encodePublicId(PUBLIC_ID_PREFIX.listing, order.listingId),
    title: order.titleSnapshot,
    ownerId: encodePublicId(PUBLIC_ID_PREFIX.user, order.ownerId),
    renterId: encodePublicId(PUBLIC_ID_PREFIX.user, order.renterId),
    role: order.ownerId === actorId ? 'owner' : 'renter',
    status: order.status,
    startDate: order.startDate,
    endDateExclusive: order.endDateExclusive,
    rentCents: order.rentCents,
    terms: { termsVersion, dailyPriceCents, depositCents, rules, minDays, maxDays },
    currentTerms:
      order.status === 'REQUESTED' &&
      !expired &&
      listingTerms &&
      listingTerms.termsVersion !== termsVersion
        ? listingTerms
        : null,
    expiresAt: order.expiresAt.toISOString(),
    requestExpired: expired || order.status === 'EXPIRED',
    createdAt: order.createdAt.toISOString(),
    acceptedAt: order.acceptedAt?.toISOString() ?? null,
    canCancel: order.status === 'ACCEPTED' && order.firstPickupConfirmedAt === null,
  }
}

const PARTY_LOCK_BUSY = Symbol('rental party lock busy')

async function withRentalWrite<T>(
  db: Db,
  run: (tx: Transaction) => Promise<T | typeof PARTY_LOCK_BUSY>,
  signal?: AbortSignal,
): Promise<T> {
  const deadline = performance.now() + 10_000
  while (!signal?.aborted && performance.now() < deadline) {
    const result = await db.transaction(run)
    if (result !== PARTY_LOCK_BUSY) return result
    await Bun.sleep(Math.max(0, Math.min(40, deadline - performance.now())))
  }
  throw new RentalOrderError(503, 'USER_GUARD_BUSY', '操作繁忙，请稍后重试')
}

async function lockParties(tx: Transaction, actorId: string, otherId: string) {
  const partyIds = [...new Set([actorId, otherId])].sort()
  // guard.publish holds this lock in a separate pool while using the business pool.
  // Release the transaction on contention so waiters cannot exhaust that pool.
  for (const userId of partyIds) {
    const [lock] = await tx.execute<{ locked: boolean }>(tryLockUserWrites(userId))
    if (!lock?.locked) return PARTY_LOCK_BUSY
  }

  // Account deletion also locks the user before updating any listings.
  return tx
    .select({ id: users.id, status: users.accountStatus, authStatus: users.authStatus })
    .from(users)
    .where(inArray(users.id, partyIds))
    .orderBy(users.id)
    .for('share')
}

async function assertEligible(
  tx: Transaction,
  accounts: Exclude<Awaited<ReturnType<typeof lockParties>>, symbol>,
  partyIds: string[],
) {
  if (
    partyIds.some(
      (id) =>
        !accounts.some(
          (row) => row.id === id && row.status === 'ACTIVE' && row.authStatus === 'VERIFIED',
        ),
    )
  ) {
    throw new RentalOrderError(
      403,
      'RENTAL_NOT_ELIGIBLE',
      '租赁操作要求账号可用且已通过教育邮箱认证',
    )
  }
  const [restriction] = await tx
    .select({ id: userRestrictions.id })
    .from(userRestrictions)
    .where(and(inArray(userRestrictions.userId, partyIds), ACTIVE_RESTRICTION_WHERE))
    .limit(1)
  if (restriction)
    throw new RentalOrderError(403, 'USER_RESTRICTED', '账号受限，当前无法操作租赁订单')
}

/**
 * 清理类动作（`withdraw` / `cancel`）的准入：只要账号**可用**。
 *
 * 为什么不复用 `assertEligible`：那一层额外要求「教育邮箱认证 + 无任何治理限制」，是为**新增
 * 占用**设的门 —— 发布、接单会让别人的档期被占。而撤回自己的申请、取消自己的单是**释放**
 * 占用；被限制发布的用户恰恰更需要能把自己留下的申请清掉。否则订单停在原状、对方档期被永久
 * 占着，谁都动不了（审查实测：`PUBLISH_RESTRICT` 的承租人撤回自己的 REQUESTED 单 → 403，
 * 两行占用不释放）。
 *
 * 账号非 `ACTIVE`（如注销去标识化中）仍要拦：此时用户已不可代表自己操作任何业务对象。
 */
async function assertAccountUsable(
  accounts: Exclude<Awaited<ReturnType<typeof lockParties>>, symbol>,
  partyIds: string[],
) {
  if (partyIds.some((id) => !accounts.some((row) => row.id === id && row.status === 'ACTIVE'))) {
    throw new RentalOrderError(403, 'RENTAL_NOT_ELIGIBLE', '账号当前不可用')
  }
}

// RNT-04 and other writers must also take the Listing lock before locking the order.
export async function lockRentalListing(tx: Transaction, listingId: string) {
  const [listing] = await tx.select().from(listings).where(eq(listings.id, listingId)).for('update')
  if (listing?.listingType !== 'RENTAL') throw rentalNotFound()
  return listing
}

export async function lockRentalOrder(tx: Transaction, orderId: string) {
  const [order] = await tx
    .select()
    .from(rentalOrders)
    .where(eq(rentalOrders.id, orderId))
    .for('update')
  if (!order) throw orderNotFound()
  return order
}

async function readTerms(tx: Transaction, listingId: string) {
  const [terms] = await tx
    .select(currentTermsColumns)
    .from(rentalTerms)
    .innerJoin(listings, eq(listings.id, rentalTerms.listingId))
    .where(eq(rentalTerms.listingId, listingId))
  return terms
}

/**
 * 读「现在 + 上海自然日」。
 *
 * 导出仅为测试可断言：`AT TIME ZONE` 若被改成 `UTC`，只有真正调用这个函数才能发现
 * （审查 T1：针对 SQL 字面量的用例测的是 Postgres 而不是本仓代码）。
 */
export async function readRentalClock(tx: Transaction) {
  // Evaluate after all row-lock waits. PostgreSQL now() would use the transaction start.
  return readRentalClockAt(tx, null)
}

/**
 * `readRentalClock` 的可注入版本：`at === null` 用 `clock_timestamp()`（生产路径），
 * 否则用给定瞬间。导出只为让「上海 vs UTC 自然日」这条能被**确定性地**测到 ——
 * 直接断言 `readRentalClock` 的话，用例只在 UTC 16:00 之后才敏感（一天里 2/3 时间假绿）。
 */
export async function readRentalClockAt(tx: Transaction, at: Date | null) {
  const result = await tx.execute<{ today: string; epochMs: string }>(sql`
    SELECT to_char(instant AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS today,
           (extract(epoch FROM instant) * 1000)::text AS "epochMs"
    FROM (SELECT ${at === null ? sql`clock_timestamp()` : sql`${at}::timestamptz`} AS instant) AS clock
  `)
  const [clock] = result
  if (!clock) throw new Error('Could not read the rental database clock')
  return { today: clock.today, now: new Date(Number(clock.epochMs)) }
}

function priceFor(
  range: { startDate: string; endDateExclusive: string },
  terms: RentalOrderTerms,
  today: string,
) {
  if (range.startDate < today) {
    throw new RentalOrderError(422, 'RENTAL_DATE_PASSED', '取物日期不能早于今天')
  }
  const days = rentalDays(range.startDate, range.endDateExclusive)
  if (days < terms.minDays || days > terms.maxDays) {
    throw new RentalOrderError(422, 'RENTAL_DURATION_INVALID', '所选租期超出商品当前允许范围')
  }
  return days * terms.dailyPriceCents
}

function unavailableRange(listingId: string, range: RentalAvailabilityQuery) {
  return unavailableRentalDates(
    sql`${listingId}::uuid`,
    sql`${range.startDate}::date`,
    sql`${range.endDateExclusive}::date`,
  )
}

async function assertRentalDatesAvailable(
  tx: Transaction,
  listingId: string,
  range: RentalAvailabilityQuery,
  viewer: 'renter' | 'owner',
) {
  const [unavailable] = await tx.execute<{ booked: boolean }>(
    sql`SELECT booked FROM (${unavailableRange(listingId, range)}) AS unavailable
      ORDER BY booked DESC LIMIT 1`,
  )
  if (!unavailable) return
  if (viewer === 'renter') {
    throw new RentalOrderError(409, 'RENTAL_DATES_OCCUPIED', '所选日期已不可租，请重新选日期')
  }
  throw unavailable.booked ? dateOccupied() : datePaused()
}

function assertManageableRental(listing: RentalListing, actorId: string) {
  if (listing.sellerId !== actorId) throw rentalNotFound()
  if (
    listing.category !== 'DIGITAL' ||
    (listing.status !== 'ACTIVE' && listing.status !== 'OFFLINE') ||
    listing.moderationStatus !== 'APPROVED' ||
    listing.governanceDelistedAt !== null
  ) {
    throw new RentalOrderError(409, 'RENTAL_NOT_BOOKABLE', '当前无法管理可租日期')
  }
}

export async function addEvent(
  tx: Transaction,
  order: RentalOrderRow,
  type: EventType,
  actorId: string | null,
  now: Date,
) {
  await tx.insert(rentalOrderEvents).values({
    orderId: order.id,
    actorId,
    type,
    termsVersion: order.termsVersion,
    createdAt: now,
  })
}

export async function updateOrder(
  tx: Transaction,
  order: RentalOrderRow,
  values: Partial<typeof rentalOrders.$inferInsert>,
  event: EventType,
  actorId: string | null,
  now: Date,
) {
  const [updated] = await tx
    .update(rentalOrders)
    .set({ ...values, updatedAt: now })
    .where(eq(rentalOrders.id, order.id))
    .returning()
  if (!updated) throw new Error('Locked rental order disappeared')
  await addEvent(tx, updated, event, actorId, now)
  return updated
}

export async function findVisibleRentalOrder(
  db: Db | Transaction,
  actorId: string,
  orderId: string,
) {
  const [order] = await db
    .select()
    .from(rentalOrders)
    .where(
      and(
        eq(rentalOrders.id, orderId),
        or(eq(rentalOrders.ownerId, actorId), eq(rentalOrders.renterId, actorId)),
      ),
    )
  if (!order) throw orderNotFound()
  return order
}

export type LockedRentalOrder = {
  tx: Transaction
  order: RentalOrderRow
  requireEligibleActor: () => Promise<void>
}

export function withLockedRentalOrder<T>(
  db: Db,
  actorId: string,
  orderId: string,
  run: (locked: LockedRentalOrder) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return withRentalWrite(
    db,
    async (tx) => {
      const reference = await findVisibleRentalOrder(tx, actorId, orderId)
      const accounts = await lockParties(tx, reference.ownerId, reference.renterId)
      if (accounts === PARTY_LOCK_BUSY) return PARTY_LOCK_BUSY
      if (!accounts.some((account) => account.id === actorId && account.status !== 'DELETED'))
        throw orderNotFound()
      await lockRentalListing(tx, reference.listingId)
      const order = await lockRentalOrder(tx, orderId)
      return run({ tx, order, requireEligibleActor: () => assertEligible(tx, accounts, [actorId]) })
    },
    signal,
  )
}

export function createRentalOrderStore(db: Db) {
  return {
    async availability(
      listingId: string,
      range: RentalAvailabilityQuery,
    ): Promise<RentalAvailability> {
      // One statement keeps the terms and occupancy within the same database snapshot.
      const [first] = await db
        .select({
          terms: currentTermsColumns,
          occupiedDates: sql<string[]>`ARRAY(
            SELECT rental_date::text FROM (${unavailableRange(listingId, range)}) AS unavailable
            ORDER BY rental_date
          )`,
          today: sql<string>`to_char(statement_timestamp() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')`,
        })
        .from(listings)
        .innerJoin(rentalTerms, eq(rentalTerms.listingId, listings.id))
        .where(
          and(
            eq(listings.id, listingId),
            eq(listings.listingType, 'RENTAL'),
            eq(listings.category, 'DIGITAL'),
            eq(listings.status, 'ACTIVE'),
            eq(listings.moderationStatus, 'APPROVED'),
            isNull(listings.governanceDelistedAt),
          ),
        )
      if (!first) throw rentalNotFound()
      return first
    },

    async ownerAvailability(
      actorId: string,
      listingId: string,
      range: RentalAvailabilityQuery,
    ): Promise<RentalOwnerAvailability> {
      return db.transaction(async (tx) => {
        const [listing] = await tx
          .select()
          .from(listings)
          .where(and(eq(listings.id, listingId), eq(listings.listingType, 'RENTAL')))
          .for('share')
        if (!listing) throw rentalNotFound()
        assertManageableRental(listing, actorId)
        const { today } = await readRentalClock(tx)
        const rows = await tx.execute<{ rental_date: string; booked: boolean }>(
          sql`SELECT rental_date::text, booked FROM (${unavailableRange(listingId, range)}) AS unavailable
            ORDER BY rental_date`,
        )
        return {
          today,
          bookedDates: rows.filter((row) => row.booked).map((row) => row.rental_date),
          pausedDates: rows.filter((row) => !row.booked).map((row) => row.rental_date),
        }
      })
    },

    async changeAvailability(
      actorId: string,
      listingId: string,
      input: RentalAvailabilityChange,
    ): Promise<RentalAvailabilityChangeResult> {
      return db.transaction(async (tx) => {
        const listing = await lockRentalListing(tx, listingId)
        assertManageableRental(listing, actorId)
        const { today } = await readRentalClock(tx)
        if (input.dates.some((date) => date < today)) {
          throw new RentalOrderError(422, 'RENTAL_DATE_PASSED', '过期日期无法修改，请重新选择')
        }
        const booked = await tx
          .select({ date: rentalDateOccupancies.rentalDate })
          .from(rentalDateOccupancies)
          .where(
            and(
              eq(rentalDateOccupancies.listingId, listingId),
              inArray(rentalDateOccupancies.rentalDate, input.dates),
            ),
          )
        const bookedDates = new Set(booked.map(({ date }) => date))
        const skippedBookedDates = input.dates.filter((date) => bookedDates.has(date))
        const dates = input.dates.filter((date) => !bookedDates.has(date))
        if (!dates.length) return { changedDates: [], skippedBookedDates }
        const changed =
          input.action === 'pause'
            ? await tx
                .insert(rentalPausedDates)
                .values(dates.map((rentalDate) => ({ listingId, rentalDate })))
                .onConflictDoNothing()
                .returning({ date: rentalPausedDates.rentalDate })
            : await tx
                .delete(rentalPausedDates)
                .where(
                  and(
                    eq(rentalPausedDates.listingId, listingId),
                    inArray(rentalPausedDates.rentalDate, dates),
                  ),
                )
                .returning({ date: rentalPausedDates.rentalDate })
        return { changedDates: changed.map(({ date }) => date).sort(), skippedBookedDates }
      })
    },

    async request(
      actorId: string,
      listingId: string,
      input: RentalRequestInput,
      signal?: AbortSignal,
    ) {
      return withRentalWrite(
        db,
        async (tx) => {
          const [reference] = await tx
            .select(listingOwnerColumn)
            .from(listings)
            .where(and(eq(listings.id, listingId), eq(listings.listingType, 'RENTAL')))
          if (!reference) throw rentalNotFound()
          const accounts = await lockParties(tx, actorId, reference.ownerId)
          if (accounts === PARTY_LOCK_BUSY) return PARTY_LOCK_BUSY

          const [replay] = await tx
            .select({ order: rentalOrders, elapsed })
            .from(rentalOrders)
            .where(
              and(
                eq(rentalOrders.renterId, actorId),
                eq(rentalOrders.clientRequestId, input.clientRequestId),
              ),
            )
          if (replay) {
            const { order: existing } = replay
            if (
              existing.listingId !== listingId ||
              existing.startDate !== input.startDate ||
              existing.endDateExclusive !== input.endDateExclusive ||
              existing.requestedTermsVersion !== input.termsVersion
            ) {
              throw new RentalOrderError(
                409,
                'IDEMPOTENCY_KEY_REUSED',
                '该申请标识已用于另一笔预约',
              )
            }
            const terms = await readTerms(tx, listingId)
            return { created: false, order: toOrder(existing, actorId, terms, replay.elapsed) }
          }

          const listing = await lockRentalListing(tx, listingId)
          const terms = await readTerms(tx, listingId)
          if (!isPublicRental(listing) || !terms) throw rentalNotFound()
          if (listing.sellerId === actorId) {
            throw new RentalOrderError(403, 'RENTAL_SELF_REQUEST', '不能预约自己发布的商品')
          }
          if (await createSqlBlockStore(tx).existsBlockBetween(actorId, listing.sellerId)) {
            throw new RentalOrderError(403, 'CONVERSATION_UNAVAILABLE', '当前无法提交租赁预约')
          }
          await assertEligible(tx, accounts, [actorId, listing.sellerId])
          if (terms.termsVersion !== input.termsVersion) throw termsChanged()
          const { today, now } = await readRentalClock(tx)
          const rentCents = priceFor(input, terms, today)
          await assertRentalDatesAvailable(tx, listingId, input, 'renter')

          const [order] = await tx
            .insert(rentalOrders)
            .values({
              ...terms,
              listingId,
              ownerId: listing.sellerId,
              renterId: actorId,
              clientRequestId: input.clientRequestId,
              requestedTermsVersion: input.termsVersion,
              startDate: input.startDate,
              endDateExclusive: input.endDateExclusive,
              titleSnapshot: listing.title,
              rentCents,
              expiresAt: new Date(now.getTime() + RENTAL_REQUEST_TTL_HOURS * 3_600_000),
              createdAt: now,
              updatedAt: now,
            })
            .returning()
          if (!order) throw new Error('Could not insert rental order')
          await addEvent(tx, order, 'REQUESTED', actorId, now)
          return { created: true, order: toOrder(order, actorId) }
        },
        signal,
      )
    },

    async list(actorId: string, query: RentalOrderListQuery): Promise<RentalOrderList> {
      const actorColumn = query.role === 'owner' ? rentalOrders.ownerId : rentalOrders.renterId
      const rows = await db
        .select({ order: rentalOrders, terms: currentTermsColumns, elapsed })
        .from(rentalOrders)
        .innerJoin(rentalTerms, eq(rentalTerms.listingId, rentalOrders.listingId))
        .innerJoin(listings, eq(listings.id, rentalOrders.listingId))
        .where(
          and(
            eq(actorColumn, actorId),
            query.cursor
              ? lt(rentalOrders.id, decodePublicId(PUBLIC_ID_PREFIX.rentalOrder, query.cursor))
              : undefined,
          ),
        )
        .orderBy(desc(rentalOrders.id))
        .limit(query.limit + 1)
      const items = rows
        .slice(0, query.limit)
        .map((row) => toOrder(row.order, actorId, row.terms, row.elapsed))
      return { items, nextCursor: rows.length > query.limit ? (items.at(-1)?.id ?? null) : null }
    },

    async detail(actorId: string, orderId: string): Promise<RentalOrder> {
      const [row] = await db
        .select({ order: rentalOrders, terms: currentTermsColumns, elapsed })
        .from(rentalOrders)
        .innerJoin(rentalTerms, eq(rentalTerms.listingId, rentalOrders.listingId))
        .innerJoin(listings, eq(listings.id, rentalOrders.listingId))
        .where(
          and(
            eq(rentalOrders.id, orderId),
            sql`${actorId} IN (${rentalOrders.ownerId}, ${rentalOrders.renterId})`,
          ),
        )
      if (!row) throw orderNotFound()
      return toOrder(row.order, actorId, row.terms, row.elapsed)
    },

    async act(
      actorId: string,
      orderId: string,
      action: Action,
      signal?: AbortSignal,
    ): Promise<RentalOrder> {
      const result = await withRentalWrite(
        db,
        async (tx) => {
          const [reference] = await tx
            .select({
              listingId: rentalOrders.listingId,
              ownerId: rentalOrders.ownerId,
              renterId: rentalOrders.renterId,
            })
            .from(rentalOrders)
            .where(eq(rentalOrders.id, orderId))
          if (!reference || (actorId !== reference.ownerId && actorId !== reference.renterId))
            throw orderNotFound()

          if (
            ((action.type === 'accept' || action.type === 'reject') &&
              actorId !== reference.ownerId) ||
            ((action.type === 'withdraw' || action.type === 'reconfirm') &&
              actorId !== reference.renterId)
          ) {
            throw new RentalOrderError(
              403,
              'RENTAL_ORDER_ACTION_FORBIDDEN',
              '当前角色不能执行此操作',
            )
          }

          const accounts = await lockParties(
            tx,
            actorId,
            actorId === reference.ownerId ? reference.renterId : reference.ownerId,
          )
          if (accounts === PARTY_LOCK_BUSY) return PARTY_LOCK_BUSY
          const listing = await lockRentalListing(tx, reference.listingId)
          const order = await lockRentalOrder(tx, orderId)

          /*
           * 过期终结必须在**任何资格校验之前**。
           *
           * 范围原文：「按锁取得后的 DB 时间判定 `expires_at`。过期须提交 `EXPIRED` 和事件，
           * 再返回 `409 RENTAL_REQUEST_EXPIRED`，规则独立于 Worker」。这把「过期」定成一个
           * **订单状态终局**，不是一次操作失败 —— 它不看谁在操作，也不看操作者是否合格。
           *
           * 若把 `assertEligible([actorId])` 排在这里之上：一个受限/未认证的操作者去接一张
           * **已过期**的单会拿到 403，而订单永远停在 `REQUESTED`、没有 EXPIRED 事件，对方的
           * 档期也一直被这条僵尸申请占着（没有任何人能让它过期）。这与「对方受限时仍落
           * EXPIRED」的既有行为相反，两个方向不对称。
           */
          const { today, now } = await readRentalClock(tx)
          if (order.status === 'EXPIRED') return null
          if (order.status === 'REQUESTED' && order.expiresAt <= now) {
            await updateOrder(tx, order, { status: 'EXPIRED' }, 'EXPIRED', null, now)
            return null
          }

          /*
           * 动作分级（#707 审查 D3，Owner 2026-11-22 拍板）：
           * - `accept` / `reject` / `reconfirm` 会**新增或延续占用**（接单占日、重确认保留申请），
           *   走完整的 `assertEligible`（认证 + 无限制）。
           * - `withdraw` / `cancel` 只**释放**占用，走 `assertAccountUsable`（只要求账号可用）。
           *   被限制发布的用户必须能清掉自己留下的申请，否则占用永远挂着。
           */
          if (action.type === 'withdraw' || action.type === 'cancel') {
            await assertAccountUsable(accounts, [actorId])
          } else {
            await assertEligible(tx, accounts, [actorId])
          }

          if (action.type === 'cancel') {
            if (order.status === 'CANCELLED') return toOrder(order, actorId)
            if (order.firstPickupConfirmedAt !== null) {
              throw new RentalOrderError(
                409,
                'RENTAL_PICKUP_STARTED',
                '已开始取物确认，不能取消预约',
              )
            }
            if (order.status !== 'ACCEPTED') throw invalidStatus()
            await tx
              .delete(rentalDateOccupancies)
              .where(eq(rentalDateOccupancies.orderId, order.id))
            const cancelled = await updateOrder(
              tx,
              order,
              { status: 'CANCELLED' },
              'CANCELLED',
              actorId,
              now,
            )
            await recordGrowthCreditEvent(tx, actorId, 'faultCancelCount')
            return toOrder(cancelled, actorId)
          }

          if (action.type === 'reject' || action.type === 'withdraw') {
            const status = action.type === 'reject' ? 'REJECTED' : 'WITHDRAWN'
            if (order.status === status) return toOrder(order, actorId)
            if (order.status !== 'REQUESTED') throw invalidStatus()
            return toOrder(await updateOrder(tx, order, { status }, status, actorId, now), actorId)
          }

          if (action.type === 'accept' && order.status === 'ACCEPTED') {
            if (action.termsVersion !== order.termsVersion) throw termsChanged()
            return toOrder(order, actorId)
          }
          if (order.status !== 'REQUESTED') throw invalidStatus()
          await assertEligible(tx, accounts, [
            actorId === order.ownerId ? order.renterId : order.ownerId,
          ])
          const terms = assertBookable(listing, await readTerms(tx, listing.id))

          if (action.type === 'reconfirm') {
            if (action.termsVersion !== terms.termsVersion) throw termsChanged()
            if (terms.termsVersion === order.termsVersion) return toOrder(order, actorId)
            const rentCents = priceFor(order, terms, today)
            const updated = await updateOrder(
              tx,
              order,
              { ...terms, rentCents },
              'TERMS_RECONFIRMED',
              actorId,
              now,
            )
            return toOrder(updated, actorId)
          }

          if (
            action.termsVersion !== order.termsVersion ||
            order.termsVersion !== terms.termsVersion
          ) {
            throw termsChanged()
          }
          priceFor(order, terms, today)
          await assertRentalDatesAvailable(tx, listing.id, order, 'owner')
          const dates = Array.from(
            { length: rentalDays(order.startDate, order.endDateExclusive) },
            (_, index) => ({
              listingId: order.listingId,
              orderId: order.id,
              rentalDate: addRentalDays(order.startDate, index),
            }),
          )
          const inserted = await tx
            .insert(rentalDateOccupancies)
            .values(dates)
            .onConflictDoNothing({
              target: [rentalDateOccupancies.listingId, rentalDateOccupancies.rentalDate],
            })
            .returning({ rentalDate: rentalDateOccupancies.rentalDate })
          // A conflict may leave a partial INSERT. Throwing rolls back all date rows.
          if (inserted.length !== dates.length) throw dateOccupied()
          return toOrder(
            await updateOrder(
              tx,
              order,
              { status: 'ACCEPTED', acceptedAt: now },
              'ACCEPTED',
              actorId,
              now,
            ),
            actorId,
          )
        },
        signal,
      )
      // Expiry is a committed business outcome, even though the HTTP response is 409.
      if (!result) throw requestExpired()
      return result
    },
  }
}

export type RentalOrderStore = ReturnType<typeof createRentalOrderStore>
