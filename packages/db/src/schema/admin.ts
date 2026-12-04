import { index, jsonb, pgEnum, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { createdAt, primaryKey } from './common'
import { users } from './users'

/** 高风险管理操作的类型（DB CHANGE REQUEST）。 */
export const adminAuditActionEnum = pgEnum('admin_audit_action', [
  'ADMIN_PROMOTED',
  'MODERATION_DECISION',
  'REPORT_DECISION',
  'DISPUTE_DECISION',
  'FEEDBACK_DECISION',
  'LISTING_DELISTED',
  'LISTING_RESTORED',
  'USER_RESTRICTED',
  'USER_RESTRICTION_LIFTED',
  'USER_BANNED',
  'USER_UNBANNED',
  /**
   * #464：账号注销冷静期到期、去标识化已执行。
   *
   * 这是**系统动作**，不是管理员动作：`actor_user_id` 为 NULL（与「初始化提升」同一形状），
   * `target_type = 'USER'`、`target_id = 用户 id`；`before` / `after` 只记状态与删除计数，
   * 不记昵称 / 学号 / 手机号等原始资料（本表禁止保存敏感信息）。
   */
  'ACCOUNT_DELETION_COMPLETED',
  'CHAT_MODERATION_DECISION',
  'WISH_MODERATION_DECISION',
  /** #694 M5：人工处理用户资料（昵称 / 签名 / 头像）待审。 */
  'PROFILE_MODERATION_DECISION',
  /** #694 M5c：人工处理交易评价图片待审（放行 / 拒绝）。 */
  'REVIEW_MODERATION_DECISION',
  /** #710 RNT-06：管理员对租赁争议出结论（含处置依据）。 */
  'RENTAL_DISPUTE_DECISION',
  /** #710 RNT-06：管理员查看租赁争议证据（同一管理员 + 同一争议只记首次，不记文件内容）。 */
  'RENTAL_EVIDENCE_VIEWED',
  /** #710 RNT-06：管理员强制处置租赁订单（下架 / 终止）。 */
  'RENTAL_ORDER_OVERRIDE',
  /** #694 M8：人工处理存量图片补审（放行 / 拒绝）。 */
  'AD_STATUS_CHANGED',
  'LEGACY_MEDIA_AUDIT_DECISION',
])

/** 审计目标类型。审核决定以 moderation record 为审计目标。 */
export const adminAuditTargetTypeEnum = pgEnum('admin_audit_target_type', [
  'USER',
  'LISTING',
  'MODERATION_RECORD',
  'REPORT',
  'DISPUTE',
  'FEEDBACK',
  'USER_RESTRICTION',
  'CHAT_MODERATION_RECORD',
  'WISH_MODERATION_RECORD',
  'PROFILE_MODERATION_RECORD',
  'REVIEW_MODERATION_RECORD',
  /** #694 M8：存量图片补审记录（legacy_media_audit_items）。 */
  'NATIVE_AD_SLOT',
  'LEGACY_MEDIA_AUDIT_ITEM',
  /** #710 RNT-06：租赁争议（rental_disputes）。与 `DISPUTE`（交易争议）分开，前缀也不同。 */
  'RENTAL_DISPUTE',
])

/**
 * Admin 审计日志（#73）：高风险管理操作的不可抵赖记录。
 *
 * - **只增不删不改**：应用层不提供任何更新 / 删除接口；本表也没有
 *   `updated_at`（只有 `created_at`）。
 * - `before` / `after` 是脱敏快照：禁止保存密码哈希、Cookie、完整学号等敏感信息，
 *   写入口（service）负责脱敏。
 * - `actor_user_id` 用 `ON DELETE RESTRICT`：操作者用户不能被级联抹掉，保证可追责。
 *   初始化提升（无既有 actor）时该列可为空。
 * - 索引覆盖三种查询路径：按时间倒序（默认列表）、按操作者、按目标对象。
 */
export const adminAuditLogs = pgTable(
  'admin_audit_logs',
  {
    ...primaryKey(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'restrict' }),
    action: adminAuditActionEnum('action').notNull(),
    targetType: adminAuditTargetTypeEnum('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    reason: text('reason'),
    requestId: text('request_id'),
    createdAt: createdAt(),
  },
  (table) => [
    // 默认列表按时间倒序（覆盖 `ORDER BY created_at DESC, id DESC` 的排序）。
    index('admin_audit_logs_created_at_desc_idx').on(table.createdAt),
    // 按操作者查询（用户详情页 / 审计筛选的 actor_id）。
    index('admin_audit_logs_actor_created_idx').on(table.actorUserId, table.createdAt),
    // 按目标对象查询（商品详情页关联日志）。
    index('admin_audit_logs_target_created_idx').on(
      table.targetType,
      table.targetId,
      table.createdAt,
    ),
  ],
)
