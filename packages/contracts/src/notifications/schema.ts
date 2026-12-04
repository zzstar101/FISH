import { z } from 'zod'
import { DisputeResolutionSchema } from '../disputes/schema'
import { rentalMessagingEventSchema } from '../rentals/messaging'
import { rentalReminderKindSchema } from '../rentals/reminders'
import {
  ConversationIdSchema,
  DisputeIdSchema,
  ListingIdSchema,
  MatchIdSchema,
  NotificationIdSchema,
  RentalDisputeIdSchema,
  RentalOrderIdSchema,
  TransactionIdSchema,
  WishIdSchema,
} from '../system/public-id'

/**
 * Notification Domain Contract（Issue #23）。前端与 API 只依赖本目录的字段定义。
 *
 * 表结构由 #2 冻结（`packages/db/src/schema/notifications.ts`），本域**不新增任何表/列**：
 * 收件人 `user_id`、`type`（text + TS 收窄）、`payload`（jsonb）、`read_at`（NULL = 未读）、
 * `created_at` 五列就够，未读数走既有的 `(user_id) WHERE read_at IS NULL` 部分索引。
 *
 * 两条写进契约的决定：
 *
 * 1. **服务端不存也不返回文案**：库里只有 `type` + `payload`，标题/描述/图标由客户端按
 *    `type`（必要时结合 `payload` 回查商品名）渲染，因此 DTO 里没有任何文案字段——
 *    改文案不用动数据、不用迁移。
 * 2. **他人的通知一律 404**（`NOTIFICATION_NOT_FOUND`），不区分「不存在」与「不是我的」：
 *    与 #6 / #8 / #9 的「不泄漏存在性」同一口径，403 等于告诉攻击者「这个 id 真实存在」。
 */

/**
 * 通知类型。`MATCH` 是 #8 的匹配引擎在「愿望 ↔ 商品」首次命中时写入（收件人是愿望所有者）；
 * `TX` / `MODERATION` / `ACCOUNT` 是任务一（#89 消息页通知真实化）加入的三类：
 * 交易进展（提议/接受/拒绝/确认/完成/取消）、商品审核出结果、账号与认证事件。
 * `DISPUTE` 是 #465 加入的交易争议进展（发起 / 撤回 / 出结论）。
 *
 * 与库里的 `text + TS 收窄` 保持一致而**不用 pgEnum**：值集尚未冻结（P1 还有降价通知），
 * 加类型时改这一处 + `packages/db/src/schema/notifications.ts` 的类型，不必迁移枚举。
 */
export const notificationTypeSchema = z.enum([
  'MATCH',
  'TX',
  'MODERATION',
  'ACCOUNT',
  'DISPUTE',
  'RENTAL',
  'GROWTH',
])
export type NotificationType = z.infer<typeof notificationTypeSchema>

/**
 * `TX` 通知的具体事件。收件人由产生点决定：`PROPOSED` 发给卖家、`ACCEPTED` / `REJECTED`
 * 发给买家、`CONFIRMED` / `COMPLETED` / `CANCELLED` 发给对方（发起动作的一方不给自己发）。
 * `PROPOSED` 阶段提案不落表，因此 payload 没有 `transactionId`。
 */
export const notificationTxEventSchema = z.enum([
  'PROPOSED',
  'ACCEPTED',
  'REJECTED',
  'CONFIRMED',
  'COMPLETED',
  'CANCELLED',
])
export type NotificationTxEvent = z.infer<typeof notificationTxEventSchema>

/** `MODERATION` / `ACCOUNT` 通知的结论（审核通过与否、认证通过与否）。 */
export const notificationOutcomeSchema = z.enum(['APPROVED', 'REJECTED'])
export type NotificationOutcome = z.infer<typeof notificationOutcomeSchema>

/** `ACCOUNT` 通知的主题。P1 只有一颗：校园邮箱认证结果。 */
export const notificationAccountSubjectSchema = z.enum(['VERIFICATION'])
export type NotificationAccountSubject = z.infer<typeof notificationAccountSubjectSchema>

export const notificationGrowthEventSchema = z.enum(['TIER_UP'])
export const notificationGrowthTierSchema = z.number().int().min(1).max(6)

/**
 * `DISPUTE` 通知的具体事件（#465）。收件人是**对方**（发起动作的一方不给自己发）：
 * `FILED` 发给被诉方、`WITHDRAWN` 发给被诉方、`RESOLVED` 发给**双方**（管理员不是当事人，
 * 两边都需要知道结论）。
 */
export const notificationDisputeEventSchema = z.enum(['FILED', 'WITHDRAWN', 'RESOLVED'])

/**
 * 争议通知所属的域：#465 交易争议（`dsp_`）/ #710 租赁争议（`rdp_`）。
 *
 * 两者复用同一个 `DISPUTE` 通知类型与同值域的事件，但**文案与落点完全不同**
 * （「这笔交易」vs「这件租赁」，`/disputes/:id` vs `/rental-disputes/:id`）。
 * 端上必须能区分，否则租赁争议会显示成「交易争议有更新」且点不动（#710 审查 P1-1）。
 * 缺省（历史行）按交易争议处理 —— 那时只有 #465 这一种。
 */
export const notificationDisputeScopeSchema = z.enum(['TRANSACTION', 'RENTAL'])
export type NotificationDisputeEvent = z.infer<typeof notificationDisputeEventSchema>

/**
 * 读侧口径（冻结，与 `apps/api/src/modules/notifications/{store,service}.ts` 的注释一致）：
 *
 * - 列表、未读数、标记已读共用一个「行能否投影」的 SQL 谓词（store 的 `projectable`），
 *   `type` 取自本枚举。非规范、非字符串的引用只在出口省略该字段；行无法展示时
 *   （`type` 不在枚举、`payload` 不是对象、通知 ID 非 UUIDv7、时间戳非有限），它既不在列表里
 *   （也不占用 `limit` 名额、不会让 `?limit=1` 返回空页），也不计进 `unreadCount`，
 *   标记已读返回 404 且**不改库** —— 三处口径由 SQL 保证一致。P1 加降价通知只要扩本枚举，
 *   三处自动同步；反过来说，**契约与 worker 必须一起改**，否则新 type 的通知对用户不可见。
 * - 服务端将内部 UUIDv7 转为严格的公开 TypeID，并在投影后作 zod 校验；SQL 判据
 *   与 zod 是两套语言，若将来加字段时未对齐，跳过脏行而不把整页打成 500。
 */

/**
 * `payload` 的形状（jsonb，按 `type` 解释）。
 *
 * - `MATCH`：`{ matchId, listingId, wishId }`；
 * - `TX`：`{ event, transactionId?, conversationId?, listingId? }`（PROPOSED 无 transactionId）；
 * - `MODERATION`：`{ listingId, outcome }`；
 * - `ACCOUNT`：`{ subject, outcome }`；
 * - `DISPUTE`：`{ disputeId, transactionId, disputeEvent, resolution? }`（`resolution` 仅 `RESOLVED` 时有）。
 * - `RENTAL`：`{ rentalOrderId, rentalEvent }` 为订单里程碑；
 *   `{ rentalOrderId, rentalReminder }` 为到期 / 逾期提醒（#711，非状态迁移）。
 * - `GROWTH`：`{ growthEvent: 'TIER_UP', fromTier, toTier }`。
 *
 * DISPUTE 的字段名是 **`disputeEvent`**（与 `TX` 的 `event` 区分）；本 schema 不是 strict，
 *   写错字段名不会报错、只会被静默剥离。
 *
 * 各 ID 都是可选的，公开出口分别为 `mtc_` / `lst_` / `wsh_` / `txn_` / `cnv_` / `dsp_`。
 * 被删除或无法映射的历史引用只省略该字段，不删除整条通知；数据库 JSON 原文不改。
 * 库里存**裸 UUID**（worker/api 写入侧），读侧 `service.ts` 的 `projectPayload`
 * 负责转成公开 TypeID —— 与 MATCH 的既有口径一致。
 */
export const notificationPayloadSchema = z.object({
  // Runtime validates strict TypeIDs. Keep DTO TypeScript fields as string until the
  // miniapp's fixture data can be changed under its separate per-page approval gate.
  matchId: MatchIdSchema.transform((id): string => id).optional(),
  listingId: ListingIdSchema.transform((id): string => id).optional(),
  wishId: WishIdSchema.transform((id): string => id).optional(),
  transactionId: TransactionIdSchema.transform((id): string => id).optional(),
  conversationId: ConversationIdSchema.transform((id): string => id).optional(),
  disputeId: DisputeIdSchema.transform((id): string => id).optional(),
  /**
   * 租赁争议（#710）：`rdp_` 前缀，与交易争议的 `disputeId`（`dsp_`）分开。
   * 两者复用同一个 `DISPUTE` 通知类型（`disputeEvent` 同值域），但跳转目标不同。
   */
  rentalDisputeId: RentalDisputeIdSchema.transform((id): string => id).optional(),
  event: notificationTxEventSchema.optional(),
  disputeEvent: notificationDisputeEventSchema.optional(),
  /** 争议所属域；缺省 = TRANSACTION（历史行只有 #465）。 */
  disputeScope: notificationDisputeScopeSchema.optional(),
  rentalOrderId: RentalOrderIdSchema.optional(),
  rentalEvent: rentalMessagingEventSchema.optional(),
  /**
   * RENTAL 到期 / 逾期提醒（#711 RNT-07）。与 `rentalEvent` 互斥：提醒不代表订单状态迁移，
   * 端上据此渲染「今天是归还日 / 已逾期」而不复用里程碑文案。
   */
  rentalReminder: rentalReminderKindSchema.optional(),
  outcome: notificationOutcomeSchema.optional(),
  resolution: DisputeResolutionSchema.optional(),
  subject: notificationAccountSubjectSchema.optional(),
  growthEvent: notificationGrowthEventSchema.optional(),
  fromTier: notificationGrowthTierSchema.optional(),
  toTier: notificationGrowthTierSchema.optional(),
})
export type NotificationPayload = z.infer<typeof notificationPayloadSchema>

/**
 * 通知读模型。**刻意不带 `userId`**：列表与标记已读都只作用于本人，返回收件人 id 没有任何
 * 调用方，只会多一个可被误用的字段。
 */
export const notificationDtoSchema = z.object({
  id: NotificationIdSchema.transform((id): string => id),
  type: notificationTypeSchema,
  payload: notificationPayloadSchema,
  /** 已读时间；`null` = 未读（与库里 `read_at IS NULL` 完全同口径，不额外造布尔字段）。 */
  readAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
})
export type NotificationDto = z.infer<typeof notificationDtoSchema>

/**
 * 列表查询。limit 默认 20、上限 50，cursor 传上一页的 nextCursor。
 */
export const notificationListQuerySchema = z.strictObject({
  cursor: NotificationIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})
export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>

export const notificationListResponseSchema = z.object({
  items: z.array(notificationDtoSchema),
  /** 下一页起点；没有更多记录时省略。 */
  nextCursor: NotificationIdSchema.optional(),
})
export type NotificationListResponse = z.infer<typeof notificationListResponseSchema>

/**
 * 未读数。**独立端点**而不是塞进列表响应：底部导航/置顶行的角标只为一个数字，
 * 不该为了它拉一整页通知（列表页的「N 条未读」由它自己那份 items 数出来）。
 */
export const notificationUnreadCountSchema = z.object({
  unreadCount: z.number().int().nonnegative(),
})
export type NotificationUnreadCount = z.infer<typeof notificationUnreadCountSchema>

/**
 * 本 domain 新增的错误码。其余复用 system 的 `VALIDATION_FAILED`（422）与 auth 的
 * `UNAUTHENTICATED`（401）。
 */
export const NotificationErrorCodeSchema = z.enum([
  /**
   * 404：通知不存在，**或**存在但不是当前用户的（决定 2：不泄漏存在性）。
   * 非法 TypeID（包括裸 UUID）的路径参数同样直接 404，不打到 PG。
   */
  'NOTIFICATION_NOT_FOUND',
])
export type NotificationErrorCode = z.infer<typeof NotificationErrorCodeSchema>
