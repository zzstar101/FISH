import { AdminModerationModelReviewSchema } from '@fish/contracts/admin/schema'
import { ListingCategorySchema } from '@fish/contracts/listings/schema'
import { ModerationDecisionSchema } from '@fish/contracts/moderation/schema'
import { z } from 'zod'
import {
  DisputeIdSchema,
  ListingIdSchema,
  ModerationRecordIdSchema,
  ReportIdSchema,
  UserIdSchema,
} from '../system/public-id'

/**
 * 飞书审核台（fish-ops 的 AstrBot 插件）与 API 之间的协议。
 *
 * 这条通道**不给普通管理员用**：它用静态 token 认证，只暴露「拉待审商品」与「通过/拒绝」两件事，
 * 能力边界比 `/admin/*` 窄得多。管理员后台仍然走会话登录 + 角色校验。
 *
 * 为什么不复用 `AdminModerationQueueItem`：机器人卡片要展示价格、类目、图片和模型结论，
 * 而这些字段 admin 队列里没有；把它们塞进 admin 契约会让「后台队列长什么样」被机器人的
 * 需要牵着走。两边的**判定语义**仍然共用同一个 service（`decideModeration`），不各写一套。
 */

export const ModerationBotImageSchema = z.object({
  url: z.string().min(1),
  /** 商品图片里的顺序，1 起。卡片按这个顺序展示。 */
  position: z.number().int().min(1),
  /** 这张图自己的 IMS 结论；旧图（#286 之前）没有台账行时为 null。 */
  label: z.string().nullable(),
  subLabel: z.string().nullable(),
  /** IMS `Score`（命中标签的置信度，0-100），不是违规概率。 */
  score: z.number().nullable(),
})
export type ModerationBotImage = z.infer<typeof ModerationBotImageSchema>

export const ModerationBotItemSchema = z.object({
  /** 机器判 REVIEW 的那条记录（`decideModeration` 的入参）。 */
  recordId: ModerationRecordIdSchema,
  listingId: ListingIdSchema,
  title: z.string(),
  description: z.string(),
  priceCents: z.number().int().nonnegative(),
  category: ListingCategorySchema,
  sellerId: UserIdSchema,
  sellerNickname: z.string(),
  machineDecision: ModerationDecisionSchema,
  /** 上游来源与原始标签，语义同 admin 契约（见 `AdminModerationProviderSchema` 的说明）。 */
  provider: z.enum(['LOCAL', 'TENCENT_TMS', 'TENCENT_IMS', 'MANUAL']).nullable(),
  label: z.string().nullable(),
  subLabel: z.string().nullable(),
  score: z.number().nullable(),
  /** 最多前几张的签名 URL；`imageCount` 是总数，卡片据此提示「共 N 张」。 */
  images: z.array(ModerationBotImageSchema),
  imageCount: z.number().int().nonnegative(),
  modelReview: AdminModerationModelReviewSchema.nullable(),
  createdAt: z.iso.datetime(),
})
export type ModerationBotItem = z.infer<typeof ModerationBotItemSchema>

export const ModerationBotQueueSchema = z.object({
  items: z.array(ModerationBotItemSchema),
})
export type ModerationBotQueue = z.infer<typeof ModerationBotQueueSchema>

export const ModerationBotDecisionInputSchema = z.strictObject({
  decision: z.enum(['ALLOW', 'BLOCK']),
  /** 不填就用默认话术；卡片上不需要人工写理由。 */
  reason: z.string().trim().min(1).max(500).optional(),
  /**
   * 点按钮的人在飞书里的显示名（≤40 字）。群里任何人都能审，结构化审计用它区分点击者；
   * 它只进 `admin_audit_logs.after.actorLabel`，**不会**写进卖家可见的拒绝理由。
   */
  actorName: z.string().trim().min(1).max(40).optional(),
})
export type ModerationBotDecisionInput = z.infer<typeof ModerationBotDecisionInputSchema>

export const ModerationBotDecisionResultSchema = z.object({
  recordId: ModerationRecordIdSchema,
  decision: z.enum(['ALLOW', 'BLOCK']),
})
export type ModerationBotDecisionResult = z.infer<typeof ModerationBotDecisionResultSchema>

/**
 * 飞书里的「待处理举报」卡片。
 *
 * 只读展示 + 后台链接：举报的处理要写 1-500 字原因，一步到位的按钮会把判断压扁成
 * 「处理 / 驳回」，所以这一版不做按钮，只让人第一时间看到并点进后台。
 */
export const ModerationBotReportSchema = z.object({
  reportId: ReportIdSchema,
  targetType: z.string(),
  /** 目标摘要（商品标题 / 用户昵称 / 留言片段），由 admin 队列给出。 */
  targetLabel: z.string(),
  reason: z.string(),
  detail: z.string().nullable(),
  reporterNickname: z.string(),
  /** 同一目标收到的举报条数（含本条），用于判断是否多人重复举报。 */
  reportCount: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
})
export type ModerationBotReport = z.infer<typeof ModerationBotReportSchema>

export const ModerationBotReportQueueSchema = z.object({
  items: z.array(ModerationBotReportSchema),
})
export type ModerationBotReportQueue = z.infer<typeof ModerationBotReportQueueSchema>

/** 飞书里的「待处理争议」卡片；同样只展示 + 后台链接。 */
export const ModerationBotDisputeSchema = z.object({
  disputeId: DisputeIdSchema,
  type: z.string(),
  status: z.string(),
  listingTitle: z.string(),
  initiatorNickname: z.string(),
  respondentNickname: z.string(),
  detail: z.string().nullable(),
  amountCents: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
})
export type ModerationBotDispute = z.infer<typeof ModerationBotDisputeSchema>

export const ModerationBotDisputeQueueSchema = z.object({
  items: z.array(ModerationBotDisputeSchema),
})
export type ModerationBotDisputeQueue = z.infer<typeof ModerationBotDisputeQueueSchema>
