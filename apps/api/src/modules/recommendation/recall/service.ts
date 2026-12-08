/**
 * R3 多路召回编排（Issue #323 M2/M3）。
 *
 * 本模块是 recall 层的**唯一对外入口**：算兴趣向量 → 并发/顺序跑六路 → 合并去重 →
 * 最终可见性复核 → 返回候选集。三条硬约束决定了它的形状：
 *
 * 1. **整层不抛错**（Issue #323 M2："vector retrieval 失败不能让首页 500"）。每一路各自
 *    try/catch，失败只降级成空候选 + 结构化原因；本函数的返回类型里没有异常路径。
 * 2. **单路失败不影响别路**：因此每路单独 await（不 `Promise.all` 成一锅）——一路抛错时
 *    `Promise.all` 会连别的通道的结果一起丢掉，而"semantic 挂了还有 fresh/popular/category/wish/
 *    explore 兜底"正是 M2 要求的能力。
 * 3. **可见性真值来自最终复核**：合并层只认 `findVisibleListingRefs` 的结果；这次查询失败时
 *    宁可返回空候选也不返回未经复核的候选（M3："不依赖召回时快照作为最终可见性真值"）。
 *
 * #524（recall-v2）起，召回只负责**建候选池**：六路各自取 Top-K → 合并去重 → 复核可见性，
 * 然后对池里**每一个**候选批量补算 semantic / wish / popularity（`enrichCandidateFeatures`），
 * 排序层拿到的是可比的特征，而不是"只有自己通道填了值"的稀疏行。
 */

import type { ListingCategory } from '@fish/contracts/listings/schema'
import {
  INTEREST_ACTION_WEIGHTS,
  INTEREST_HALF_LIFE_MS,
  INTEREST_SESSION_MAX_ACTIONS,
  INTEREST_STRATEGY_VERSION,
  INTEREST_ZERO_WEIGHT_EVENT_TYPES,
  interestLookbackStart,
} from '@fish/contracts/recommendation/interest'
import type { RecallChannel } from '@fish/contracts/recommendation/recall'
import {
  combineInterestVectors,
  exploreExposureWindowStart,
  POPULARITY_ACTION_HALF_LIFE_MS,
  POPULARITY_ACTION_TYPES,
  POPULARITY_ACTION_WEIGHTS,
  POPULARITY_FAVORITE_WEIGHT,
  POPULARITY_LISTING_AGE_HALF_LIFE_MS,
  popularityWindowStart,
  RECALL_CHANNEL_LIMITS,
  RECALL_EXPLORE_MAX_EXPOSED_IDENTITIES,
  RECALL_SESSION_CATEGORY_TOP_N,
  RECALL_STRATEGY_VERSION,
} from '@fish/contracts/recommendation/recall'
import { RecommendationEventTypeSchema } from '@fish/contracts/recommendation/schema'
import type { Db } from '@fish/db/client'
import { similarListingsByIds } from '@fish/db/embedding-store'
import {
  countListingImpressions,
  findCategoryRecallCandidates,
  findFreshRecallCandidates,
  findPopularRecallCandidates,
  findSemanticRecallCandidates,
  findSessionCategoryWeights,
  findUnderexposedRecallCandidates,
  findVisibleListingRefs,
  findWishRecallCandidates,
  type SessionCategoryWeight,
} from '@fish/db/recall-store'
import { findUserInterestProfile } from '@fish/db/user-interest-store'
import type { LatencyRecorder } from '../../../observability/latency'
import { type RecommendationIdentityInput, resolveRecommendationIdentity } from '../identity'
import { readSessionInterest } from '../interest'
import {
  createGlobalRecallCache,
  GLOBAL_EXPLORE_CACHE_CAP,
  GLOBAL_POPULAR_CACHE_CAP,
  type GlobalRecallCache,
  type PopularSnapshot,
  pickExploreFromSnapshot,
  pickPopularFromSnapshot,
} from './global-cache'
import { mergeRecallCandidates } from './merge'
import type {
  ChannelCandidate,
  ChannelRecall,
  RecallCandidate,
  RecallChannelOutcome,
  RecallDegradeReason,
  RecallResult,
} from './types'

/**
 * 输入的身份字段与排序层共用同一口径（`../identity`）：R4 起负反馈查询也按这条规则解析身份，
 * 各写一份必然漂移。
 */
export type RecommendationRecallInput = RecommendationIdentityInput

export type RecommendationRecallDeps = {
  db: Db
  /**
   * 当前 embedding 模型真值（`loadRecommendationEmbeddingModel()` 的产出）。
   *
   * `null` = 装配处拿不到模型配置。生产装配是启动期 fail-fast，所以线上不该出现 null；
   * 保留这个分支是为了让"模型不可用 → semantic 降级、其余通道照常"这条路径可测，
   * 也让本模块不必 import env。
   */
  embeddingModel: string | null
  clock?: () => Date
  /** 进程内延迟采样（#323 R6）；**可选**，只用于 pgvector 单次查询耗时。 */
  latency?: LatencyRecorder
  /**
   * 全站热门 / 探索池的进程内短 TTL 缓存时长（毫秒）；默认 0（关闭，供测试保持即时一致），
   * 生产由 `apps/api/src/index.ts` 显式开启（如 30_000ms）。
   */
  globalCacheTtlMs?: number
  /** 允许调用方注入共享缓存实例（便于测试单飞与 TTL 失效）。 */
  globalCache?: GlobalRecallCache
}

export interface RecommendationRecall {
  recall(input: RecommendationRecallInput): Promise<RecallResult>
}

/** 热度口径的固定入参（通道 Top-K 与候选补 feature 共用，两处必须是同一个量）。 */
function popularityInput(now: Date, viewerUserId: string | null) {
  return {
    viewerUserId,
    windowStart: popularityWindowStart(now),
    now,
    weights: POPULARITY_ACTION_TYPES.map((eventType) => ({
      eventType,
      weight: POPULARITY_ACTION_WEIGHTS[eventType],
    })),
    favoriteWeight: POPULARITY_FAVORITE_WEIGHT,
    actionHalfLifeMs: POPULARITY_ACTION_HALF_LIFE_MS,
    listingAgeHalfLifeMs: POPULARITY_LISTING_AGE_HALF_LIFE_MS,
  }
}

/**
 * 给**全部**候选补齐 semantic / wish / popularity 三个按通道产出的 feature（#524）。
 *
 * v1 只给"自己通道召回的候选"填这三列，别的候选是 null，排序层又把 null 当 0 —— 于是 fresh
 * 召回的一件商品即使与兴趣向量高度相关，semantic 也记 0，`rankScore` 在不同来源的候选之间
 * 根本不可比。v2 召回只负责建候选池，feature 按候选 id 批量补算：
 *
 * - semantic：有合成兴趣向量时，对候选 id 做精确 cosine（`similarListingsByIds`）；没有该模型
 *   新鲜向量的商品保持 null（排序层按请求均值补，属于候选级缺失）；没有兴趣向量则整列 null
 *   （请求级缺失，排序层去掉该权重）。
 * - wish：本人有愿望匹配（wish 通道非空）时批量取匹配分，没命中的候选是**真实的 0**；
 *   匿名 / 无匹配保持 null（请求级缺失）。
 * - popularity：全站量，对每个候选都有定义，没有信号即 0。
 *
 * 三项互不依赖，并行查询。单项补算失败 ⇒ 该列**整列置 null**（请求级不可用，排序层去掉该权重
 * 并归一）：只留通道值的话，其余候选会被排序层按"通道 Top-K 的均值"补齐，失败时反而整体抬高。
 */
export async function enrichCandidateFeatures(
  deps: RecommendationRecallDeps,
  input: {
    candidates: RecallCandidate[]
    now: Date
    viewerUserId: string | null
    interestVector: number[] | null
    model: string | null
    wishAvailable: boolean
    /** 若本轮已拿到全站热门快照，直接 O(K) 查表，避免对候选集再扫一遍热度 SQL。 */
    popularSnapshot?: PopularSnapshot | null
  },
): Promise<void> {
  const ids = input.candidates.map((candidate) => candidate.listingId)
  if (ids.length === 0) return

  const semantic = async (vector: number[], model: string): Promise<void> => {
    const startedAt = performance.now()
    try {
      const rows = await similarListingsByIds(deps.db, { model, vector, ids })
      const scores = new Map(rows.map((row) => [row.id, 1 - row.distance]))
      for (const candidate of input.candidates) {
        candidate.semanticScore = scores.get(candidate.listingId) ?? null
      }
    } catch (error) {
      console.warn('[recommendation] 候选 semantic feature 补算失败，本次请求整列不可用：', error)
      for (const candidate of input.candidates) candidate.semanticScore = null
    } finally {
      deps.latency?.observe('pgvector', performance.now() - startedAt)
    }
  }

  const wish = async (userId: string): Promise<void> => {
    try {
      const rows = await findWishRecallCandidates(deps.db, {
        userId,
        limit: ids.length,
        listingIds: ids,
      })
      const scores = new Map(rows.map((row) => [row.listingId, row.wishScore]))
      for (const candidate of input.candidates) {
        candidate.wishScore = scores.get(candidate.listingId) ?? 0
      }
    } catch (error) {
      console.warn('[recommendation] 候选 wish feature 补算失败，本次请求整列不可用：', error)
      for (const candidate of input.candidates) candidate.wishScore = null
    }
  }

  const popularity = async (): Promise<void> => {
    try {
      const snapshot = input.popularSnapshot ?? null
      if (snapshot !== null) {
        const missingIds: string[] = []
        for (const candidate of input.candidates) {
          const cached = snapshot.byId.get(candidate.listingId)
          if (cached !== undefined) {
            candidate.popularity = cached
          } else if (snapshot.truncated) {
            missingIds.push(candidate.listingId)
          } else {
            candidate.popularity = 0
          }
        }
        if (missingIds.length === 0) return
        const rows = await findPopularRecallCandidates(deps.db, {
          ...popularityInput(input.now, input.viewerUserId),
          limit: missingIds.length,
          listingIds: missingIds,
        })
        const scores = new Map(rows.map((row) => [row.listingId, row.popularity]))
        for (const candidate of input.candidates) {
          if (snapshot.byId.has(candidate.listingId)) continue
          candidate.popularity = scores.get(candidate.listingId) ?? 0
        }
        return
      }

      const rows = await findPopularRecallCandidates(deps.db, {
        ...popularityInput(input.now, input.viewerUserId),
        limit: ids.length,
        listingIds: ids,
      })
      const scores = new Map(rows.map((row) => [row.listingId, row.popularity]))
      for (const candidate of input.candidates) {
        candidate.popularity = scores.get(candidate.listingId) ?? 0
      }
    } catch (error) {
      console.warn('[recommendation] 候选 popularity feature 补算失败，本次请求整列不可用：', error)
      for (const candidate of input.candidates) candidate.popularity = null
    }
  }

  const tasks: Promise<void>[] = [popularity()]
  if (input.interestVector !== null && input.model !== null) {
    tasks.push(semantic(input.interestVector, input.model))
  }
  if (input.viewerUserId !== null && input.wishAvailable) tasks.push(wish(input.viewerUserId))
  await Promise.all(tasks)
}

/** 跑一路，失败即降级（不抛）。 */
async function runChannel(
  channel: RecallChannel,
  run: () => Promise<ChannelCandidate[]>,
): Promise<ChannelRecall> {
  try {
    return { channel, candidates: await run(), degradedReason: null }
  } catch (error) {
    console.warn(`[recommendation] 召回通道 ${channel} 失败，按空候选降级：`, error)
    return { channel, candidates: [], degradedReason: 'provider_error' }
  }
}

/** 会话类目权重 → `{channel 候选顺序, 亲和控制}`。 */
function rankSessionCategories(weights: readonly SessionCategoryWeight[]): {
  ranking: SessionCategoryWeight[]
  affinity: Map<ListingCategory, number>
} {
  const seen = new Map<ListingCategory, number>()
  const positive = weights
    .filter((row) => row.weight > 0)
    .sort((a, b) => {
      if (a.weight !== b.weight) return b.weight - a.weight
      // 同权重按类目名兜底，否则顺序取决于 SQL 返回顺序（M8 要求同输入可复现）。
      return a.category < b.category ? -1 : a.category > b.category ? 1 : 0
    })

  const max = positive[0]?.weight ?? 0
  for (const row of positive) seen.set(row.category, row.weight / max)

  return { ranking: positive.slice(0, RECALL_SESSION_CATEGORY_TOP_N), affinity: seen }
}

export function createRecommendationRecall(deps: RecommendationRecallDeps): RecommendationRecall {
  const globalCache: GlobalRecallCache | null =
    deps.globalCache ??
    (deps.globalCacheTtlMs && deps.globalCacheTtlMs > 0
      ? createGlobalRecallCache({
          ttlMs: deps.globalCacheTtlMs,
          now: () => (deps.clock?.() ?? new Date()).getTime(),
        })
      : null)

  return {
    async recall(input) {
      const now = deps.clock?.() ?? new Date()
      const viewerUserId = input.userId
      const identity = resolveRecommendationIdentity(input)
      const model = deps.embeddingModel

      /**
       * 降级原因分开记账：`no_profile` 是"这个人现在没有画像"（正常冷启动），`model_unavailable`
       * 是"这个部署拿不到模型"（配置问题），混成一个原因会让监控无法区分。
       */
      const identityReason: RecallDegradeReason | null = identity === null ? 'no_profile' : null

      let sessionVector: number[] | null = null
      let longTermVector: number[] | null = null
      let combined: number[] | null = null
      let categoryAffinity = new Map<ListingCategory, number>()
      let popularSnapshot: PopularSnapshot | null = null

      // 六路召回及其前置画像查询全部按依赖图并行起飞（每条支路内部兜住异常，单路失败不影响别路）：
      // - fresh / popular / wish / explore 不依赖任何画像查询，T=0 立即并发执行；
      // - category 支路只等会话类目权重；
      // - semantic 支路并行读 session 向量与长期画像，合成后立即走 HNSW 检索。
      const freshTask = runChannel('fresh', async () => {
        const rows = await findFreshRecallCandidates(deps.db, {
          limit: RECALL_CHANNEL_LIMITS.fresh,
          viewerUserId,
        })
        return rows.map((row) => ({ listingId: row.listingId, score: null }))
      })

      const popularTask = runChannel('popular', async () => {
        if (globalCache !== null) {
          const snapshot = await globalCache.getPopular(() =>
            findPopularRecallCandidates(deps.db, {
              ...popularityInput(now, null),
              limit: GLOBAL_POPULAR_CACHE_CAP,
            }),
          )
          popularSnapshot = snapshot
          const picked = pickPopularFromSnapshot(
            snapshot,
            viewerUserId,
            RECALL_CHANNEL_LIMITS.popular,
          )
          if (picked !== null) {
            return picked.map((row) => ({ listingId: row.listingId, score: row.popularity }))
          }
        }
        const rows = await findPopularRecallCandidates(deps.db, {
          ...popularityInput(now, viewerUserId),
          limit: RECALL_CHANNEL_LIMITS.popular,
        })
        return rows.map((row) => ({ listingId: row.listingId, score: row.popularity }))
      })

      const wishTask: Promise<ChannelRecall> =
        viewerUserId === null
          ? Promise.resolve({ channel: 'wish', candidates: [], degradedReason: 'no_profile' })
          : runChannel('wish', async () => {
              const rows = await findWishRecallCandidates(deps.db, {
                userId: viewerUserId,
                limit: RECALL_CHANNEL_LIMITS.wish,
              })
              return rows.map((row) => ({ listingId: row.listingId, score: row.wishScore }))
            })

      const exploreTask = runChannel('explore', async () => {
        if (globalCache !== null) {
          const snapshot = await globalCache.getExplore(() =>
            findUnderexposedRecallCandidates(deps.db, {
              limit: GLOBAL_EXPLORE_CACHE_CAP,
              viewerUserId: null,
              windowStart: exploreExposureWindowStart(now),
              maxExposedIdentities: RECALL_EXPLORE_MAX_EXPOSED_IDENTITIES,
            }),
          )
          const picked = pickExploreFromSnapshot(
            snapshot,
            viewerUserId,
            RECALL_CHANNEL_LIMITS.explore,
          )
          if (picked !== null) {
            return picked.map((row) => ({ listingId: row.listingId, score: null }))
          }
        }
        const rows = await findUnderexposedRecallCandidates(deps.db, {
          limit: RECALL_CHANNEL_LIMITS.explore,
          viewerUserId,
          windowStart: exploreExposureWindowStart(now),
          maxExposedIdentities: RECALL_EXPLORE_MAX_EXPOSED_IDENTITIES,
        })
        return rows.map((row) => ({ listingId: row.listingId, score: null }))
      })

      const categoryTask = (async (): Promise<ChannelRecall> => {
        let sessionCategoryRows: SessionCategoryWeight[] = []
        let categoryReason: RecallDegradeReason | null = identityReason
        if (identity !== null) {
          try {
            sessionCategoryRows = await findSessionCategoryWeights(deps.db, {
              identity,
              since: interestLookbackStart(now),
              now,
              limit: INTEREST_SESSION_MAX_ACTIONS,
              zeroWeightEventTypes: INTEREST_ZERO_WEIGHT_EVENT_TYPES,
              weights: RecommendationEventTypeSchema.options.map((eventType) => ({
                eventType,
                weight: INTEREST_ACTION_WEIGHTS[eventType],
              })),
              halfLifeMs: INTEREST_HALF_LIFE_MS.session,
            })
          } catch (error) {
            console.warn('[recommendation] 会话类目权重聚合失败，category 通道将降级：', error)
            categoryReason = 'provider_error'
          }
        }

        const { ranking: categoryRanking, affinity } = rankSessionCategories(sessionCategoryRows)
        categoryAffinity = affinity

        if (categoryRanking.length === 0) {
          return {
            channel: 'category',
            candidates: [],
            degradedReason: categoryReason ?? 'no_profile',
          }
        }

        const perCategoryLimit = Math.max(
          1,
          Math.ceil(RECALL_CHANNEL_LIMITS.category / categoryRanking.length),
        )
        return runChannel('category', async () => {
          const rows = await findCategoryRecallCandidates(deps.db, {
            categories: categoryRanking.map((row) => row.category),
            perCategoryLimit,
            viewerUserId,
          })
          return rows
            .slice(0, RECALL_CHANNEL_LIMITS.category)
            .map((row) => ({ listingId: row.listingId, score: null }))
        })
      })()

      const semanticTask = (async (): Promise<ChannelRecall> => {
        let interestReason: RecallDegradeReason | null =
          identityReason ?? (model === null ? 'model_unavailable' : null)

        if (identity !== null && model !== null) {
          const [sessionOutcome, longTermOutcome] = await Promise.all([
            readSessionInterest(deps.db, { identity, model, now })
              .then((res) => ({ ok: true as const, vector: res.vector }))
              .catch((error) => {
                console.warn('[recommendation] session 画像聚合失败，semantic 通道将降级：', error)
                return { ok: false as const, vector: null }
              }),
            identity.kind === 'user'
              ? findUserInterestProfile(deps.db, { userId: identity.id, model })
                  .then((profile) => ({
                    ok: true as const,
                    vector:
                      profile !== null && profile.strategyVersion === INTEREST_STRATEGY_VERSION
                        ? profile.embedding
                        : null,
                  }))
                  .catch((error) => {
                    console.warn(
                      '[recommendation] 长期画像读取失败，semantic 通道将只用 session：',
                      error,
                    )
                    return { ok: false as const, vector: null }
                  })
              : Promise.resolve({ ok: true as const, vector: null }),
          ])

          if (!sessionOutcome.ok || !longTermOutcome.ok) {
            interestReason = 'provider_error'
          }
          sessionVector = sessionOutcome.vector
          longTermVector = longTermOutcome.vector
        }

        try {
          combined = combineInterestVectors({ session: sessionVector, longTerm: longTermVector })
        } catch (error) {
          console.warn(
            '[recommendation] 兴趣合成失败（两路维度不一致？），semantic 通道将降级：',
            error,
          )
          interestReason = 'provider_error'
        }

        if (combined === null || model === null) {
          return {
            channel: 'semantic',
            candidates: [],
            degradedReason: interestReason ?? 'no_profile',
          }
        }

        const interestVector = combined
        return runChannel('semantic', async () => {
          const startedAt = performance.now()
          try {
            const rows = await findSemanticRecallCandidates(deps.db, {
              vector: interestVector,
              model,
              limit: RECALL_CHANNEL_LIMITS.semantic,
              viewerUserId,
            })
            return rows.map((row) => ({ listingId: row.listingId, score: row.semanticScore }))
          } finally {
            deps.latency?.observe('pgvector', performance.now() - startedAt)
          }
        })
      })()

      const [fresh, popular, semantic, wish, category, explore] = await Promise.all([
        freshTask,
        popularTask,
        semanticTask,
        wishTask,
        categoryTask,
        exploreTask,
      ])
      const channels: ChannelRecall[] = [fresh, popular, semantic, wish, category, explore]

      const listingIds = [
        ...new Set(channels.flatMap((channel) => channel.candidates.map((row) => row.listingId))),
      ]

      let mergeDegradedReason: RecallDegradeReason | null = null
      let visibilityFailed = false
      let visible: Awaited<ReturnType<typeof findVisibleListingRefs>> = []
      // `null` = 未知（查询失败）；空 Map = 问过了确实没有。两者在排序层含义不同，别合并。
      let impressions: Map<string, number> | null = new Map<string, number>()

      if (listingIds.length > 0) {
        const [visibleOutcome, impressionsOutcome] = await Promise.all([
          findVisibleListingRefs(deps.db, { listingIds, viewerUserId })
            .then((rows) => ({ ok: true as const, rows }))
            .catch((error) => {
              console.warn('[recommendation] 最终可见性复核失败，本次召回返回空候选：', error)
              return {
                ok: false as const,
                rows: [] as Awaited<ReturnType<typeof findVisibleListingRefs>>,
              }
            }),
          identity !== null
            ? countListingImpressions(deps.db, { listingIds, identity })
                .then((rows) => ({ ok: true as const, rows }))
                .catch((error) => {
                  console.warn(
                    '[recommendation] 曝光次数读取失败，alreadySeenCount 记为未知：',
                    error,
                  )
                  return { ok: false as const, rows: [] as { listingId: string; count: number }[] }
                })
            : Promise.resolve({
                ok: true as const,
                rows: [] as { listingId: string; count: number }[],
              }),
        ])

        if (!visibleOutcome.ok) {
          mergeDegradedReason = 'provider_error'
          visibilityFailed = true
        } else {
          visible = visibleOutcome.rows
          if (!impressionsOutcome.ok) {
            impressions = null
            mergeDegradedReason = 'provider_error'
          } else {
            for (const row of impressionsOutcome.rows) impressions.set(row.listingId, row.count)
          }
        }
      }

      let candidates: RecallCandidate[] = []
      if (!visibilityFailed) {
        try {
          candidates = mergeRecallCandidates({
            channels,
            visible,
            impressions,
            categoryAffinity,
            now,
          })
        } catch (error) {
          // 合并层是纯函数、本不该抛；但 M2 的"整层任何情况不抛"不能建立在"它不会抛"的假设上——
          // 否则 merge 里将来任何一处改动都会把首页变成 500。
          console.warn('[recommendation] 候选合并失败，本次召回返回空候选：', error)
          mergeDegradedReason = 'provider_error'
        }
      }

      await enrichCandidateFeatures(deps, {
        candidates,
        now,
        viewerUserId,
        interestVector: combined,
        model,
        wishAvailable: channels.some(
          (channel) => channel.channel === 'wish' && channel.candidates.length > 0,
        ),
        popularSnapshot,
      })

      const channelOutcomes: RecallChannelOutcome[] = channels.map((channel) => ({
        channel: channel.channel,
        candidateCount: channel.candidates.length,
        degradedReason: channel.degradedReason,
      }))

      return {
        strategyVersion: RECALL_STRATEGY_VERSION,
        candidates,
        channels: channelOutcomes,
        interest: {
          session: sessionVector !== null,
          longTerm: longTermVector !== null,
          combined: combined !== null,
        },
        mergeDegradedReason,
      }
    },
  }
}
