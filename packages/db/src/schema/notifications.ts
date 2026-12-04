import { sql } from 'drizzle-orm'
import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { primaryKey, timestamps } from './common'
import type { rentalOrderEventType } from './rental-orders'
import { users } from './users'

/** 通知类型值集尚未冻结（P1 还会加降价通知），故用 text + TS 收窄，不用 pgEnum。 */
export type NotificationType =
  | 'MATCH'
  | 'TX'
  | 'MODERATION'
  | 'ACCOUNT'
  | 'DISPUTE'
  | 'RENTAL'
  | 'GROWTH'

/** 跳转所需的实体 ID，文案由客户端按 type 渲染。库里存裸 UUID，读侧转公开 TypeID。 */
export type NotificationPayload = {
  listingId?: string
  wishId?: string
  matchId?: string
  /** TX：交易进展（PROPOSED 阶段提案不落表，无 transactionId，只有 conversationId） */
  transactionId?: string
  conversationId?: string
  event?: 'PROPOSED' | 'ACCEPTED' | 'REJECTED' | 'CONFIRMED' | 'COMPLETED' | 'CANCELLED'
  /** DISPUTE（#465）：争议进展。`RESOLVED` 时同时带 `resolution`。 */
  rentalOrderId?: string
  rentalEvent?: (typeof rentalOrderEventType.enumValues)[number]
  /**
   * RENTAL 到期提醒（#711 RNT-07）。与 `rentalEvent` 分开：提醒不改订单状态、不进聊天卡，
   * 端上据它渲染「今天是归还日 / 已逾期」。
   */
  rentalReminder?: 'RETURN_DUE' | 'RETURN_OVERDUE'
  disputeId?: string
  /** 租赁争议（#710）：`rdp_` 前缀，与交易争议的 `disputeId` 分开，跳转目标不同。 */
  rentalDisputeId?: string
  disputeEvent?: 'FILED' | 'WITHDRAWN' | 'RESOLVED'
  /** 争议所属域：`TRANSACTION`（#465，缺省）或 `RENTAL`（#710）。 */
  disputeScope?: 'TRANSACTION' | 'RENTAL'
  resolution?: 'UPHELD' | 'DISMISSED' | 'INCONCLUSIVE'
  /** MODERATION / ACCOUNT：结论 */
  outcome?: 'APPROVED' | 'REJECTED'
  /** ACCOUNT：主题（P1 只有校园邮箱认证） */
  subject?: 'VERIFICATION'
  growthEvent?: 'TIER_UP'
  fromTier?: number
  toTier?: number
}

export const notifications = pgTable(
  'notifications',
  {
    ...primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').$type<NotificationType>().notNull(),
    payload: jsonb('payload').$type<NotificationPayload>().notNull().default({}),
    /** NULL 即未读。 */
    readAt: timestamp('read_at', { withTimezone: true, mode: 'date' }),
    ...timestamps(),
  },
  (table) => [
    index('notifications_user_id_created_at_idx').on(table.userId, table.createdAt),
    // 未读角标是热查询
    index('notifications_user_id_unread_idx').on(table.userId).where(sql`${table.readAt} IS NULL`),
  ],
)
