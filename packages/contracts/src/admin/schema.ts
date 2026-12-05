import { AuthStatusSchema, MeSchema, UidSchema } from '@fish/contracts/auth/user'
import {
  ListingCategorySchema,
  ListingConditionSchema,
  ListingStatusSchema,
} from '@fish/contracts/listings/schema'
import { ModerationDecisionSchema, ModerationStatusSchema } from '@fish/contracts/moderation/schema'
import { transactionStatusSchema } from '@fish/contracts/transactions/schema'
import { z } from 'zod'
import {
  AuditLogIdSchema,
  ChatModerationRecordIdSchema,
  DisputeIdSchema,
  FeedbackIdSchema,
  ListingIdSchema,
  ModerationRecordIdSchema,
  NativeAdSlotIdSchema,
  ProfileModerationRecordIdSchema,
  RentalDisputeIdSchema,
  ReportIdSchema,
  ReviewModerationRecordIdSchema,
  TransactionIdSchema,
  UserIdSchema,
  UserRestrictionIdSchema,
  WishModerationRecordIdSchema,
} from '../system/public-id'

/**
 * Admin Domain Contract（Issue #73）。
 *
 * 本目录是管理后台的唯一协议来源：API 与 Web 管理员页面都从这里 import，禁止在别处重复定义
 * 枚举或值域。设计取舍见 Issue #73。
 *
 * 边界：
 * - 普通用户的 `Me` DTO **不**暴露 `role`；只有 `/admin/me` 会返回带 `role` 的管理员资料。
 * - 所有列表统一游标分页（`{ items, nextCursor }`），`limit` 服务端封顶 50。
 * - 审计日志的 `before` / `after` 只允许存**脱敏快照**；禁止密码 / Cookie / 完整学号。
 *
 * Moderation DTO 复用 `@fish/contracts/moderation` 的结果值域；审核规则与敏感词内容仍由
 * Moderation Domain 负责，Admin 只消费脱敏结果并承载人工决定。
 */

// ---------------------------------------------------------------------------
// 角色
// ---------------------------------------------------------------------------

/** 用户角色。镜像 DB 枚举 `user_role`（packages/db/src/schema/users.ts），大小写不得漂移。 */
export const UserRoleSchema = z.enum(['USER', 'ADMIN'])
export type UserRole = z.infer<typeof UserRoleSchema>

/**
 * 账号注销状态（#464）。镜像 DB 枚举 `account_status`，大小写不得漂移。
 *
 * 与 `@fish/contracts/account-deletion` 的 `AccountDeletionStateSchema` **刻意不同**：
 * 那个是本人视角（`ACTIVE` / `DELETION_REQUESTED`，不含 `DELETED` —— 已注销账号读不到自己的
 * 状态，请求会 401）；这里是管理端视角，必须能看见 `DELETED` 这个终态。
 */
export const AdminAccountStatusSchema = z.enum(['ACTIVE', 'DELETION_REQUESTED', 'DELETED'])
export type AdminAccountStatus = z.infer<typeof AdminAccountStatusSchema>

// ---------------------------------------------------------------------------
// 当前管理员
// ---------------------------------------------------------------------------

/**
 * 管理后台可用能力。**只列已实现的能力**：#74 落地人工审核写入后再把
 * `MODERATION_WRITE` 加进这里，避免前端读到它不存在的权限。
 */
export const AdminCapabilitySchema = z.enum([
  'USERS_READ',
  'LISTINGS_READ',
  'OVERVIEW_READ',
  'AUDIT_LOGS_READ',
  'MODERATION_READ',
  'MODERATION_WRITE',
  'TRANSACTIONS_READ',
])
export type AdminCapability = z.infer<typeof AdminCapabilitySchema>

/** `/admin/me` 的管理员资料：复用认证域 `Me`，只补 `role`（敏感字段仍不返回）。 */
export const AdminMeSchema = MeSchema.extend({ role: UserRoleSchema })
export type AdminMe = z.infer<typeof AdminMeSchema>

export const AdminMeResponseSchema = z
  .object({
    admin: AdminMeSchema,
    capabilities: z.array(AdminCapabilitySchema),
  })
  // 契约自证：/admin/me 只对 ADMIN 提供服务（普通用户由 requireAdmin 拦在 403，到不了这里）。
  .refine((value) => value.admin.role === 'ADMIN', {
    path: ['admin', 'role'],
    message: '/admin/me 只对 ADMIN 提供服务',
  })
export type AdminMeResponse = z.infer<typeof AdminMeResponseSchema>

// ---------------------------------------------------------------------------
// 用户查询
// ---------------------------------------------------------------------------

/** 管理员视角的用户摘要。不返回密码哈希、手机号等敏感凭据。 */
export const AdminUserSummarySchema = z.object({
  id: UserIdSchema,
  /** 人类可读 UID（#703）：10 位数字字符串，管理端展示为「UID 1234567890」并按它精确定位。 */
  uid: UidSchema,
  nickname: z.string(),
  authStatus: AuthStatusSchema,
  role: UserRoleSchema,
  createdAt: z.iso.datetime(),
  /** 在售+非在售的发布商品总数（含 OFFLINE / RESERVED / SOLD）。 */
  listingCount: z.number().int().nonnegative(),
  /** 最近一次登录会话时间（sessions.created_at）；从未登录为 `null`。 */
  lastActivityAt: z.iso.datetime().nullable(),
  /**
   * 账号注销状态（#464）。管理端**只读**：没有任何强制注销 / 硬删除入口，注销只能由本人
   * 在端点发起（#464 验收：禁止未获准管理员任意硬删除）。
   *
   * `DELETION_REQUESTED` = 冷静期内（7 天，可本人撤回，写操作全被 403 拒绝、在架商品已下架）；
   * `DELETED` = 已去标识化（昵称是「已注销用户」占位串、头像/签名清空、登录凭据全部断开）。
   */
  accountStatus: AdminAccountStatusSchema,
  /** 注销申请时刻；非冷静期 / 已执行为 `null`（去标识化时两个时间戳都会被清空）。 */
  deletionRequestedAt: z.iso.datetime().nullable(),
  /** 计划执行去标识化的时刻（申请时刻 + 冷静期）；非冷静期为 `null`。 */
  purgeScheduledAt: z.iso.datetime().nullable(),
})
export type AdminUserSummary = z.infer<typeof AdminUserSummarySchema>

export const AdminUserSummaryPageSchema = z.object({
  items: z.array(AdminUserSummarySchema),
  /** 不透明游标：前端严禁解析或构造，只能原样回传上一页的值。 */
  nextCursor: z.string().nullable(),
})
export type AdminUserSummaryPage = z.infer<typeof AdminUserSummaryPageSchema>

/** 商品状态分桶（用户详情的商品统计）。值集与 #6 的 `ListingStatusSchema` 一致。 */
export const AdminListingStatusCountSchema = z.object({
  ACTIVE: z.number().int().nonnegative(),
  RESERVED: z.number().int().nonnegative(),
  SOLD: z.number().int().nonnegative(),
  OFFLINE: z.number().int().nonnegative(),
})
export type AdminListingStatusCount = z.infer<typeof AdminListingStatusCountSchema>

export const AdminAuditTargetTypeSchema = z.enum([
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
  'NATIVE_AD_SLOT',
  /** #710 RNT-06：租赁争议（`rdp_`）。与交易争议的 `DISPUTE`（`dsp_`）分开。 */
  'RENTAL_DISPUTE',
])
export type AdminAuditTargetType = z.infer<typeof AdminAuditTargetTypeSchema>

export const AdminAuditTargetIdSchema = z.union([
  UserIdSchema,
  ListingIdSchema,
  ModerationRecordIdSchema,
  ReportIdSchema,
  DisputeIdSchema,
  FeedbackIdSchema,
  UserRestrictionIdSchema,
  ChatModerationRecordIdSchema,
  WishModerationRecordIdSchema,
  ProfileModerationRecordIdSchema,
  ReviewModerationRecordIdSchema,
  RentalDisputeIdSchema,
  NativeAdSlotIdSchema,
])

const auditTargetIdByType = {
  USER: UserIdSchema,
  LISTING: ListingIdSchema,
  MODERATION_RECORD: ModerationRecordIdSchema,
  REPORT: ReportIdSchema,
  DISPUTE: DisputeIdSchema,
  FEEDBACK: FeedbackIdSchema,
  USER_RESTRICTION: UserRestrictionIdSchema,
  CHAT_MODERATION_RECORD: ChatModerationRecordIdSchema,
  WISH_MODERATION_RECORD: WishModerationRecordIdSchema,
  PROFILE_MODERATION_RECORD: ProfileModerationRecordIdSchema,
  REVIEW_MODERATION_RECORD: ReviewModerationRecordIdSchema,
  NATIVE_AD_SLOT: NativeAdSlotIdSchema,
  RENTAL_DISPUTE: RentalDisputeIdSchema,
} satisfies Record<AdminAuditTargetType, (typeof AdminAuditTargetIdSchema.options)[number]>

function auditTargetMatches(value: {
  targetType?: AdminAuditTargetType
  targetId?: z.infer<typeof AdminAuditTargetIdSchema> | null
}): boolean {
  return (
    value.targetId == null ||
    value.targetType === undefined ||
    auditTargetIdByType[value.targetType].safeParse(value.targetId).success
  )
}

export const AdminUserDetailSchema = z.object({
  user: AdminUserSummarySchema,
  listingStats: AdminListingStatusCountSchema,
  /**
   * 该用户当前**生效中**的限制（#73 PR3，评审 m6）。
   *
   * Admin 需要它才能让治理按钮反映真实状态：没有这个字段时前端只能把三个按钮
   * （限制发布 / 封禁 / 解除限制）恒定全显，于是「没有任何生效限制的用户」也会看到一个
   * 点了必然 409 的解除按钮，无从判断该用户当前到底受什么限制。
   *
   * 只列生效中的（不含已过期 / 已解除）——历史限制都在 `recentAuditLogs` 里。
   */
  activeRestrictions: z.array(
    z.object({
      id: UserRestrictionIdSchema,
      type: z.string(),
      reason: z.string(),
      expiresAt: z.iso.datetime().nullable(),
      createdAt: z.iso.datetime(),
    }),
  ),
  /** 最近 10 条针对该用户的 Admin 操作（时间倒序；空数组 = 无操作记录）。 */
  recentAuditLogs: z.array(
    z
      .object({
        id: AuditLogIdSchema,
        action: z.string(),
        targetType: AdminAuditTargetTypeSchema,
        targetId: AdminAuditTargetIdSchema.nullable(),
        reason: z.string().nullable(),
        createdAt: z.iso.datetime(),
      })
      .refine(auditTargetMatches, { path: ['targetId'], message: '审计目标 ID 与资源类型不匹配' }),
  ),
})
export type AdminUserDetail = z.infer<typeof AdminUserDetailSchema>

// ---------------------------------------------------------------------------
// 商品查询
// ---------------------------------------------------------------------------

export const AdminSellerSummarySchema = z.object({
  id: UserIdSchema,
  nickname: z.string(),
})
export type AdminSellerSummary = z.infer<typeof AdminSellerSummarySchema>

export const AdminListingSummarySchema = z.object({
  id: ListingIdSchema,
  title: z.string(),
  priceCents: z.number().int().nonnegative(),
  // 直接复用商品域枚举：这三个字段的数据来源就是 `listings` 表的同名列，
  // 写成 `z.string()` 会让 Web 拿到 `string`（被迫 `as never`），契约也挡不住非法值。
  category: ListingCategorySchema,
  condition: ListingConditionSchema,
  status: ListingStatusSchema,
  createdAt: z.iso.datetime(),
  /** 无图商品为 `null`（与 #6 `ListingCardSchema.coverUrl` 同口径）。 */
  coverUrl: z.url().nullable(),
  seller: AdminSellerSummarySchema,
})
export type AdminListingSummary = z.infer<typeof AdminListingSummarySchema>

export const AdminListingSummaryPageSchema = z.object({
  items: z.array(AdminListingSummarySchema),
  nextCursor: z.string().nullable(),
})
export type AdminListingSummaryPage = z.infer<typeof AdminListingSummaryPageSchema>

export const AdminListingDetailSchema = z.object({
  id: ListingIdSchema,
  title: z.string(),
  description: z.string(),
  priceCents: z.number().int().nonnegative(),
  category: ListingCategorySchema,
  condition: ListingConditionSchema,
  status: ListingStatusSchema,
  /**
   * 审核引擎视角的状态（#73 PR3，评审 M3）。
   *
   * 与 `status` 分开：治理下架会同时写 `status='OFFLINE'` 与 `moderationStatus='BLOCKED'`，
   * 而审核引擎屏蔽商品时只写后者（`status` 保持卖家放的状态）。Admin 要靠它区分
   * 「这条该走 restore 还是走人工审核」。
   */
  moderationStatus: z.enum(['APPROVED', 'REVIEW', 'BLOCKED']),
  /**
   * 治理下架时刻；`null` = 没有被治理下架过（评审 M3）。
   *
   * 恢复上架按钮只在这一列非空时可用——否则会把审核引擎屏蔽的商品放回公开列表，
   * 等于用治理端点绕过审核。
   */
  governanceDelistedAt: z.iso.datetime().nullable(),
  urgent: z.boolean(),
  negotiable: z.boolean(),
  free: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  images: z.array(z.object({ url: z.url(), sortOrder: z.number().int().nonnegative() })),
  seller: AdminSellerSummarySchema,
  /** 最近 10 条针对该商品的 Admin 操作（时间倒序；空数组 = 无操作记录）。 */
  recentAuditLogs: z.array(
    z.object({
      id: AuditLogIdSchema,
      action: z.string(),
      targetType: AdminAuditTargetTypeSchema,
      reason: z.string().nullable(),
      createdAt: z.iso.datetime(),
    }),
  ),
})
export type AdminListingDetail = z.infer<typeof AdminListingDetailSchema>

// ---------------------------------------------------------------------------
// 平台概览
// ---------------------------------------------------------------------------

/**
 * 固定口径的聚合指标。**只提供预定义指标，不接受任意 SQL / 任意聚合表达式**。
 *
 * #74 Moderation 落地前不在此返回「待人工审核数 / 近 7 日审核通过·拦截数」——那两个口径依赖
 * #74 的表，先硬编码 0 或假装有值都是错的；#74 冻结后在此增量补充。
 */
export const AdminOverviewSchema = z.object({
  totalUsers: z.number().int().nonnegative(),
  newUsersLast24h: z.number().int().nonnegative(),
  /** listings.status = ACTIVE 的在售商品数。 */
  activeListings: z.number().int().nonnegative(),
  /** transactions.status = COMPLETED 的完成交易数。 */
  completedTransactions: z.number().int().nonnegative(),
  /**
   * 待人工审核数：`listings.moderation_status = 'REVIEW'` 的商品数（#73 治理半场 PR4）。
   * 与审核队列条目不是同一个口径——队列按「每条 listing 只显示最新 REVIEW 记录」去重，
   * 这里数的是商品，用于概览卡片刻意不重申。
   */
  pendingReviewRecords: z.number().int().nonnegative(),
  /** 待处理举报数：`reports.status = 'PENDING'` 的全量 count，不是当前页条数。 */
  pendingReports: z.number().int().nonnegative(),
  /** 近 7 日新增举报数（含已处理），`reports.created_at >= now() - 7 days`。 */
  reportsLast7d: z.number().int().nonnegative(),
  /**
   * 生效中的限制数：`user_restrictions` 的全量 count，谓词是
   * `status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > now())`。
   *
   * `expires_at` 是惰性判断（没有定时任务，到期行在表里仍是 ACTIVE），所以必须和读时
   * 同一个谓词。写成裸 `status='ACTIVE'` 会把已过期但仍标 ACTIVE 的行算进来，Overview
   * 虚高，且与写入口的放行行为不一致。
   */
  activeRestrictions: z.number().int().nonnegative(),
})
export type AdminOverview = z.infer<typeof AdminOverviewSchema>

// ---------------------------------------------------------------------------
// 审计日志
// ---------------------------------------------------------------------------

/** Admin 动作枚举。高风险人工审核决定必须写入不可变审计日志。 */
export const AdminAuditActionSchema = z.enum([
  'ADMIN_PROMOTED',
  'MODERATION_DECISION',
  // #73 治理半场 PR2：处理举报（只写结果，不动商品或用户）。
  'REPORT_DECISION',
  // #465：处理交易争议（只写结论，不改成交事实、不触发治理）。
  'DISPUTE_DECISION',
  // #463：处理意见反馈（回复 / 结单，不触发治理）。
  'FEEDBACK_DECISION',
  // #73 治理半场 PR3：五个治理端点各一个 action，审计可按动作单独筛选。
  'LISTING_DELISTED',
  'LISTING_RESTORED',
  'USER_RESTRICTED',
  'USER_RESTRICTION_LIFTED',
  'USER_BANNED',
  'USER_UNBANNED',
  /**
   * #464 账号注销：冷静期到期、去标识化执行完成后由 **worker 写入的系统审计行**（不是管理员
   * 动作）。`actor` 为 `null`、`targetType` 为 `USER`、`targetId` 为被注销用户；`before` /
   * `after` 只记状态与删除计数，不记原始资料。
   *
   * 取值必须与 `packages/db/src/schema/admin.ts` 的 `admin_audit_action` pgEnum 一致：DB 侧
   * 已含该值（`apps/worker/src/jobs/account-deletion/purge.ts` 写入），契约侧漏了它会让
   * `toAuditLogEntry` 的 safeParse 失败、该审计行被 `pageOf` 静默丢弃，按此 action 过滤还会
   * 422。
   */
  'ACCOUNT_DELETION_COMPLETED',
  /** #694 M2：人工处理聊天待审消息（ALLOW 投递 / BLOCK 拒绝）。 */
  'CHAT_MODERATION_DECISION',
  'WISH_MODERATION_DECISION',
  /** #694 M5：人工处理用户资料（昵称 / 签名 / 头像）待审。 */
  'PROFILE_MODERATION_DECISION',
  /** #694 M5c：人工处理交易评价图片待审（放行 / 拒绝）。 */
  'REVIEW_MODERATION_DECISION',
  /** #710 RNT-06：管理员对租赁争议出结论（含处置依据）。 */
  'RENTAL_DISPUTE_DECISION',
  /** #710 RNT-06：管理员查看租赁争议证据（同一管理员 + 同一争议只记首次）。 */
  'RENTAL_EVIDENCE_VIEWED',
  'AD_STATUS_CHANGED',
  /** #710 RNT-06：管理员强制处置租赁订单（下架 / 终止）。 */
  'RENTAL_ORDER_OVERRIDE',
])
export type AdminAuditAction = z.infer<typeof AdminAuditActionSchema>

export const AdminAuditLogEntrySchema = z
  .object({
    id: AuditLogIdSchema,
    /** 操作者；用户被删或初始化提升（无既有 actor）时为 `null`。 */
    actor: z
      .object({
        id: UserIdSchema,
        nickname: z.string(),
      })
      .nullable(),
    action: AdminAuditActionSchema,
    targetType: AdminAuditTargetTypeSchema,
    targetId: AdminAuditTargetIdSchema.nullable(),
    /** 脱敏快照（不存密码 / Cookie / 完整学号）。 */
    before: z.record(z.string(), z.unknown()).nullable(),
    after: z.record(z.string(), z.unknown()).nullable(),
    reason: z.string().nullable(),
    requestId: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .refine(auditTargetMatches, { path: ['targetId'], message: '审计目标 ID 与资源类型不匹配' })
export type AdminAuditLogEntry = z.infer<typeof AdminAuditLogEntrySchema>

export const AdminAuditLogPageSchema = z.object({
  items: z.array(AdminAuditLogEntrySchema),
  nextCursor: z.string().nullable(),
})
export type AdminAuditLogPage = z.infer<typeof AdminAuditLogPageSchema>

// ---------------------------------------------------------------------------
// Moderation / transaction 查询
// ---------------------------------------------------------------------------

/**
 * 审核记录的上游元数据（#228）。`provider` 是这次判定的来源，其余五列的**含义随 provider 变化**，
 * 读的时候必须先看 provider，不能把 `suggestion` / `subLabel` 一律当成腾讯原始结论：
 *
 * - `TENCENT_TMS` / `TENCENT_IMS`：`suggestion` / `label` / `subLabel` / `score` 是腾讯原始结论，
 *   `providerRequestId` 是腾讯 `RequestId`，用于对账与排障。
 * - `LOCAL`：本地词表判定。`suggestion` 由本地 decision 派生（`Pass` / `Review` / `Block`），
 *   `subLabel` 是命中的**本地规则码**（如 `EXTERNAL_CONTACT`），`label` / `score` /
 *   `providerRequestId` 为 NULL——本地词表没有腾讯的 Label 与 Score，也没有上游请求。
 * - `MANUAL`：人工改判，只有 `provider` 非空，其余五列均为 NULL（人工结论看 `decision` 与审计日志）。
 *
 * **只出现在 Admin 读路径**：普通用户的 Listing 响应永远不带这些字段（#228「不向客户端暴露
 * Label/Score/命中策略」）。`score` 只供审计与策略校准，不参与判定。
 */
export const AdminModerationProviderSchema = z.enum([
  'LOCAL',
  'TENCENT_TMS',
  'TENCENT_IMS',
  'MANUAL',
])
export const AdminModerationSuggestionSchema = z.enum(['Pass', 'Review', 'Block'])

export const AdminModerationRecordSchema = z.object({
  id: ModerationRecordIdSchema,
  listingId: ListingIdSchema.nullable(),
  sellerId: UserIdSchema,
  action: z.string().min(1),
  titleSnapshot: z.string(),
  descriptionSnapshot: z.string(),
  decision: ModerationDecisionSchema,
  matchedRules: z.array(z.string()),
  matchedTermsMasked: z.array(z.string()),
  ruleVersion: z.string().min(1),
  /** #228 之前的历史行没有来源概念，一律 NULL。 */
  provider: AdminModerationProviderSchema.nullable(),
  providerRequestId: z.string().nullable(),
  suggestion: AdminModerationSuggestionSchema.nullable(),
  label: z.string().nullable(),
  subLabel: z.string().nullable(),
  score: z.number().nullable(),
  createdAt: z.iso.datetime(),
})
export type AdminModerationRecord = z.infer<typeof AdminModerationRecordSchema>

export const AdminModerationQueueItemSchema = z.object({
  record: AdminModerationRecordSchema,
  listing: z.object({
    id: ListingIdSchema,
    title: z.string(),
    description: z.string(),
    status: ListingStatusSchema,
    moderationStatus: ModerationStatusSchema,
    moderationReason: z.string().nullable(),
    createdAt: z.iso.datetime(),
  }),
  seller: z.object({ id: UserIdSchema, nickname: z.string() }),
})
export type AdminModerationQueueItem = z.infer<typeof AdminModerationQueueItemSchema>

export const AdminModerationQueueSchema = z.object({
  items: z.array(AdminModerationQueueItemSchema),
  nextCursor: z.string().nullable(),
})
export type AdminModerationQueue = z.infer<typeof AdminModerationQueueSchema>

/**
 * 模型二审：只在腾讯判 REVIEW 时才可能有一条。
 *
 * `decision` 是模型自己的结论，`outcome` 是**平台最终怎么用它**——两者必须分开看：
 * `SHADOW` 表示只记录不生效（上线第一周），`PENDING` 表示模型没把握/出错、仍走人工。
 * `reason` 只进后台，不得透给卖家（卖家只看到固定话术）。
 */
export const AdminModerationModelReviewSchema = z.object({
  model: z.string().min(1),
  promptVersion: z.string().min(1),
  decision: z.enum(['PASS', 'BLOCK', 'UNSURE', 'ERROR']),
  category: z.string().nullable(),
  reason: z.string(),
  evidence: z.array(z.string()),
  confidence: z.number().nullable(),
  latencyMs: z.number().int().nullable(),
  outcome: z.enum(['SHADOW', 'AUTO_PASSED', 'AUTO_REJECTED', 'PENDING']),
  createdAt: z.iso.datetime(),
})
export type AdminModerationModelReview = z.infer<typeof AdminModerationModelReviewSchema>

export const AdminModerationDetailSchema = z.object({
  item: AdminModerationQueueItemSchema,
  history: z.array(AdminModerationRecordSchema),
  machineDecision: ModerationDecisionSchema.nullable(),
  modelReview: AdminModerationModelReviewSchema.nullable(),
  humanDecision: z
    .object({
      decision: z.enum(['ALLOW', 'BLOCK']),
      reason: z.string(),
      actor: z.object({ id: UserIdSchema, nickname: z.string() }).nullable(),
      /** 代为操作的人（飞书群成员昵称）；与 `actor` 并列，避免把群成员都记在 Owner 名下。 */
      actorLabel: z.string().nullable(),
      decidedAt: z.iso.datetime(),
    })
    .nullable(),
})
export type AdminModerationDetail = z.infer<typeof AdminModerationDetailSchema>

/**
 * 审核记录检索（#73 治理半场 PR4）：与 `AdminModerationQueueSchema` 同一条目形状，
 * 但**不带**「只留每条 listing 最新 REVIEW 记录」和「只列待审商品」这两个收窄——
 * 队列是工作清单，这里是已经离开队列的历史（含 ALLOW / BLOCK / 仍 REVIEW 的）。
 */
export const AdminModerationRecordsSchema = z.object({
  /** 记录可比商品存活更久；物理删除商品后仍展示审核快照。 */
  items: z.array(
    AdminModerationQueueItemSchema.extend({
      listing: AdminModerationQueueItemSchema.shape.listing.nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
})
export type AdminModerationRecords = z.infer<typeof AdminModerationRecordsSchema>

export const AdminTransactionSchema = z.object({
  id: TransactionIdSchema,
  listingId: ListingIdSchema,
  listingTitle: z.string(),
  buyer: z.object({ id: UserIdSchema, nickname: z.string() }),
  seller: z.object({ id: UserIdSchema, nickname: z.string() }),
  amountCents: z.number().int().nonnegative(),
  status: transactionStatusSchema,
  buyerConfirmedAt: z.iso.datetime().nullable(),
  sellerConfirmedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  cancelledAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type AdminTransaction = z.infer<typeof AdminTransactionSchema>

export const AdminTransactionPageSchema = z.object({
  items: z.array(AdminTransactionSchema),
  nextCursor: z.string().nullable(),
})
export type AdminTransactionPage = z.infer<typeof AdminTransactionPageSchema>

// ---------------------------------------------------------------------------
// 错误码
// ---------------------------------------------------------------------------

export const AdminErrorCodeSchema = z.enum([
  /**
   * 403：已登录但角色不是 ADMIN，或角色查询失败。**稳定判据**：
   * 普通用户访问任何 `/admin/*` 都返回它，不能靠修改前端状态绕过。
   */
  'FORBIDDEN',
  /** 404：管理查询的目标（用户 / 商品）不存在。管理后台内部工具，不做存在性隐藏。 */
  'ADMIN_NOT_FOUND',
  /** 409：审核记录已被其它管理员处理，避免覆盖最终决定。 */
  'MODERATION_CONFLICT',
])
export type AdminErrorCode = z.infer<typeof AdminErrorCodeSchema>

// ---------------------------------------------------------------------------
// 查询参数。`limit` 默认 20、服务端封顶 50；越界 → 422。
// 游标对前端不透明，只校验形态（`min(1)`），内容校验在服务端 `decodeCursor`。
// 预留给 #74 的 `reviewStatus` 等筛选不再此定义（待 #74 Contract 冻结）。
// ---------------------------------------------------------------------------

export const AdminUsersQuerySchema = z.strictObject({
  /** UID 精确匹配或昵称前缀搜索。 */
  q: z.string().trim().min(1).max(50).optional(),
  authStatus: AuthStatusSchema.optional(),
  role: UserRoleSchema.optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

export const AdminListingsQuerySchema = z.strictObject({
  /** title / description 子串搜索。 */
  q: z.string().trim().min(1).max(50).optional(),
  status: ListingStatusSchema.optional(),
  sellerId: UserIdSchema.optional(),
  /**
   * 时间段（**左闭右开**：`>= createdFrom` 且 `< createdTo`，与 `store.ts` 的条件一致）；
   * ISO datetime。取「含边界」的客户端会丢掉恰好等于 `createdTo` 的那条记录。
   */
  createdFrom: z.iso.datetime().optional(),
  createdTo: z.iso.datetime().optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

export const AdminAuditLogsQuerySchema = z
  .strictObject({
    actorId: UserIdSchema.optional(),
    action: AdminAuditActionSchema.optional(),
    includeAdEvents: z.literal('1').optional(),
    targetType: AdminAuditTargetTypeSchema.optional(),
    targetId: AdminAuditTargetIdSchema.optional(),
    /** 同 `AdminListingsQuerySchema`：左闭右开。 */
    createdFrom: z.iso.datetime().optional(),
    createdTo: z.iso.datetime().optional(),
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .refine(auditTargetMatches, { path: ['targetId'], message: '审计目标 ID 与资源类型不匹配' })

export const AdminModerationQueueQuerySchema = z.strictObject({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

/**
 * 审核记录检索参数（#73 治理半场 PR4）。与 `AdminModerationQueueQuerySchema` 的区别只有
 * 筛选维度——分页口径（`limit` 默认 20 封顶 50、cursor 形态）完全一致。
 */
export const AdminModerationRecordsQuerySchema = z.strictObject({
  /** 机器 / 人工判定。`REVIEW` 会同时列出机器判 REVIEW 与已被人工决定的记录。 */
  decision: ModerationDecisionSchema.optional(),
  listingId: ListingIdSchema.optional(),
  /**
   * 商品关键词搜索（ILIKE，`%_\` 转义）。检索的是 listings 表的**当前** title /
   * description，不是记录上的快照——快照是当时内容，按现标题找不到对应行。同
   * `AdminListingsQuerySchema.q` 的口径，行为一致。
   */
  q: z.string().trim().min(1).max(50).optional(),
  /** 同 `AdminListingsQuerySchema`：左闭右开。 */
  createdFrom: z.iso.datetime().optional(),
  createdTo: z.iso.datetime().optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

export const AdminTransactionQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(50).optional(),
  status: transactionStatusSchema.optional(),
  buyerId: UserIdSchema.optional(),
  sellerId: UserIdSchema.optional(),
  listingId: ListingIdSchema.optional(),
  createdFrom: z.iso.datetime().optional(),
  createdTo: z.iso.datetime().optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})
