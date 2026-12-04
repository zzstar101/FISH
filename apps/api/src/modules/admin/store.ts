import type {
  RecommendationLifecycle,
  RecommendationLifecycleHoursSummary,
} from '@fish/contracts/admin/recommendation-metrics'
import type {
  AdminAuditAction,
  AdminAuditTargetType,
  AdminListingStatusCount,
  UserRole,
} from '@fish/contracts/admin/schema'
import type { AuthStatus } from '@fish/contracts/auth/user'
import type { ListingStatus } from '@fish/contracts/listings/schema'
import { RANK_EVAL_RELEVANCE_GRADES } from '@fish/contracts/recommendation/eval'
import { RECOMMENDATION_STRATEGY_VERSION_NONE } from '@fish/contracts/recommendation/schema'
import type { Db } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { jsonParam } from '@fish/db/json'
import { adminAuditLogs } from '@fish/db/schema/admin'
import { userRestrictions } from '@fish/db/schema/governance'
import { listingImages, listings } from '@fish/db/schema/listings'
import { recommendationEvents } from '@fish/db/schema/recommendation-events'
import { recommendationRequestItems } from '@fish/db/schema/recommendation-request-items'
import { recommendationRequests } from '@fish/db/schema/recommendation-requests'
import { reports } from '@fish/db/schema/reports'
import { sessions } from '@fish/db/schema/sessions'
import { transactions } from '@fish/db/schema/transactions'
import { users } from '@fish/db/schema/users'
import { and, asc, desc, eq, type SQL, sql } from 'drizzle-orm'
import { ACTIVE_RESTRICTION_WHERE } from '../governance/store'
import { ModerationSettlementError, type ModerationStore } from '../moderation/store'
import { createdAtCursorText, cursorCondition } from './cursor'

/**
 * Admin store（#73）：管理后台的全部 SQL。
 *
 * 全部走 drizzle typed builder / `db.execute`（Bun 原生 `bun:sql`），不引入 pg / postgres。
 * 读模型与 #6 / #7 / #12 的既有口径保持一致：
 * - 封面只认 `sort_order = 0`（#6 契约 §1）；
 * - 时间倒序 `created_at DESC, id DESC` 游标分页（列表接口）；
 * - jsonb 列（审计的 before/after）用 typed builder 读 → 对象；写经 `jsonParam()` 避免
 *   bun-sql 双重 stringify（见 `@fish/db/json` 的实测说明）。
 */

/**
 * "有效意向"事件类型 = 离线评估里相关性分级 ≥ 2 的那几类（`RANK_EVAL_RELEVANCE_GRADES`）。
 *
 * 从契约的分级表**派生**而不是抄一份字面量：抄一份的话，以后给分级表加一个 2 分事件，
 * 离线的 `firstPublishToFirstIntentHours` 会跟着变、线上同名指标却不会，两个指标静默漂移
 * （`packages/contracts/src/recommendation/eval.ts` 里 `RANK_EVAL_NEGATIVE_EVENT_TYPES`
 * 复用排序层常量是同一条理由）。
 */
const LIFECYCLE_INTENT_EVENT_TYPES = Object.entries(RANK_EVAL_RELEVANCE_GRADES)
  .filter(([, grade]) => grade >= 2)
  .map(([eventType]) => eventType)

/** 与 profile/store.ts 相同的裸 SQL 行归一：`db.execute` 的返回形状是 `{ rows }`。 */
function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  if (result && typeof result === 'object' && Array.isArray((result as { rows?: unknown }).rows)) {
    return (result as { rows: Record<string, unknown>[] }).rows
  }
  return []
}

export interface UserSummaryRow {
  id: string
  /** 人类可读 UID（#703）：10 位数字字符串。 */
  uid: string
  nickname: string
  authStatus: string
  role: string
  createdAt: Date
  /** 微秒精度的 `created_at` 文本（游标用，见 cursor.ts）。 */
  createdAtCursor: string
  listingCount: number
  lastActivityAt: Date | null
  /** #464 账号注销状态（`account_status`）：ACTIVE / DELETION_REQUESTED / DELETED。 */
  accountStatus: string
  /** 注销申请时刻；非冷静期 / 已执行为 `null`。 */
  deletionRequestedAt: Date | null
  /** 计划去标识化时刻；非冷静期为 `null`。 */
  purgeScheduledAt: Date | null
}

export interface ListingSummaryRow {
  id: string
  title: string
  priceCents: number
  category: string
  condition: string
  status: string
  createdAt: Date
  /** 微秒精度的 `created_at` 文本（游标用，见 cursor.ts）。 */
  createdAtCursor: string
  coverObjectKey: string | null
  sellerId: string
  sellerNickname: string
}

export interface ListingImageRow {
  objectKey: string
  sortOrder: number
}

export interface AuditLogRow {
  id: string
  actorUserId: string | null
  actorNickname: string | null
  action: string
  targetType: string
  targetId: string
  /** jsonb 由 typed builder 解析成对象；合同/历史脏值态由 service 兜底。 */
  before: unknown
  after: unknown
  reason: string | null
  requestId: string | null
  createdAt: Date
  /** 微秒精度的 `created_at` 文本（游标用，见 cursor.ts）。 */
  createdAtCursor: string
}

export interface AuditLogSummaryRow {
  id: string
  action: string
  targetType: string
  targetId: string
  reason: string | null
  createdAt: Date
}

export interface ModerationRecordRow {
  id: string
  listingId: string | null
  sellerId: string
  action: string
  titleSnapshot: string
  descriptionSnapshot: string
  decision: string
  matchedRules: string[]
  matchedTermsMasked: string[]
  ruleVersion: string
  /** #228 的上游可追溯字段；#228 之前的历史行为 null。 */
  provider: string | null
  providerRequestId: string | null
  suggestion: string | null
  label: string | null
  subLabel: string | null
  score: number | null
  createdAt: Date
  createdAtCursor: string
}

export interface ModerationListingRow {
  id: string
  title: string
  description: string
  status: string
  moderationStatus: string
  moderationReason: string | null
  createdAt: Date
}

export interface ModerationSellerRow {
  id: string
  nickname: string
}

export interface ModerationQueueRow {
  id: string
  createdAtCursor: string
  record: ModerationRecordRow
  listing: ModerationListingRow
  seller: ModerationSellerRow
}

export type ModerationHistoryRow = Omit<ModerationQueueRow, 'listing'> & {
  listing: ModerationListingRow | null
}

export interface ModerationDetailRow {
  record: ModerationRecordRow
  listing: ModerationListingRow
  seller: ModerationSellerRow
  history: ModerationRecordRow[]
  /** 最新一条模型复核记录。NULL = 没跑过（腾讯直接 ALLOW/BLOCK、或模型开关未开）。 */
  modelReview: {
    model: string
    promptVersion: string
    decision: string
    category: string | null
    reason: string
    evidence: unknown
    confidence: number | string | null
    latencyMs: number | string | null
    outcome: string
    createdAt: Date
  } | null
  humanDecision: {
    decision: 'ALLOW' | 'BLOCK'
    reason: string
    actorId: string | null
    actorNickname: string | null
    actorLabel: string | null
    decidedAt: Date
  } | null
}

export interface AdminTransactionRow {
  id: string
  listingId: string
  listingTitle: string
  buyerId: string
  buyerNickname: string
  sellerId: string
  sellerNickname: string
  amountCents: number
  status: string
  buyerConfirmedAt: Date | null
  sellerConfirmedAt: Date | null
  completedAt: Date | null
  cancelledAt: Date | null
  createdAt: Date
  updatedAt: Date
  createdAtCursor: string
}

export interface OverviewRow {
  totalUsers: number
  newUsersLast24h: number
  activeListings: number
  completedTransactions: number
  pendingReviewRecords: number
  pendingReports: number
  reportsLast7d: number
  activeRestrictions: number
}

/**
 * 推荐指标（#323 R6）的**原始计数**行：一个窗口内的所有数据库侧计数。
 *
 * 这里只出计数、不出比率：比率的分母口径（0/0 → `null`）是契约层的事，放在 service 里算，
 * SQL 保持"数数"这一件事。
 */
export interface RecommendationMetricsRow {
  /** `recommendation_requests.requested_at ∈ 窗口` 的请求数（请求轴）。 */
  feedRequests: number
  /** 其中 `strategy_version = 'rec-v1-none'` 的降级透传请求数。 */
  degradedFeedRequests: number
  /** 其中走了排序的请求数（`strategy_version <> 'rec-v1-none'`）——空快照率的分母。 */
  rankedFeedRequests: number
  /** 排序请求里快照 0 行的数量（`emptyRankedFeedRate` 的分子）。 */
  emptyRankedFeedRequests: number
  /** 窗口内快照行总数（`repeatedExposureRate` 以它作分母）。 */
  snapshotItems: number
  /** 快照里去重的 `(身份, 商品)` 对数（`repeatedExposureRate` 的分子）。 */
  snapshotDistinctPairs: number
  /** 事件轴窗口内按类型统计的**带归因**事件数（`request_id IS NOT NULL`）。 */
  attributedEventCounts: ReadonlyMap<string, number>
  /** 归因曝光总数（`IMPRESSION` + 窗口 + 有归因）；也是卖家集中度与陈旧率的分母。 */
  attributedImpressions: number
  /** 曝光最集中的单个卖家拿到的归因曝光数。 */
  topSellerExposures: number
  /** 曝光最集中的前 10 个卖家合计的归因曝光数。 */
  top10SellerExposures: number
  /** 归因曝光中商品**当前** `status <> 'ACTIVE'`（SOLD / RESERVED / OFFLINE）的数量。 */
  staleListingExposures: number
  /**
   * 生命周期三项（M8）：窗口内归因事件 + 窗口内创建的商品。口径与离线评估
   * `apps/worker/src/jobs/recommendation/eval.ts:470-512` 一致，见契约
   * `@fish/contracts/admin/recommendation-metrics` 的 `RecommendationLifecycleSchema`。
   */
  lifecycle: RecommendationLifecycle
}

export type ListUsersCriteria = {
  q: string | undefined
  authStatus: AuthStatus | undefined
  role: UserRole | undefined
  cursor: { createdAt: string; id: string } | null
  limit: number
}

export type ListListingsCriteria = {
  q: string | undefined
  status: ListingStatus | undefined
  sellerId: string | undefined
  /**
   * 时间段（含边界）。只接受 ISO datetime（router 已在 zod 校验）；SQL 用
   * `>=` / `<`（左闭右开），避免同一毫秒的边界行在翻页时重复 / 漏掉。
   */
  createdFrom: Date | undefined
  createdTo: Date | undefined
  cursor: { createdAt: string; id: string } | null
  limit: number
}

export type ListAuditLogsCriteria = {
  includeAdEvents: boolean
  actorId: string | undefined
  action: AdminAuditAction | undefined
  targetType: AdminAuditTargetType | undefined
  targetId: string | undefined
  targetTable: string | undefined
  createdFrom: Date | undefined
  createdTo: Date | undefined
  cursor: { createdAt: string; id: string } | null
  limit: number
}

export type ListModerationQueueCriteria = {
  cursor: { createdAt: string; id: string } | null
  limit: number
}

/**
 * 审核记录检索参数（#73 治理半场 PR4）。
 *
 * 与队列（`ListModerationQueueCriteria`）的关键区别：这里**没有任何内置收窄**——
 * 队列强制「只在审商品 + 每条 listing 只留最新 REVIEW 记录」，历史检索不能带这两个条件，
 * 否则被人工决定过的记录就再也查不到了。筛选全部由调用方显式给出。
 */
export type ListModerationRecordsCriteria = {
  decision: string | undefined
  listingId: string | undefined
  q: string | undefined
  createdFrom: Date | undefined
  createdTo: Date | undefined
  cursor: { createdAt: string; id: string } | null
  limit: number
}

export type ListAdminTransactionsCriteria = {
  q: string | undefined
  status: string | undefined
  buyerId: string | undefined
  sellerId: string | undefined
  listingId: string | undefined
  createdFrom: Date | undefined
  createdTo: Date | undefined
  cursor: { createdAt: string; id: string } | null
  limit: number
}

export interface AdminStore {
  isAdmin(userId: string): Promise<boolean>
  /** 用户列表（默认 `createdAt DESC, id DESC`；游标即"起点行之后"）。 */
  listUsers(criteria: ListUsersCriteria): Promise<UserSummaryRow[]>
  findUserSummary(userId: string): Promise<UserSummaryRow | null>
  /** 用户商品状态分桶（四桶合计 = 该用户发布商品总数）。 */
  listingStatusCounts(userId: string): Promise<AdminListingStatusCount>
  listListings(criteria: ListListingsCriteria): Promise<ListingSummaryRow[]>
  findListingDetail(listingId: string): Promise<{
    listing: Omit<
      ListingSummaryRow,
      'coverObjectKey' | 'createdAtCursor' | 'sellerId' | 'sellerNickname'
    > & {
      description: string
      updatedAt: Date
      /** 审核引擎视角的状态；与 `status` 分开，恢复路径不同（#73 PR3 评审 M3）。 */
      moderationStatus: string
      /** 治理下架时刻；`null` = 未被治理下架过。 */
      governanceDelistedAt: Date | null
      urgent: boolean
      negotiable: boolean
      free: boolean
      seller: { id: string; nickname: string }
    }
    images: ListingImageRow[]
  } | null>
  getOverview(): Promise<OverviewRow>
  /**
   * 推荐漏斗 / guardrail 的数据库侧计数（#323 R6）：窗口由 service 按 `window` 档位算好后传入
   * （左闭右开），store 不认 `24h` 这类字面量。
   */
  getRecommendationMetrics(criteria: {
    since: Date
    until: Date
  }): Promise<RecommendationMetricsRow>
  listAuditLogs(criteria: ListAuditLogsCriteria): Promise<AuditLogRow[]>
  resolveLegacyAuditId(table: string, oldId: string): Promise<string | null>
  listModerationQueue(criteria: ListModerationQueueCriteria): Promise<ModerationQueueRow[]>
  /**
   * 审核记录检索（#73 治理半场 PR4）：已在 REVIEW 队列之外的历史记录。
   * 不内置任何收窄（见 `ListModerationRecordsCriteria`），筛选由 criteria 显式给出。
   */
  listModerationRecords(criteria: ListModerationRecordsCriteria): Promise<ModerationHistoryRow[]>
  getModerationDetail(recordId: string): Promise<ModerationDetailRow | null>
  decideModeration(input: {
    recordId: string
    actorUserId: string
    /** 代为操作的人（飞书卡片点击者昵称）；结构化审计要保留，不能只塞进自由文本。 */
    actorLabel?: string | null
    decision: 'ALLOW' | 'BLOCK'
    reason: string
    requestId: string
  }): Promise<
    | 'applied'
    | 'idempotent'
    | 'not-found'
    | 'conflict'
    | 'idempotency-conflict'
    | 'media-blocked'
    | 'media-settlement-failed'
    | 'media-settlement-data-missing'
  >
  listAdminTransactions(criteria: ListAdminTransactionsCriteria): Promise<AdminTransactionRow[]>
  /**
   * 某用户当前**生效中**的限制（#73 PR3，评审 m6）。
   *
   * Admin 用户详情要靠它展示用户受限情况，前端要靠它决定「解除限制」按钮是否可用。
   * 只列生效中的：已过期走惰性判断（与被挡在写入口的行为同源），已解除的在审计里。
   */
  listActiveRestrictions(userId: string): Promise<ActiveRestrictionSummaryRow[]>
  /** 目标最近操作；USER 也包含通过 user_restrictions 关联的处罚／解除审计。 */
  recentAuditLogs(
    targetType: AdminAuditTargetType,
    targetId: string,
    limit: number,
  ): Promise<AuditLogSummaryRow[]>
}

/** 用户详情里的生效中限制（治理动作的类型用 string 表达，契约层同样放宽）。 */
export interface ActiveRestrictionSummaryRow {
  id: string
  type: string
  reason: string
  expiresAt: Date | null
  createdAt: Date
}

function userSearchCondition(alias: string, q: string): SQL {
  // UID（10 位数字）精确匹配或昵称前缀搜索。LIKE 通配符 `% _ \` 先转义，
  // 否则昵称里的 `_` 会被当成单字符通配（与 #6 的 ILIKE 同一取舍）。
  const escaped = q.replace(/[\\%_]/g, '\\$&')
  return sql`(${sql.raw(`${alias}.uid`)} = ${q} OR ${sql.raw(`${alias}.nickname`)} ILIKE ${`${escaped}%`})`
}

/** 关键词搜索：title / description 子串（与 #6 feed 同口径 ILIKE，`%_\` 转义）。 */
function listingSearchCondition(alias: string, q: string): SQL {
  const escaped = q.replace(/[\\%_]/g, '\\$&')
  return sql`(${sql.raw(`${alias}.title`)} ILIKE ${`%${escaped}%`} OR ${sql.raw(`${alias}.description`)} ILIKE ${`%${escaped}%`})`
}

/** 用户摘要共用的 SQL SELECT 实体（列表 / 详情都取同一套列，避免口径漂移）。 */
const userSummarySelectSql = sql`
  u.id AS id, u.uid AS uid, u.nickname AS nickname,
  u.auth_status::text AS auth_status, u.role::text AS role,
  u.created_at AS created_at,
  ${createdAtCursorText(sql`u.created_at`)} AS created_at_cursor,
  (SELECT count(*)::int FROM ${listings} l WHERE l.seller_id = u.id) AS listing_count,
  (SELECT max(s.created_at) FROM ${sessions} s WHERE s.user_id = u.id) AS last_activity_at,
  -- #464：注销状态只读展示（管理端没有任何强制注销 / 硬删除入口）。
  u.account_status::text AS account_status,
  u.deletion_requested_at AS deletion_requested_at,
  u.purge_scheduled_at AS purge_scheduled_at
`

function rowsToUserSummaries(rows: Record<string, unknown>[]): UserSummaryRow[] {
  return rows.map((row) => ({
    id: String(row.id),
    uid: String(row.uid),
    nickname: String(row.nickname),
    authStatus: String(row.auth_status),
    role: String(row.role),
    createdAt: new Date(row.created_at as string | Date),
    createdAtCursor: String(row.created_at_cursor),
    listingCount: Number(row.listing_count),
    lastActivityAt: (row.last_activity_at as string | Date | null)
      ? new Date(row.last_activity_at as string | Date)
      : null,
    accountStatus: String(row.account_status),
    deletionRequestedAt: row.deletion_requested_at
      ? new Date(row.deletion_requested_at as string | Date)
      : null,
    purgeScheduledAt: row.purge_scheduled_at
      ? new Date(row.purge_scheduled_at as string | Date)
      : null,
  }))
}

function jsonStringArray(value: unknown): string[] {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : []
}

/**
 * `score` 是 `double precision`：驱动正常给 number，但 NULL / 非有限值必须落成 null，
 * 否则会被契约的 `z.number()` 判成非法响应（审计字段读不出来不该让整个队列 500）。
 */
function finiteNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function moderationRecordFromRow(row: Record<string, unknown>): ModerationRecordRow {
  return {
    id: String(row.id),
    listingId: (row.listing_id as string | null) ?? null,
    sellerId: String(row.seller_id),
    action: String(row.action),
    titleSnapshot: String(row.title_snapshot),
    descriptionSnapshot: String(row.description_snapshot),
    decision: String(row.decision),
    matchedRules: jsonStringArray(row.matched_rules),
    matchedTermsMasked: jsonStringArray(row.matched_terms_masked),
    ruleVersion: String(row.rule_version),
    provider: (row.provider as string | null) ?? null,
    providerRequestId: (row.provider_request_id as string | null) ?? null,
    suggestion: (row.suggestion as string | null) ?? null,
    label: (row.label as string | null) ?? null,
    subLabel: (row.sub_label as string | null) ?? null,
    score: finiteNumberOrNull(row.score),
    createdAt: new Date(row.created_at as string | Date),
    createdAtCursor: String(row.created_at_cursor ?? row.created_at),
  }
}

function moderationListingFromRow(row: Record<string, unknown>): ModerationListingRow {
  return {
    id: String(row.listing_id ?? row.id),
    title: String(row.listing_title ?? row.title),
    description: String(row.listing_description ?? row.description),
    status: String(row.listing_status ?? row.status),
    moderationStatus: String(row.moderation_status),
    moderationReason: (row.moderation_reason as string | null) ?? null,
    createdAt: new Date((row.listing_created_at ?? row.created_at) as string | Date),
  }
}

export function createSqlAdminStore(db: Db, moderation: ModerationStore): AdminStore {
  return {
    async isAdmin(userId) {
      const rows = await db
        .select({ role: users.role })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1)
      return rows[0]?.role === 'ADMIN'
    },

    async listUsers(criteria) {
      const conditions: SQL[] = []
      if (criteria.q) conditions.push(userSearchCondition('u', criteria.q))
      if (criteria.authStatus)
        conditions.push(sql`${sql.raw('u.auth_status')} = ${criteria.authStatus}`)
      if (criteria.role) conditions.push(sql`${sql.raw('u.role')} = ${criteria.role}`)
      if (criteria.cursor) {
        // 与 ORDER BY 同向：cursor 是"本页起点"，下一页从它**之后**取。
        conditions.push(
          cursorCondition(
            sql`${sql.raw('u.created_at')}`,
            sql`${sql.raw('u.id')}`,
            criteria.cursor,
          ),
        )
      }

      const where = conditions.length > 0 ? sql` WHERE ${sql.join(conditions, sql` AND `)}` : sql``
      // 裸参数化 SQL（而非 typed builder）：drizzle + bun-sql 下 typed builder 的**相关子查询**
      //（listings / sessions 计数）会静默算错（实测返回 0），裸 SQL 结果正确（profile store 同款
      // 取舍）。多取一行用于判断“还有没有下一页”（与 #6 一致：不另给 hasMore / total）。
      const result = await db.execute(sql`
        SELECT ${userSummarySelectSql}
        FROM ${users} u
        ${where}
        ORDER BY u.created_at DESC, u.id DESC
        LIMIT ${criteria.limit + 1}
      `)
      return rowsToUserSummaries(rowsOf(result))
    },

    async findUserSummary(userId) {
      const result = await db.execute(sql`
        SELECT ${userSummarySelectSql}
        FROM ${users} u
        WHERE u.id = ${userId}
        LIMIT 1
      `)
      const row = rowsOf(result)[0]
      return row ? (rowsToUserSummaries([row])[0] ?? null) : null
    },

    async listingStatusCounts(userId) {
      const result = await db.execute(sql`
        SELECT
          count(*) FILTER (WHERE status = 'ACTIVE')::int   AS active,
          count(*) FILTER (WHERE status = 'RESERVED')::int AS reserved,
          count(*) FILTER (WHERE status = 'SOLD')::int     AS sold,
          count(*) FILTER (WHERE status = 'OFFLINE')::int  AS offline
        FROM ${listings}
        WHERE seller_id = ${userId}
          -- #705：这四个计数配的是「该卖家的商品」面板，与出售域同口径，只算 SALE。
          -- 出租商品的管理视图由租赁域自己的后台承接。
          AND listing_type = 'SALE'
      `)
      const row = rowsOf(result)[0]
      if (!row) throw new Error('Admin 商品状态统计未返回行')
      return {
        ACTIVE: Number(row.active),
        RESERVED: Number(row.reserved),
        SOLD: Number(row.sold),
        OFFLINE: Number(row.offline),
      }
    },

    async listListings(criteria) {
      // #705：管理端的商品列表是**出售域**列表（价格语义 = 售价，状态机 = 买卖的四态）。
      // 出租商品的价格是日租价，混进这张表就会以售价样式展示，因此在这里收口。
      const conditions: SQL[] = [sql`${sql.raw('l.listing_type')} = 'SALE'`]
      if (criteria.q) conditions.push(listingSearchCondition('l', criteria.q))
      if (criteria.status) conditions.push(sql`${sql.raw('l.status')} = ${criteria.status}`)
      if (criteria.sellerId) conditions.push(sql`${sql.raw('l.seller_id')} = ${criteria.sellerId}`)
      if (criteria.createdFrom) {
        conditions.push(sql`${sql.raw('l.created_at')} >= ${criteria.createdFrom}`)
      }
      if (criteria.createdTo) {
        // 左闭右开：`>= from AND < to`，同一毫秒的边界行不会重复 / 漏掉。
        conditions.push(sql`${sql.raw('l.created_at')} < ${criteria.createdTo}`)
      }
      if (criteria.cursor) {
        conditions.push(
          cursorCondition(
            sql`${sql.raw('l.created_at')}`,
            sql`${sql.raw('l.id')}`,
            criteria.cursor,
          ),
        )
      }

      const where = conditions.length > 0 ? sql` WHERE ${sql.join(conditions, sql` AND `)}` : sql``
      // 裸参数化 SQL（相关子查询取封面在 typed builder 下会静默算错，与 listUsers 同因）。
      const result = await db.execute(sql`
        SELECT l.id AS id, l.title AS title, l.price_cents AS price_cents,
               l.category::text AS category, l.condition::text AS condition,
               l.status::text AS status, l.created_at AS created_at,
               ${createdAtCursorText(sql`l.created_at`)} AS created_at_cursor,
               (SELECT li.object_key FROM ${listingImages} li
                 WHERE li.listing_id = l.id AND li.sort_order = 0 LIMIT 1) AS cover_object_key,
               u.id AS seller_id, u.nickname AS seller_nickname
        FROM ${listings} l
        JOIN ${users} u ON u.id = l.seller_id
        ${where}
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT ${criteria.limit + 1}
      `)
      return rowsOf(result).map((row) => ({
        id: String(row.id),
        title: String(row.title),
        priceCents: Number(row.price_cents),
        category: String(row.category),
        condition: String(row.condition),
        status: String(row.status),
        createdAt: new Date(row.created_at as string | Date),
        createdAtCursor: String(row.created_at_cursor),
        coverObjectKey: (row.cover_object_key as string | null) ?? null,
        sellerId: String(row.seller_id),
        sellerNickname: String(row.seller_nickname),
      }))
    },

    async findListingDetail(listingId) {
      const listingRows = await db
        .select({
          id: listings.id,
          title: listings.title,
          description: listings.description,
          priceCents: listings.priceCents,
          category: sql<string>`${listings.category}::text`,
          condition: sql<string>`${listings.condition}::text`,
          status: sql<string>`${listings.status}::text`,
          // 治理下架标记（#73 PR3 评审 M3）：Admin 商品详情要能区分「治理下架」与
          // 「审核引擎屏蔽」，两者恢复路径不同（前者走 restore，后者走人工审核 / 重新送审）。
          moderationStatus: sql<string>`${listings.moderationStatus}::text`,
          governanceDelistedAt: listings.governanceDelistedAt,
          createdAt: listings.createdAt,
          updatedAt: listings.updatedAt,
          urgent: listings.urgent,
          negotiable: listings.negotiable,
          free: listings.free,
          seller: {
            id: users.id,
            nickname: users.nickname,
          },
        })
        .from(listings)
        .innerJoin(users, eq(users.id, listings.sellerId))
        // #705：与 `listListings` 同口径 —— 管理端商品详情只服务出售域，
        // 出租商品的详情由租赁域的后台承接（避免日租价被当作售价处置）。
        .where(and(eq(listings.id, listingId), eq(listings.listingType, 'SALE')))
        .limit(1)

      const listing = listingRows[0]
      if (!listing) return null

      const imageRows = await db
        .select({ objectKey: listingImages.objectKey, sortOrder: listingImages.sortOrder })
        .from(listingImages)
        .where(eq(listingImages.listingId, listingId))
        .orderBy(asc(listingImages.sortOrder))

      return { listing, images: imageRows }
    },

    async listActiveRestrictions(userId) {
      const result = await db.execute(sql`
        SELECT id, type::text AS type, reason, expires_at, created_at
        FROM user_restrictions
        WHERE user_id = ${userId}
          AND ${ACTIVE_RESTRICTION_WHERE}
        ORDER BY created_at DESC, id DESC
      `)
      return rowsOf(result).map((row) => ({
        id: String(row.id),
        type: String(row.type),
        reason: String(row.reason),
        // bun-sql 把 timestamptz 读成 ISO 文本，这里要转成 Date；null 保持 null
        // （永久限制），不能变成 epoch。
        expiresAt: row.expires_at ? new Date(row.expires_at as string) : null,
        createdAt: new Date(row.created_at as string | Date),
      }))
    },

    async getOverview() {
      const result = await db.execute(sql`
        SELECT
          (SELECT count(*)::int FROM ${users})                                   AS total_users,
          (SELECT count(*)::int FROM ${users}
            WHERE created_at >= now() - interval '24 hours')                     AS new_users_24h,
          -- #705：运营概览的「在售商品数」是**出售**口径，不能把日租商品算进来
          -- （出租的入口与指标由租赁域自己统计）。
          (SELECT count(*)::int FROM ${listings}
            WHERE status = 'ACTIVE' AND listing_type = 'SALE')                   AS active_listings,
          (SELECT count(*)::int FROM ${transactions} WHERE status = 'COMPLETED') AS completed_transactions,
          (SELECT count(*)::int FROM ${listings} WHERE moderation_status = 'REVIEW') AS pending_review_records,
          (SELECT count(*)::int FROM ${reports} WHERE status = 'PENDING')      AS pending_reports,
          (SELECT count(*)::int FROM ${reports}
            WHERE created_at >= now() - interval '7 days')                     AS reports_last_7d,
          (SELECT count(*)::int FROM ${userRestrictions}
            WHERE ${ACTIVE_RESTRICTION_WHERE})                                AS active_restrictions
      `)
      const row = rowsOf(result)[0]
      if (!row) throw new Error('Admin 概览查询未返回行')
      return {
        totalUsers: Number(row.total_users),
        newUsersLast24h: Number(row.new_users_24h),
        activeListings: Number(row.active_listings),
        completedTransactions: Number(row.completed_transactions),
        pendingReviewRecords: Number(row.pending_review_records),
        pendingReports: Number(row.pending_reports),
        reportsLast7d: Number(row.reports_last_7d),
        activeRestrictions: Number(row.active_restrictions),
      }
    },

    async getRecommendationMetrics({ since, until }) {
      // 三段查询而不是一个大 SQL：请求侧聚合、事件按类型分桶、卖家集中度各成一块，
      // 比在一条 SELECT 里塞 12 个子查询好读也好改；admin 读路径对往返次数不敏感。
      const requestResult = await db.execute(sql`
        SELECT
          (SELECT count(*)::int FROM ${recommendationRequests}
            WHERE requested_at >= ${since} AND requested_at < ${until})              AS feed_requests,
          (SELECT count(*)::int FROM ${recommendationRequests}
            WHERE requested_at >= ${since} AND requested_at < ${until}
              AND strategy_version = ${RECOMMENDATION_STRATEGY_VERSION_NONE})        AS degraded_feed_requests,
          (SELECT count(*)::int FROM ${recommendationRequests}
            WHERE requested_at >= ${since} AND requested_at < ${until}
              AND strategy_version <> ${RECOMMENDATION_STRATEGY_VERSION_NONE})       AS ranked_feed_requests,
          (SELECT count(*)::int FROM ${recommendationRequests} r
            WHERE r.requested_at >= ${since} AND r.requested_at < ${until}
              AND r.strategy_version <> ${RECOMMENDATION_STRATEGY_VERSION_NONE}
              AND NOT EXISTS (
                SELECT 1 FROM ${recommendationRequestItems} i WHERE i.request_id = r.id
              ))                                                                    AS empty_ranked_feed_requests,
          (SELECT count(*)::int FROM ${recommendationRequestItems} i
            JOIN ${recommendationRequests} r ON r.id = i.request_id
            WHERE r.requested_at >= ${since} AND r.requested_at < ${until})          AS snapshot_items,
          (SELECT count(DISTINCT (COALESCE(r.user_id::text, r.anonymous_session_id::text), i.listing_id::text))::int
            FROM ${recommendationRequestItems} i
            JOIN ${recommendationRequests} r ON r.id = i.request_id
            WHERE r.requested_at >= ${since} AND r.requested_at < ${until})          AS snapshot_distinct_pairs
      `)
      const requestRow = rowsOf(requestResult)[0]
      if (!requestRow) throw new Error('推荐指标查询未返回行')

      // 事件按类型分桶：0 行的类型在 map 里缺席，service 侧统一按 0 处理。
      const eventResult = await db.execute(sql`
        SELECT event_type::text AS event_type, count(*)::int AS event_count
        FROM ${recommendationEvents}
        WHERE request_id IS NOT NULL
          AND occurred_at >= ${since} AND occurred_at < ${until}
        GROUP BY event_type
      `)
      const attributedEventCounts = new Map<string, number>()
      for (const row of rowsOf(eventResult)) {
        attributedEventCounts.set(String(row.event_type), Number(row.event_count))
      }

      // 卖家集中度与陈旧曝光都建立在"归因曝光"这一张中间表上，只扫一遍事件表。
      const exposureResult = await db.execute(sql`
        WITH attributed AS (
          SELECT l.seller_id AS seller_id, l.status::text AS status
          FROM ${recommendationEvents} e
          JOIN ${listings} l ON l.id = e.listing_id
          WHERE e.event_type = 'IMPRESSION' AND e.request_id IS NOT NULL
            AND e.occurred_at >= ${since} AND e.occurred_at < ${until}
        ),
        by_seller AS (
          SELECT seller_id, count(*)::int AS exposures FROM attributed GROUP BY seller_id
        )
        SELECT
          COALESCE((SELECT sum(exposures) FROM by_seller), 0)::int                    AS total_exposures,
          COALESCE((SELECT max(exposures) FROM by_seller), 0)::int                    AS top_seller_exposures,
          COALESCE((SELECT sum(exposures) FROM (
            SELECT exposures FROM by_seller ORDER BY exposures DESC, seller_id LIMIT 10
          ) top_sellers), 0)::int                                                    AS top10_seller_exposures,
          (SELECT count(*)::int FROM attributed WHERE status <> 'ACTIVE')             AS stale_listing_exposures
      `)
      const exposureRow = rowsOf(exposureResult)[0]
      if (!exposureRow) throw new Error('推荐曝光分布查询未返回行')

      // 生命周期三项（M8）：与离线评估 job 同口径 —— 只认窗口内、带归因的事件（`request_id IS NOT NULL`）；
      // 前两项只统计**窗口内创建**的商品；分位用 `percentile_disc`（最近秩、不插值），空集合出 NULL。
      // 第三项 `exposuresBeforeSale` 的分母是"窗口内发生过成交的商品"（`first_purchase`），不是"成交前
      // 有过曝光的商品"：零成交前曝光的成交商品必须计 **0** 进分布（离线 `eval.ts` 对同一类商品也是
      // `push(0)`），否则两套口径的 count/median 不可比 —— 见下方 `exposures_before_sale`：
      // 它以 `first_purchase` 为基表 LEFT JOIN，并用 `count(a.listing_id)`（只数非 NULL 行）而不是
      // `count(*)` —— 后者会把 LEFT JOIN 补出来的那一行数成 1，把"零曝光"变成"曝光 1 次"。
      const lifecycleResult = await db.execute(sql`
        WITH attributed AS (
          SELECT e.listing_id AS listing_id, e.event_type::text AS event_type, e.occurred_at AS occurred_at
          FROM ${recommendationEvents} e
          WHERE e.request_id IS NOT NULL
            AND e.occurred_at >= ${since} AND e.occurred_at < ${until}
        ),
        first_exposure AS (
          SELECT listing_id, min(occurred_at) AS first_at
          FROM attributed WHERE event_type = 'IMPRESSION' GROUP BY listing_id
        ),
        first_intent AS (
          SELECT listing_id, min(occurred_at) AS first_at
          FROM attributed
          WHERE event_type IN (${sql.join(
            LIFECYCLE_INTENT_EVENT_TYPES.map((eventType) => sql`${eventType}`),
            sql`, `,
          )})
          GROUP BY listing_id
        ),
        first_purchase AS (
          SELECT listing_id, min(occurred_at) AS sold_at
          FROM attributed WHERE event_type = 'PURCHASE' GROUP BY listing_id
        ),
        new_listing_exposure_hours AS (
          SELECT (extract(epoch FROM (f.first_at - l.created_at)) / 3600.0)::float8 AS hours
          FROM first_exposure f
          JOIN ${listings} l ON l.id = f.listing_id
          WHERE l.created_at >= ${since} AND l.created_at < ${until}
        ),
        new_listing_intent_hours AS (
          SELECT (extract(epoch FROM (f.first_at - l.created_at)) / 3600.0)::float8 AS hours
          FROM first_intent f
          JOIN ${listings} l ON l.id = f.listing_id
          WHERE l.created_at >= ${since} AND l.created_at < ${until}
        ),
        exposures_before_sale AS (
          SELECT coalesce(count(a.listing_id), 0)::int AS exposures
          FROM first_purchase p
          LEFT JOIN attributed a ON a.listing_id = p.listing_id
            AND a.event_type = 'IMPRESSION' AND a.occurred_at < p.sold_at
          GROUP BY p.listing_id
        )
        SELECT
          (SELECT count(*)::int FROM new_listing_exposure_hours)                       AS exposure_count,
          (SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY hours)
             FROM new_listing_exposure_hours)::float8                                  AS exposure_median,
          (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY hours)
             FROM new_listing_exposure_hours)::float8                                  AS exposure_p90,
          (SELECT count(*)::int FROM new_listing_intent_hours)                         AS intent_count,
          (SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY hours)
             FROM new_listing_intent_hours)::float8                                    AS intent_median,
          (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY hours)
             FROM new_listing_intent_hours)::float8                                    AS intent_p90,
          (SELECT count(*)::int FROM exposures_before_sale)                            AS before_sale_count,
          (SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY exposures)
             FROM exposures_before_sale)::float8                                       AS before_sale_median,
          (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY exposures)
             FROM exposures_before_sale)::float8                                       AS before_sale_p90
      `)
      const lifecycleRow = rowsOf(lifecycleResult)[0]
      if (!lifecycleRow) throw new Error('推荐生命周期查询未返回行')
      const hoursSummary = (
        count: unknown,
        median: unknown,
        p90: unknown,
      ): RecommendationLifecycleHoursSummary => ({
        count: Number(count),
        median: median === null ? null : Number(median),
        p90: p90 === null ? null : Number(p90),
      })

      return {
        feedRequests: Number(requestRow.feed_requests),
        degradedFeedRequests: Number(requestRow.degraded_feed_requests),
        rankedFeedRequests: Number(requestRow.ranked_feed_requests),
        emptyRankedFeedRequests: Number(requestRow.empty_ranked_feed_requests),
        snapshotItems: Number(requestRow.snapshot_items),
        snapshotDistinctPairs: Number(requestRow.snapshot_distinct_pairs),
        attributedEventCounts,
        attributedImpressions: Number(exposureRow.total_exposures),
        topSellerExposures: Number(exposureRow.top_seller_exposures),
        top10SellerExposures: Number(exposureRow.top10_seller_exposures),
        staleListingExposures: Number(exposureRow.stale_listing_exposures),
        lifecycle: {
          newListingTimeToFirstExposureHours: hoursSummary(
            lifecycleRow.exposure_count,
            lifecycleRow.exposure_median,
            lifecycleRow.exposure_p90,
          ),
          firstPublishToFirstIntentHours: hoursSummary(
            lifecycleRow.intent_count,
            lifecycleRow.intent_median,
            lifecycleRow.intent_p90,
          ),
          exposuresBeforeSale: hoursSummary(
            lifecycleRow.before_sale_count,
            lifecycleRow.before_sale_median,
            lifecycleRow.before_sale_p90,
          ),
        },
      }
    },

    async resolveLegacyAuditId(table, oldId) {
      const rows = await db.execute(sql`
        SELECT new_id FROM id_rekeys
        WHERE resource_table = ${table} AND old_id = ${oldId}::uuid
        LIMIT 1
      `)
      return rows[0]?.new_id ? String(rows[0].new_id) : null
    },

    async listAuditLogs(criteria) {
      const conditions: SQL[] = []
      // 旧管理台按固定动作与目标类型解析整页，在分页前排除它无法读取的广告记录。
      if (!criteria.includeAdEvents) {
        conditions.push(sql`${adminAuditLogs.action} <> 'AD_STATUS_CHANGED'`)
        conditions.push(sql`${adminAuditLogs.targetType} <> 'NATIVE_AD_SLOT'`)
      }
      if (criteria.actorId) conditions.push(eq(adminAuditLogs.actorUserId, criteria.actorId))
      if (criteria.action) conditions.push(eq(adminAuditLogs.action, criteria.action))
      if (criteria.targetType) conditions.push(eq(adminAuditLogs.targetType, criteria.targetType))
      if (criteria.targetId)
        conditions.push(sql`(
        ${adminAuditLogs.targetId} = ${criteria.targetId}::uuid OR EXISTS (
          SELECT 1 FROM id_rekeys r
          WHERE r.new_id = ${criteria.targetId}::uuid
            AND r.resource_table = ${criteria.targetTable}
            AND r.old_id = ${adminAuditLogs.targetId}
        )
      )`)
      if (criteria.createdFrom) {
        conditions.push(sql`${adminAuditLogs.createdAt} >= ${criteria.createdFrom}`)
      }
      if (criteria.createdTo) {
        conditions.push(sql`${adminAuditLogs.createdAt} < ${criteria.createdTo}`)
      }
      if (criteria.cursor) {
        conditions.push(
          cursorCondition(
            sql`${adminAuditLogs.createdAt}`,
            sql`${adminAuditLogs.id}`,
            criteria.cursor,
          ),
        )
      }

      return db
        .select({
          id: adminAuditLogs.id,
          actorUserId: adminAuditLogs.actorUserId,
          actorNickname: users.nickname,
          action: sql<string>`${adminAuditLogs.action}::text`,
          targetType: sql<string>`${adminAuditLogs.targetType}::text`,
          targetId: adminAuditLogs.targetId,
          before: adminAuditLogs.before,
          after: adminAuditLogs.after,
          reason: adminAuditLogs.reason,
          requestId: adminAuditLogs.requestId,
          createdAt: adminAuditLogs.createdAt,
          createdAtCursor: createdAtCursorText(sql`${adminAuditLogs.createdAt}`),
        })
        .from(adminAuditLogs)
        .leftJoin(users, eq(users.id, adminAuditLogs.actorUserId))
        .where(and(...conditions))
        .orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id))
        .limit(criteria.limit + 1)
    },

    async listModerationQueue(criteria) {
      const conditions: SQL[] = [sql`l.moderation_status = 'REVIEW'`]
      if (criteria.cursor) {
        conditions.push(cursorCondition(sql`r.created_at`, sql`r.id`, criteria.cursor))
      }

      const result = await db.execute(sql`
        SELECT r.id, r.listing_id, r.seller_id, r.action,
               r.title_snapshot, r.description_snapshot, r.decision::text AS decision,
               r.matched_rules, r.matched_terms_masked, r.rule_version, r.created_at,
               r.provider, r.provider_request_id, r.suggestion, r.label, r.sub_label, r.score,
               ${createdAtCursorText(sql`r.created_at`)} AS created_at_cursor,
               l.id AS listing_id, l.title AS listing_title, l.description AS listing_description,
               l.status::text AS listing_status, l.moderation_status::text AS moderation_status,
               l.moderation_reason, l.created_at AS listing_created_at,
               u.id AS seller_id, u.nickname AS seller_nickname
        FROM listing_moderation_records r
        JOIN listings l ON l.id = r.listing_id
        JOIN users u ON u.id = r.seller_id
        WHERE ${sql.join(conditions, sql` AND `)}
          AND r.decision = 'REVIEW'
          AND r.id = (
            SELECT latest.id FROM listing_moderation_records latest
            WHERE latest.listing_id = r.listing_id
              AND latest.decision = 'REVIEW'
            ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1
          )
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ${criteria.limit + 1}
      `)

      return rowsOf(result).map((row) => ({
        id: String(row.id),
        createdAtCursor: String(row.created_at_cursor),
        record: moderationRecordFromRow(row),
        listing: moderationListingFromRow(row),
        seller: { id: String(row.seller_id), nickname: String(row.seller_nickname) },
      }))
    },

    /**
     * 审核记录检索（#73 治理半场 PR4）。
     *
     * 与队列的差别只在 WHERE：队列写死 `l.moderation_status='REVIEW'` + 「每条 listing 只留
     * 最新 REVIEW 记录」，这里两个都不要，否则人工决定过的记录会从检索里消失——那正是
     * 「已经离开 REVIEW 队列的记录要有检索入口」要解决的问题。
     *
     * `q` 走共用的 `listingSearchCondition('l', q)`：搜的是 listings 表的**当前**
     * title / description（两者之一命中即返回），不是记录上的 `title_snapshot` /
     * `description_snapshot`——快照是当时的内容，搜它会得到与当前标题不符的结果，
     * 管理员按标题找不到对应的行。口径与 `AdminListingsQuerySchema.q` 保持一致。
     */
    async listModerationRecords(criteria) {
      const conditions: SQL[] = []
      if (criteria.decision)
        conditions.push(sql`r.decision = ${criteria.decision}::moderation_decision`)
      if (criteria.listingId) conditions.push(sql`r.listing_id = ${criteria.listingId}`)
      if (criteria.q) conditions.push(listingSearchCondition('l', criteria.q))
      if (criteria.createdFrom) conditions.push(sql`r.created_at >= ${criteria.createdFrom}`)
      if (criteria.createdTo) conditions.push(sql`r.created_at < ${criteria.createdTo}`)
      if (criteria.cursor) {
        conditions.push(cursorCondition(sql`r.created_at`, sql`r.id`, criteria.cursor))
      }

      const result = await db.execute(sql`
        SELECT r.id, r.listing_id, r.seller_id, r.action,
               r.title_snapshot, r.description_snapshot, r.decision::text AS decision,
               r.matched_rules, r.matched_terms_masked, r.rule_version, r.created_at,
               r.provider, r.provider_request_id, r.suggestion, r.label, r.sub_label, r.score,
               ${createdAtCursorText(sql`r.created_at`)} AS created_at_cursor,
               l.id AS listing_id, l.title AS listing_title, l.description AS listing_description,
               l.status::text AS listing_status, l.moderation_status::text AS moderation_status,
               l.moderation_reason, l.created_at AS listing_created_at,
               u.id AS seller_id, u.nickname AS seller_nickname
        FROM listing_moderation_records r
        LEFT JOIN listings l ON l.id = r.listing_id
        JOIN users u ON u.id = r.seller_id
        ${conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ${criteria.limit + 1}
      `)

      return rowsOf(result).map((row) => ({
        id: String(row.id),
        createdAtCursor: String(row.created_at_cursor),
        record: moderationRecordFromRow(row),
        listing: row.listing_id == null ? null : moderationListingFromRow(row),
        seller: { id: String(row.seller_id), nickname: String(row.seller_nickname) },
      }))
    },

    async getModerationDetail(recordId) {
      const initialIdResult = await db.execute(sql`
        SELECT a.target_id
        FROM admin_audit_logs a
        LEFT JOIN id_rekeys k ON k.resource_table = 'listing_moderation_records'
          AND k.old_id::text = a.after->>'manualRecordId'
        WHERE a.action = 'MODERATION_DECISION'
          AND a.target_type = 'MODERATION_RECORD'
          AND (a.after->>'manualRecordId' = ${recordId} OR k.new_id = ${recordId}::uuid)
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT 1
      `)
      const effectiveRecordId =
        (rowsOf(initialIdResult)[0]?.target_id as string | undefined) ?? recordId

      const result = await db.execute(sql`
        SELECT r.id, r.listing_id, r.seller_id, r.action,
               r.title_snapshot, r.description_snapshot, r.decision::text AS decision,
               r.matched_rules, r.matched_terms_masked, r.rule_version, r.created_at,
               r.provider, r.provider_request_id, r.suggestion, r.label, r.sub_label, r.score,
               ${createdAtCursorText(sql`r.created_at`)} AS created_at_cursor,
               l.id AS listing_id, l.title AS listing_title, l.description AS listing_description,
               l.status::text AS listing_status, l.moderation_status::text AS moderation_status,
               l.moderation_reason, l.created_at AS listing_created_at,
               u.id AS seller_id, u.nickname AS seller_nickname
        FROM listing_moderation_records r
        JOIN listings l ON l.id = r.listing_id
        JOIN users u ON u.id = r.seller_id
        WHERE r.id = ${effectiveRecordId}
        LIMIT 1
      `)
      const row = rowsOf(result)[0]
      if (!row) return null

      const historyResult = await db.execute(sql`
        SELECT r.id, r.listing_id, r.seller_id, r.action,
               r.title_snapshot, r.description_snapshot, r.decision::text AS decision,
               r.matched_rules, r.matched_terms_masked, r.rule_version, r.created_at,
               r.provider, r.provider_request_id, r.suggestion, r.label, r.sub_label, r.score,
               ${createdAtCursorText(sql`r.created_at`)} AS created_at_cursor
        FROM listing_moderation_records r
        WHERE r.listing_id = ${row.listing_id}
        ORDER BY r.created_at ASC, r.id ASC
      `)
      const modelReviewResult = await db.execute(sql`
        SELECT m.model, m.prompt_version, m.decision::text AS decision, m.category,
               m.reason, m.evidence, m.confidence, m.latency_ms,
               m.outcome::text AS outcome, m.created_at
        FROM moderation_model_reviews m
        WHERE m.listing_id = ${row.listing_id}
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT 1
      `)
      const modelReviewRow = rowsOf(modelReviewResult)[0]
      const audit = await db.execute(sql`
        SELECT a.after, a.reason, a.created_at AS decided_at,
               u.id AS actor_id, u.nickname AS actor_nickname
        FROM admin_audit_logs a
        LEFT JOIN users u ON u.id = a.actor_user_id
        WHERE a.action = 'MODERATION_DECISION'
          AND a.target_type = 'MODERATION_RECORD'
          AND a.target_id = ${effectiveRecordId}
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT 1
      `)
      const auditRow = rowsOf(audit)[0]
      const after = auditRow
        ? typeof auditRow.after === 'string'
          ? JSON.parse(auditRow.after)
          : auditRow.after
        : null
      const humanDecision =
        auditRow && after && typeof after === 'object' && (after as { decision?: unknown }).decision
          ? {
              decision: (after as { decision: 'ALLOW' | 'BLOCK' }).decision,
              reason: String(auditRow.reason ?? ''),
              actorId: (auditRow.actor_id as string | null) ?? null,
              actorNickname: (auditRow.actor_nickname as string | null) ?? null,
              actorLabel:
                typeof (after as { actorLabel?: unknown }).actorLabel === 'string'
                  ? (after as { actorLabel: string }).actorLabel
                  : null,
              decidedAt: new Date(auditRow.decided_at as string | Date),
            }
          : null

      return {
        record: moderationRecordFromRow(row),
        listing: moderationListingFromRow(row),
        seller: { id: String(row.seller_id), nickname: String(row.seller_nickname) },
        history: rowsOf(historyResult).map(moderationRecordFromRow),
        modelReview: modelReviewRow
          ? {
              model: String(modelReviewRow.model),
              promptVersion: String(modelReviewRow.prompt_version),
              decision: String(modelReviewRow.decision),
              category: (modelReviewRow.category as string | null) ?? null,
              reason: String(modelReviewRow.reason),
              evidence: modelReviewRow.evidence,
              confidence: (modelReviewRow.confidence as number | string | null) ?? null,
              latencyMs: (modelReviewRow.latency_ms as number | string | null) ?? null,
              outcome: String(modelReviewRow.outcome),
              createdAt: new Date(modelReviewRow.created_at as string | Date),
            }
          : null,
        humanDecision,
      }
    },

    async decideModeration(input: {
      recordId: string
      actorUserId: string
      actorLabel?: string | null
      decision: 'ALLOW' | 'BLOCK'
      reason: string
      requestId: string
    }) {
      try {
        return await db.transaction(async (tx) => {
          await tx.execute(sql`
          SELECT pg_advisory_xact_lock(hashtext(${`${input.recordId}:${input.requestId}`}))
        `)
          const existingRequest = await tx.execute(sql`
          SELECT after, reason, actor_user_id
          FROM admin_audit_logs
          WHERE action = 'MODERATION_DECISION'
            AND target_type = 'MODERATION_RECORD'
            AND target_id = ${input.recordId}
            AND request_id = ${input.requestId}
          LIMIT 1
        `)
          const existing = rowsOf(existingRequest)[0]
          if (existing) {
            const after =
              typeof existing.after === 'string' ? JSON.parse(existing.after) : existing.after
            const previousDecision =
              after && typeof after === 'object' ? (after as { decision?: unknown }).decision : null
            const previousReason = existing.reason == null ? null : String(existing.reason)
            return previousDecision === input.decision && previousReason === input.reason
              ? ('idempotent' as const)
              : ('idempotency-conflict' as const)
          }

          const result = await moderation.decideWithin(tx, {
            recordId: input.recordId,
            decision: input.decision,
            reason: input.reason,
          })
          if (result.kind !== 'applied') return result.kind

          await tx.insert(adminAuditLogs).values({
            id: newId(),
            actorUserId: input.actorUserId,
            action: 'MODERATION_DECISION',
            targetType: 'MODERATION_RECORD',
            targetId: input.recordId,
            before: jsonParam({ moderationStatus: result.previousStatus }),
            after: jsonParam({
              decision: input.decision,
              manualRecordId: result.manualRecordId,
              actorLabel: input.actorLabel ?? null,
            }),
            reason: input.reason,
            requestId: input.requestId,
          })
          return 'applied' as const
        })
      } catch (error) {
        // #286：图片结算拒绝本次人工结论（图已被人为阻断 / 私有对象或台账缺失）时会抛错让事务整体回滚，
        // 这里把拒绝翻译成结果码，管理员拿到可解释的 409，商品仍留在人工队列。`SETTLEMENT_DATA_MISSING`
        // 是持久状态（重试不会成功），与可重试的 `SETTLEMENT_FAILED` 分开，便于前端给出不同文案。
        if (error instanceof ModerationSettlementError) {
          if (error.code === 'IMAGE_BLOCKED') return 'media-blocked' as const
          if (error.code === 'SETTLEMENT_DATA_MISSING') {
            return 'media-settlement-data-missing' as const
          }
          return 'media-settlement-failed' as const
        }
        throw error
      }
    },

    async listAdminTransactions(criteria) {
      const conditions: SQL[] = []
      if (criteria.q) conditions.push(listingSearchCondition('l', criteria.q))
      if (criteria.status) conditions.push(sql`t.status = ${criteria.status}`)
      if (criteria.buyerId) conditions.push(sql`t.buyer_id = ${criteria.buyerId}`)
      if (criteria.sellerId) conditions.push(sql`t.seller_id = ${criteria.sellerId}`)
      if (criteria.listingId) conditions.push(sql`t.listing_id = ${criteria.listingId}`)
      if (criteria.createdFrom) conditions.push(sql`t.created_at >= ${criteria.createdFrom}`)
      if (criteria.createdTo) conditions.push(sql`t.created_at < ${criteria.createdTo}`)
      if (criteria.cursor)
        conditions.push(cursorCondition(sql`t.created_at`, sql`t.id`, criteria.cursor))
      const where = conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``
      const result = await db.execute(sql`
        SELECT t.id, t.listing_id, l.title AS listing_title,
               t.buyer_id, b.nickname AS buyer_nickname,
               t.seller_id, s.nickname AS seller_nickname,
               t.amount_cents, t.status::text AS status,
               t.buyer_confirmed_at, t.seller_confirmed_at, t.completed_at,
               t.cancelled_at, t.created_at, t.updated_at,
               ${createdAtCursorText(sql`t.created_at`)} AS created_at_cursor
        FROM transactions t
        JOIN listings l ON l.id = t.listing_id
        JOIN users b ON b.id = t.buyer_id
        JOIN users s ON s.id = t.seller_id
        ${where}
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT ${criteria.limit + 1}
      `)
      return rowsOf(result).map((row) => ({
        id: String(row.id),
        listingId: String(row.listing_id),
        listingTitle: String(row.listing_title),
        buyerId: String(row.buyer_id),
        buyerNickname: String(row.buyer_nickname),
        sellerId: String(row.seller_id),
        sellerNickname: String(row.seller_nickname),
        amountCents: Number(row.amount_cents),
        status: String(row.status),
        buyerConfirmedAt: row.buyer_confirmed_at
          ? new Date(row.buyer_confirmed_at as string | Date)
          : null,
        sellerConfirmedAt: row.seller_confirmed_at
          ? new Date(row.seller_confirmed_at as string | Date)
          : null,
        completedAt: row.completed_at ? new Date(row.completed_at as string | Date) : null,
        cancelledAt: row.cancelled_at ? new Date(row.cancelled_at as string | Date) : null,
        createdAt: new Date(row.created_at as string | Date),
        updatedAt: new Date(row.updated_at as string | Date),
        createdAtCursor: String(row.created_at_cursor),
      }))
    },

    async recentAuditLogs(targetType, targetId, limit) {
      return db
        .select({
          id: adminAuditLogs.id,
          action: sql<string>`${adminAuditLogs.action}::text`,
          targetType: sql<string>`${adminAuditLogs.targetType}::text`,
          targetId: adminAuditLogs.targetId,
          reason: adminAuditLogs.reason,
          createdAt: adminAuditLogs.createdAt,
        })
        .from(adminAuditLogs)
        .where(
          targetType === 'USER'
            ? sql`(${adminAuditLogs.targetType} = 'USER' AND ${adminAuditLogs.targetId} = ${targetId})
              OR (${adminAuditLogs.targetType} = 'USER_RESTRICTION' AND EXISTS (
                SELECT 1 FROM ${userRestrictions}
                WHERE ${userRestrictions.id} = ${adminAuditLogs.targetId}
                  AND ${userRestrictions.userId} = ${targetId}
              ))`
            : and(eq(adminAuditLogs.targetType, targetType), eq(adminAuditLogs.targetId, targetId)),
        )
        .orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id))
        .limit(limit)
    },
  }
}
