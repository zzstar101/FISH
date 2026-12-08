import { buildListingEmbeddingText, contentHashOf } from '@fish/contracts/embedding/text'
import type {
  ListingCategory,
  ListingCondition,
  ListingStatus,
} from '@fish/contracts/listings/schema'
import type { Db } from '@fish/db/client'
import { pruneStaleEmbeddings } from '@fish/db/embedding-store'
import { newId } from '@fish/db/ids'
import { jsonParam } from '@fish/db/json'
import { newListingNo } from '@fish/db/listing-no'
import { listingViewsCount } from '@fish/db/listing-views'
import { listingWantsCount } from '@fish/db/listing-wants'
import { visibleListingConditions } from '@fish/db/recall-store'
import { embeddings } from '@fish/db/schema/embeddings'
import { userGrowthProfiles } from '@fish/db/schema/growth'
import { jobs } from '@fish/db/schema/jobs'
import { listingNumbers } from '@fish/db/schema/listing-numbers'
import { listingImages, listings } from '@fish/db/schema/listings'
import { listingModerationRecords } from '@fish/db/schema/moderation'
import { users } from '@fish/db/schema/users'
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { compactPassColumn } from '../growth/public-pass'
import { isListingReviewMediaKey } from '../uploads/review-media'
import type { ListingCardSeller } from './card'
import { recordListingImageReplacement } from './image-cleanup'
import { SEARCH_SEMANTIC_MIN_SIMILARITY } from './search-embedding'

type ListingDbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0]

export type ListingRow = typeof listings.$inferSelect
export type ListingImageRow = typeof listingImages.$inferSelect
export type SellerRow = ListingCardSeller

function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  if (result && typeof result === 'object' && Array.isArray((result as { rows?: unknown }).rows)) {
    return (result as { rows: Record<string, unknown>[] }).rows
  }
  return []
}

/**
 * 游标在 store 层是**已解码且与排序键类型匹配**的结构：类型由 service 按 sort 校验后
 * 才走到这里，SQL 层不再做"宽容解析"（契约 §2.1：非法 cursor 报 422）。
 */
export type FeedCursorKey =
  /** `createdAt` 是**数据库精度（微秒）**的文本，不是 JS Date —— 见 cursor.ts 的说明。 */
  | { kind: 'newest'; createdAt: string; id: string }
  | { kind: 'priceAsc'; priceCents: number; id: string }
  | { kind: 'priceDesc'; priceCents: number; id: string }
  /** `relevanceScore` 是服务端放大到整数的综合相关分（见 `relevanceScoreSql`），`mode` 锁定语义/字面口径。 */
  | { kind: 'relevance'; relevanceScore: number; id: string; mode: 'semantic' | 'lexical' }

/**
 * 文本搜索的语义召回参数：由 service 对 `q` 实时向量化后传入。
 * 省略时退回纯字面 `ILIKE`（stub、卖家查自己、纯标点、或语义上游失败时）。
 */
export type FeedSemanticSearch = {
  model: string
  vector: readonly number[]
  minSimilarity?: number
}

export type FeedCriteria = {
  limit: number
  cursor: FeedCursorKey | null
  sort: 'newest' | 'priceAsc' | 'priceDesc' | 'relevance'
  /**
   * 缺省 = 不按状态过滤。
   *
   * 公开 Feed 由 service 显式传 `ACTIVE`；**卖家查自己的商品且未指定 status** 时不传，
   * 否则 `REVIEW` 店铺（审核中会被写成 `OFFLINE`）就会从「我发布的」里消失 ——
   * 前端那个请求不带 `status`，只看得到 `ACTIVE` 的旧行为让它永远看不到待审商品。
   */
  status?: ListingStatus | undefined
  search?: string | undefined
  semanticSearch?: FeedSemanticSearch | undefined
  category?: ListingCategory | undefined
  priceMinCents?: number | undefined
  priceMaxCents?: number | undefined
  /**
   * 「免费送」筛选（#451）：`undefined` = 不过滤。
   *
   * 直接对 `listings.free` 比较，不用价格近似 —— 契约只保证 `free ⟹ priceCents = 0`，
   * 反向不成立（`free = false && priceCents = 0` 可由发布端输入 `0` 不勾开关产生）。
   */
  free?: boolean | undefined
  sellerId?: string | undefined
  includeUnapproved?: boolean | undefined
}

export type FeedEntry = {
  listing: ListingRow
  /**
   * 供游标使用的、**微秒精度**的 `created_at` 文本。
   * 单独取一份而不是由 `listing.createdAt.toISOString()` 推导：后者只有毫秒，
   * 会让同一毫秒内的行在翻页时被跳过。
   */
  createdAtCursor: string
  /** 仅 `sort === 'relevance'` 且带搜索词时有值，供游标分页精确定位。 */
  relevanceScore?: number
  coverObjectKey: string | null
  /** 卖家公开投影源列（#191）：inner join users 同页带出，不逐卡补查。 */
  seller: ListingCardSeller
  /**
   * 想要数（已建会话的买家数）：与卖家 / 封面一样由主查询同页带出。
   * `listing` 行本身没有这一列（`listings` 表不存计数），所以单独放在 entry 上。
   */
  wants: number
  /**
   * 浏览量（近 30 天去重浏览人数）：同样由主查询带出（`@fish/db/listing-views`），
   * 与 `wants` 并列画在同一行，所以两列在**所有**卡片读路径上都必填。
   */
  views: number
}

/** `findCardsByIds` 的过滤口径。 */
export type FeedCardsByIdsCriteria = {
  /** 浏览者；非 null 时排除其自己发布的商品（与公开 Feed 一致）。 */
  viewerUserId: string | null
}

export type CreateListingRecord = {
  id: string
  sellerId: string
  title: string
  description: string
  priceCents: number
  category: ListingCategory
  condition: ListingCondition
  urgent: boolean
  negotiable: boolean
  free: boolean
  objectKeys: string[]
  /** 去重窗口起点：`now - 5s`（契约 §2.3）。 */
  duplicateWindowStart: Date
  moderationStatus?: 'APPROVED' | 'BLOCKED' | 'REVIEW'
  moderationReason?: string | null
  moderationRuleVersion?: string | null
  moderation?: Omit<ModerationPlan, 'title' | 'description'>
}

/**
 * 重新上架（#733）：从一条已售出/已下架的商品复制出**新**商品。
 *
 * `expectedUpdatedAt` 是 service 在事务外审核时读到的那一行的 `updated_at`。锁内重读后若不等，
 * 说明源商品被并发编辑过，审核结论作废（`conflict`），由 service 重读重审。
 * 图片键不从请求传入，锁内按源商品 `sort_order` 读取并原样复制。
 */
export type RelistListingRecord = {
  id: string
  sourceId: string
  sellerId: string
  expectedUpdatedAt: Date
  duplicateWindowStart: Date
  moderationStatus?: 'APPROVED' | 'BLOCKED' | 'REVIEW'
  moderationReason?: string | null
  moderationRuleVersion?: string | null
  moderation?: Omit<ModerationPlan, 'title' | 'description'>
}

export type RelistListingResult =
  | { kind: 'created' | 'duplicate'; listingId: string }
  | { kind: 'not-found' }
  | { kind: 'not-owner' }
  | { kind: 'not-relistable' }
  | { kind: 'governance-blocked' }
  | { kind: 'review-media' }
  /** 源商品在事务外审核后被并发编辑：旧审核结论不可用，service 重读重审。 */
  | { kind: 'conflict' }

export type UpdateListingFields = {
  title?: string
  description?: string
  priceCents?: number
  category?: ListingCategory
  condition?: ListingCondition
  urgent?: boolean
  negotiable?: boolean
  free?: boolean
  moderationStatus?: 'APPROVED' | 'BLOCKED' | 'REVIEW'
  moderationReason?: string | null
  moderationRuleVersion?: string | null
  moderatedAt?: Date
  status?: ListingStatus
}

/** 编辑/下架/上架前需要的当前行状态（权限、状态机、free⟹price 的合并校验都要用）。 */
export type ListingState = {
  sellerId: string
  status: ListingStatus
  /**
   * #705：商品类型。`transition` / `deleteListing` 必须在**写之前**据此拒绝出租商品 ——
   * 本模块的写端点（上下架 / 删除）属于买卖域，出租的生命周期由租赁域负责。
   * 少了这一列，那些端点会「先改库、再在 loadDetail 里 404」，把写入变成静默成功。
   */
  listingType: 'SALE' | 'RENTAL'
  title?: string
  description?: string
  priceCents: number
  free: boolean
  governanceDelistedAt: Date | null
}

/**
 * 编辑事务内 `SELECT ... FOR UPDATE` 锁住并读到的当前行。
 * 字段比 `ListingState` 多，因为合并与审核要用到标题/描述等**所有**被部分更新覆盖的列。
 */
export type ListingUpdateTarget = {
  sellerId: string
  status: ListingStatus
  /**
   * #705：`readUpdateTarget` 用它拒绝出租商品（编辑属于买卖域）。它**不**进
   * `EDITABLE_COLUMNS` 的写入面 —— 类型创建后不可互转，写路径永远不写这一列。
   * 所以它不出现在 `UpdateListingFields` 里，也不参与冲突比较。
   */
  listingType: 'SALE' | 'RENTAL'
  title: string
  description: string
  priceCents: number
  category: ListingCategory
  condition: ListingCondition
  urgent: boolean
  negotiable: boolean
  free: boolean
  moderationStatus: 'APPROVED' | 'BLOCKED' | 'REVIEW'
  governanceDelistedAt: Date | null
  /**
   * 锁内读到的**当前**图片键（按 `sort_order`）。编辑不带 `objectKeys` 时图片整组不变，service 要靠
   * 它才知道"当前是哪几张图"，并在锁内发现并发替换（只读事务外那次的结果不能代表锁内这一行）。
   */
  objectKeys: string[]
  pendingReviewAction?: 'CREATE' | 'UPDATE'
  pendingReviewPriorStatus?: ListingStatus | null
}

/**
 * service 在锁内合并出的写入计划。
 *
 * - `write`：更新商品（+ 可选审核审计 + 可选图片替换）；
 * - `blocked`：内容被阻断，**不写商品**，但要在同一个锁内写一条审计记录。
 *
 * 把"阻断"也放进 plan（而不是让 `apply` 返回 null、由调用方在事务外补写）是为了让审计记录
 * 与锁内读到的那一行严格对应：调用方补写时锁已释放，并发 PATCH 可以让记录的 titleSnapshot
 * 与真正被拒的内容不一致，中途失败还会静默丢失审计行。
 */
export type ListingUpdatePlan =
  | {
      kind: 'write'
      fields: UpdateListingFields
      moderation?: ModerationPlan
    }
  | { kind: 'blocked'; moderation: ModerationPlan }

/**
 * #228：审核记录里的 provider 元数据。人工改判写 `MANUAL`；#228 之前的历史行为 NULL。
 * 只供审计与人工复核，**不向普通用户暴露**（`ruleVersion` 复用为策略版本：本地规则版本 / 腾讯 BizType）。
 */
export type ModerationTrace = {
  provider: string | null
  providerRequestId: string | null
  suggestion: string | null
  label: string | null
  subLabel: string | null
  score: number | null
}

type ModerationPlan = ModerationTrace & {
  title: string
  description: string
  decision: 'ALLOW' | 'BLOCK' | 'REVIEW'
  matchedRules: string[]
  matchedTermsMasked: string[]
  ruleVersion: string
  priorListingStatus?: ListingStatus | null
}

/**
 * `updateListingAtomic` 的结果。`'not-found'` 与 `'locked'` 分开，是为了让 service 不必
 * 再读一次状态就能给出 404 / 409（那是 check-then-act 的回归）。
 */
export type ListingUpdateResult =
  | { kind: 'updated' }
  | { kind: 'not-found' }
  /** 行存在但归别人：契约 §3 要求 403，与 404 分开（不泄漏存在性的只有 "不存在" 那一支）。 */
  | { kind: 'not-owner' }
  | { kind: 'locked' }
  | { kind: 'governance-blocked' }
  /** 内容被阻断：商品未改动，但审计记录已在**同一事务内**落库（见 `ListingUpdatePlan`）。 */
  | { kind: 'rejected' }
  /**
   * #228 CAS：锁内读到的行与 service 在事务外审核时依据的 `expected` 不一致（标题/描述/审核态/图片组
   * 被并发改过）。旧审核结论一律作废，由 service 重新读、重新算、**重新审核**。
   */
  | { kind: 'conflict' }

export interface ListingStore {
  /** 只认迁移时记录的本人旧 ID；旧对象键不得被其它用户冒用。 */
  legacyUserIds(userId: string): Promise<string[]>

  /**
   * 事务内完成：按卖家串行化 → 5 秒内容窗口查重 → 写入商品 + 图片 + `MATCH_LISTING` job。
   *
   * job 与商品同事务是刻意的：#6 的验收要求"发布成功可靠写入 job"，分开两步就会出现
   * "商品已存在但永不匹配"的静默失败。
   */
  createListingAtomic(
    record: CreateListingRecord,
  ): Promise<{ kind: 'created' | 'duplicate'; listingId: string }>

  /**
   * 重新上架（#733）：同一个事务里锁住源行、复核状态/归属/治理/私有审核图，再走与新建完全相同的
   * 落库路径（新 `listing_no`、新 `listing_moderation_records`、图片按源顺序复制、匹配 job）。
   *
   * 与 `createListingAtomic` 共用内容窗口，但**把源商品排除在查重之外**：源商品本身可能刚创建不到
   * 5 秒（测试/秒售场景），否则会被误判成自己的重复。
   */
  relistListingAtomic(record: RelistListingRecord): Promise<RelistListingResult>

  /** 命中重复窗口时重新投递（契约 §2.3）：前一次投递失败不能让该商品永久失配。 */
  enqueueMatchJob(listingId: string): Promise<void>

  findDetail(id: string): Promise<{
    listing: ListingRow
    seller: SellerRow
    images: ListingImageRow[]
    /**
     * 想要数（= 该商品已建会话的买家数）。详情也要它（契约把它画在商品卡与详情同一处），
     * 而 `listings` 表不存计数，所以与列表读路径一样在同一次查询里算出来带回来。
     */
    wants: number
    /** 浏览量（近 30 天去重浏览人数），与 `wants` 同一次查询带出、同一处渲染。 */
    views: number
  } | null>

  /**
   * 这条商品当前的图片键（按 `sort_order`）。编辑（PATCH）要在事务外算图片结论，而"图片没变"这个
   * 事实只能从库里读；`updateListingAtomic` 会在锁内再读一次，用于发现并发替换。
   */
  listImageKeys(id: string): Promise<string[]>

  findState(id: string): Promise<ListingState | null>

  listFeed(criteria: FeedCriteria): Promise<FeedEntry[]>

  /**
   * 按 id 批量取**公开可见**的卡片投影（#323 R4）。
   *
   * 存在的理由：推荐 Feed 的顺序来自排序层（不是 SQL 的 `ORDER BY`），商品层因此需要一个
   * "给我这几件的卡片"读路径。`listFeed` 做不到这件事 —— 它只能按销量/价格/时间排序后翻页。
   *
   * **返回顺序不保证与 `ids` 一致**（调用方按自己的顺序重排）；不可见/不存在的 id 直接不出现，
   * 让调用方按"缺行即不可见"处理，而不是拿到一张已经下架商品的卡片。
   */
  findCardsByIds(ids: string[], criteria: FeedCardsByIdsCriteria): Promise<FeedEntry[]>

  /**
   * 编辑商品。改到行时**在同一事务内**投一条 `MATCH_LISTING`（契约 §7.13：标题/描述 → keyword、
   * 价格、分类都是打分输入，不重算就会停在旧分数）。返回 `null` 表示没改到行，此时不投。
   *
   * 交付给调用方的是**事务内 `SELECT ... FOR UPDATE` 读到的**当前行（`ListingUpdateTarget`）：
   * "读当前行 → 合并最终内容 → 审核 → UPDATE" 必须针对同一个快照。只在事务外先读一次、
   * 随后不带版本条件地 UPDATE，两个并发 PATCH 就会各自基于旧快照算审核结论，后提交的那个
   * 把 `moderation_status` 写回 `APPROVED`，留下"待审内容 + APPROVED"（评审 blocker 1）。
   *
   * `apply(input, current)` 由 service 提供，负责在锁内合并、审核并返回一个 `ListingUpdatePlan`：
   * `write` 写商品（可带审核审计与图片替换），`blocked` 只写审计、不写商品。两种情形都在**同一个
   * 锁内事务**内落库 —— 这样 `titleSnapshot` 一定对应被拒的那一行，中途失败也不会只剩半条。
   * 抛异常则整个事务回滚。
   *
   * **#228 调用方约定**：`apply` 里不许发网络请求。文本审核必须在事务外做完再带进 `apply`；
   * 本方法负责「比对 `expected` → 写库」这一小段，锁内不再等外部服务。
   */
  updateListingAtomic(input: {
    id: string
    sellerId: string
    objectKeys?: string[]
    /**
     * #228：service 在**事务外**审核时依据的那份内容。锁内重读后先比对，不一致直接返回
     * `conflict`——事务外的 provider 结论只对这份内容有效，绝不能套到并发改过的新内容上。
     *
     * 省略 = 调用方声明「本次写入没有依赖事务外审核结论」（store 单测等）；**凡是带
     * `moderation` 的生产写入，listings service 都必须传**，否则并发 PATCH 会用旧结论覆盖新内容。
     */
    expected?: {
      title: string
      description: string
      moderationStatus: 'APPROVED' | 'BLOCKED' | 'REVIEW'
      objectKeys: readonly string[]
    }
    apply: (
      input: {
        id: string
        sellerId: string
        objectKeys?: string[]
      },
      current: ListingUpdateTarget,
    ) => ListingUpdatePlan | Promise<ListingUpdatePlan>
  }): Promise<ListingUpdateResult>

  /**
   * #228：**不加锁**读一份编辑快照（当前行 + 图片组 + 审核中商品的 pending 归属）。
   * 事务外审核基于它；写回时把它当 `expected` 交给 `updateListingAtomic` 做 CAS 比对。
   */
  getUpdateSnapshot(input: {
    id: string
    sellerId: string
  }): Promise<
    | { kind: 'ok'; row: ListingUpdateTarget }
    | { kind: 'not-found' }
    | { kind: 'not-owner' }
    | { kind: 'locked' }
    | { kind: 'governance-blocked' }
  >

  /**
   * 只从 `from` 迁到 `to`；返回是否真的改了行（并发下可能已被别人改走）。
   *
   * 改到行时**在同一事务内**投一条 `MATCH_LISTING`，`offline` / `online` **两个方向都投**
   * （契约 §7.13：引擎对非 ACTIVE 是 `target-not-active` no-op；重新上架则必须重算，
   * 否则下架期间新建的愿望永远匹配不到它）。没改到行就不投。
   */
  setStatus(input: { id: string; from: ListingStatus; to: ListingStatus }): Promise<boolean>

  /**
   * 物理删除一条商品（Owner 2026-09-28 拍板：「不过审」的商品可以删除，直接清除不保留痕迹）。
   *
   * 单事务内完成，结果分支与 `updateListingAtomic` 同一口径（锁内读行，service 不必二次读）：
   * - `not-found` / `not-owner`：行不存在 / 归别人（`SELECT ... FOR UPDATE` 先锁行，
   *   并发的交易创建（复合外键要取 `FOR KEY SHARE`）会在锁上排队，删除提交后其写入按 0 行处理）；
   * - `not-deletable`：只有 `OFFLINE` + `BLOCKED` 且**不是治理下架**的（即「不过审」）可删。
   *   审核中（`REVIEW`）要等人工结论；其余状态各有去处；带 `governance_delisted_at` 的是
   *   平台下架（管理员可恢复、卖家可申诉），那是治理证据，不由卖家清除；且**带任何交易记录**
   *   （哪怕已取消）的商品不可删 —— transactions 的复合外键是刻意的 NO ACTION
   *   （「成交记录不可连坐删除」），物理删除会把成交凭证一并带走，所以服务层先查先拒，
   *   不让调用方撞裸外键错误；
   * - `deleted`：行已删除。`favorites` / `conversations`（含其 messages，级联）在删除行**之前**
   *   显式清掉 —— 这两张表的外键同样是刻意的 NO ACTION（收藏归属、会话留存当时留给 Owner 决定），
   *   「清除不保留痕迹」的拍板在这里落实，不改外键、不动迁移。
   *   `comments` / `listing_images` / `matches` 走 CASCADE，moderation 审计走 SET NULL，
   *   都交给外键。
   */
  deleteListingAtomic(input: {
    id: string
    sellerId: string
  }): Promise<
    { kind: 'deleted' } | { kind: 'not-found' } | { kind: 'not-owner' } | { kind: 'not-deletable' }
  >

  recordModeration?(
    input: {
      listingId?: string
      sellerId: string
      action: 'CREATE' | 'UPDATE'
      title: string
      description: string
      decision: 'ALLOW' | 'BLOCK' | 'REVIEW'
      matchedRules: string[]
      matchedTermsMasked: string[]
      ruleVersion: string
      priorListingStatus?: ListingStatus | null
    } & ModerationTrace,
  ): Promise<void>
}

/** 新商品默认落 `ACTIVE`。 */
const NEW_LISTING_STATUS: ListingStatus = 'ACTIVE'

/**
 * 交易域（#11）写的状态：卖家不能编辑、不能下架、不能上架。
 *
 * 定义在这里并导出，是因为它有两个使用点且必须完全一致：SQL 的 UPDATE 谓词（本文件）
 * 与 service 的 409 判定。两处各写一份就会出现"service 拒绝、SQL 放行"的裂缝。
 */
export const LOCKED_LISTING_STATUSES: ListingStatus[] = ['RESERVED', 'SOLD']

/** 编辑事务内被锁定的列：合并审核要用到的全部可变列。 */
const EDITABLE_COLUMNS = {
  sellerId: listings.sellerId,
  status: listings.status,
  /** #705：编辑路径（`readUpdateTarget`）据此在**锁内**拒绝出租商品。 */
  listingType: listings.listingType,
  title: listings.title,
  description: listings.description,
  priceCents: listings.priceCents,
  category: listings.category,
  condition: listings.condition,
  urgent: listings.urgent,
  negotiable: listings.negotiable,
  free: listings.free,
  moderationStatus: listings.moderationStatus,
  governanceDelistedAt: listings.governanceDelistedAt,
} as const

/** 审核记录里 provider 元数据列的公共部分（#228）。 */
function moderationTraceColumns(trace: ModerationTrace) {
  return {
    provider: trace.provider,
    providerRequestId: trace.providerRequestId,
    suggestion: trace.suggestion,
    label: trace.label,
    subLabel: trace.subLabel,
    score: trace.score,
  }
}

/** 图片键组的顺序敏感比较：CAS 的 `expected.objectKeys` 就是按 `sort_order` 读出来的。 */
function sameObjectKeyList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index])
}

type UpdateReadExecutor = Pick<Db, 'select' | 'execute'>

/**
 * #228：读一份编辑快照（当前行 + 图片组 + 审核中商品的 pending 归属）。
 *
 * `lock: true` 时走 `SELECT ... FOR UPDATE`，用于**写回**那一刻的复核；`lock: false` 时是事务外的
 * 只读快照，供 provider 审核使用。两条路径共用同一份读取逻辑，避免「审核依据」与「写回校验」
 * 读出的字段集合出现漂移。
 */
async function readUpdateTarget(
  exec: UpdateReadExecutor,
  input: { id: string; sellerId: string },
  options: { lock: boolean },
): Promise<
  | { kind: 'ok'; row: ListingUpdateTarget }
  | { kind: 'not-found' }
  | { kind: 'not-owner' }
  | { kind: 'locked' }
  | { kind: 'governance-blocked' }
> {
  const base = exec.select(EDITABLE_COLUMNS).from(listings).where(eq(listings.id, input.id))
  const current = options.lock ? await base.for('update').limit(1) : await base.limit(1)

  const row = current[0]
  if (!row) return { kind: 'not-found' as const }
  // #705：编辑属于买卖域，出租商品按「不存在」处理（与 `loadDetail` 对出租商品的 404 同码）。
  // 放在归属判定**之前**：先判归属会把"别人的商品是否存在"泄漏出去，而这里根本不该
  // 让出租商品通过任何一步。
  if (row.listingType !== 'SALE') return { kind: 'not-found' as const }
  if (row.sellerId !== input.sellerId) return { kind: 'not-owner' as const }
  if (LOCKED_LISTING_STATUSES.includes(row.status)) return { kind: 'locked' as const }
  // 与管理员下架串行：写回前再查一次，卖家的 PATCH 不能清除治理标记。
  if (row.governanceDelistedAt) return { kind: 'governance-blocked' as const }

  const storedImages = await exec
    .select({ objectKey: listingImages.objectKey })
    .from(listingImages)
    .where(eq(listingImages.listingId, input.id))
    .orderBy(asc(listingImages.sortOrder))

  let target: ListingUpdateTarget = {
    ...row,
    objectKeys: storedImages.map((image) => image.objectKey),
  }
  if (row.moderationStatus === 'REVIEW') {
    const pendingRoot = await exec.execute(sql`
      SELECT action, prior_listing_status::text AS prior_listing_status
      FROM listing_moderation_records
      WHERE listing_id = ${input.id}
        AND decision = 'REVIEW'
        AND created_at > COALESCE(
          (
            SELECT MAX(created_at)
            FROM listing_moderation_records
            WHERE listing_id = ${input.id}
              AND action = 'MANUAL_DECISION'
          ),
          '-infinity'::timestamptz
        )
      ORDER BY created_at ASC, id ASC
      LIMIT 1
    `)
    const root = rowsOf(pendingRoot)[0]
    target = {
      ...target,
      pendingReviewAction:
        root?.action === 'CREATE' || root?.action === 'UPDATE' ? root.action : undefined,
      pendingReviewPriorStatus: (root?.prior_listing_status as ListingStatus | null) ?? null,
    }
  }

  return { kind: 'ok' as const, row: target }
}

/**
 * 新建商品记录的唯一落库实现。`createListingAtomic` 与 `relistListingAtomic` 共用：
 * 两者都必须有「卖家串行锁 → 内容窗口查重 → 占 listing_no → listings + 审核记录 + 图片 + job」。
 *
 * `excludeListingId` 只给 relist 用：源商品可能就在 5 秒窗口内，不能再被当成自己的重复。
 * `skipDuplicateCheck` 也只给 relist 用：relist 已在锁内按完整快照做幂等判定，不能再套一层
 * 只比较标题/价格/分类的内容窗口，否则两个不同的源商品会被误判成同一条。
 */
async function insertListingRecord(
  tx: ListingDbTransaction,
  record: CreateListingRecord,
  options: { excludeListingId?: string; skipDuplicateCheck?: boolean } = {},
): Promise<{ kind: 'created' | 'duplicate'; listingId: string }> {
  // 同一卖家的事务串行化：让"查重 → 插入"成为原子操作，并发的双击提交不会各插一行。
  // 与 #7 已合并的写法一致（apps/api/src/modules/wishes/store.ts 的 createOrGetRecent）。
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${record.sellerId}))`)

  if (!options.skipDuplicateCheck) {
    const duplicate = await tx
      .select({ id: listings.id })
      .from(listings)
      .where(
        and(
          eq(listings.sellerId, record.sellerId),
          eq(listings.title, record.title),
          eq(listings.priceCents, record.priceCents),
          eq(listings.category, record.category),
          // #705：查重是**同一类型内部**的去重。少了这一条，一件同名的出租商品会把
          // 一次合法的出售发布判成重复，返回一个在 `loadDetail` 里 404 的 id。
          eq(listings.listingType, 'SALE'),
          gt(listings.createdAt, record.duplicateWindowStart),
          ...(options.excludeListingId ? [ne(listings.id, options.excludeListingId)] : []),
        ),
      )
      .orderBy(desc(listings.createdAt))
      .limit(1)

    const existing = duplicate[0]
    if (existing) return { kind: 'duplicate' as const, listingId: existing.id }
  }

  // Claim before inserting the listing. A collision is resolved without aborting the
  // surrounding transaction; all later writes (images/job) roll back with the claim.
  let listingNo: bigint | undefined
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = newListingNo()
    const claimed = await tx
      .insert(listingNumbers)
      .values({ listingNo: candidate, listingId: record.id })
      .onConflictDoNothing({ target: listingNumbers.listingNo })
      .returning({ listingNo: listingNumbers.listingNo })
    if (claimed[0]) {
      listingNo = claimed[0].listingNo
      break
    }
  }
  if (listingNo === undefined) throw new Error('无法分配唯一的商品编号')

  // 调用方不传 moderationStatus 时的既有约定就是 APPROVED（见本函数下方的 job 投递分支），
  // 这里必须先归一化再决定 status，否则省略字段会把商品落成 OFFLINE（store.test.ts 会红）。
  const moderationStatus = record.moderationStatus ?? 'APPROVED'

  await tx.insert(listings).values({
    id: record.id,
    listingNo,
    sellerId: record.sellerId,
    title: record.title,
    description: record.description,
    priceCents: record.priceCents,
    category: record.category,
    condition: record.condition,
    // 审核中（REVIEW）与未通过（BLOCKED）都必须 OFFLINE：前者不在公开 Feed（等结论），
    // 后者本来就不可见。只有 APPROVED 才以 ACTIVE 落库并投递匹配 job（见文件末尾）。
    status: moderationStatus === 'APPROVED' ? NEW_LISTING_STATUS : 'OFFLINE',
    moderationStatus,
    moderationReason: record.moderationReason ?? null,
    moderationRuleVersion: record.moderationRuleVersion ?? null,
    moderatedAt: new Date(),
    urgent: record.urgent,
    negotiable: record.negotiable,
    free: record.free,
  })

  if (record.moderation) {
    await tx.insert(listingModerationRecords).values({
      listingId: record.id,
      sellerId: record.sellerId,
      action: 'CREATE',
      titleSnapshot: record.title,
      descriptionSnapshot: record.description,
      decision: record.moderation.decision,
      // `jsonParam` 包一层：裸数组在 drizzle + bun-sql 下会被 stringify 两次，
      // 落库成 `jsonb_typeof = 'string'`（与 jobs.payload 同一个已踩过的坑）。
      // 读路径会 parse 两次而“看起来正常”，但 `@>` / `jsonb_array_length` 全都失效。
      matchedRules: jsonParam(record.moderation.matchedRules),
      matchedTermsMasked: jsonParam(record.moderation.matchedTermsMasked),
      ruleVersion: record.moderation.ruleVersion,
      priorListingStatus: record.moderation.priorListingStatus ?? null,
      ...moderationTraceColumns(record.moderation),
    })
  }

  // 下标即 sortOrder（0 = 封面），与 #6 契约 §1 和 DB 的
  // listing_images_listing_id_sort_order_uq 唯一索引一致。
  await tx.insert(listingImages).values(
    record.objectKeys.map((objectKey, index) => ({
      listingId: record.id,
      objectKey,
      sortOrder: index,
    })),
  )

  if (moderationStatus === 'APPROVED') {
    await enqueueListingJobsWith(tx, record.id)
  } else if (moderationStatus === 'REVIEW') {
    // 审核中：交给 worker 跑「腾讯 REVIEW → 模型复核 → 放行/拒绝/转人工」。
    // `jobs_listing_moderation_listing_id_pending_uidx` 保证同一商品最多一条待跑任务，
    // 这里的 ON CONFLICT DO NOTHING 因此是空操作兜底，不会白调一次计费模型。
    await tx
      .insert(jobs)
      .values({
        id: newId(),
        type: 'LISTING_MODERATION',
        payload: jsonParam({ listingId: record.id }),
      })
      .onConflictDoNothing()
  }

  return { kind: 'created' as const, listingId: record.id }
}

export function createSqlListingStore(db: Db): ListingStore {
  return {
    async legacyUserIds(userId) {
      const result = await db.execute(sql`
        SELECT old_id FROM id_rekeys WHERE resource_table = 'users' AND new_id = ${userId}::uuid
      `)
      return rowsOf(result).map((row) => String(row.old_id))
    },

    async createListingAtomic(record) {
      return db.transaction((tx) => insertListingRecord(tx, record))
    },

    async relistListingAtomic(record) {
      return db.transaction(async (tx) => {
        // 与新建共用同一把卖家锁：同一卖家的发布/重新上架串行，双击不会各插一条。
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${record.sellerId}))`)

        const [source] = await tx
          .select()
          .from(listings)
          .where(eq(listings.id, record.sourceId))
          .for('update')
          .limit(1)
        if (!source) return { kind: 'not-found' as const }
        // 本模块只处理买卖域；出租商品按不存在处理（与详情 404 同口径）。
        if (source.listingType !== 'SALE') return { kind: 'not-found' as const }
        if (source.sellerId !== record.sellerId) return { kind: 'not-owner' as const }
        if (source.governanceDelistedAt) return { kind: 'governance-blocked' as const }
        if (source.status !== 'SOLD' && source.status !== 'OFFLINE') {
          return { kind: 'not-relistable' as const }
        }
        // 只有审核通过的商品才能被复制成新商品；REVIEW/BLOCKED 仍带未结算的审核上下文。
        if (source.moderationStatus !== 'APPROVED') return { kind: 'not-relistable' as const }

        const images = await tx
          .select({ objectKey: listingImages.objectKey })
          .from(listingImages)
          .where(eq(listingImages.listingId, record.sourceId))
          .orderBy(asc(listingImages.sortOrder))
        const objectKeys = images.map((image) => image.objectKey)
        // 没有图片的旧数据不能复制成新商品：createListing 的契约要求至少 1 张图。
        if (objectKeys.length === 0) return { kind: 'not-relistable' as const }
        // 私有审核图不能复制到一个公开商品上（#733 验收：源商品仍有 listing-review-media/ 时拒绝）。
        if (objectKeys.some(isListingReviewMediaKey)) return { kind: 'review-media' as const }

        // CAS：事务外的文本/图片审核只对 `expectedUpdatedAt` 那一版内容有效。
        if (source.updatedAt.getTime() !== record.expectedUpdatedAt.getTime()) {
          return { kind: 'conflict' as const }
        }

        // #733 幂等窗口：relist 不能复用 createListing 的「标题+价格+分类」内容查重
        // （那会把两条内容相似但实际不同的源商品判成同一条）。这里只认「完整快照一致」：
        // 所有文案字段 + 按序图片键都相同，且创建于窗口内，才算同一次 relist 的重试。
        const duplicateCandidates = await tx
          .select({ id: listings.id })
          .from(listings)
          .where(
            and(
              eq(listings.sellerId, record.sellerId),
              eq(listings.title, source.title),
              eq(listings.description, source.description),
              eq(listings.priceCents, source.priceCents),
              eq(listings.category, source.category),
              eq(listings.condition, source.condition),
              eq(listings.urgent, source.urgent),
              eq(listings.negotiable, source.negotiable),
              eq(listings.free, source.free),
              eq(listings.listingType, 'SALE'),
              eq(listings.status, 'ACTIVE'),
              eq(listings.moderationStatus, 'APPROVED'),
              gt(listings.createdAt, record.duplicateWindowStart),
              ne(listings.id, record.sourceId),
            ),
          )
          .orderBy(desc(listings.createdAt))
          .limit(20)
        for (const candidate of duplicateCandidates) {
          const candidateImages = await tx
            .select({ objectKey: listingImages.objectKey })
            .from(listingImages)
            .where(eq(listingImages.listingId, candidate.id))
            .orderBy(asc(listingImages.sortOrder))
          if (
            candidateImages.length === objectKeys.length &&
            candidateImages.every((image, index) => image.objectKey === objectKeys[index])
          ) {
            return { kind: 'duplicate' as const, listingId: candidate.id }
          }
        }

        return insertListingRecord(
          tx,
          {
            id: record.id,
            sellerId: record.sellerId,
            title: source.title,
            description: source.description,
            priceCents: source.priceCents,
            category: source.category,
            condition: source.condition,
            urgent: source.urgent,
            negotiable: source.negotiable,
            free: source.free,
            objectKeys,
            duplicateWindowStart: record.duplicateWindowStart,
            ...(record.moderationStatus ? { moderationStatus: record.moderationStatus } : {}),
            ...(record.moderationReason !== undefined
              ? { moderationReason: record.moderationReason }
              : {}),
            ...(record.moderationRuleVersion !== undefined
              ? { moderationRuleVersion: record.moderationRuleVersion }
              : {}),
            ...(record.moderation ? { moderation: record.moderation } : {}),
          },
          { skipDuplicateCheck: true },
        )
      })
    },

    async enqueueMatchJob(listingId) {
      await enqueueListingJobsWith(db, listingId)
    },

    async findDetail(id) {
      const rows = await db
        .select({
          listing: listings,
          seller: {
            id: users.id,
            nickname: users.nickname,
            avatarUrl: users.avatarUrl,
            authStatus: users.authStatus,
            pass: compactPassColumn,
          },
          wants: listingWantsCount(listings.id),
          views: listingViewsCount(listings.id),
        })
        .from(listings)
        .innerJoin(users, eq(users.id, listings.sellerId))
        .leftJoin(userGrowthProfiles, eq(userGrowthProfiles.userId, users.id))
        .where(eq(listings.id, id))
        .limit(1)

      const row = rows[0]
      if (!row) return null

      const images = await db
        .select()
        .from(listingImages)
        .where(eq(listingImages.listingId, id))
        .orderBy(asc(listingImages.sortOrder))

      return {
        listing: row.listing,
        seller: row.seller,
        images,
        wants: row.wants,
        views: row.views,
      }
    },

    async listImageKeys(id) {
      const rows = await db
        .select({ objectKey: listingImages.objectKey })
        .from(listingImages)
        .where(eq(listingImages.listingId, id))
        .orderBy(asc(listingImages.sortOrder))

      return rows.map((row) => row.objectKey)
    },

    async findState(id) {
      const rows = await db
        .select({
          sellerId: listings.sellerId,
          status: listings.status,
          listingType: listings.listingType,
          title: listings.title,
          description: listings.description,
          priceCents: listings.priceCents,
          free: listings.free,
          governanceDelistedAt: listings.governanceDelistedAt,
        })
        .from(listings)
        .where(eq(listings.id, id))
        .limit(1)

      return rows[0] ?? null
    },

    async listFeed(criteria) {
      const conditions: SQL[] = [
        ...(criteria.status ? [eq(listings.status, criteria.status)] : []),
        ...(criteria.includeUnapproved ? [] : [eq(listings.moderationStatus, 'APPROVED')]),
        // #705：买卖 Feed 只认 SALE。这里**无条件**加，不放进 `criteria` —— 本方法只服务
        // 出售域（公开 Feed / 我发布的 / 他人主页），出租的列表由租赁域自己的查询负责。
        // 旧的创建路径也只会产出 SALE，所以存量行为不变。
        eq(listings.listingType, 'SALE'),
      ]

      if (criteria.sellerId) conditions.push(eq(listings.sellerId, criteria.sellerId))
      if (criteria.category) conditions.push(eq(listings.category, criteria.category))
      if (criteria.priceMinCents !== undefined) {
        conditions.push(gte(listings.priceCents, criteria.priceMinCents))
      }
      if (criteria.priceMaxCents !== undefined) {
        conditions.push(lte(listings.priceCents, criteria.priceMaxCents))
      }
      // `free` 是独立的布尔位，不能用价格区间表达：契约只约束 `free ⟹ priceCents = 0`，
      // 反向不成立（`free = false && priceCents = 0` 是合法状态）。
      if (criteria.free !== undefined) conditions.push(eq(listings.free, criteria.free))
      const trimmedSearch = criteria.search?.trim() ?? ''
      const semanticSearch =
        trimmedSearch.length > 0 && criteria.semanticSearch ? criteria.semanticSearch : undefined
      const semanticMinSimilarity = semanticSearch?.minSimilarity ?? SEARCH_SEMANTIC_MIN_SIMILARITY
      const semanticVectorLiteral = semanticSearch ? JSON.stringify(semanticSearch.vector) : null

      let relevanceScoreExpr: SQL<number> | null = null
      if (trimmedSearch.length > 0) {
        // 混合搜索（字面 + 语义）：
        // 1. 字面路：按空白切分后要求每个词元在 title 或 description 命中，`%` / `_` / `\` 全部转义；
        //    不用显式 `ESCAPE '\'`（反斜杠本就是 PG 默认转义符，显式写反而依赖 `standard_conforming_strings`）。
        // 2. 语义路（提供 semanticSearch 时）：左连新鲜向量（`source_updated_at` 毫秒级等于 `updated_at`），
        //    余弦相似度 `>= minSimilarity` 即进入召回，与字面路取并集。
        //    沿用本仓精确扫描策略（不建 HNSW 索引；详见 `apps/worker/scripts/ann-probe.ts`：
        //    5,000 行 exact scan 实测 40.9ms，达 p95 > 50ms 或 ~10 万行再建 ANN 索引）。
        // 3. 结构过滤（status / category / price / free）都在最外层 AND，始终作为硬约束。
        const tokens = lexicalTokensOf(trimmedSearch)
        const lexicalCondition = lexicalMatchSql(tokens)
        const titleMatchesAll = titleMatchesAllTokensSql(tokens)

        if (semanticVectorLiteral !== null) {
          const semanticCondition = and(
            isNotNull(embeddings.id),
            sql`(1.0 - (${embeddings.embedding} <=> ${semanticVectorLiteral}::vector)) >= ${semanticMinSimilarity}`,
          )
          const hybridCondition = or(lexicalCondition, semanticCondition)
          if (hybridCondition) conditions.push(hybridCondition)
        } else {
          conditions.push(lexicalCondition)
        }

        if (criteria.sort === 'relevance') {
          relevanceScoreExpr = relevanceScoreSql({
            search: trimmedSearch,
            lexicalCondition,
            titleMatchesAll,
            semanticVectorLiteral,
            minSimilarity: semanticMinSimilarity,
          })
        }
      }

      const cursorCondition = cursorSql(criteria, relevanceScoreExpr)
      if (cursorCondition) conditions.push(cursorCondition)

      const orderBy = orderBySql(criteria.sort, relevanceScoreExpr)
      const baseSelect = {
        listing: listings,
        createdAtCursor: sql<string>`to_char(${listings.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        // 仅在相关性排序时算出真实分，其余排序给恒定 0（不带回给调用方），避免分支间 select 形状分裂。
        relevanceScore: relevanceScoreExpr ?? sql<number>`0`,
        seller: {
          id: users.id,
          nickname: users.nickname,
          avatarUrl: users.avatarUrl,
          authStatus: users.authStatus,
          pass: compactPassColumn,
        },
        // 想要数（= 该商品已建会话的买家数，口径见契约 `ListingCardSchema.wants`）：
        // 与卖家 / 封面同一取舍 —— 主查询里一次算完，不给每张卡补一次往返。
        // 关联子查询走 `conversations_listing_id_buyer_id_uq` 的首列，是索引探测。
        wants: listingWantsCount(listings.id),
        // 浏览量（近 30 天去重浏览人数）：与「想要数」同一取舍 —— 主查询里一次算完，
        // 不给每张卡补一次往返（见 `@fish/db/listing-views`）。
        views: listingViewsCount(listings.id),
      }

      // 多取一行用于判断"还有没有下一页"，返回前丢掉（契约 §2.1：不另给 hasMore）。
      // innerJoin users（#191）：卡片要带卖家公开子集；`seller_id` 外键保证行存在，
      // PK join 是 1:1，不影响分页、游标与排序。
      //
      // 仅在启用语义搜索时 LEFT JOIN embeddings：`(listing_id, model)` 唯一索引保证 1:0..1，
      // 新鲜度谓词放在 ON 子句里，过期的旧向量直接按「无向量」处理，既不参与语义召回也不会把行复制。
      const rows = semanticSearch
        ? await db
            .select(baseSelect)
            .from(listings)
            .innerJoin(users, eq(users.id, listings.sellerId))
            .leftJoin(userGrowthProfiles, eq(userGrowthProfiles.userId, users.id))
            .leftJoin(
              embeddings,
              and(
                eq(embeddings.listingId, listings.id),
                eq(embeddings.model, semanticSearch.model),
                sql`date_trunc('milliseconds', ${embeddings.sourceUpdatedAt}) = date_trunc('milliseconds', ${listings.updatedAt})`,
              ),
            )
            .where(and(...conditions))
            .orderBy(...orderBy)
            .limit(criteria.limit + 1)
        : await db
            .select(baseSelect)
            .from(listings)
            .innerJoin(users, eq(users.id, listings.sellerId))
            .leftJoin(userGrowthProfiles, eq(userGrowthProfiles.userId, users.id))
            .where(and(...conditions))
            .orderBy(...orderBy)
            .limit(criteria.limit + 1)

      if (rows.length === 0) return []

      // 封面单独查一次而不是 join：一页最多 50 条、封面最多 50 张，
      // 比让每行都带出 9 张图的行放大便宜得多。
      const pageIds = rows.map((row) => row.listing.id)
      const covers = await db
        .select({ listingId: listingImages.listingId, objectKey: listingImages.objectKey })
        .from(listingImages)
        .where(and(inArray(listingImages.listingId, pageIds), eq(listingImages.sortOrder, 0)))

      const coverByListing = new Map(covers.map((cover) => [cover.listingId, cover.objectKey]))

      return rows.map((row) => ({
        listing: row.listing,
        createdAtCursor: row.createdAtCursor,
        ...(relevanceScoreExpr !== null ? { relevanceScore: Number(row.relevanceScore) } : {}),
        coverObjectKey: coverByListing.get(row.listing.id) ?? null,
        seller: row.seller,
        wants: row.wants,
        views: row.views,
      }))
    },

    async findCardsByIds(ids, criteria) {
      if (ids.length === 0) return []

      const rows = await db
        .select({
          listing: listings,
          createdAtCursor: sql<string>`to_char(${listings.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          seller: {
            id: users.id,
            nickname: users.nickname,
            avatarUrl: users.avatarUrl,
            authStatus: users.authStatus,
            pass: compactPassColumn,
          },
          wants: listingWantsCount(listings.id),
          // 浏览量（近 30 天去重浏览人数）：与「想要数」同一取舍 —— 主查询里一次算完，
          // 不给每张卡补一次往返（见 `@fish/db/listing-views`）。
          views: listingViewsCount(listings.id),
        })
        .from(listings)
        .innerJoin(users, eq(users.id, listings.sellerId))
        .leftJoin(userGrowthProfiles, eq(userGrowthProfiles.userId, users.id))
        // 可见性谓词复用 `@fish/db/recall-store` 的唯一一份定义：召回时复核过的可见性，在这里
        // 是**再次**生效而不是被信任 —— 候选集与真正发出去的卡片之间隔着排序耗时，这中间商品
        // 可能已被下架或治理删除。
        .where(and(inArray(listings.id, ids), ...visibleListingConditions(criteria.viewerUserId)))
        .orderBy(desc(listings.createdAt), desc(listings.id))

      if (rows.length === 0) return []

      const pageIds = rows.map((row) => row.listing.id)
      const covers = await db
        .select({ listingId: listingImages.listingId, objectKey: listingImages.objectKey })
        .from(listingImages)
        .where(and(inArray(listingImages.listingId, pageIds), eq(listingImages.sortOrder, 0)))

      const coverByListing = new Map(covers.map((cover) => [cover.listingId, cover.objectKey]))

      return rows.map((row) => ({
        listing: row.listing,
        createdAtCursor: row.createdAtCursor,
        coverObjectKey: coverByListing.get(row.listing.id) ?? null,
        seller: row.seller,
        wants: row.wants,
        views: row.views,
      }))
    },

    async updateListingAtomic(input) {
      return db.transaction(async (tx) => {
        // #228：锁内只做「复核 + 写库」。`apply` 里的审核结论是 service 在**事务外**算好的，
        // 因此这里必须先确认锁内这一行仍然是当时被审的那一份内容（CAS），否则旧结论作废。
        const read = await readUpdateTarget(tx, input, { lock: true })
        if (read.kind !== 'ok') return read
        const updateTarget = read.row

        const expected = input.expected
        if (
          expected !== undefined &&
          (updateTarget.title !== expected.title ||
            updateTarget.description !== expected.description ||
            updateTarget.moderationStatus !== expected.moderationStatus ||
            !sameObjectKeyList(updateTarget.objectKeys, expected.objectKeys))
        ) {
          return { kind: 'conflict' as const }
        }

        const plan = await input.apply(input, updateTarget)
        // 阻断：不写商品，但审计记录与锁内读到的那一行同事务落库。
        if (plan.kind === 'blocked') {
          await tx.insert(listingModerationRecords).values({
            listingId: input.id,
            sellerId: input.sellerId,
            action: 'UPDATE',
            titleSnapshot: plan.moderation.title,
            descriptionSnapshot: plan.moderation.description,
            decision: plan.moderation.decision,
            matchedRules: jsonParam(plan.moderation.matchedRules),
            matchedTermsMasked: jsonParam(plan.moderation.matchedTermsMasked),
            ruleVersion: plan.moderation.ruleVersion,
            priorListingStatus: plan.moderation.priorListingStatus ?? null,
            ...moderationTraceColumns(plan.moderation),
          })
          return { kind: 'rejected' as const }
        }

        const rows = await tx
          .update(listings)
          .set({ ...plan.fields, updatedAt: sql`clock_timestamp()` })
          .where(eq(listings.id, input.id))
          .returning({ id: listings.id })
        if (rows.length === 0) return { kind: 'not-found' as const }

        if (input.objectKeys) {
          // 全量替换：先删后插，同一事务内保证不会出现"新图未写入但旧图已删"的中间态。
          const previousKeys = updateTarget.objectKeys
          await tx.delete(listingImages).where(eq(listingImages.listingId, input.id))
          await tx.insert(listingImages).values(
            input.objectKeys.map((objectKey, index) => ({
              listingId: input.id,
              objectKey,
              sortOrder: index,
            })),
          )
          // #476：被摘除的公开键登记进待删台账（与本事务原子），仍被引用的键取消登记。
          await recordListingImageReplacement(tx, {
            previousKeys,
            nextKeys: input.objectKeys,
          })
        }

        if (plan.moderation) {
          await tx.insert(listingModerationRecords).values({
            listingId: input.id,
            sellerId: input.sellerId,
            action: 'UPDATE',
            titleSnapshot: plan.moderation.title,
            descriptionSnapshot: plan.moderation.description,
            decision: plan.moderation.decision,
            // 见 createListingAtomic 里的同一条说明：jsonb 数组必须经 `jsonParam`。
            matchedRules: jsonParam(plan.moderation.matchedRules),
            matchedTermsMasked: jsonParam(plan.moderation.matchedTermsMasked),
            ruleVersion: plan.moderation.ruleVersion,
            priorListingStatus: plan.moderation.priorListingStatus ?? null,
            ...moderationTraceColumns(plan.moderation),
          })
        }

        // 审核中的商品不可进入匹配链路；只有通过审核的编辑才需要重算匹配。
        const nextModerationStatus = plan.fields.moderationStatus ?? 'APPROVED'
        if (nextModerationStatus !== 'APPROVED') {
          // 编辑后重新进入 REVIEW 的商品同样交给模型复核（与 createListingAtomic 的分支同形）。
          // 不补投的话，模型只会复核新建商品，卖家改一次文案就永远停在「审核中」。
          if (nextModerationStatus === 'REVIEW') {
            await tx
              .insert(jobs)
              .values({
                id: newId(),
                type: 'LISTING_MODERATION',
                payload: jsonParam({ listingId: input.id }),
              })
              .onConflictDoNothing()
          }
          return { kind: 'updated' as const }
        }

        // 编辑会改变打分输入（标题/描述 → keyword，价格、分类直接参与打分），所以必须重算匹配，
        // 否则 `matches` 里那一对会一直是旧分数（#8 契约 §3.3 的"matches 行 = 当前有效匹配"就不成立）。
        // 投递与写入同一事务：编辑成功而 job 丢失会让该商品永久停在旧分数。
        // 即使只改了图片也照投：规则简单（一条 PATCH = 一条 job），重算本身幂等且不会重复建通知。
        await enqueueListingJobsWith(tx, input.id)

        return { kind: 'updated' as const }
      })
    },

    async getUpdateSnapshot(input) {
      return readUpdateTarget(db, input, { lock: false })
    },

    async recordModeration(input) {
      await db.insert(listingModerationRecords).values({
        listingId: input.listingId,
        sellerId: input.sellerId,
        action: input.action,
        titleSnapshot: input.title,
        descriptionSnapshot: input.description,
        decision: input.decision,
        // 见 createListingAtomic 里的同一条说明：jsonb 数组必须经 `jsonParam`。
        matchedRules: jsonParam(input.matchedRules),
        matchedTermsMasked: jsonParam(input.matchedTermsMasked),
        ruleVersion: input.ruleVersion,
        priorListingStatus: input.priorListingStatus ?? null,
        ...moderationTraceColumns(input),
      })
    },

    async setStatus(input) {
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(listings)
          .set({ status: input.to, updatedAt: sql`clock_timestamp()` })
          .where(
            and(
              eq(listings.id, input.id),
              eq(listings.status, input.from),
              // #705：上下架属于买卖域，条件里带上类型 —— 与 `accept` 的条件更新同一手法：
              // 判定与写入对同一行原子，出租商品改不到（返 0 行 → service 走幂等复查后 404）。
              eq(listings.listingType, 'SALE'),
              ...(input.to === 'ACTIVE' ? [eq(listings.moderationStatus, 'APPROVED')] : []),
            ),
          )
          .returning({ id: listings.id })

        // 没改到行（并发下别人先改了，或已经不在 from 状态）就不投：没有状态变化就没有重算的必要。
        if (rows.length === 0) return false

        // 两个方向都投：
        // - `ACTIVE`（重新上架）：下架期间新建的愿望必须能匹配上，否则商品永远等不到新的"愿望成真"；
        // - `OFFLINE`（下架）：引擎对非 ACTIVE 是 `target-not-active` no-op，投了无害，
        //   而"凡是可能改变匹配结果的写操作都投一条"这条规则不必再记例外。
        await enqueueListingJobsWith(tx, input.id)

        return true
      })
    },

    async deleteListingAtomic(input) {
      return db.transaction(async (tx) => {
        // 先锁行再判定：并发侧（交易创建要走复合外键的 FOR KEY SHARE）会在锁上排队，
        // 结论不会在「读完 → 删除」之间失效。
        const current = await tx.execute(sql`
          SELECT seller_id::text AS seller_id,
                 status::text AS status,
                 moderation_status::text AS moderation_status,
                 listing_type::text AS listing_type,
                 governance_delisted_at
          FROM listings
          WHERE id = ${input.id}
          FOR UPDATE
        `)
        const row = rowsOf(current)[0]
        if (!row) return { kind: 'not-found' as const }
        // #705：出租商品的删除归租赁域，本端点按「不存在」处理（与详情 404 同码）。
        if (String(row.listing_type) !== 'SALE') return { kind: 'not-found' as const }
        if (String(row.seller_id) !== input.sellerId) return { kind: 'not-owner' as const }
        /*
         * 只有「不过审」可删（判定口径见接口注释）。
         *
         * `BLOCKED` 有两个写入方（`governance/service.ts` 的 delist 与审核引擎 / 人工终审），
         * 前者同时写 `governance_delisted_at`，语义是**平台下架**（可申诉、可被管理员恢复），
         * 那是治理证据，不能由卖家一键清除。判据与 `governance/service.ts` 的 restore 同源：
         * 用 `governance_delisted_at` 把两个写入方分开，而不是只看 `moderation_status`。
         */
        if (
          String(row.status) !== 'OFFLINE' ||
          String(row.moderation_status) !== 'BLOCKED' ||
          row.governance_delisted_at !== null
        ) {
          return { kind: 'not-deletable' as const }
        }
        // 有交易记录就拒：成交/取消记录是交易域凭证（复合外键刻意 NO ACTION），
        // 在删除商品行之前显式拦下，而不是等 PostgreSQL 报裸外键错误变成 500。
        const txRows = await tx.execute(sql`
          SELECT 1 FROM transactions WHERE listing_id = ${input.id} LIMIT 1
        `)
        if (rowsOf(txRows).length > 0) return { kind: 'not-deletable' as const }

        // NO ACTION 外键的两张表先清（口径见接口注释）：
        // 收藏随商品消失；会话连同其消息（messages 对 conversations 是 CASCADE）一起清。
        await tx.execute(sql`DELETE FROM favorites WHERE listing_id = ${input.id}`)
        await tx.execute(sql`DELETE FROM conversations WHERE listing_id = ${input.id}`)

        // 商品行本身：comments / listing_images / matches 级联，moderation 审计 SET NULL。
        await tx.execute(sql`DELETE FROM listings WHERE id = ${input.id}`)
        return { kind: 'deleted' as const }
      })
    },
  }
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

/** 按空白切分并去重；`ListingFeedQuerySchema.q` 已限制 ≤ 50 字，无需截断词元，保留全部约束。 */
function lexicalTokensOf(search: string): string[] {
  return [
    ...new Set(
      search
        .trim()
        .split(/\s+/)
        .filter((token) => token.length > 0),
    ),
  ]
}

function lexicalMatchSql(tokens: readonly string[]): SQL {
  const perToken = tokens.map((token) => {
    const pattern = `%${escapeLikePattern(token)}%`
    return or(ilike(listings.title, pattern), ilike(listings.description, pattern)) as SQL
  })
  return perToken.length === 1 ? (perToken[0] as SQL) : (and(...perToken) as SQL)
}

function titleMatchesAllTokensSql(tokens: readonly string[]): SQL {
  const perToken = tokens.map((token) => ilike(listings.title, `%${escapeLikePattern(token)}%`))
  return perToken.length === 1 ? (perToken[0] as SQL) : (and(...perToken) as SQL)
}

/**
 * 相关性排序的整数分（× 1,000,000 取整，避免 `double precision` 经 JSON 游标往返出现 ULP 漂移）。
 *
 * 语义可用时以余弦相似度为基底，再叠加分层词法加权：
 * - 标题完全相等（+0.18） / 标题以查询词结尾（中文中心语命中，如「17手机壳」vs「手机壳」，+0.10）；
 * - 标题内包含但非中心语（如「公路自行车弯把缠胶带」/「自行车链条润滑油」里的修饰词）只给按长度占比缩放的
 *   轻微加权（最多 +0.015），避免配件借字面子串压过语义更高的主商品（如「JAVA 公路车」「美利达勇士500d」）；
 * - 仅描述命中给 +0.005；尚无新鲜向量的刚发布字面命中商品以 `minSimilarity` 为基底，保证立即可见。
 *
 * 语义不可用（stub / 上游降级）时保留纯词法分层分（精确 > 中心语后缀 > 标题包含 > 描述命中）。
 */
function relevanceScoreSql(input: {
  search: string
  lexicalCondition: SQL
  titleMatchesAll: SQL
  semanticVectorLiteral: string | null
  minSimilarity: number
}): SQL<number> {
  const suffixPattern = `%${escapeLikePattern(input.search)}`

  if (input.semanticVectorLiteral !== null) {
    const semSimExpr = sql`CASE WHEN ${embeddings.id} IS NOT NULL THEN GREATEST(0.0::double precision, 1.0 - (${embeddings.embedding} <=> ${input.semanticVectorLiteral}::vector)) ELSE NULL END`
    return sql<number>`ROUND((
      COALESCE(${semSimExpr}, ${input.minSimilarity}::double precision)
      + CASE
          WHEN lower(btrim(${listings.title})) = lower(${input.search}) THEN 0.18
          WHEN ${ilike(listings.title, suffixPattern)} THEN 0.10
          WHEN ${input.titleMatchesAll} THEN 0.015 * LEAST(1.0, char_length(${input.search})::double precision / GREATEST(1, char_length(${listings.title}))::double precision)
          WHEN ${input.lexicalCondition} THEN 0.005
          ELSE 0.0
        END
    )::numeric * 1000000)::int`
  }

  return sql<number>`CASE
    WHEN lower(btrim(${listings.title})) = lower(${input.search}) THEN 300000
    WHEN ${ilike(listings.title, suffixPattern)} THEN 200000
    WHEN ${input.titleMatchesAll} THEN 100000 + ROUND(50000.0 * LEAST(1.0, char_length(${input.search})::double precision / GREATEST(1, char_length(${listings.title}))::double precision))::int
    ELSE 50000
  END`
}

function orderBySql(sort: FeedCriteria['sort'], relevanceScoreExpr: SQL<number> | null) {
  switch (sort) {
    case 'priceAsc':
      return [asc(listings.priceCents), desc(listings.id)]
    case 'priceDesc':
      return [desc(listings.priceCents), desc(listings.id)]
    case 'relevance':
      return relevanceScoreExpr !== null
        ? [desc(relevanceScoreExpr), desc(listings.id)]
        : [desc(listings.createdAt), desc(listings.id)]
    default:
      return [desc(listings.createdAt), desc(listings.id)]
  }
}

/**
 * tie-break 全部用 `id DESC`，与 `orderBySql` 一一对应。
 * 少了 id 比较，同毫秒创建 / 同价格 / 同相关分的商品会在翻页边界上重复或跳项。
 */
function cursorSql(
  criteria: FeedCriteria,
  relevanceScoreExpr: SQL<number> | null,
): SQL | undefined {
  const cursor = criteria.cursor
  if (!cursor) return undefined

  switch (cursor.kind) {
    case 'newest':
      // 用文本 + `::timestamptz` 而不是 JS Date：文本保留微秒，且比较仍然落在
      // `listings_status_created_at_idx` 上（date_trunc 会失去索引可用性）。
      return or(
        sql`${listings.createdAt} < ${cursor.createdAt}::timestamptz`,
        and(
          sql`${listings.createdAt} = ${cursor.createdAt}::timestamptz`,
          lt(listings.id, cursor.id),
        ),
      )
    case 'priceAsc':
      return or(
        gt(listings.priceCents, cursor.priceCents),
        and(eq(listings.priceCents, cursor.priceCents), lt(listings.id, cursor.id)),
      )
    case 'priceDesc':
      return or(
        lt(listings.priceCents, cursor.priceCents),
        and(eq(listings.priceCents, cursor.priceCents), lt(listings.id, cursor.id)),
      )
    case 'relevance':
      if (relevanceScoreExpr === null) return undefined
      return or(
        sql`${relevanceScoreExpr} < ${cursor.relevanceScore}`,
        and(sql`${relevanceScoreExpr} = ${cursor.relevanceScore}`, lt(listings.id, cursor.id)),
      )
  }
}

/**
 * 内容一变就让该商品已有的向量行当场失效（#322 M2 复审 blocker）。
 *
 * 为什么不能只靠时间戳：DB 更新取 clock_timestamp()（见 schema/common.ts），经 JS Date
 * 往返仅保留毫秒。同一毫秒内的两次编辑内容不同却版本相同——时间戳相等
 * 推不出内容相同（#328 的并发用例已确立）。所以判据
 * 必须是**内容**：用当前字段重算指纹，删掉指纹不符的向量行（`pruneStaleEmbeddings`）。
 *
 * 调用点全部与实体改动同事务，于是"写提交"与"旧向量不可召回"是同一个原子事件，不依赖 worker
 * 什么时候跑到 `EMBED_LISTING`。指纹一致（只改了价格/图片/状态这类不进 embedding 文本的字段）
 * 时一行都不删，重跑的 `EMBED_LISTING` 会走 `unchanged` 分支，不重复调用 provider。
 */
async function invalidateStaleEmbeddingWith(
  executor: Pick<Db, 'select' | 'delete' | 'execute'>,
  listingId: string,
): Promise<void> {
  const rows = await executor
    .select({
      title: listings.title,
      description: listings.description,
      category: listings.category,
    })
    .from(listings)
    .where(eq(listings.id, listingId))
    .limit(1)

  const row = rows[0]
  if (!row) return

  const contentHash = contentHashOf(buildListingEmbeddingText(row))
  await pruneStaleEmbeddings(executor, {
    entity: { kind: 'listing', id: listingId },
    contentHash,
  })
  // 非文本改动（改价、换图、上下架）推进了 `listings.updated_at`，但 `content_hash` 未变。
  // 在同一事务里同步推进匹配指纹向量行的 `source_updated_at`，避免商品在 worker 跑到
  // `EMBED_LISTING` 之前从语义搜索 / 匹配召回中短暂消失。
  await executor.execute(sql`
    UPDATE embeddings
    SET source_updated_at = ${listings.updatedAt}, updated_at = clock_timestamp()
    FROM listings
    WHERE embeddings.listing_id = listings.id
      AND listings.id = ${listingId}
      AND embeddings.content_hash = ${contentHash}
  `)
}

/**
 * 写 `EMBED_LISTING` + `MATCH_LISTING` 两条 job（#322 M1 起成对投递）。
 *
 * 为什么成对：`EMBED_LISTING` 的输入（标题/描述/分类）与 `MATCH_LISTING` 的打分输入是同一批字段，
 * 凡是要重算匹配的写操作，语义向量同样可能过期；分两处投递迟早会漏掉一边。
 *
 * **顺序即语义（#322 M4）**：`EMBED_LISTING` 必须排在 `MATCH_LISTING` **前面**。队列按
 * `(run_at, id)` 领取（`claimNext`），同一事务里两行的 `run_at` 都是事务时间（同一个 `now()`），
 * `id` 是 `newId()` = `Bun.randomUUIDv7()`（同毫秒单调递增，实测 20 万次调用零逆序）⇒
 * 「插入序 = id 序 = 领取序」是确定的。反过来把 MATCH 排前面就等于：第一轮 MATCH 跑在向量落库前，
 * 引擎按 M2 降级契约落一条 `ranking_version = 1` 的行，而 `EMBED_*` 跑完不会回头重投 MATCH
 * （`apps/worker/src/jobs/embedding/handlers.ts` 没有这个副作用）⇒ 该实体**永久**停在 v1，
 * 直到下一次编辑。这不是风格问题。
 *
 * #322 M2 复审起，投递前先在同一执行器（调用点的事务）里失效旧内容向量：见
 * `invalidateStaleEmbeddingWith()`。
 *
 * `payload` 必须经 `jsonParam()` 包装：直接用裸对象会被 drizzle + `bun-sql` stringify 两次，
 * 落库成为「JSON 字符串套 JSON」，于是 `payload->>'listingId'` 在 SQL 层恒为 NULL，
 * #8 的 worker 就再也匹配不到这个商品（详见 `@fish/db/json` 的实测说明）。
 *
 * 两条 job 都撞**部分唯一索引**（`(payload->>'listingId') WHERE type='…' AND status='PENDING'`；
 * `MATCH_LISTING` 那条是 #322 M4 缺口一的收口，见 `packages/db/src/schema/jobs.ts`），
 * 已有一条待跑时再投会撞唯一键——那不是错误，只是"这件事已经排好队了"。但两条的冲突动作
 * **刻意不同**：
 *
 * - `EMBED_LISTING` 用 `DO NOTHING`：它的处理器进事务第一件事就是 `for('update')` 锁实体行
 *   （`apps/worker/src/jobs/embedding/handlers.ts`），本轮事务未提交时它读不到旧状态、会等锁，
 *   所以"复用"不会让它按改动前的内容算。
 * - `MATCH_LISTING` 用 `DO UPDATE`（把 `run_at` 推到本次投递时刻）：匹配引擎读实体**不加锁**
 *   （`apps/worker/src/jobs/matching/engine.ts` 是裸 `select`），而待跑的那一行在**本事务提交前
 *   就对 worker 可见**。若这里也用 `DO NOTHING`，worker 可以在 INSERT 与 COMMIT 之间领走它、
 *   按改动前的状态算完并结算 `DONE`（`target-not-active` 这类 `skipped` 是返回值、不抛异常，
 *   `queue.ts` 照样结算 DONE 且不重试）⇒ 本次状态变更**一次重算都没有**。`DO UPDATE` 会把
 *   那一行锁到本事务提交，`FOR UPDATE SKIP LOCKED` 只能跳过它 ⇒ 提交后重新领取必然读到新状态。
 *
 * 由此产生的语义（M4 尾项起，冲突动作修正于 #457 三轮审查）：**上一条还在队列里没被领走时
 * 再次编辑商品，不会追加新 job，而是复用它**。这不是丢事件——待跑的那条 job 运行时会重读
 * 实体现状（`matching/engine.ts`），所以**提交之后**它与"追加一条"等价；而 M4 之前
 * `MATCH_LISTING` 是裸插，每次编辑都会多堆一条幂等重算（并发窗口下还会出现同实体两条待跑行）。
 */
async function enqueueListingJobsWith(
  executor: Pick<Db, 'insert' | 'select' | 'delete' | 'execute'>,
  listingId: string,
): Promise<void> {
  await invalidateStaleEmbeddingWith(executor, listingId)

  await executor
    .insert(jobs)
    .values({
      id: newId(),
      type: 'EMBED_LISTING',
      payload: jsonParam({ listingId }),
    })
    .onConflictDoNothing()

  // 裸 SQL 而不是 `.onConflictDoUpdate({ target: sql`(${jobs.payload}->>'listingId')` })`：
  // drizzle-orm 0.45.2 的 pg 方言里 `IndexColumn = PgColumn`（不含 `SQL`），冲突目标逐列走
  // `escapeName(getColumnCasing(it))`，传表达式会在运行期抛
  // `TypeError: undefined is not an object (evaluating 'name.replace')`。`ON CONFLICT` 的目标
  // 与谓词必须和 `jobs_match_listing_listing_id_pending_uidx` 逐字对应，PG 才肯用它做推理。
  // `select …` 换成 `values …` 也一样；payload 的 `::text::jsonb` 两段转型见 `@fish/db/json`。
  await executor.execute(sql`
    INSERT INTO jobs (id, type, payload)
    VALUES (${newId()}, 'MATCH_LISTING', ${JSON.stringify({ listingId })}::text::jsonb)
    ON CONFLICT ((payload->>'listingId'))
      WHERE type = 'MATCH_LISTING' AND status = 'PENDING'
    DO UPDATE SET run_at = now()
  `)
}
