import { z } from 'zod'

/**
 * 租赁到期提醒（#711 RNT-07）。
 *
 * 提醒是**站内通知**，不是订单事件：它不改变任何订单状态，也不进聊天系统消息
 * （`rentalMessagingEventSchema` 只描述「订单里程碑」，两者混用会让聊天卡出现
 * 「今天是归还日」这种没有状态迁移的伪事件）。
 *
 * 计日口径与租期一致：`end_date_exclusive` 是**排他**边界（租期覆盖
 * `[start_date, end_date_exclusive)`），所以「最后租用日」是 `end_date_exclusive - 1`。
 */

/** 提醒类型。 */
export const rentalReminderKindSchema = z.enum([
  /** 最后租用日当天（`end_date_exclusive - 1`）：提醒按期归还。 */
  'RETURN_DUE',
  /** 已过租期且仍未完成归还：按上海自然日每天一条。 */
  'RETURN_OVERDUE',
])
export type RentalReminderKind = z.infer<typeof rentalReminderKindSchema>

/** 端上标题文案的唯一定义（服务端不存文案，只存 `kind`）。 */
export const RENTAL_REMINDER_TITLES: Record<RentalReminderKind, string> = {
  RETURN_DUE: '今天是归还日',
  RETURN_OVERDUE: '租赁已逾期，请尽快归还',
}

/**
 * 提醒去重键的日期格式（上海自然日，`YYYY-MM-DD`）。
 *
 * DB 侧 `rental_order_reminders.reminder_date` 是 `date` 列，与这里的字符串一一对应；
 * 唯一约束 `(order_id, kind, reminder_date, recipient_id)` 让「重试 / 并发扫描」天然幂等 ——
 * 不是靠通知表去重（`notifications` 没有唯一约束），而是靠提醒台账本身。
 */
export const rentalReminderDateSchema = z.iso.date()
