import { EMBEDDING_DIMENSIONS } from '@fish/db/schema/embeddings'
import { createRedactor } from '../ai/redact'
import { createTokenBucketLimiter, isIpRateLimitSubject } from '../recommendation/rate-limit'

/**
 * 商品文本搜索的查询向量化器。
 *
 * 与 worker 异步写库不同，搜索在用户交互链路上运行，因此采用五项刻意不同于 worker 的取舍：
 * 1. **快超时、不重试**（2.5s 单次请求）：宁可降级回字面 `ILIKE`，也不能把用户搜索拖成 10s 卡顿；
 * 2. **有界 LRU + TTL 缓存 + 同词并发合并**：翻页、切排序、热门词反复搜索命中内存（0ms），不重复计费；
 * 3. **敏感信息前置拦截**：复用 AI 脱敏规则检测手机号、证件号、银行卡、邮箱、微信号/QQ、宿舍号与网址，
 *    命中时跳过外发直接走站内字面检索，避免用户误输的个人敏感信息流出到第三方；
 * 4. **多级限流 + 并发上限**：未命中缓存的上游调用受「单调用方令牌桶（IP 走校园 NAT 宽档）+ 全局令牌桶
 *    + 最大并发数」保护，匿名刷随机词只降级为字面检索，不会耗尽上游配额或拖垮正常用户；
 * 5. **永远 fail-open**：任何上游失败或限流只记分类日志（绝不记录查询原文、密钥或响应体）并返回 `null`，
 *    由上层退回字面搜索，绝不因为语义上游抖动让搜索接口报 500/503。
 */

/** 交互式搜索的单次上游超时（ms）。生产 `qwen3.7-text-embedding` 单条实测 ~260ms。 */
export const SEARCH_EMBEDDING_TIMEOUT_MS = 2_500

/** 进程内查询向量缓存上限（512 × 1536 × 8B ≈ 6MB）。 */
export const SEARCH_EMBEDDING_CACHE_MAX_ENTRIES = 512

/** 同一查询词的缓存有效期（10 分钟）；失败结果绝不缓存。 */
export const SEARCH_EMBEDDING_CACHE_TTL_MS = 10 * 60 * 1_000

/** 同时在途发往上游的最大不同查询数：防止突发随机词占满上游连接与配额。 */
export const SEARCH_EMBEDDING_MAX_IN_FLIGHT = 8

/** 全局每进程上游配额（仅未命中缓存的调用扣减；命中缓存 0 消耗）。 */
export const SEARCH_EMBEDDING_GLOBAL_RATE_LIMIT = { capacity: 60, refillPerSecond: 4 } as const

/** 单个登录用户或不可归因兜底主体的配额。 */
export const SEARCH_EMBEDDING_CALLER_RATE_LIMIT = { capacity: 15, refillPerSecond: 1 } as const

/** 可归因出口 IP 的配额（校园网 NAT 出口多设备共享，对齐推荐模块 #643 的口径）。 */
export const SEARCH_EMBEDDING_IP_RATE_LIMIT = { capacity: 40, refillPerSecond: 3 } as const

/** 单进程跟踪的最大限流主体数，防止桶表无限增长。 */
export const SEARCH_EMBEDDING_MAX_RATE_LIMIT_SUBJECTS = 4_096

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
  /** 把裸查询词转成 1536 维向量；未开启、纯标点、含敏感信息、超限或上游不可用时返回 `null`（fail-open）。 */
  embedQuery(query: string, callerKey?: string): Promise<number[] | null>
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type LiveListingQueryEmbedderConfig = {
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs?: number
  cacheMaxEntries?: number
  cacheTtlMs?: number
  maxInFlight?: number
  globalRateLimit?: { capacity: number; refillPerSecond: number }
  callerRateLimit?: { capacity: number; refillPerSecond: number }
  ipRateLimit?: { capacity: number; refillPerSecond: number }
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

/** 查询词包含手机号、证件号、邮箱、微信号/QQ、宿舍号或网址等敏感模式时跳过外发。 */
export function containsSensitiveQueryPattern(query: string): boolean {
  const redactor = createRedactor()
  redactor.redact(query)
  return redactor.redacted
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

function isPgvectorFloat4(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isFinite(Math.fround(value))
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
  if (!embedding.every(isPgvectorFloat4)) {
    return { ok: false, reason: 'invalid_response' }
  }
  // 全零向量在 pgvector 的 `<=>` 余弦距离里会产出 NaN，必须拦在入 SQL 之前。
  if (embedding.every((value) => Math.fround(value) === 0)) {
    return { ok: false, reason: 'zero_vector' }
  }
  return { ok: true, vector: embedding }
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
  const maxInFlight = config.maxInFlight ?? SEARCH_EMBEDDING_MAX_IN_FLIGHT
  const fetchFn = config.fetchFn ?? fetch
  const now = config.now ?? (() => Date.now())
  const reportFailure =
    config.onFailure ??
    ((reason: string) => {
      console.warn(`[listings-search] 查询向量化降级回字面搜索：${reason}`)
    })

  const globalSpec = config.globalRateLimit ?? SEARCH_EMBEDDING_GLOBAL_RATE_LIMIT
  const callerSpec = config.callerRateLimit ?? SEARCH_EMBEDDING_CALLER_RATE_LIMIT
  const ipSpec = config.ipRateLimit ?? SEARCH_EMBEDDING_IP_RATE_LIMIT
  const limiter = createTokenBucketLimiter({
    capacity: callerSpec.capacity,
    refillPerSecond: callerSpec.refillPerSecond,
    maxSubjects: SEARCH_EMBEDDING_MAX_RATE_LIMIT_SUBJECTS,
    clock: now,
    tierFor: (subject) => {
      if (subject === 'global') return globalSpec
      if (isIpRateLimitSubject(subject)) return ipSpec
      return null
    },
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

    async embedQuery(query, callerKey) {
      const trimmed = query.trim()
      if (!trimmed || !hasSearchableToken(trimmed)) return null
      if (containsSensitiveQueryPattern(trimmed)) return null

      const cacheKey = trimmed.toLowerCase()
      const cached = readCache(cacheKey)
      if (cached !== null) return cached

      const pending = inFlight.get(cacheKey)
      if (pending !== undefined) return pending

      if (inFlight.size >= maxInFlight) {
        reportFailure('concurrency_limited')
        return null
      }

      const subjects = callerKey ? ['global', callerKey] : ['global']
      const quota = limiter.takeAll(subjects)
      if (!quota.allowed) {
        reportFailure('rate_limited')
        return null
      }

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
