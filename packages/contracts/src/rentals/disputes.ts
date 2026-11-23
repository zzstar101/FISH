import { z } from 'zod'
import { ALLOWED_IMAGE_MIME } from '../listings/schema'
import { RentalOrderStatusSchema } from '../rentals/orders'
import {
  ListingIdSchema,
  MediaIdSchema,
  MessageIdSchema,
  RentalDisputeIdSchema,
  RentalOrderIdSchema,
  UserIdSchema,
} from '../system/public-id'

/**
 * 租赁争议 Contract（#710 RNT-06）。
 *
 * ## 与交易争议（`disputes/schema.ts`）的关系
 *
 * **两个域，不共用表、不共用 ID 前缀**：租赁争议挂 `rental_orders`（`rdp_`），交易争议挂
 * `transactions`（`dsp_`）。共享的只有「结论四件套 + 终态」这一形状；枚举、证据保留期与
 * 账号联动规则都是租赁独有的（#704 M0 第 5、7、8 条）。
 *
 * ## 冻结口径
 *
 * - **争议不改变履约事实**：订单状态、日期占用、金额快照都不因争议变化（票面验收第 1 条）；
 * - **只有订单双方与管理员可见**；他人一律 404，不泄漏存在性；
 * - **证据结案后保留 90 天**（`RENTAL_DISPUTE_EVIDENCE_RETENTION_DAYS`）：到期删对象文件、
 *   DB 元数据行保留，端上显示「证据已过保存期」；
 * - **写入方只有发起人**（补材料与撤回）：被诉方可以看、不能改，与交易争议同一取舍。
 */

// ---------------------------------------------------------------------------
// 常量（#704 M0 冻结值）
// ---------------------------------------------------------------------------

/** 一条租赁争议最多 6 张附件图（与交易争议同额度）。 */
export const MAX_RENTAL_DISPUTE_ATTACHMENTS = 6

/** 补充说明上限（trim 后 1..1000）。 */
export const MAX_RENTAL_DISPUTE_DETAIL_LENGTH = 1000

/** 处理原因上限。 */
export const MAX_RENTAL_DISPUTE_RESOLUTION_NOTE_LENGTH = 500

/**
 * 结案后证据对象保留天数（#704 M0 第 5 条冻结值 90 天）。
 *
 * 只对**对象文件**生效：到期删对象、保留 DB 元数据行用于审计追溯。未结案的争议永不清理。
 */
export const RENTAL_DISPUTE_EVIDENCE_RETENTION_DAYS = 90

// ---------------------------------------------------------------------------
// 枚举（镜像 DB：packages/db/src/schema/rental-disputes.ts）
// ---------------------------------------------------------------------------

/** 争议类型。押金纠纷单列一类：平台不代收、不托管，但仍要能记录双方的陈述。 */
export const RentalDisputeTypeSchema = z.enum([
  'ITEM_DAMAGE',
  'ITEM_LOST',
  'DEPOSIT_DISPUTE',
  'OTHER',
])
export type RentalDisputeType = z.infer<typeof RentalDisputeTypeSchema>

export const RentalDisputeStatusSchema = z.enum(['PENDING', 'RESOLVED', 'WITHDRAWN'])
export type RentalDisputeStatus = z.infer<typeof RentalDisputeStatusSchema>

export const RentalDisputeResolutionSchema = z.enum(['UPHELD', 'DISMISSED', 'INCONCLUSIVE'])
export type RentalDisputeResolution = z.infer<typeof RentalDisputeResolutionSchema>

// ---------------------------------------------------------------------------
// 共享子结构
// ---------------------------------------------------------------------------

export const RentalDisputeUserSummarySchema = z.object({
  id: UserIdSchema,
  nickname: z.string(),
})
export type RentalDisputeUserSummary = z.infer<typeof RentalDisputeUserSummarySchema>

/**
 * 争议关联的租赁订单摘要。**内联进主 schema**（列表也用同一形状），避免逐行回查。
 *
 * 只给展示与判定所需的字段：不复制条款快照的每一项（那是订单详情的职责），但要给出
 * 租期与金额，因为「损坏 / 押金」的陈述离开金额与租期就没有上下文。
 */
export const RentalDisputeOrderSummarySchema = z.object({
  id: RentalOrderIdSchema,
  listingId: ListingIdSchema,
  listingTitle: z.string(),
  status: RentalOrderStatusSchema,
  startDate: z.iso.date(),
  endDateExclusive: z.iso.date(),
  rentCents: z.number().int().nonnegative(),
  depositCents: z.number().int().nonnegative(),
  owner: RentalDisputeUserSummarySchema,
  renter: RentalDisputeUserSummarySchema,
  createdAt: z.iso.datetime(),
})
export type RentalDisputeOrderSummary = z.infer<typeof RentalDisputeOrderSummarySchema>

/**
 * 受限图片附件。
 *
 * `expired` = 对象文件已过 90 天保留期被删除（DB 行仍在）。此时 `url` 为 `null`：
 * 端上显示「证据已过保存期」而不渲染破损图 —— 给一个必然 404 的地址比不给更糟。
 */
export const RentalDisputeAttachmentSchema = z.object({
  id: MediaIdSchema,
  /** 授权读取 URL；证据已过保存期（对象被清）时为 `null`。 */
  url: z.url().nullable(),
  mimeType: z.enum(ALLOWED_IMAGE_MIME),
  sizeBytes: z.number().int().min(1),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  uploadedBy: RentalDisputeUserSummarySchema,
  createdAt: z.iso.datetime(),
  /** 证据已过保存期（对象文件已删）。端上据此显示占位说明而不是坏图。 */
  expired: z.boolean(),
})
export type RentalDisputeAttachment = z.infer<typeof RentalDisputeAttachmentSchema>

/** 被关联的聊天证据（单条消息，不整段会话 —— 与交易争议同一取舍）。 */
export const RentalDisputeEvidenceMessageSchema = z.object({
  id: MessageIdSchema,
  type: z.enum(['TEXT', 'SYSTEM', 'MEDIA', 'LISTING']),
  senderId: UserIdSchema.nullable(),
  senderNickname: z.string().nullable(),
  content: z.string(),
  recalledAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
})
export type RentalDisputeEvidenceMessage = z.infer<typeof RentalDisputeEvidenceMessageSchema>

export const RentalDisputeEvidenceSchema = z.object({
  message: RentalDisputeEvidenceMessageSchema,
  addedBy: RentalDisputeUserSummarySchema,
  createdAt: z.iso.datetime(),
})
export type RentalDisputeEvidence = z.infer<typeof RentalDisputeEvidenceSchema>

// ---------------------------------------------------------------------------
// 读模型
// ---------------------------------------------------------------------------

export const RentalDisputeSchema = z.object({
  id: RentalDisputeIdSchema,
  type: RentalDisputeTypeSchema,
  status: RentalDisputeStatusSchema,
  detailText: z.string().nullable(),
  initiator: RentalDisputeUserSummarySchema,
  respondent: RentalDisputeUserSummarySchema,
  order: RentalDisputeOrderSummarySchema,
  resolution: RentalDisputeResolutionSchema.nullable(),
  resolutionNote: z.string().nullable(),
  handledBy: RentalDisputeUserSummarySchema.nullable(),
  handledAt: z.iso.datetime().nullable(),
  withdrawnAt: z.iso.datetime().nullable(),
  /** 我是不是发起人（端上据此决定「撤回 / 补材料」是否可见）。 */
  isInitiator: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type RentalDispute = z.infer<typeof RentalDisputeSchema>

export const RentalDisputeDetailSchema = RentalDisputeSchema.extend({
  attachments: z.array(RentalDisputeAttachmentSchema),
  evidence: z.array(RentalDisputeEvidenceSchema),
})
export type RentalDisputeDetail = z.infer<typeof RentalDisputeDetailSchema>

// ---------------------------------------------------------------------------
// 写模型
// ---------------------------------------------------------------------------

/**
 * 发起争议。
 *
 * `.strictObject()`：多余字段 422（与其它写请求同一口径）。**不含被诉方**：它由订单推导，
 * 请求体里没有这个字段，所以「把争议指向别人」在协议层就不可表达。
 */
export const RentalDisputeCreateInputSchema = z
  .strictObject({
    orderId: RentalOrderIdSchema,
    type: RentalDisputeTypeSchema,
    detailText: z.string().trim().min(1).max(MAX_RENTAL_DISPUTE_DETAIL_LENGTH).optional(),
  })
  .refine((value) => value.type !== 'OTHER' || (value.detailText?.length ?? 0) > 0, {
    path: ['detailText'],
    error: '选择「其他」时必须填写说明',
  })
export type RentalDisputeCreateInput = z.infer<typeof RentalDisputeCreateInputSchema>

export const RentalDisputeCreateResponseSchema = z.object({
  dispute: RentalDisputeDetailSchema,
  /** 同订单同方向已有未决争议时 `false`（重复提交对客户端无感，不是错误）。 */
  created: z.boolean(),
})
export type RentalDisputeCreateResponse = z.infer<typeof RentalDisputeCreateResponseSchema>

/**
 * 「我的租赁争议」查询。
 *
 * `cursor` 是**不透明字符串**（不是 `rdp_` id）：`encodeCursor` 把 `createdAt|id` 一起编码成
 * base64url，客户端只该原样回传 `nextCursor`。声明成 `RentalDisputeIdSchema` 会让第一页之后
 * 的翻页全部 422 —— 交易争议（`DisputeMineQuerySchema`）同样声明成 `z.string()`。
 */
export const RentalDisputeMineQuerySchema = z.strictObject({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})
export type RentalDisputeMineQuery = z.infer<typeof RentalDisputeMineQuerySchema>

export const RentalDisputeListResponseSchema = z.object({
  items: z.array(RentalDisputeSchema),
  nextCursor: z.string().nullable(),
})
export type RentalDisputeListResponse = z.infer<typeof RentalDisputeListResponseSchema>

/** 附件上传第一步：拿一次性 PUT 地址。扩展名由服务端按 `contentType` 推导。 */
export const RentalDisputeAttachmentPresignRequestSchema = z.strictObject({
  contentType: z.enum(ALLOWED_IMAGE_MIME),
})
export type RentalDisputeAttachmentPresignRequest = z.infer<
  typeof RentalDisputeAttachmentPresignRequestSchema
>

export const RentalDisputeAttachmentPresignResponseSchema = z.object({
  uploadUrl: z.url(),
  objectKey: z.string().min(1),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.iso.datetime(),
})
export type RentalDisputeAttachmentPresignResponse = z.infer<
  typeof RentalDisputeAttachmentPresignResponseSchema
>

export const RentalDisputeAttachmentConfirmRequestSchema = z.strictObject({
  objectKey: z.string().min(1),
})
export type RentalDisputeAttachmentConfirmRequest = z.infer<
  typeof RentalDisputeAttachmentConfirmRequestSchema
>

export const RentalDisputeAttachmentConfirmResponseSchema = z.object({
  attachment: RentalDisputeAttachmentSchema,
  created: z.boolean(),
})
export type RentalDisputeAttachmentConfirmResponse = z.infer<
  typeof RentalDisputeAttachmentConfirmResponseSchema
>

export const RentalDisputeEvidenceInputSchema = z.strictObject({
  messageId: MessageIdSchema,
})
export type RentalDisputeEvidenceInput = z.infer<typeof RentalDisputeEvidenceInputSchema>

export const RentalDisputeEvidenceResponseSchema = z.object({
  evidence: RentalDisputeEvidenceSchema,
  created: z.boolean(),
})
export type RentalDisputeEvidenceResponse = z.infer<typeof RentalDisputeEvidenceResponseSchema>

// ---------------------------------------------------------------------------
// 管理端
// ---------------------------------------------------------------------------

export const AdminRentalDisputeQueueQuerySchema = z.strictObject({
  status: RentalDisputeStatusSchema.optional(),
  type: RentalDisputeTypeSchema.optional(),
  q: z.string().trim().min(1).max(50).optional(),
  createdFrom: z.iso.datetime().optional(),
  createdTo: z.iso.datetime().optional(),
  /** 不透明游标（同 `RentalDisputeMineQuerySchema.cursor`）。 */
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})
export type AdminRentalDisputeQueueQuery = z.infer<typeof AdminRentalDisputeQueueQuerySchema>

export const AdminRentalDisputeItemSchema = z.object({
  dispute: RentalDisputeSchema,
  attachmentCount: z.number().int().nonnegative(),
  evidenceCount: z.number().int().nonnegative(),
})
export type AdminRentalDisputeItem = z.infer<typeof AdminRentalDisputeItemSchema>

export const AdminRentalDisputeListResponseSchema = z.object({
  items: z.array(AdminRentalDisputeItemSchema),
  nextCursor: z.string().nullable(),
})
export type AdminRentalDisputeListResponse = z.infer<typeof AdminRentalDisputeListResponseSchema>

export const AdminRentalDisputeResolveInputSchema = z.strictObject({
  resolution: RentalDisputeResolutionSchema,
  reason: z.string().trim().min(1).max(MAX_RENTAL_DISPUTE_RESOLUTION_NOTE_LENGTH),
})
export type AdminRentalDisputeResolveInput = z.infer<typeof AdminRentalDisputeResolveInputSchema>

export const AdminRentalDisputeDetailSchema = z.object({
  item: AdminRentalDisputeItemSchema,
  attachments: z.array(RentalDisputeAttachmentSchema),
  evidence: z.array(RentalDisputeEvidenceSchema),
  /** 同订单的其它未决争议（封顶 20 条）—— 一单可能双方各提一条。 */
  related: z.array(RentalDisputeSchema),
})
export type AdminRentalDisputeDetail = z.infer<typeof AdminRentalDisputeDetailSchema>

// ---------------------------------------------------------------------------
// 错误码
// ---------------------------------------------------------------------------

export const RentalDisputeErrorCodeSchema = z.enum([
  /** 404：租赁订单不存在，或当前查看者不是订单参与人（不泄漏存在性）。 */
  'RENTAL_DISPUTE_ORDER_NOT_FOUND',
  /** 404：争议不存在，或对当前查看者不可见。 */
  'RENTAL_DISPUTE_NOT_FOUND',
  /** 404：消息不存在，或不属于本订单推导出的那段会话。 */
  'RENTAL_DISPUTE_MESSAGE_NOT_FOUND',
  /** 409：争议已被处理 / 已撤回（终态不可复活，也不能再补材料）。 */
  'RENTAL_DISPUTE_NOT_PENDING',
  /** 409：并发处理冲突（另一位管理员已出结论，或发起人刚撤回）。 */
  'RENTAL_DISPUTE_CONFLICT',
  /** 422：附件张数超限（每人每争议最多 6 张）。 */
  'RENTAL_DISPUTE_ATTACHMENT_LIMIT',
  /** 422：附件对象键无效 / 不属于本次争议 / 内容校验失败。 */
  'RENTAL_DISPUTE_ATTACHMENT_INVALID',
  /**
   * 409：订单当前状态不允许发起争议。
   *
   * 判据是**履约事实**而不是状态字符串：首次取物确认存在（`firstPickupConfirmedAt IS NOT NULL`）
   * 才可能有「物品损坏 / 失联 / 押金」这类事实。`REQUESTED`（未接单）与从未取物的 `ACCEPTED`
   * 都没有这些前提；`REJECTED` / `WITHDRAWN` / `CANCELLED` 同理。
   *
   * **已完成的订单仍然可以发起**（票面验收第 1 条：已完成订单仍可保有开放争议）。
   * 与 M0 第 6 条一致：首次取物确认之后不能取消，只能走归还或争议。
   */
  'RENTAL_DISPUTE_ORDER_INELIGIBLE',
])
export type RentalDisputeErrorCode = z.infer<typeof RentalDisputeErrorCodeSchema>
