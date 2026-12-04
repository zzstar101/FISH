import type { ListingCategory, ListingStatus } from '@fish/contracts/listings/schema'
import { MATCH_SCORE_THRESHOLD } from '@fish/contracts/matching/schema'
import type { Db } from '@fish/db/client'
import { listingViewsCount } from '@fish/db/listing-views'
import { listingWantsCount } from '@fish/db/listing-wants'
import { userGrowthProfiles } from '@fish/db/schema/growth'
import { listingImages, listings } from '@fish/db/schema/listings'
import { matches } from '@fish/db/schema/matches'
import { users } from '@fish/db/schema/users'
import { wishes } from '@fish/db/schema/wishes'
import { and, desc, eq, gte, ne, sql } from 'drizzle-orm'
import { compactPassColumn } from '../growth/public-pass'
import type { ListingCardSource } from '../listings/card'

/**
 * 匹配读路径的 SQL（Issue #8 契约评论 §2 / 补记 §9.1、§9.7）。
 *
 * 三个读时过滤，都不靠 `matches` 行本身干净：
 *
 * 1. **`score >= MATCH_SCORE_THRESHOLD`**：`matches` 行不删（契约 §5.3），而商品被编辑后重算会把
 *    分数**覆盖**成新值——分数跌出阈值的旧行如果不过滤，页面上就会出现一个"已经不该匹配"的卡片
 *    （补偿 #6 的"编辑/上架后重投 job"，见 #6 评论）；
 * 2. wish 侧排除 `OFFLINE` 商品（离线商品对非卖家 `GET /listings/:id` 返 404，而匹配卡片的自然交互
 *    是点进详情——不过滤就是死链）；`RESERVED` / `SOLD` 保留，卡片自带状态角标；
 * 3. `price <= 2 × budget_max`（`budget_max` 为 NULL = 不限）——与引擎候选集收窄**同一条产品规则**
 *    （补记 §9.8）。必须有这一条：既有 `matches` 行会被重算重新打分，但"分类与关键词满分、价格超 2 倍"
 *    的裸分恰好是 70（`0.35 + 0.35 + 0`），只靠 `score >= 阈值` 挡不住它，会出现"同一对，新建时不匹配、
 *    编辑后却可见"的历史相关行为。
 * 4. **两个方向都只返回 `ACTIVE` 愿望的匹配**：listing 侧的理由是 `WishSummary` 里没有 status 字段，
 *    前端无法区分"还在求购"与"已经不需要了"；wish 侧要求目标愿望本身 `ACTIVE`（成真 / 关闭后
 *    的愿望不再有"当前有效匹配"，`/matches?wishId=` 返回空列表），这样两个方向的口径一致，
 *    引擎的可见性计数也只需一套规则。
 *
 * 幂等与分数覆盖发生在写入侧（`apps/worker/src/jobs/matching/engine.ts`），这里只读。
 */

export type MatchTarget = { id: string; ownerId: string }

/** listing 方向多带 `status`：`OFFLINE` 对非卖家要按 404 处理（与 #6 同一口径）。 */
export type MatchListingTarget = MatchTarget & {
  status: ListingStatus
  /** #705：出租商品没有买卖侧匹配语义，service 与 OFFLINE 同码（404）。 */
  listingType: 'SALE' | 'RENTAL'
}

export type WishMatchEntry = {
  matchId: string
  score: number
  createdAt: Date
  listing: ListingCardSource
  coverObjectKey: string | null
}

export type ListingMatchEntry = {
  matchId: string
  score: number
  createdAt: Date
  wish: {
    id: string
    /** 许愿人内部 uuid（service 侧编码成 `usr_` 公开 ID，供端上隐藏自举报入口）。 */
    userId: string
    keyword: string
    category: ListingCategory | null
    budgetMinCents: number | null
    budgetMaxCents: number | null
  }
}

export interface MatchingStore {
  /** 目标是否存在与归属（404 与 403 的区分要在 service 层做，所以 owner 也要取回来）。 */
  findWish(id: string): Promise<MatchTarget | null>
  findListing(id: string): Promise<MatchListingTarget | null>
  countWishMatches(wishId: string): Promise<number>
  listWishMatches(wishId: string, limit: number): Promise<WishMatchEntry[]>
  countListingMatches(listingId: string): Promise<number>
  listListingMatches(listingId: string, limit: number): Promise<ListingMatchEntry[]>
}

/**
 * 价格可匹配性：`price <= 2 × budget_max`（`budget_max IS NULL` = 不限预算）。
 *
 * 与 `apps/worker/src/jobs/matching/engine.ts` 的候选集收窄是**同一条规则的两个表达**
 * （一个在 SQL、一个在 SQL+TS）。改这里必须同时改那边——这是本契约里唯一的规则重复点，
 * 因为 worker 与 api 是两个 app，没法共享 SQL 片段。
 */
const priceWithinBudget = sql`(${wishes.budgetMaxCents} IS NULL OR ${listings.priceCents}::bigint <= 2::bigint * ${wishes.budgetMaxCents})`

/** 封面 = `sort_order = 0`（与 #6 的 feed 同一约定）。 */
const coverObjectKey = sql<string | null>`(
  SELECT ${listingImages.objectKey} FROM ${listingImages}
  WHERE ${listingImages.listingId} = ${listings.id} AND ${listingImages.sortOrder} = 0
)`

export function createSqlMatchingStore(db: Db): MatchingStore {
  return {
    async findWish(id) {
      const row = (
        await db
          .select({ id: wishes.id, ownerId: wishes.userId })
          .from(wishes)
          .where(eq(wishes.id, id))
          .limit(1)
      )[0]
      return row ?? null
    },

    async findListing(id) {
      const row = (
        await db
          .select({
            id: listings.id,
            ownerId: listings.sellerId,
            status: listings.status,
            moderationStatus: listings.moderationStatus,
            // #705：出租商品没有买卖侧的匹配语义，service 据此按 404 处理（与 OFFLINE 同码）。
            listingType: listings.listingType,
          })
          .from(listings)
          .where(eq(listings.id, id))
          .limit(1)
      )[0]
      return row ?? null
    },

    async countWishMatches(wishId) {
      const rows = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(matches)
        .innerJoin(listings, eq(listings.id, matches.listingId))
        .innerJoin(wishes, eq(wishes.id, matches.wishId))
        .where(
          and(
            eq(matches.wishId, wishId),
            gte(matches.score, MATCH_SCORE_THRESHOLD),
            eq(wishes.status, 'ACTIVE'),
            eq(wishes.moderationStatus, 'APPROVED'),
            ne(listings.status, 'OFFLINE'),
            eq(listings.moderationStatus, 'APPROVED'),
            // #705：许愿匹配是买卖链路，出租商品不参与（与 `listWishMatches` 同条件）。
            eq(listings.listingType, 'SALE'),
            priceWithinBudget,
          ),
        )
      return rows[0]?.count ?? 0
    },

    async listWishMatches(wishId, limit) {
      // innerJoin users（#191）：匹配卡片要带卖家公开子集，`seller_id` 外键保证行存在，
      // PK join 1:1，不影响 Top-N 截断。
      // drizzle 的 select 嵌套只支持一层：listing 列平铺在顶层，seller 单独一层，
      // 返回前再组装回 `ListingCardSource`。
      const rows = await db
        .select({
          matchId: matches.id,
          score: matches.score,
          createdAt: matches.createdAt,
          coverObjectKey,
          id: listings.id,
          listingNo: listings.listingNo,
          title: listings.title,
          priceCents: listings.priceCents,
          category: listings.category,
          condition: listings.condition,
          status: listings.status,
          listingType: listings.listingType,
          urgent: listings.urgent,
          negotiable: listings.negotiable,
          free: listings.free,
          listingCreatedAt: listings.createdAt,
          // 想要数（= 已建会话的买家数）：卡片契约的必填字段，主查询一次算完（见 `@fish/db/listing-wants`）。
          wants: listingWantsCount(listings.id),
          // 浏览量（近 30 天去重浏览人数）：与「想要数」同一取舍，主查询一次算完。
          views: listingViewsCount(listings.id),
          seller: {
            id: users.id,
            nickname: users.nickname,
            avatarUrl: users.avatarUrl,
            authStatus: users.authStatus,
            pass: compactPassColumn,
          },
        })
        .from(matches)
        .innerJoin(listings, eq(listings.id, matches.listingId))
        .innerJoin(users, eq(users.id, listings.sellerId))
        .leftJoin(userGrowthProfiles, eq(userGrowthProfiles.userId, users.id))
        .innerJoin(wishes, eq(wishes.id, matches.wishId))
        .where(
          and(
            eq(matches.wishId, wishId),
            gte(matches.score, MATCH_SCORE_THRESHOLD),
            eq(wishes.status, 'ACTIVE'),
            eq(wishes.moderationStatus, 'APPROVED'),
            ne(listings.status, 'OFFLINE'),
            eq(listings.moderationStatus, 'APPROVED'),
            // #705：与 `countWishMatches` 同条件 —— 计数与列表必须逐字一致。
            eq(listings.listingType, 'SALE'),
            priceWithinBudget,
          ),
        )
        // tie-break 用 id：同分时取 Top N 不能抖动（契约 §2.1）。
        .orderBy(desc(matches.score), desc(matches.id))
        .limit(limit)

      return rows.map((row) => ({
        matchId: row.matchId,
        score: row.score,
        createdAt: row.createdAt,
        coverObjectKey: row.coverObjectKey ?? null,
        listing: {
          id: row.id,
          listingNo: row.listingNo,
          title: row.title,
          priceCents: row.priceCents,
          category: row.category,
          condition: row.condition,
          status: row.status,
          listingType: row.listingType,
          urgent: row.urgent,
          negotiable: row.negotiable,
          free: row.free,
          createdAt: row.listingCreatedAt,
          seller: row.seller,
          wants: row.wants,
          views: row.views,
        },
      }))
    },

    async countListingMatches(listingId) {
      const rows = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(matches)
        .innerJoin(wishes, eq(wishes.id, matches.wishId))
        .innerJoin(listings, eq(listings.id, matches.listingId))
        .where(
          and(
            eq(matches.listingId, listingId),
            gte(matches.score, MATCH_SCORE_THRESHOLD),
            eq(wishes.status, 'ACTIVE'),
            eq(wishes.moderationStatus, 'APPROVED'),
            eq(listings.moderationStatus, 'APPROVED'),
            // #705：listing 方向的匹配计数同样只认 SALE（与 store 里另一条计数同口径）。
            eq(listings.listingType, 'SALE'),
            priceWithinBudget,
          ),
        )
      return rows[0]?.count ?? 0
    },

    async listListingMatches(listingId, limit) {
      return db
        .select({
          matchId: matches.id,
          score: matches.score,
          createdAt: matches.createdAt,
          wish: {
            id: wishes.id,
            userId: wishes.userId,
            keyword: wishes.keyword,
            category: wishes.category,
            budgetMinCents: wishes.budgetMinCents,
            budgetMaxCents: wishes.budgetMaxCents,
          },
        })
        .from(matches)
        .innerJoin(wishes, eq(wishes.id, matches.wishId))
        .innerJoin(listings, eq(listings.id, matches.listingId))
        .where(
          and(
            eq(matches.listingId, listingId),
            gte(matches.score, MATCH_SCORE_THRESHOLD),
            eq(wishes.status, 'ACTIVE'),
            eq(wishes.moderationStatus, 'APPROVED'),
            eq(listings.moderationStatus, 'APPROVED'),
            // #705：与 `countListingMatches` 逐字同条件（该方法的注释承诺两者一致）。
            eq(listings.listingType, 'SALE'),
            priceWithinBudget,
          ),
        )
        .orderBy(desc(matches.score), desc(matches.id))
        .limit(limit)
    },
  }
}
