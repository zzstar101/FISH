import { EMBEDDING_DIMENSIONS } from '@fish/db/schema/embeddings'

/**
 * 商品文本搜索的查询向量化器。
 *
 * 与 worker 异步写库不同，搜索在用户交互链路上运行，因此采用三项刻意不同于 worker 的取舍：
 * 1. **快超时、不重试**（2.5s 单次请求）：宁可降级回字面 `ILIKE`，也不能把用户搜索拖成 10s 卡顿；
 * 2. **有界 LRU + TTL 缓存 + 同词并发合并**：翻页、切排序、热门词反复搜索命中内存（0ms），不重复计费；
 * 3. **永远 fail-open**：任何上游失败只记分类日志（绝不记录查询原文、密钥或响应体）并返回 `null`，
 *    由上层退回字面搜索，绝不因为语义上游抖动让搜索接口报 500/503。
 */

/** 交互式搜索的单次上游超时（ms）。生产 `qwen3.7-text-embedding` 单条实测 ~260ms。 */
export const SEARCH_EMBEDDING_TIMEOUT_MS = 2_500

/** 进程内查询向量缓存上限（512 × 1536 × 8B ≈ 6MB）。 */
export const SEARCH_EMBEDDING_CACHE_MAX_ENTRIES = 512

/** 同一查询词的缓存有效期（10 分钟）；失败结果绝不缓存。 */
export const SEARCH_EMBEDDING_CACHE_TTL_MS = 10 * 60 * 1_000

/**
 * 语义召回余弦相似度下界（等价 cosine 距离 `<= 0.54`）。
 *
 * 基于线上 `qwen3.7-text-embedding` 在 25 组真实校园搜索词（17 组有货 + 8 组无货阴性对照）上实测标定：
 * - 8/8 阴性对照（吉他 / 微波炉 / 羽绒服 / 吹风机 / 洗衣机 / 口红 / 乒乓球拍 / 不存在的商品xyz）最高 0.4320 → 0 误召回；
 * - 跨词/品牌型号真阳性（自行车 → JAVA 公路车 0.5143、美利达勇士500d 0.5059；电脑 → RTX 3060 整机 0.4708；
 *   高数 → 高等数学 0.6536；手机壳 → 手机保护壳 0.6415；音箱 → 音响 0.5482；游戏 → 给他爱6 0.4946）稳定高于 0.46。
 */
export const SEARCH_SEMANTIC_MIN_SIMILARITY = 0.46

export type ListingQueryEmbedder = {
  /** 必须与 worker 写入 `embeddings.model` 的模型名一致，SQL 层据此过滤向量空间。 */
  readonly model: string
  /** 把裸查询词转成 1536 维向量；未开启、纯标点或上游不可用时返回 `null`（fail-open）。 */
  embedQuery(query: string): Promise<number[] | null>
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type LiveListingQueryEmbedderConfig = {
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs?: number
  cacheMaxEntries?: number
  cacheTtlMs?: number
  fetchFn?: FetchLike
  now?: () => number
  onFailure?: (reason: string) => void
}

type CacheEntry = {
  vector: number[]
  expiresAt: number
}

/**
 * 至少包含一个字母、汉字或数字才发往语义向量化。
 * 纯标点（如 `%` / `_` / `\`）属于字面符号测试或无语义噪声，直接走字面 `ILIKE` 即可。
 */
export function hasSearchableToken(query: string): boolean {
  return /[\p{L}\p{N}]/u.test(query)
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

function parseSingleEmbedding(
  payload: unknown,
): { ok: true; vector: number[] } | { ok: false; reason: string } {
  if (typeof payload !== 'object' || payload === null) {
    return { ok: false, reason: 'invalid_response' }
  }
  const data = (payload as { data?: unknown }).data
  if (!Array.isArray(data) || data.length !== 1) {
    return { ok: false, reason: 'invalid_response' }
  }
  const first = data[0]
  if (typeof first !== 'object' || first === null) {
    return { ok: false, reason: 'invalid_response' }
  }
  const embedding = (first as { embedding?: unknown }).embedding
  if (!Array.isArray(embedding)) {
    return { ok: false, reason: 'invalid_response' }
  }
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    return { ok: false, reason: `dimension_mismatch(${embedding.length})` }
  }
  if (!embedding.every((value) => typeof value === 'number' && Number.isFinite(value))) {
    return { ok: false, reason: 'invalid_response' }
  }
  return { ok: true, vector: embedding as number[] }
}

/**
 * stub 环境下的空实现：进程内哈希假向量在跨词语义上没有意义，
 * 直接返回 `null` 保持纯字面搜索，避免假向量把无关商品拉进搜索结果。
 */
export function createDisabledListingQueryEmbedder(model: string): ListingQueryEmbedder {
  return {
    model,
    async embedQuery() {
      return null
    },
  }
}

export function createLiveListingQueryEmbedder(
  config: LiveListingQueryEmbedderConfig,
): ListingQueryEmbedder {
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/embeddings`
  const timeoutMs = config.timeoutMs ?? SEARCH_EMBEDDING_TIMEOUT_MS
  const cacheMaxEntries = config.cacheMaxEntries ?? SEARCH_EMBEDDING_CACHE_MAX_ENTRIES
  const cacheTtlMs = config.cacheTtlMs ?? SEARCH_EMBEDDING_CACHE_TTL_MS
  const fetchFn = config.fetchFn ?? fetch
  const now = config.now ?? (() => Date.now())
  const reportFailure =
    config.onFailure ??
    ((reason: string) => {
      console.warn(`[listings-search] 查询向量化降级回字面搜索：${reason}`)
    })

  const cache = new Map<string, CacheEntry>()
  const inFlight = new Map<string, Promise<number[] | null>>()

  function readCache(key: string): number[] | null {
    const entry = cache.get(key)
    if (!entry) return null
    if (now() >= entry.expiresAt) {
      cache.delete(key)
      return null
    }
    // 命中刷新 LRU 顺序。
    cache.delete(key)
    cache.set(key, entry)
    return entry.vector
  }

  function writeCache(key: string, vector: number[]): void {
    if (cacheMaxEntries <= 0 || cacheTtlMs <= 0) return
    if (cache.has(key)) cache.delete(key)
    else if (cache.size >= cacheMaxEntries) {
      const oldestKey = cache.keys().next().value
      if (oldestKey !== undefined) cache.delete(oldestKey)
    }
    cache.set(key, { vector, expiresAt: now() + cacheTtlMs })
  }

  async function requestVector(trimmed: string): Promise<number[] | null> {
    let response: Response
    try {
      response = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          // 实测裸查询词在 qwen3.7-text-embedding 上信噪比明显优于「标题: q」或指令前缀。
          input: [trimmed],
          dimensions: EMBEDDING_DIMENSIONS,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      reportFailure(isTimeoutError(error) ? `timeout(${timeoutMs}ms)` : 'network')
      return null
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      reportFailure(`http_status(${response.status})`)
      return null
    }

    let payload: unknown
    try {
      payload = await response.json()
    } catch (error) {
      reportFailure(isTimeoutError(error) ? `timeout(${timeoutMs}ms)` : 'invalid_json')
      return null
    }

    const parsed = parseSingleEmbedding(payload)
    if (!parsed.ok) {
      reportFailure(parsed.reason)
      return null
    }
    return parsed.vector
  }

  return {
    model: config.model,

    async embedQuery(query) {
      const trimmed = query.trim()
      if (!trimmed || !hasSearchableToken(trimmed)) return null

      const cacheKey = trimmed.toLowerCase()
      const cached = readCache(cacheKey)
      if (cached !== null) return cached

      const pending = inFlight.get(cacheKey)
      if (pending !== undefined) return pending

      const task = requestVector(trimmed)
        .then((vector) => {
          if (vector !== null) writeCache(cacheKey, vector)
          return vector
        })
        .finally(() => {
          inFlight.delete(cacheKey)
        })

      inFlight.set(cacheKey, task)
      return task
    },
  }
}
