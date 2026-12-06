import type { ExploreRecallCandidate, PopularRecallCandidate } from '@fish/db/recall-store'

/**
 * 全站热门 / 曝光不足探索池的单飞短 TTL 缓存（零外部依赖，遵守 V1 不引 Redis 边界）。
 *
 * Popular 通道、Popular feature 补算、Explore 通道的输入只依赖全站数据（除排除 `viewerUserId`
 * 本人商品外完全与查看者无关），而可见性在合并阶段仍会由 `findVisibleListingRefs` 实时复核。
 * 因此把全站快照按短 TTL（生产默认 30s）缓存，并做 singleflight 合并防止并发击穿：
 * - 命中时 Popular / Explore 从几十～几百毫秒降到 <0.1ms；
 * - 过滤掉查看者本人商品后若仍未凑满 `limit` 且快照触顶截断，调用方无缝回落精确 SQL。
 */

export const GLOBAL_POPULAR_CACHE_CAP = 5_000
export const GLOBAL_EXPLORE_CACHE_CAP = 200

export type PopularSnapshot = {
  rows: readonly PopularRecallCandidate[]
  byId: ReadonlyMap<string, number>
  /** `rows.length >= cap` 时为 true，说明可能还有未收入快照的长尾非零热度商品。 */
  truncated: boolean
}

export type ExploreSnapshot = {
  rows: readonly ExploreRecallCandidate[]
  truncated: boolean
}

type CacheSlot<T> = {
  value: T
  expiresAt: number
}

export type GlobalRecallCache = {
  getPopular(loader: () => Promise<PopularRecallCandidate[]>): Promise<PopularSnapshot>
  getExplore(loader: () => Promise<ExploreRecallCandidate[]>): Promise<ExploreSnapshot>
  clear(): void
}

export function createGlobalRecallCache(options: {
  ttlMs: number
  now?: () => number
  popularCap?: number
  exploreCap?: number
}): GlobalRecallCache {
  const ttlMs = options.ttlMs
  const now = options.now ?? (() => Date.now())
  const popularCap = options.popularCap ?? GLOBAL_POPULAR_CACHE_CAP
  const exploreCap = options.exploreCap ?? GLOBAL_EXPLORE_CACHE_CAP

  let popularSlot: CacheSlot<PopularSnapshot> | null = null
  let popularInflight: Promise<PopularSnapshot> | null = null

  let exploreSlot: CacheSlot<ExploreSnapshot> | null = null
  let exploreInflight: Promise<ExploreSnapshot> | null = null

  return {
    async getPopular(loader) {
      const ts = now()
      if (popularSlot !== null && ts < popularSlot.expiresAt) {
        return popularSlot.value
      }
      if (popularInflight !== null) {
        return popularInflight
      }

      const promise = loader()
        .then((rows) => {
          const byId = new Map<string, number>()
          for (const row of rows) {
            byId.set(row.listingId, row.popularity)
          }
          const snapshot: PopularSnapshot = {
            rows,
            byId,
            truncated: rows.length >= popularCap,
          }
          popularSlot = { value: snapshot, expiresAt: now() + ttlMs }
          return snapshot
        })
        .finally(() => {
          popularInflight = null
        })

      popularInflight = promise
      return promise
    },

    async getExplore(loader) {
      const ts = now()
      if (exploreSlot !== null && ts < exploreSlot.expiresAt) {
        return exploreSlot.value
      }
      if (exploreInflight !== null) {
        return exploreInflight
      }

      const promise = loader()
        .then((rows) => {
          const snapshot: ExploreSnapshot = {
            rows,
            truncated: rows.length >= exploreCap,
          }
          exploreSlot = { value: snapshot, expiresAt: now() + ttlMs }
          return snapshot
        })
        .finally(() => {
          exploreInflight = null
        })

      exploreInflight = promise
      return promise
    },

    clear() {
      popularSlot = null
      exploreSlot = null
    },
  }
}

/** 从全站热门快照中按查看者过滤出 Top-K；若快照被截断且过滤后不足 `limit` 则返回 `null` 触发回落。 */
export function pickPopularFromSnapshot(
  snapshot: PopularSnapshot,
  viewerUserId: string | null,
  limit: number,
): PopularRecallCandidate[] | null {
  if (limit <= 0) return []
  const picked: PopularRecallCandidate[] = []
  for (const row of snapshot.rows) {
    if (viewerUserId !== null && row.sellerId === viewerUserId) continue
    picked.push(row)
    if (picked.length >= limit) return picked
  }
  return snapshot.truncated ? null : picked
}

/** 从全站探索快照中按查看者过滤出 Top-K；若快照被截断且过滤后不足 `limit` 则返回 `null` 触发回落。 */
export function pickExploreFromSnapshot(
  snapshot: ExploreSnapshot,
  viewerUserId: string | null,
  limit: number,
): ExploreRecallCandidate[] | null {
  if (limit <= 0) return []
  const picked: ExploreRecallCandidate[] = []
  for (const row of snapshot.rows) {
    if (viewerUserId !== null && row.sellerId === viewerUserId) continue
    picked.push(row)
    if (picked.length >= limit) return picked
  }
  return snapshot.truncated ? null : picked
}
