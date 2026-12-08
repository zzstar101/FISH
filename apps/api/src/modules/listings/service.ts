import {
  type ListingCard,
  type ListingCreateInput,
  type ListingDetail,
  ListingDetailSchema,
  type ListingErrorCode,
  type ListingFeedQuery,
  type ListingFeedResponse,
  ListingFeedResponseSchema,
  type ListingModerationStatus,
  type ListingSeller,
  type ListingUpdateInput,
} from '@fish/contracts/listings/schema'
import type { ApiErrorDetail } from '@fish/contracts/system/error'
import { newId } from '@fish/db/ids'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import {
  ContentModerationUnavailable,
  createContentModeration,
  type ModerationReject,
} from '../moderation/content'
import { createLocalContentModerationProvider } from '../moderation/providers/local'
import {
  aggregateModerationDecision,
  type ContentModerationProvider,
  type FieldModerationResult,
  type TextModerationResult,
} from '../moderation/providers/types'
import type { ModerationDecision, ModerationField } from '../moderation/types'
import { publicAvatarUrl } from '../uploads/avatar-url'
import { type ConfirmedImageLookup, effectiveModerationDecision } from '../uploads/media-objects'
import { isListingReviewMediaKey } from '../uploads/review-media'
import { isPublicListingKey, type MediaStorage } from '../uploads/storage'
import type { ListingCardSeller } from './card'
import { toListingCard } from './card'
import { decodeCursor, encodeCursor, isCursorTimestamp } from './cursor'
import {
  hasSearchableToken,
  type ListingQueryEmbedder,
  SEARCH_SEMANTIC_MIN_SIMILARITY,
} from './search-embedding'
import type {
  FeedCursorKey,
  FeedEntry,
  ListingImageRow,
  ListingRow,
  ListingState,
  ListingStore,
  ListingUpdateResult,
  ModerationTrace,
} from './store'
import { LOCKED_LISTING_STATUSES } from './store'

/**
 * 业务规则失败 → 契约 §3 的错误码表。带上 `details` 是为了让路由层直接落成
 * `VALIDATION_FAILED` 的字段级错误，而不是让调用方自己猜是哪个字段。
 */
export class ListingServiceError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422 | 503,
    readonly code: ListingErrorCode | 'VALIDATION_FAILED',
    message: string,
    readonly details?: ApiErrorDetail[],
  ) {
    super(message)
    this.name = 'ListingServiceError'
  }
}

/** 与 #7 已合并的实现同一个窗口（apps/api/src/modules/wishes/service.ts）。 */
const DUPLICATE_WINDOW_MS = 5_000

/**
 * #228：UPDATE 的 CAS 冲突重试上限。每次重试都要**重新调 provider**（内容可能已经变了），
 * 因此必须有界；到顶就返回 409 让客户端重试，绝不把旧审核结论写回去。
 */
const UPDATE_REVIEW_ATTEMPTS = 3

const OFFLINE: ListingStatusValue = 'OFFLINE'
const ACTIVE: ListingStatusValue = 'ACTIVE'

type ListingStatusValue = ListingRow['status']

type ListingFeedCriteria = Omit<ListingFeedQuery, 'sellerId'> & { sellerId?: string }

export type ListFeedContext = {
  /** 匿名请求的可信客户端 IP，用于对语义搜索上游调用做单调用方限流。 */
  clientIp?: string | null
}

export interface ListingService {
  listFeed(
    viewerId: string | null,
    query: ListingFeedCriteria,
    context?: ListFeedContext,
  ): Promise<ListingFeedResponse>
  /**
   * 按 id 批量取**公开可见**的卡片（#323 R4 推荐 Feed 的读路径）。
   *
   * 返回 `Map<listingId, card>`，**插入顺序与 `ids` 一致**（推荐顺序由排序层给出，不是 SQL 的
   * `ORDER BY`）。用 `Map` 而不是数组，是因为调用方同时需要"顺序"（快照 position 必须与返回值
   * 下标一致）和"哪些 id 没回来"（此刻已不可见的商品要从快照里剔除、后续位置顺延）；不可见或不
   * 存在的 id 被静默跳过，所以调用方不该假设"返回条数 = 请求条数"。视角固定为公开 Feed：不带
   * 审核态 / 治理标记 / 未通过原因（那些只有卖家查自己才给，见 `listFeed`）。
   */
  listCardsByIds(viewerId: string | null, ids: string[]): Promise<Map<string, ListingCard>>
  getDetail(viewerId: string | null, id: string): Promise<ListingDetail>
  createListing(
    userId: string,
    input: ListingCreateInput,
  ): Promise<{ created: boolean; detail: ListingDetail }>
  /**
   * 重新上架（#733）：以本人一条 `SOLD` / `OFFLINE` 商品为源，复制出一条**全新**商品。
   * 图片复用源商品的对象键（不复制字节、不接收请求里的 `objectKeys`）。
   */
  relistListing(userId: string, id: string): Promise<{ created: boolean; detail: ListingDetail }>
  updateListing(userId: string, id: string, input: ListingUpdateInput): Promise<ListingDetail>
  /** 下架（ACTIVE → OFFLINE）与重新上架（OFFLINE → ACTIVE），幂等。 */
  transition(userId: string, id: string, to: 'OFFLINE' | 'ACTIVE'): Promise<ListingDetail>
  /**
   * 物理删除（Owner 2026-09-28 拍板：「不过审」的商品直接清除、不保留痕迹）。
   * 删除口径与连带清理都在 `store.deleteListingAtomic` 的一个事务里，成功无返回体。
   */
  deleteListing(userId: string, id: string): Promise<void>
}

/** 契约 §1 的 `free ⟹ priceCents = 0` 在库里的约束名（见 `packages/db/src/schema/listings.ts`）。 */
const FREE_PRICE_CONSTRAINT = 'listings_free_price_cents_zero'

/**
 * 判断错误是否为**那一条** CHECK 约束冲突。
 *
 * 探测方式与 `apps/api/src/modules/auth/service.ts` 的 `isUniqueViolation` 同构：Bun 的
 * `PostgresError` 把 SQLSTATE 放在 `errno` 上（`code` 恒为 `'ERR_POSTGRES_SERVER_ERROR'`），
 * Drizzle 又会把它包一层（`{ query, params, cause }`），所以要顺着 `cause` 链找。
 *
 * 但**不能只看 23514**：`listings` 上还有 `listings_price_cents_non_negative`、
 * `listing_images_sort_order_non_negative` 等 CHECK，将来还会有新的。逐个比对约束名，
 * 别的约束冲突照旧上抛（500），不会被错报成"0 元送价格必须为 0"。
 * 驱动不再暴露 `constraint` 时同样返回 false —— 宁可是 500，也不要给前端一个错误的字段级错误。
 */
function isFreePriceConstraintViolation(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if ('errno' in current && current.errno === '23514') {
      return 'constraint' in current && current.constraint === FREE_PRICE_CONSTRAINT
    }
    current = current.cause
  }
  return false
}

/**
 * `deps.mediaObjects` 缺省时的实现：没有任何一张图能被证明"已确认"，新形态键因此一律被拒
 * （fail closed），而不是静默放过。生产接线在 `apps/api/src/app.ts` 显式注入真实实现。
 */
const NO_CONFIRMED_IMAGES: ConfirmedImageLookup = {
  findConfirmedFinalKey: async () => null,
  findByFinalKey: async () => null,
}

/** create 时商品还不存在，图片组必然是空的：没有任何"没变的老图片"可以豁免确认校验。 */
const NO_STORED_KEYS: ReadonlySet<string> = new Set()

/**
 * `deps.pendingImageDeletions` 缺省时的实现：没有任何键被证明"在待删台账里"，因此这道守卫
 * 不生效（退化为 #476 之前的行为）。生产接线在 `apps/api/src/app.ts` 注入真实实现。
 */
const NO_PENDING_DELETIONS: PendingImageDeletions = { isPending: async () => false }

/** #476：判断一个图片键是否已被摘除、正在等待回收（拒绝重新引用它，见 `assertUsableObjectKeys`）。 */
export interface PendingImageDeletions {
  isPending(objectKey: string): Promise<boolean>
}

/**
 * #694 M8：批量读取存量图的补审结论。只有 `AUDITED` 的行会出现在 map 里，未审/失败/待审
 * 统一按 `REVIEW` 处理；没有行 = 历史兼容（不拦），与 `loadLegacyMediaAuditDecisions` 同义。
 */
export type LegacyMediaAuditLookup = (
  objectKeys: readonly string[],
) => Promise<ReadonlyMap<string, ModerationDecision>>

export function createListingService(deps: {
  store: ListingStore
  storage: MediaStorage
  /**
   * #286：图片审核确认表（`listing_media_objects`）。给了它，`listings/` 前缀的图片引用就必须
   * 命中一行"已确认"记录；**不给就等于没有任何一行记录能被证明已确认**，新形态的图片键因此一律
   * 被拒（fail closed，见 `assertUsableObjectKeys`）。历史遗留键（裸 UUID 前缀）不受影响。
   */
  mediaObjects?: ConfirmedImageLookup
  /**
   * #476：待删图片键查询。给了它，写路径会拒绝**重新引用一个已被摘除、等待回收的公开键**
   * （见 `assertUsableObjectKeys`）；缺省视为"永不待删"（生产接线在 `apps/api/src/app.ts` 注入）。
   */
  pendingImageDeletions?: PendingImageDeletions
  /**
   * #694 M8：存量图补审结论。未注入时按「没有库存行」处理（历史兼容），生产接线在
   * `apps/api/src/app.ts` 注入真实查询。
   */
  legacyMediaDecisions?: LegacyMediaAuditLookup
  /**
   * #228：文本审核 provider。app.ts 按 `CONTENT_MODERATION_TRANSPORT` 注入（local / tencent）；
   * 缺省用**本地 provider**（复用同一份词表，与旧同步实现行为一致），生产由 env 保证不会落到 local。
   */
  moderationProvider?: ContentModerationProvider
  /**
   * 公开文本搜索的查询向量化器。提供且返回向量时启用「字面 + 语义」混合召回；
   * 缺省或返回 `null`（stub / 上游抖动 / 纯标点）时无缝退回字面 `ILIKE`。
   */
  queryEmbedder?: ListingQueryEmbedder
  /** 可注入时钟：去重窗口的边界断言不需要 sleep。 */
  now?: () => Date
}): ListingService {
  const { store, storage, queryEmbedder } = deps
  const mediaObjects = deps.mediaObjects ?? NO_CONFIRMED_IMAGES
  const pendingDeletions = deps.pendingImageDeletions ?? NO_PENDING_DELETIONS
  const legacyMediaDecisions: LegacyMediaAuditLookup =
    deps.legacyMediaDecisions ?? (async () => new Map())
  const moderationProvider = deps.moderationProvider ?? createLocalContentModerationProvider()
  const now = deps.now ?? (() => new Date())
  /**
   * #706：审核与图片确认走**共享内核** —— 出租发布用同一份实现，避免「同一条内容在出租能过、
   * 在出售被拒」的不可解释差异。内核不抛业务错误，`rejectContent` 负责翻成本域的错误码。
   */
  const contentModeration = createContentModeration({
    storage,
    moderationProvider,
    mediaObjects,
    pendingDeletions,
    legacyUserIds: (userId) => store.legacyUserIds(userId),
  })

  /**
   * #228：文本审核 —— 实现已抽到共享内核 `moderation/content.ts`（#706 的出租发布用同一份）。
   * 这里只负责把内核的 `ContentModerationUnavailable` 翻成本域的错误类型。
   */
  async function moderateListingText(input: {
    dataId: string
    title: string
    description: string
  }): Promise<TextModerationResult> {
    try {
      return await contentModeration.moderateText(input)
    } catch (error) {
      if (error instanceof ContentModerationUnavailable) {
        throw new ListingServiceError(error.status, error.code as never, error.message)
      }
      throw error
    }
  }

  /** 本域的错误信封适配器：内核只报「哪个字段、什么原因」，错误码由这里决定。 */
  const rejectContent: ModerationReject = (status, code, message, details): never => {
    throw new ListingServiceError(status === 422 ? 422 : status, code, message, details)
  }

  function notFound(): ListingServiceError {
    return new ListingServiceError(404, 'LISTING_NOT_FOUND', '商品不存在或不可见')
  }

  /**
   * 卖家资料的对外投影。`avatarUrl` 在库里是无约束 `text`，契约声明它是 `z.url()`：
   * 值域外的历史值降级为 `null`，否则整条详情会因为一个脏字段解析失败
   * 而 500（与 `apps/api/src/modules/auth/service.ts` 的 `toMe` 同一取舍）。
   * #86 F：校区已从产品与数据模型整体移除，卖家投影不再有任何校区字段。
   */
  function toSeller(row: ListingCardSeller): ListingSeller {
    return {
      id: encodePublicId(PUBLIC_ID_PREFIX.user, row.id),
      nickname: row.nickname,
      avatarUrl: publicAvatarUrl(row.avatarUrl),
      authStatus: row.authStatus,
      ...(row.pass ? { pass: row.pass } : {}),
    }
  }

  /**
   * 卡片映射抽到 `card.ts`：#8 的 `/matches` 也要给同一张卡片，两处各写一份必然漂移。
   *
   * 后三个参数是**卖家本人视角的内部状态**（审核态 / 治理下架 / 未通过原因）：只有查自己时才传真值，
   * 公开 Feed 与查他人一律省掉（→ `null`）。见 `card.ts` 的说明。
   */
  function toCard(
    listing: ListingRow,
    coverObjectKey: string | null,
    seller: ListingCardSeller,
    wants: number,
    views: number,
    moderationStatus: ListingModerationStatus | null = null,
    governanceDelisted: boolean | null = null,
    moderationReason: string | null = null,
  ): ListingCard | null {
    // `ListingRow` 不带卖家列；feed 的 join 结果里单独取（见 `store.listFeed`），
    // 与 matching / profile / users 三处经 `ListingCardSource.seller` 同一形状。
    // `wants` / `views` 同理：`listings` 表不存计数，由主查询带出来
    //（见 store 里的 `listingWantsCount` / `listingViewsCount`）。
    return toListingCard(
      { ...listing, seller, wants, views },
      coverObjectKey,
      storage,
      moderationStatus,
      governanceDelisted,
      moderationReason,
    )
  }

  /**
   * 详情里的图片组。**只有卖家本人**才带 `objectKey` 与 `moderationStatus`（见契约 `ListingImageSchema`）：
   * - `objectKey` 让「被拒商品带着原图回出物页改一改重提交」成为可能（写契约只接受键，编辑态因此
   *   也能像新建态一样增删图）；
   * - `moderationStatus` 让卖家知道 9 张图里该换哪一张。
   *
   * 唯一的例外是**被判 BLOCK 的图**（含人工结算成 BLOCK 的）：它不可再引用，服务端会拒掉带着它的
   * 写请求，所以两个字段都不给 —— 客户端据此要求换图，而不是提交一个注定 422 的表单。
   * 存量键（#286 之前的裸 UUID / seed 键）没有台账行，**结论未知但可以保留**：键照给，只是没有标记。
   *
   * 逐张查台账（≤9 次点查）：这些键本来就是本商品图片组里的，`findByFinalKey` 是唯一索引点查。
   */
  async function toDetailImages(
    images: readonly ListingImageRow[],
    /** 非 null = 本人视角（调用方已判定）；值是卖家自己的 userId，用于核对台账行归属 */
    ownerId: string | null,
    /** #694 M8：非本人视角的存量图结论；不存在 = 历史兼容，照旧返回。 */
    decisions: ReadonlyMap<string, ModerationDecision>,
  ): Promise<ListingDetail['images']> {
    if (ownerId === null) {
      return images
        .filter((image) => {
          const decision = decisions.get(image.objectKey)
          return decision === undefined || decision === 'ALLOW'
        })
        .map((image) => ({
          url: storage.publicUrl(image.objectKey),
          sortOrder: image.sortOrder,
        }))
    }
    return Promise.all(
      images.map(async (image) => {
        const base = { url: storage.publicUrl(image.objectKey), sortOrder: image.sortOrder }
        /*
         * 服务端固化过的两类键（公开 `listings/…` 与私有 `listing-review-media/…`）才有台账行；
         * #286 之前的存量键没有记录 —— 但它们**仍然可以原样回传**：写路径的引用校验对
         * `storedKeys` 里的老键豁免"审没审过"这一层（见 `assertUsableObjectKeys`）。
         * 所以结论未知不等于不可保留，这里照样给 `objectKey`，只是不给结论。
         */
        const canonical =
          isPublicListingKey(image.objectKey) || isListingReviewMediaKey(image.objectKey)
        const row = canonical ? await mediaObjects.findByFinalKey(image.objectKey) : null
        if (row && row.userId !== ownerId) {
          // 台账行不属于本人：这条商品引用了别人的图（脏数据）。不给键，让卖家重选。
          return base
        }
        // 被判 BLOCK 的图不可再引用：不给 objectKey —— 客户端据此要求换图，
        // 而不是提交一个必然被 `IMAGE_CONTENT_BLOCKED` 拒掉的表单。
        if (row && effectiveModerationDecision(row) === 'BLOCK') return base
        return {
          ...base,
          objectKey: image.objectKey,
          ...(row
            ? {
                moderationStatus:
                  effectiveModerationDecision(row) === 'ALLOW'
                    ? ('APPROVED' as const)
                    : ('REVIEW' as const),
              }
            : {}),
        }
      }),
    )
  }

  async function toDetail(input: {
    listing: ListingRow
    seller: ListingCardSeller
    images: ListingImageRow[]
    wants: number
    views: number
    viewerId: string | null
  }): Promise<ListingDetail> {
    const isOwner = input.viewerId === input.listing.sellerId
    // #694 M8：非本人视角先批量取存量图结论，再同时决定画廊与封面是否可见。
    // 本人（含管理员走卖家视角）保留全部图片：历史订单/纠纷的当事人证据不能被补审抹掉。
    const legacyDecisions = isOwner
      ? new Map<string, ModerationDecision>()
      : await legacyMediaDecisions(input.images.map((image) => image.objectKey))
    const isLegacyVisible = (objectKey: string): boolean => {
      const decision = legacyDecisions.get(objectKey)
      return decision === undefined || decision === 'ALLOW'
    }
    const cover = input.images.find((image) => image.sortOrder === 0)
    const coverVisible = cover !== undefined && (isOwner || isLegacyVisible(cover.objectKey))
    const detail = {
      id: encodePublicId(PUBLIC_ID_PREFIX.listing, input.listing.id),
      listingNo: input.listing.listingNo.toString(),
      title: input.listing.title,
      priceCents: input.listing.priceCents,
      category: input.listing.category,
      condition: input.listing.condition,
      status: input.listing.status,
      listingType: input.listing.listingType,
      urgent: input.listing.urgent,
      negotiable: input.listing.negotiable,
      free: input.listing.free,
      // #620：详情页的封面**保留原图**（放大/分享/海报都用它），列表卡片才换成缩略图
      // （`toListingCard` 的 `listingCoverUrl`）。契约 `ListingDetailSchema.coverUrl` 因此与
      // `ListingCardSchema.coverUrl` 同名字、不同用途：详情以 `images` 为准，这里是兜底。
      coverUrl: coverVisible ? storage.publicUrl(cover.objectKey) : null,
      createdAt: input.listing.createdAt.toISOString(),
      // 想要数对**所有**视角都出（不像审核态那样只给本人）：它是公开的市场信号，
      // 买家的详情页也要画「N 人想要」（见契约 `ListingCardSchema.wants`）。
      wants: input.wants,
      // 浏览量同理对**所有**视角都出：与「想要数」并排画在同一行（稿「218 浏览 · 34 想要」），
      // 少一个数那一行就只剩半边。口径与「30 天滚动窗口」的代价见契约 `ListingCardSchema.views`。
      views: input.views,
      description: input.listing.description,
      images: await toDetailImages(
        input.images,
        isOwner ? input.listing.sellerId : null,
        legacyDecisions,
      ),
      seller: toSeller(input.seller),
      isOwner,
      // 审核态只给卖家本人：买家看到的商品本来就只可能是 APPROVED，
      // 返回真实值等于白送一个内部状态字段（见契约 `ListingModerationStatusSchema`）。
      moderationStatus: isOwner ? input.listing.moderationStatus : null,
      // 治理下架标记同理只给本人（见契约 `governanceDelisted`）。
      governanceDelisted: isOwner ? input.listing.governanceDelistedAt !== null : null,
      /*
       * 未通过原因只给本人，且只在**真的被拒**时给（见契约 `moderationReason`）：
       * `REVIEW` 是"还没结论"，把机器规则码当原因摆出来会让卖家以为已经判了。
       * 值是原始文本 —— 机器判定是规则码（`PROHIBITED_CONTENT`），人工终审是管理员填的原话，
       * 客户端负责把前者映射成人话并截断（见 miniapp 的 `listing/moderation-reason.ts`）。
       */
      moderationReason:
        isOwner && input.listing.moderationStatus === 'BLOCKED'
          ? input.listing.moderationReason
          : null,
      updatedAt: input.listing.updatedAt.toISOString(),
    }

    // 详情没有"跳过"这个选项：解析不过说明这一行与契约不符，宁可 500 也不要静默返回
    // 一个缺字段的详情（前端会按契约直接取字段）。
    const parsed = ListingDetailSchema.safeParse(detail)
    if (!parsed.success) {
      console.error('[listings] 详情无法映射为契约', input.listing.id, parsed.error.message)
      throw new Error('商品数据与契约不符')
    }
    return parsed.data
  }

  async function loadDetail(viewerId: string | null, id: string): Promise<ListingDetail> {
    const found = await store.findDetail(id)
    if (!found) throw notFound()
    // #705：`GET /listings/:id` 是**买卖侧的详情入口**，出租商品一律 404（连卖家也不行）——
    // 出租详情的对外形状由 #706 的租赁域端点负责，两边共用一个 id 空间会让端上分不清该渲染
    // 售价页还是日租页。与 OFFLINE 同码：不给「这个 id 存在且是出租」的探针。
    if (found.listing.listingType !== 'SALE') throw notFound()
    // OFFLINE 对非卖家 404（不是 403）：403 等于确认"这个 id 存在且是别人的商品"。
    if (
      (found.listing.status === OFFLINE || found.listing.moderationStatus !== 'APPROVED') &&
      found.listing.sellerId !== viewerId
    )
      throw notFound()

    // `toDetail` 现在是异步的（本人视角要逐张查图片台账给 `objectKey` / 图片结论）
    return toDetail({
      listing: found.listing,
      seller: found.seller,
      images: found.images,
      wants: found.wants,
      views: found.views,
      viewerId,
    })
  }

  /**
   * 写入前的图片校验。分两类错误码：
   * - 对象不存在 → `UPLOAD_OBJECT_MISSING`（多半是前端没传完就提交）；
   * - 键还在 staging 前缀 / 前缀不属于本人 / 图片没有确认记录 / 超出大小或 mime →
   *   `IMAGE_REFERENCE_INVALID`（引用了不该引用的对象）。
   *
   * 归属只靠前缀，不需要新表（契约 §2.3）；但"这张图审没审过"只能查 `listing_media_objects`
   * （#286）：BLOCK 的图不固化，确认表里因此不存在它的 final 键，"被阻断的图不能被 Listing
   * 引用"由此成立。大小与 mime 仍要在这里查真实对象，因为 presign 的签名只覆盖 `host`、
   * mime 不受约束（契约 §7.7）。
   *
   * `storedKeys` 是这条商品**当前**已存的图片键（create 传空集）：编辑时"没变的老图片"会带着既有
   * 键回传（#286 要求），而它们只在当初写入时校验过一次 —— 确认记录那一层因此对它们豁免（#286 之前
   * 的存量图根本没有记录，否则存量商品的编辑保存会被一律拒掉）。归属与格式仍然照旧校验：豁免的只是
   * "这张图审没审过"，不是"这能不能引用别人的对象"。新增的键仍然必须走完 confirm。
   *
   * 返回值是每张已确认图片的审核结论：调用方把它与文本结论聚合，`REVIEW` 图会把整条商品
   * 压进人工队列（`aggregateModerationDecision`，ALLOW < REVIEW < BLOCK）。
   */
  async function assertUsableObjectKeys(
    userId: string,
    objectKeys: string[],
    storedKeys: ReadonlySet<string>,
  ): Promise<ModerationDecision[]> {
    // 实现与出租发布共用（`moderation/content.ts`）：前缀归属、staging 键、#476 待删键、
    // 确认记录命中、对象存在性与大小/MIME 校验只有这一份。
    return contentModeration.assertUsableObjectKeys({
      userId,
      objectKeys,
      storedKeys,
      reject: rejectContent,
    })
  }

  /**
   * 编辑不带 `objectKeys` = 图片整组不变（契约：`objectKeys` 是**全量替换**，缺省即保持原图）。
   * 图片内容没变，图片结论就不该变：按库里现有的图片键回读确认记录，把它们重新并入聚合结论。
   *
   * 不做这一步的后果是"一次纯文本编辑就能把图片 REVIEW 洗掉"：`moderation_status` 从 REVIEW 回到
   * APPROVED，商品从管理员的人工队列里消失（`admin/store.ts` 按 `moderation_status = 'REVIEW'` 取
   * 队列），卖家再调一次上架接口就能让未审核的图片公开。这与文本侧的口径一致 —— 编辑总是对**当前
   * 内容**重算结论，而不是只看请求里带了什么。
   *
   * 存量图（#286 之前的键、或没有确认记录的键）按"未知"处理、不参与聚合，保持原有行为。
   */
  async function imageDecisionsOfStoredKeys(
    userId: string,
    storedKeys: readonly string[],
  ): Promise<ModerationDecision[]> {
    return contentModeration.imageDecisionsOfStoredKeys({ userId, storedKeys })
  }

  return {
    async listFeed(viewerId, query, context) {
      // `status` 只在同时给 `sellerId` 时被 schema 接受；到这里还要确认查的是**自己**，
      // 否则任何人都能 `?status=SOLD` 拉全站已售商品（契约 §2.1）。
      if (query.sellerId !== undefined && query.sellerId !== viewerId) {
        throw new ListingServiceError(403, 'NOT_LISTING_OWNER', '只能查看自己指定状态的商品')
      }
      // 防御纵深（评审 D3）：`status` 必须与 `sellerId` 同时出现。
      // 契约里这条只由 schema 的 refine 守着，而 router 之外（内部调用 / 将来重构）绕进本函数
      // 就能拿到全站 OFFLINE / RESERVED / SOLD 列表。这里与 schema 保持**同一个错误码**
      // （422 VALIDATION_FAILED），免得同一非法输入在两个层给出不同结论。
      if (query.status !== undefined && query.sellerId === undefined) {
        throw new ListingServiceError(422, 'VALIDATION_FAILED', 'status 必须与 sellerId 一起使用', [
          { field: 'status', message: 'status 必须与 sellerId 一起使用' },
        ])
      }

      // 无搜索词时 `relevance` 没有相关度可算，统一退到 `newest`（游标口径同步对齐）。
      const hasSearch = query.q !== undefined && query.q.length > 0
      const effectiveSort = query.sort === 'relevance' && !hasSearch ? 'newest' : query.sort
      const { cursor, searchMode: cursorSearchMode } = decodeFeedCursor(
        query.cursor,
        effectiveSort,
        hasSearch,
      )
      // 卖家查自己且未指定 status ⇒ 不按状态过滤（「我发布的」要包含 OFFLINE / RESERVED / SOLD）。
      // 公开 Feed 仍固定 ACTIVE（不传 status 时缺省）——不这样做就不能既满足
      // 「我发布的含 REVIEW」又不把全站 OFFLINE 商品泄露出去。
      const ownSellerQuery = query.sellerId !== undefined && query.sellerId === viewerId
      const status = query.status ?? (ownSellerQuery ? undefined : ACTIVE)

      // 语义召回仅用于公开搜索（卖家查自己走纯字面，避免拉出审核中/下架商品的模糊联想）；
      // 若翻页游标已锁定为 `lexical` 模式（无论 relevance / newest / price），后续页继续保持字面口径，
      // 避免跨页候选集或分值尺度切换导致重项/跳项。
      const lockedLexicalPage = cursorSearchMode === 'lexical'
      const callerKey = viewerId
        ? `user:${viewerId}`
        : context?.clientIp
          ? `ip:${context.clientIp}`
          : 'ip:unattributed'

      let semanticSearch: { model: string; vector: number[]; minSimilarity: number } | undefined
      if (
        !ownSellerQuery &&
        !lockedLexicalPage &&
        query.q &&
        queryEmbedder &&
        hasSearchableToken(query.q)
      ) {
        const vector = await queryEmbedder.embedQuery(query.q, callerKey)
        if (vector !== null) {
          semanticSearch = {
            model: queryEmbedder.model,
            vector,
            minSimilarity: SEARCH_SEMANTIC_MIN_SIMILARITY,
          }
        }
      }

      // 若上一页游标来自语义召回（含 relevance / newest / price），而当前页无法获得语义向量，
      // 绝不拿切换后的候选集或字面分去比上一页游标；显式报游标失效让调用方重新搜索。
      if (cursorSearchMode === 'semantic' && !semanticSearch) {
        throw invalidCursor('搜索分页游标已失效，请重新搜索')
      }

      const rows = await store.listFeed({
        limit: query.limit,
        cursor,
        sort: effectiveSort,
        // `exactOptionalPropertyTypes`：字段声明为可选，不能显式传 undefined。
        ...(status ? { status } : {}),
        search: query.q,
        ...(semanticSearch ? { semanticSearch } : {}),
        category: query.category,
        priceMinCents: query.priceMinCents,
        priceMaxCents: query.priceMaxCents,
        free: query.free,
        sellerId: query.sellerId,
        // 本人查询自己的商品时包含未通过审核的（REVIEW / BLOCKED），在前端展示"审核中"等状态；
        // 公开 Feed、匹配、他人详情继续严格过滤。此处 authorize 已达：query.sellerId !== viewerId 抛 403。
        includeUnapproved: ownSellerQuery,
      })

      const hasMore = rows.length > query.limit
      const page = hasMore ? rows.slice(0, query.limit) : rows

      // #694 M8：封面也属于公开读面。非 ALLOW 的存量封面按「无封面」处理，不能只靠详情页兜底。
      const coverDecisions = await legacyMediaDecisions(
        page.flatMap((entry) => (entry.coverObjectKey ? [entry.coverObjectKey] : [])),
      )
      const visibleCover = (objectKey: string | null): string | null => {
        if (objectKey === null) return null
        const decision = coverDecisions.get(objectKey)
        return decision === undefined || decision === 'ALLOW' ? objectKey : null
      }

      const items: ListingCard[] = []
      for (const entry of page) {
        // 只有「查自己」的列表带审核态 / 治理标记 / 未通过原因；公开 Feed 与查他人都是 null
        // （见 `toListingCard`）。未通过原因同样只在真的被拒时给（`REVIEW` 是"还没结论"）。
        const card = toCard(
          entry.listing,
          visibleCover(entry.coverObjectKey),
          entry.seller,
          entry.wants,
          entry.views,
          ownSellerQuery ? entry.listing.moderationStatus : null,
          ownSellerQuery ? entry.listing.governanceDelistedAt !== null : null,
          ownSellerQuery && entry.listing.moderationStatus === 'BLOCKED'
            ? entry.listing.moderationReason
            : null,
        )
        if (card) items.push(card)
      }

      // 游标基于**最后一条已返回**的行，而不是 limit+1 那一条：否则会漏掉一个商品。
      const last = page.at(-1)
      const nextCursor =
        hasMore && last
          ? encodeCursor({
              sortKey: cursorKeyOf(last, effectiveSort),
              id: last.listing.id,
              ...(hasSearch
                ? { mode: semanticSearch ? ('semantic' as const) : ('lexical' as const) }
                : {}),
              ...(effectiveSort === 'relevance' ? { sort: 'relevance' as const } : {}),
            })
          : null

      return ListingFeedResponseSchema.parse({ items, nextCursor })
    },

    async listCardsByIds(viewerId, ids) {
      if (ids.length === 0) return new Map<string, ListingCard>()

      const entries = await store.findCardsByIds(ids, { viewerUserId: viewerId })
      const byId = new Map(entries.map((entry) => [entry.listing.id, entry]))
      const coverDecisions = await legacyMediaDecisions(
        entries.flatMap((entry) => (entry.coverObjectKey ? [entry.coverObjectKey] : [])),
      )

      const cards = new Map<string, ListingCard>()
      // 按**调用方给的顺序**（推荐排序结果）输出，不是 DB 返回顺序：快照里的 position 必须与这里
      // 的插入顺序一致，否则服务端归因真值就错了。查不到的 id 跳过（此刻已不可见）。
      for (const id of ids) {
        const entry = byId.get(id)
        if (entry === undefined) continue
        const decision =
          entry.coverObjectKey === null ? undefined : coverDecisions.get(entry.coverObjectKey)
        const card = toCard(
          entry.listing,
          decision === undefined || decision === 'ALLOW' ? entry.coverObjectKey : null,
          entry.seller,
          entry.wants,
          entry.views,
        )
        if (card) cards.set(id, card)
      }
      return cards
    },

    getDetail(viewerId, id) {
      return loadDetail(viewerId, id)
    },

    async createListing(userId, input) {
      // #228：文本审核走异步 provider（腾讯 TMS / 本地词表），**在事务外**完成。
      // `dataId` 用本次要落库的商品公开 id，便于按业务对象追溯上游 RequestId。
      const listingId = newId()
      const moderationResult = await moderateListingText({
        dataId: encodePublicId(PUBLIC_ID_PREFIX.listing, listingId),
        title: input.title,
        description: input.description,
      })
      // 发布**不再**因审核结论被拒（Owner 2026-11-21 口径：先让商品落地，再异步/人工给结论）。
      // 机器判 BLOCK 时商品照样建，只是落成 `BLOCKED` + `OFFLINE`：卖家能在「我的发布」看到它、
      // 看到原因、删得掉、走申诉；而不是在提交表单时收到一句没有上下文的 422。
      // 审核结论与证据仍写进 `listing_moderation_records`（见下面的 `moderation` 计划）。
      const imageDecisions = await assertUsableObjectKeys(userId, input.objectKeys, NO_STORED_KEYS)
      // 图片结论与文本结论取最严的一档（ALLOW < REVIEW < BLOCK，见 aggregateModerationDecision）：
      // 只要有一张图是 REVIEW，整条商品就进人工队列。图片侧给不出 BLOCK —— 被判 BLOCK 的图不固化、
      // 确认表里根本没有它的键，所以上面的引用校验早就拒了（`UPLOAD_OBJECT_MISSING` / 结算为
      // `BLOCKED` 的键）。真出现图片 BLOCK 也只落「未通过」，不会放行。
      const decision = aggregateModerationDecision([moderationResult.decision, ...imageDecisions])

      const result = await store.createListingAtomic({
        id: listingId,
        sellerId: userId,
        title: input.title,
        description: input.description,
        priceCents: input.priceCents,
        condition: input.condition,
        category: input.category,
        urgent: input.urgent,
        negotiable: input.negotiable,
        free: input.free,
        objectKeys: input.objectKeys,
        duplicateWindowStart: new Date(now().getTime() - DUPLICATE_WINDOW_MS),
        // 决策 → 落库状态：ALLOW → 上架；REVIEW → 审核中（OFFLINE，仅自己可见）；BLOCK → 未通过。
        moderationStatus:
          decision === 'ALLOW' ? 'APPROVED' : decision === 'REVIEW' ? 'REVIEW' : 'BLOCKED',
        // 对外只给既有安全码，绝不透出腾讯 Label/Score/命中策略（#228）。
        moderationReason: moderationReasonCodeFor(decision),
        moderationRuleVersion: moderationResult.policyVersion,
        moderation: {
          // 落库的结论是**整条商品**的结论（可能由某张 REVIEW 图抬上来），不只是文本那一档。
          decision,
          // 本地词表时代的命中规则/脱敏词条对腾讯 provider 没有对应物：审计改看下面这组
          // provider 字段（#228），这里保持空数组（列本身 NOT NULL）。
          matchedRules: [],
          matchedTermsMasked: [],
          ruleVersion: moderationResult.policyVersion,
          ...moderationTraceOf(moderationResult),
          priorListingStatus: decision === 'REVIEW' ? 'ACTIVE' : null,
        },
      })

      // 命中 5 秒内容窗口：返回已有商品（200 而不是 201），并**重新投递**匹配 job ——
      // 前一次投递失败不能让该商品永久失配，消费侧按 listingId 幂等（契约 §2.3）。
      if (result.kind === 'duplicate') await store.enqueueMatchJob(result.listingId)

      return {
        created: result.kind === 'created',
        detail: await loadDetail(userId, result.listingId),
      }
    },

    async relistListing(userId, id) {
      // 与 updateListing 同一套 CAS 循环：文本/图片审核必须在事务外完成，锁内只复核源行快照。
      for (let attempt = 0; attempt < UPDATE_REVIEW_ATTEMPTS; attempt += 1) {
        const source = await store.findDetail(id)
        if (!source) throw notFound()
        const sourceListing = source.listing
        // #705：买卖域只认 SALE；出租商品一律 404（不泄漏存在性）。
        if (sourceListing.listingType !== 'SALE') throw notFound()
        // 验收要求「他人商品 / 不存在」都按 404，避免泄漏别人商品的当前状态。
        if (sourceListing.sellerId !== userId) throw notFound()
        if (sourceListing.governanceDelistedAt) {
          throw new ListingServiceError(
            409,
            'LISTING_GOVERNANCE_BLOCKED',
            '商品已被平台下架，暂不能重新上架；如需恢复请联系平台处理',
          )
        }
        if (sourceListing.status !== 'SOLD' && sourceListing.status !== 'OFFLINE') {
          throw new ListingServiceError(409, 'LISTING_NOT_EDITABLE', '商品当前状态不支持重新上架')
        }
        if (sourceListing.moderationStatus !== 'APPROVED') {
          throw new ListingServiceError(
            409,
            'LISTING_NOT_EDITABLE',
            '商品未通过审核或仍在审核中，暂不能重新上架',
          )
        }

        const objectKeys = source.images.map((image) => image.objectKey)
        // 源商品若还有未结算的私有审核图，复制出来的公开商品会引用不可匿名读的键：拒绝并提示。
        if (objectKeys.some(isListingReviewMediaKey)) {
          throw new ListingServiceError(
            409,
            'LISTING_NOT_EDITABLE',
            '商品图片仍在审核中，暂不能重新上架',
          )
        }

        const listingId = newId()
        const moderationResult = await moderateListingText({
          // 新商品用新 id 作为审核追踪 dataId，不能把源商品的审核结果直接复用。
          dataId: encodePublicId(PUBLIC_ID_PREFIX.listing, listingId),
          title: sourceListing.title,
          description: sourceListing.description,
        })
        // 源图片已经过审核；这里按存量键复核一遍，避免历史审核结论在策略更新后失效。
        const imageDecisions = await imageDecisionsOfStoredKeys(userId, objectKeys)
        const decision = aggregateModerationDecision([moderationResult.decision, ...imageDecisions])
        const result = await store.relistListingAtomic({
          id: listingId,
          sourceId: id,
          sellerId: userId,
          expectedUpdatedAt: sourceListing.updatedAt,
          duplicateWindowStart: new Date(now().getTime() - DUPLICATE_WINDOW_MS),
          moderationStatus:
            decision === 'ALLOW' ? 'APPROVED' : decision === 'REVIEW' ? 'REVIEW' : 'BLOCKED',
          moderationReason: moderationReasonCodeFor(decision),
          moderationRuleVersion: moderationResult.policyVersion,
          moderation: {
            decision,
            // 与 createListing 同一口径：本地词表时代的 rule 字段对腾讯 provider 没有对应物。
            matchedRules: [],
            matchedTermsMasked: [],
            ruleVersion: moderationResult.policyVersion,
            ...moderationTraceOf(moderationResult),
            priorListingStatus: decision === 'REVIEW' ? 'ACTIVE' : null,
          },
        })

        if (result.kind === 'conflict') continue
        if (result.kind === 'not-found' || result.kind === 'not-owner') throw notFound()
        if (result.kind === 'not-relistable') {
          throw new ListingServiceError(409, 'LISTING_NOT_EDITABLE', '商品当前状态不支持重新上架')
        }
        if (result.kind === 'governance-blocked') {
          throw new ListingServiceError(
            409,
            'LISTING_GOVERNANCE_BLOCKED',
            '商品已被平台下架，暂不能重新上架；如需恢复请联系平台处理',
          )
        }
        if (result.kind === 'review-media') {
          throw new ListingServiceError(
            409,
            'LISTING_NOT_EDITABLE',
            '商品图片仍在审核中，暂不能重新上架',
          )
        }

        // 命中 5 秒窗口：返回第一次重新上架的商品（200），并重新投递匹配 job。
        if (result.kind === 'duplicate') await store.enqueueMatchJob(result.listingId)
        return {
          created: result.kind === 'created',
          detail: await loadDetail(userId, result.listingId),
        }
      }

      throw new ListingServiceError(409, 'LISTING_NOT_EDITABLE', '商品正在被并发修改，请重试')
    },

    async updateListing(userId, id, input) {
      // #286：图片结论必须在**事务外**算好 —— 它要查确认表 + 逐张 HEAD 对象存储，不能在持有
      // `SELECT ... FOR UPDATE` 的事务里做网络 I/O。结论本身是只读的（确认表里不会再变），闭包捕获后
      // 交给锁内的 `apply` 与文本结论聚合。
      //
      // 但"哪些图算数"是另一回事：不带 `objectKeys` 时以**库里现有的图片**为准（`listImageKeys`），
      // 否则一次纯文本编辑就能把图片 REVIEW 洗掉（见 `imageDecisionsOfStoredKeys`）；带 `objectKeys`
      // 时以请求为准，其中本来就在库里的键视为"没变的老图片"，不再要求确认记录（存量数据兼容）。
      const storedKeys = await store.listImageKeys(id)
      const storedKeySet = new Set(storedKeys)
      const imageDecisions = input.objectKeys
        ? await assertUsableObjectKeys(userId, input.objectKeys, storedKeySet)
        : await imageDecisionsOfStoredKeys(userId, storedKeys)

      // #228：`SELECT ... FOR UPDATE` 里**不能发网络请求**（provider 是外部调用）。所以把
      // 「读快照 → 合并 → 审核」放在事务外，锁内只做 CAS 复核 + 写库：写回时 `expected` 与锁内
      // 那一行不一致（标题/描述/审核态/图片组被并发改过）就返回 `conflict`，这里重读重算重审。
      let result: ListingUpdateResult | undefined
      // `apply` 在锁内算出的字段级原因要等事务返回后才能抛；`rejected` 只带一个 kind，
      // 所以在这里接一下（不落库：命中词本身不进任何持久化或响应）。
      let blockedDetails: ApiErrorDetail[] | undefined
      for (let attempt = 0; attempt < UPDATE_REVIEW_ATTEMPTS; attempt += 1) {
        const snapshot = await store.getUpdateSnapshot({ id, sellerId: userId })
        if (snapshot.kind !== 'ok') {
          result = snapshot
          break
        }
        const reviewed = snapshot.row

        // 部分更新下 `free ⟹ priceCents === 0` 要按**合并后的最终状态**判定（契约 §7.1）：
        // 只给 priceCents 时也要看库里当前的 free。
        const finalFree = input.free ?? reviewed.free
        const finalPrice = input.priceCents ?? reviewed.priceCents
        if (finalFree && finalPrice !== 0) {
          throw new ListingServiceError(422, 'VALIDATION_FAILED', '0 元送时价格必须为 0', [
            { field: 'priceCents', message: '0 元送时价格必须为 0' },
          ])
        }

        const finalTitle = input.title ?? reviewed.title
        const finalDescription = input.description ?? reviewed.description
        // 事务外审核：provider 失败一律 fail-closed（`moderateListingText` 抛 400/503）。
        const moderationResult = await moderateListingText({
          dataId: encodePublicId(PUBLIC_ID_PREFIX.listing, id),
          title: finalTitle,
          description: finalDescription,
        })
        // 图片组在事务外读、在锁内写：中间可能被另一个 PATCH 整组替换（`storedKeys` 已经不是这一
        // 行的图片）。这时旧结论不再成立，按最保守的 REVIEW 处理 —— 宁可让管理员再看一眼，也不
        // 能把"未审核图片 + APPROVED"写回库里。
        const imagesReplacedConcurrently =
          input.objectKeys === undefined && !sameObjectKeys(reviewed.objectKeys, storedKeys)
        // 与 create 同一口径：图片结论与文本结论取最严一档（ALLOW < REVIEW < BLOCK）。
        const decision = aggregateModerationDecision([
          moderationResult.decision,
          ...imageDecisions,
          ...(imagesReplacedConcurrently ? (['REVIEW'] as const) : []),
        ])
        const trace = moderationTraceOf(moderationResult)

        try {
          result = await store.updateListingAtomic({
            id,
            sellerId: userId,
            ...(input.objectKeys ? { objectKeys: input.objectKeys } : {}),
            // CAS 依据：锁内这一行必须还是刚才被审的那一份内容。
            expected: {
              title: reviewed.title,
              description: reviewed.description,
              moderationStatus: reviewed.moderationStatus,
              objectKeys: reviewed.objectKeys,
            },
            apply: (_input, current) => {
              // 阻断：只写审计（由 store 在**同一锁内事务**完成），不写商品。
              const moderationPlan = {
                title: finalTitle,
                description: finalDescription,
                decision,
                // 本地词表时代的命中规则/脱敏词条对腾讯 provider 没有对应物：审计改看下面这组
                // provider 字段（#228），这里保持空数组（列本身 NOT NULL）。
                matchedRules: [],
                matchedTermsMasked: [],
                ruleVersion: moderationResult.policyVersion,
                ...trace,
                priorListingStatus:
                  decision === 'REVIEW'
                    ? current.pendingReviewAction === 'CREATE'
                      ? 'ACTIVE'
                      : (current.pendingReviewPriorStatus ?? current.status)
                    : null,
              }
              if (decision === 'BLOCK') {
                blockedDetails = moderationBlockDetailsOf(moderationResult)
                return { kind: 'blocked' as const, moderation: moderationPlan }
              }

              // `objectKeys` 必须从 `fields` 里剔除：它不是 `listings` 的列，混进 `set()` 会让
              // drizzle 生成不存在的列名（而且图片替换要走自己的删+插路径）。
              const { objectKeys: _objectKeys, ...fields } = input
              return {
                kind: 'write' as const,
                fields: {
                  ...fields,
                  moderationStatus: decision === 'REVIEW' ? 'REVIEW' : 'APPROVED',
                  // 对外只给既有安全码，绝不透出腾讯 Label/Score/命中策略（#228）。
                  moderationReason: moderationReasonCodeFor(decision),
                  moderationRuleVersion: moderationResult.policyVersion,
                  moderatedAt: new Date(),
                  ...(decision === 'REVIEW' ? { status: 'OFFLINE' as const } : {}),
                },
                moderation: moderationPlan,
              }
            },
          })
        } catch (error) {
          // 最终状态仍由 DB 的 `listings_free_price_cents_zero` 兜底（契约 §7.1）：锁内校验已经
          // 排除了并发 PATCH 竞态，但如果将来出现绕过 service 的写入方，仍然要报 422 而不是 500。
          if (isFreePriceConstraintViolation(error)) {
            throw new ListingServiceError(422, 'VALIDATION_FAILED', '0 元送时价格必须为 0', [
              { field: 'priceCents', message: '0 元送时价格必须为 0' },
            ])
          }
          throw error
        }

        // CAS 冲突：审核依据的那份内容已经不是锁内这一份，重读、重算、**重审**。
        if (result.kind !== 'conflict') break
      }
      if (result === undefined || result.kind === 'conflict') {
        // 连续 N 次都撞车：并发写太频繁，明确让客户端重试，而不是把旧审核结论写回去。
        throw new ListingServiceError(409, 'LISTING_NOT_EDITABLE', '商品正在被并发修改，请重试')
      }

      if (result.kind === 'rejected') {
        // 审计记录已由 store 在**同一锁内事务**里写好（见 `ListingUpdatePlan`）：
        // 不要在这里再写一遍，也不要无锁重读去猜当时的内容。
        throw new ListingServiceError(
          422,
          'LISTING_CONTENT_BLOCKED',
          '商品内容未通过审核',
          blockedDetails,
        )
      }

      // `'locked'` / `'not-owner'` / `'not-found'` 都来自锁内读到的行，不再是 check-then-act 的第二次读。
      if (result.kind === 'locked') {
        throw new ListingServiceError(
          409,
          'LISTING_NOT_EDITABLE',
          '商品处于交易中或已售出，无法修改',
        )
      }
      if (result.kind === 'governance-blocked') {
        throw new ListingServiceError(
          409,
          'LISTING_GOVERNANCE_BLOCKED',
          '商品已被平台下架，暂不能修改；如需恢复请联系平台处理',
        )
      }
      if (result.kind === 'not-owner') {
        throw new ListingServiceError(403, 'NOT_LISTING_OWNER', '只能操作自己的商品')
      }
      if (result.kind === 'not-found') throw notFound()

      return loadDetail(userId, id)
    },

    async transition(userId, id, to) {
      const state = await requireOwnEditable(userId, id, store)

      // 目标态已经是当前态 → 幂等成功（契约 §2.5 / §2.6 的状态表）。
      if (state.status === to) return loadDetail(userId, id)

      const changed = await store.setStatus({ id, from: state.status, to })
      if (!changed) {
        // 并发下别人先改了：只有改成目标态才算幂等成功，否则是状态机拒绝。
        const latest = await store.findState(id)
        if (latest?.status === to) return loadDetail(userId, id)
        throw new ListingServiceError(409, 'LISTING_NOT_EDITABLE', '当前状态不允许该操作')
      }

      return loadDetail(userId, id)
    },

    async deleteListing(userId, id) {
      const result = await store.deleteListingAtomic({ id, sellerId: userId })
      // 分支顺序与 updateListing 的收口一致：404 / 403 / 409 各回各的，不互相吞。
      if (result.kind === 'not-found') throw notFound()
      if (result.kind === 'not-owner') {
        throw new ListingServiceError(403, 'NOT_LISTING_OWNER', '只能操作自己的商品')
      }
      if (result.kind === 'not-deletable') {
        throw new ListingServiceError(
          409,
          'LISTING_NOT_DELETABLE',
          '只有未通过审核且没有交易记录的商品可以删除',
        )
      }
    },
  }
}

/** #228：provider 结果里风险最高的那个字段（审计字段取它的 label/subLabel/score/requestId）。 */
function tracedField(result: TextModerationResult): FieldModerationResult | null {
  return (
    result.fields.find((field) => field.decision === 'BLOCK') ??
    result.fields.find((field) => field.decision === 'REVIEW') ??
    result.fields[0] ??
    null
  )
}

/** provider 结果 → 审核记录里的可追溯字段（#228）。 */
function moderationTraceOf(result: TextModerationResult): ModerationTrace {
  const field = tracedField(result)
  return {
    provider: result.provider,
    providerRequestId: field?.requestId ?? null,
    suggestion: result.suggestion,
    label: field?.label ?? null,
    subLabel: field?.subLabel ?? null,
    score: field?.score ?? null,
  }
}

/** 对外只给**既有安全码**（客户端已能翻译），绝不透出腾讯 Label/Score/命中策略（#228）。 */
function moderationReasonCodeFor(decision: ModerationDecision): string | null {
  if (decision === 'BLOCK') return 'PROHIBITED_CONTENT'
  if (decision === 'REVIEW') return 'CONTENT_REQUIRES_REVIEW'
  return null
}

/**
 * BLOCK → 可安全展示的字段级错误（`error.details`，`field` 与契约字段名一致，
 * 客户端据此把错误贴到对应输入框，而不是只给一句页面级通用错误）。
 *
 * **只给字段名与固定文案，绝不下发命中词或脱敏片段**：`rules.maskTerm()` 对两字词会露出
 * 首尾两字（`毒品` → `毒*品`），等于把词库交给绕过者，而词库本身还会继续演化（#74 口径）。
 *
 * 只取 `decision === 'BLOCK'` 的命中：同一次提交可能同时命中 BLOCK 与 REVIEW 规则，
 * 把只触发 REVIEW 的字段报成「禁止发布的内容」会指错方向。
 *
 * 返回 `undefined`（而不是空数组）当没有任何 BLOCK 命中时——那种情况下响应体与
 * 加 `details` 之前逐字节一致，调用方不必分辨 `[]` 与缺失。
 */
/**
 * 字段名 → 可展示的中文名。写成 `Record<ModerationField, string>` 而不是三元表达式：
 * 将来 `ModerationField` 多一个成员时，这里会在**类型检查**阶段逼着补文案，
 * 而不是把新字段静默说成「描述」（那会把用户指到错的输入框）。
 */
const MODERATION_FIELD_LABEL: Record<ModerationField, string> = {
  title: '标题',
  description: '描述',
  // 商品链路不会产生 content 字段（#694 的聊天正文走 ChatModerationPolicy），
  // 这里只为满足 `Record<ModerationField, string>` 的穷尽性。
  content: '内容',
  publicContent: '公开内容',
  // 同理：昵称 / 签名走 ProfileModerationPolicy（#694 M5），商品链路的 BLOCK 明细不会出现它们。
  nickname: '昵称',
  signature: '个性签名',
}

function moderationBlockDetailsOf(result: TextModerationResult): ApiErrorDetail[] | undefined {
  // 只认**文本**被判 BLOCK 的字段。结论由图片抬升到 BLOCK 时（例如库内某张图已被人工结算为
  // BLOCK）文本其实干净，把 title/description 说成「包含禁止发布的内容」是误导（#228 复审 F1）。
  const fields = [
    ...new Set(
      result.fields.filter((field) => field.decision === 'BLOCK').map((field) => field.field),
    ),
  ]
  if (fields.length === 0) return undefined
  return fields.map((field) => ({
    field,
    message: `${MODERATION_FIELD_LABEL[field]}包含平台禁止发布的内容`,
  }))
}

/** 两张图片列表是否**逐位**相同（顺序有意义：`objectKeys` 决定 `sort_order`，即封面）。 */
function sameObjectKeys(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((key, index) => key === right[index])
}

/**
 * 编辑 / 下架 / 上架共用的前置校验：存在性 → 归属 → 状态机。
 * 顺序不能换：先判归属会把"别人的商品是否存在"泄漏给调用方。
 */
async function requireOwnEditable(
  userId: string,
  id: string,
  store: ListingStore,
): Promise<ListingState> {
  const state = await store.findState(id)
  if (!state) throw new ListingServiceError(404, 'LISTING_NOT_FOUND', '商品不存在')
  // #705：本模块的编辑 / 上下架 / 删除都属于**买卖域**，出租商品一律视为不存在（404）。
  // 必须放在**任何写入之前** —— `loadDetail` 里那条 404 是在写完之后才跑的，
  // 单靠它会留下「接口报 404、库里已经改掉」的静默写入。
  if (state.listingType !== 'SALE') {
    throw new ListingServiceError(404, 'LISTING_NOT_FOUND', '商品不存在')
  }
  if (state.sellerId !== userId) {
    throw new ListingServiceError(403, 'NOT_LISTING_OWNER', '只能操作自己的商品')
  }
  if (LOCKED_LISTING_STATUSES.includes(state.status)) {
    throw new ListingServiceError(409, 'LISTING_NOT_EDITABLE', '商品处于交易中或已售出，无法修改')
  }
  if (state.governanceDelistedAt) {
    throw new ListingServiceError(
      409,
      'LISTING_GOVERNANCE_BLOCKED',
      '商品已被平台下架，暂不能修改；如需恢复请联系平台处理',
    )
  }
  return state
}

/** 游标解码 + 与排序键类型对齐；不合法一律 422（契约 §2.1）。 */
function decodeFeedCursor(
  raw: string | undefined,
  sort: ListingFeedQuery['sort'],
  hasSearch: boolean,
): { cursor: FeedCursorKey | null; searchMode: 'semantic' | 'lexical' | undefined } {
  if (raw === undefined) return { cursor: null, searchMode: undefined }

  const decoded = decodeCursor(raw)
  if (!decoded) throw invalidCursor()
  if (!hasSearch && decoded.mode !== undefined) throw invalidCursor()

  if (sort === 'newest') {
    // 只接受我们自己生成的"微秒精度 UTC ISO"形态，且**值域**必须合法：
    // 否则 `::timestamptz` 转换失败又会变成 500（契约要求 422）。校验通过后原样传给 SQL 以保住微秒。
    if (
      typeof decoded.sortKey !== 'string' ||
      !isCursorTimestamp(decoded.sortKey) ||
      decoded.sort !== undefined
    ) {
      throw invalidCursor()
    }
    return {
      cursor: { kind: 'newest', createdAt: decoded.sortKey, id: decoded.id },
      searchMode: decoded.mode,
    }
  }

  if (sort === 'relevance') {
    if (
      typeof decoded.sortKey !== 'number' ||
      !Number.isInteger(decoded.sortKey) ||
      decoded.sortKey < 0 ||
      decoded.mode === undefined ||
      decoded.sort !== 'relevance'
    ) {
      throw invalidCursor()
    }
    return {
      cursor: {
        kind: 'relevance',
        relevanceScore: decoded.sortKey,
        id: decoded.id,
        mode: decoded.mode,
      },
      searchMode: decoded.mode,
    }
  }

  if (typeof decoded.sortKey !== 'number' || decoded.sort !== undefined) throw invalidCursor()
  return {
    cursor: { kind: sort, priceCents: decoded.sortKey, id: decoded.id },
    searchMode: decoded.mode,
  }
}

function invalidCursor(message = 'cursor 无效'): ListingServiceError {
  return new ListingServiceError(422, 'VALIDATION_FAILED', message, [{ field: 'cursor', message }])
}

function cursorKeyOf(entry: FeedEntry, sort: ListingFeedQuery['sort']): string | number {
  if (sort === 'newest') return entry.createdAtCursor
  if (sort === 'relevance') return entry.relevanceScore ?? 0
  // priceAsc/priceDesc 用整数分（本来就无损）。
  return entry.listing.priceCents
}
