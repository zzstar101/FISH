import type { RentalReminderKind } from '@fish/contracts/rentals/reminders'
import type { Db } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { jsonParam } from '@fish/db/json'
import type { NotificationType } from '@fish/db/schema/notifications'
import { notifications } from '@fish/db/schema/notifications'
import {
  rentalOrderEvents,
  rentalOrderReminders,
  rentalOrders,
} from '@fish/db/schema/rental-orders'
import { and, eq, sql } from 'drizzle-orm'

/**
 * 租赁申请的过期终结（#711 RNT-07）。
 *
 * ## 与 API 的关系：Worker 只是「补扫」，不是唯一事实来源
 *
 * `expires_at` 的判定早就在订单写路径上（`order-store.ts` 的 `act`：锁内读 DB 时间、
 * 过期即落 `EXPIRED` + 事件、再回 409）。那条路径覆盖的是「有人来操作这张单」的情况；
 * 没人碰的申请会一直停在 `REQUESTED`，档期被僵尸申请占着 —— 本任务补的正是这一段。
 *
 * 因此这里必须与 API **用同一套判据与同一把锁序**（先 Listing 再订单，见
 * `lockRentalListing` / `lockRentalOrder` 的注释），否则两边并发时会出现「API 认为已过期、
 * Worker 认为还能接」。过期判定只依赖 `expires_at`（DB 时间）与 `status`，不看账号资格 ——
 * 与 API 一致：过期是把订单推向终局，不是一次需要资格的操作。
 *
 * ## 幂等与并发
 *
 * - 先把候选行的 id 捞出来（**不锁**），再逐行 `SELECT … FOR UPDATE` 重读：候选集可以过宽，
 *   真正的判定在锁内。多 worker 同时扫到同一行时，后到者看到 `EXPIRED` 直接跳过。
 * - `status = 'REQUESTED'` 且 `expires_at <= now` 才写；写 `EXPIRED` 与事件在**同一事务**。
 *   事件行是聊天卡与站内通知的投递源（#709 的认领式队列），所以过期对用户可见 ——
 *   这条不需要本任务另写通知。
 *
 * ## 为什么不自动取消已接单 / 已履行的单
 *
 * 票面明确「已交付单不会被 Worker 自动取消、确认归还或释放占用」。本任务的条件更新
 * 只命中 `REQUESTED`，天然做不到别的状态。
 */

/** 一轮最多处理多少张过期申请：积压时不让单轮长时间占连接。 */
export const RENTAL_EXPIRY_BATCH_SIZE = 100

export type RentalExpiryResult = {
  /** 本轮提交 `EXPIRED` 的行数。 */
  expired: number
  /** 扫描到但已被并发处理（不再是 REQUESTED / 未到期）而跳过的行数。 */
  skipped: number
}

export async function expireStaleRentalRequests(input: {
  db: Db
  limit?: number
}): Promise<RentalExpiryResult> {
  const { db } = input
  const limit = input.limit ?? RENTAL_EXPIRY_BATCH_SIZE

  // 候选集按 `expires_at` 升序：先处理最该被终结的单（等得最久），也让积压有确定顺序。
  const candidates = await db
    .select({ id: rentalOrders.id })
    .from(rentalOrders)
    .where(
      and(
        eq(rentalOrders.status, 'REQUESTED'),
        sql`${rentalOrders.expiresAt} <= clock_timestamp()`,
      ),
    )
    .orderBy(rentalOrders.expiresAt, rentalOrders.id)
    .limit(limit)

  const result: RentalExpiryResult = { expired: 0, skipped: 0 }
  for (const candidate of candidates) {
    const committed = await db.transaction(async (tx) => {
      /*
       * 判定与写入是**同一条条件 UPDATE**：`status = 'REQUESTED' AND expires_at <= clock_timestamp()`
       * 既是判据也是乐观锁。用法与 API 的 `cancel` / `resolveDispute` 同形状（先到者改，后到者 0 行）。
       *
       * 用 `clock_timestamp()` 而不是 `now()`：`now()` 冻结在事务开始，而本语句可能一直在等行锁 ——
       * 用事务开始时间会让「等锁期间才过期的单」被漏判一轮。
       *
       * 只锁订单行、**不锁 Listing** 是安全的：API 的锁序是「Listing → 订单」，本任务只取订单锁，
       * 不持有任何别的锁再去要 Listing，因此不构成环。API 抢到 Listing 后等本任务的订单锁时，
       * 本任务在提交时即释放 —— 最多让 API 多等一条语句的时间。
       */
      const updated = await tx.execute<{ id: string; terms_version: number }>(sql`
        UPDATE rental_orders
        SET status = 'EXPIRED', updated_at = clock_timestamp()
        WHERE id = ${candidate.id}
          AND status = 'REQUESTED'
          AND expires_at <= clock_timestamp()
        RETURNING id::text AS id, terms_version
      `)
      const row = rowsOf(updated)[0] as { id: string; terms_version: number } | undefined
      // 0 行 = 已被 API 处理（接单 / 撤回 / 拒绝）或还没真正到期。不是错误，计为跳过。
      if (!row) return false

      // 事件 = 聊天卡 + 站内通知的投递源（#709）。与状态同事务：回滚则用户看不到过期。
      await tx.insert(rentalOrderEvents).values({
        orderId: row.id,
        actorId: null,
        type: 'EXPIRED',
        termsVersion: row.terms_version,
        createdAt: sql`clock_timestamp()`,
      })
      return true
    })
    if (committed) result.expired += 1
    else result.skipped += 1
  }
  return result
}

/**
 * 租赁到期 / 逾期提醒（#711 RNT-07）。
 *
 * ## 提醒口径（票面「到期提醒按上海自然日仅发给相关方」）
 *
 * - `RETURN_DUE`：`end_date_exclusive - 1` 当天（最后租用日），且订单尚未完成归还。
 * - `RETURN_OVERDUE`：`end_date_exclusive - 1 < today` 且未归还，**每个上海自然日一条**。
 * - 收件人是**订单双方**（出租人要收、承租人该还），跳过已注销账号（`account_status = 'DELETED'`）。
 *
 * ## 谁能收到：只看「还在履约中」
 *
 * 判据是「首次取物确认存在、尚未完成归还」（`first_pickup_confirmed_at IS NOT NULL AND
 * returned_at IS NULL`）—— 这与 `rentalOrders` 上的 `item_in_custody` 部分唯一索引同口径。
 * `ACCEPTED` 但双方都还没取物的单不该催归还（东西还在出租人手上），`COMPLETED` / `CANCELLED`
 * 更不该。
 *
 * ## 幂等
 *
 * **先插台账，插入成功才写通知**：`rental_order_reminders` 的唯一约束
 * `(order_id, kind, reminder_date, recipient_id)` 是唯一判据。反过来（先写通知再插台账）会在
 * 并发下产生重复通知 —— `notifications` 没有唯一约束，无法事后去重。
 *
 * 台账与通知在**同一事务**：通知写失败则台账回滚，下一轮重试仍是「没提醒过」。反过来留台账
 * 不留通知，用户就永久收不到那一天的提醒。
 */

export type RentalReminderResult = {
  /** 本轮新增的提醒条数（每单每天每方一条）。 */
  reminded: number
  /** 因台账已存在（并发 / 重试）而跳过的条数。 */
  skipped: number
}

type DueOrderRow = {
  id: string
  ownerId: string
  renterId: string
  /** 最后租用日（`end_date_exclusive - 1`），上海自然日。 */
  lastDay: string
}

/**
 * 取「需要提醒的订单」。**一条 SQL 出全量**：逾期天数、最后租用日、双方 id 都在同一快照里，
 * 避免「先查出候选、再逐行读 today」时两次查询跨日。
 */
async function dueOrders(db: Db, limit: number): Promise<{ today: string; orders: DueOrderRow[] }> {
  const result = await db.execute(sql`
    WITH clock AS (
      SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS today
    )
    SELECT clock.today AS today,
           o.id::text AS id,
           o.owner_id::text AS owner_id,
           o.renter_id::text AS renter_id,
           to_char((o.end_date_exclusive - 1)::date, 'YYYY-MM-DD') AS last_day
    FROM rental_orders o, clock
    WHERE o.first_pickup_confirmed_at IS NOT NULL
      AND o.returned_at IS NULL
      -- 提醒只在「最后租用日当天或之后」发生；未到期的单一行都不取。
      AND (o.end_date_exclusive - 1) <= clock.today::date
    ORDER BY o.end_date_exclusive, o.id
    LIMIT ${limit}
  `)
  const rows = rowsOf(result) as {
    today: string
    id: string
    owner_id: string
    renter_id: string
    last_day: string
  }[]
  return {
    today: rows[0]?.today ?? '',
    orders: rows.map((row) => ({
      id: row.id,
      ownerId: row.owner_id,
      renterId: row.renter_id,
      lastDay: row.last_day,
    })),
  }
}

export async function sendDueRentalReminders(input: {
  db: Db
  limit?: number
}): Promise<RentalReminderResult> {
  const { db } = input
  const { today, orders } = await dueOrders(db, input.limit ?? RENTAL_EXPIRY_BATCH_SIZE)
  const result: RentalReminderResult = { reminded: 0, skipped: 0 }
  // 上海自然日没读出来 = 时钟查询失败：不猜日期，直接返回空（下一轮再试）。
  if (!today) return result

  for (const order of orders) {
    // 最后租用日当天 → RETURN_DUE；之后每一天 → RETURN_OVERDUE（按天去重）。
    const kind: RentalReminderKind = today <= order.lastDay ? 'RETURN_DUE' : 'RETURN_OVERDUE'
    // 账户已注销的一方不再收到任何提醒（对外也不再展示它的行为）。
    const recipients = await activeRecipients(db, [order.ownerId, order.renterId])
    for (const recipientId of recipients) {
      const written = await db.transaction(async (tx) => {
        const inserted = await tx
          .insert(rentalOrderReminders)
          .values({
            id: newId(),
            orderId: order.id,
            kind,
            reminderDate: today,
            recipientId,
            createdAt: sql`clock_timestamp()`,
          })
          .onConflictDoNothing()
          .returning({ id: rentalOrderReminders.id })
        if (inserted.length === 0) return false
        await tx.insert(notifications).values({
          id: newId(),
          userId: recipientId,
          // 复用既有的 RENTAL 类型：端上按 `payload.rentalReminder` 渲染文案，
          // 与订单里程碑（`rentalEvent`）区分开。
          type: 'RENTAL' satisfies NotificationType,
          payload: jsonParam({
            rentalOrderId: order.id,
            rentalReminder: kind,
          }),
        })
        return true
      })
      if (written) result.reminded += 1
      else result.skipped += 1
    }
  }
  return result
}

/** 过滤掉已去标识化 / 不存在的账号。`ACTIVE` 与 `DELETION_REQUESTED` 都仍能收提醒。 */
async function activeRecipients(db: Db, userIds: readonly string[]): Promise<string[]> {
  if (userIds.length === 0) return []
  const rows = await db.execute(sql`
    SELECT id::text AS id FROM users
    WHERE id IN (${sql.join(
      userIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
      AND account_status <> 'DELETED'
  `)
  return (rowsOf(rows) as { id: string }[]).map((row) => row.id)
}

/**
 * `db.execute` 的原始行。bun-sql 可能返回数组，也可能返回 `{ rows }`（与
 * `jobs/visual-embedding/enqueue.ts` 的同名 helper 同构）；`RETURNING` 两种形状都要能读。
 */
function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as Record<string, unknown>[]
  }
  return []
}
