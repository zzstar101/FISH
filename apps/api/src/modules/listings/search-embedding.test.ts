import { describe, expect, test } from 'bun:test'
import { EMBEDDING_DIMENSIONS } from '@fish/db/schema/embeddings'
import {
  containsSensitiveQueryPattern,
  createDisabledListingQueryEmbedder,
  createLiveListingQueryEmbedder,
  hasSearchableToken,
} from './search-embedding'

function unitVector(axis: number): number[] {
  return Array.from({ length: EMBEDDING_DIMENSIONS }, (_, index) => (index === axis ? 1 : 0))
}

function okEmbeddingResponse(vector: number[]): Response {
  return new Response(JSON.stringify({ data: [{ embedding: vector }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

describe('hasSearchableToken', () => {
  test('中文、英文、数字返回 true；纯标点或空白返回 false', () => {
    expect(hasSearchableToken('自行车')).toBe(true)
    expect(hasSearchableToken('K380')).toBe(true)
    expect(hasSearchableToken('100%')).toBe(true)
    expect(hasSearchableToken('%')).toBe(false)
    expect(hasSearchableToken('_')).toBe(false)
    expect(hasSearchableToken('\\')).toBe(false)
    expect(hasSearchableToken('   ???  ')).toBe(false)
  })
})

describe('createDisabledListingQueryEmbedder', () => {
  test('始终返回 null，不发起任何外部请求', async () => {
    const embedder = createDisabledListingQueryEmbedder('stub-deterministic-v1')
    expect(embedder.model).toBe('stub-deterministic-v1')
    expect(await embedder.embedQuery('自行车')).toBeNull()
  })
})

describe('createLiveListingQueryEmbedder', () => {
  test('发送标准 OpenAI 兼容 /embeddings 请求并复用大小写无关 LRU 缓存', async () => {
    let calls = 0
    let seenUrl = ''
    let seenAuth = ''
    let seenBody = ''
    let nowMs = 1_000

    const embedder = createLiveListingQueryEmbedder({
      baseUrl: 'https://embed.test/v1/',
      apiKey: 'secret-key-do-not-leak',
      model: 'qwen3.7-text-embedding',
      cacheMaxEntries: 2,
      cacheTtlMs: 60_000,
      now: () => nowMs,
      fetchFn: async (input, init) => {
        calls += 1
        seenUrl = String(input)
        seenAuth = new Headers(init?.headers).get('authorization') ?? ''
        seenBody = String(init?.body ?? '')
        return okEmbeddingResponse(unitVector(calls))
      },
    })

    const first = await embedder.embedQuery('  JAVA 公路车  ')
    expect(first).toEqual(unitVector(1))
    expect(seenUrl).toBe('https://embed.test/v1/embeddings')
    expect(seenAuth).toBe('Bearer secret-key-do-not-leak')
    expect(JSON.parse(seenBody)).toEqual({
      model: 'qwen3.7-text-embedding',
      input: ['JAVA 公路车'],
      dimensions: EMBEDDING_DIMENSIONS,
    })

    // 大小写不同命中同一缓存键，不再打上游。
    const cached = await embedder.embedQuery('java 公路车')
    expect(cached).toEqual(unitVector(1))
    expect(calls).toBe(1)

    // 写满 LRU（容量 2）后再插第 3 个，最旧的条目被淘汰。
    await embedder.embedQuery('自行车')
    await embedder.embedQuery('耳机')
    expect(calls).toBe(3)
    const evictedReload = await embedder.embedQuery('java 公路车')
    expect(evictedReload).toEqual(unitVector(4))
    expect(calls).toBe(4)

    // TTL 过期后重新请求上游。
    nowMs += 60_001
    const expiredReload = await embedder.embedQuery('java 公路车')
    expect(expiredReload).toEqual(unitVector(5))
    expect(calls).toBe(5)
  })

  test('纯标点直接跳过上游，不发起请求', async () => {
    let calls = 0
    const embedder = createLiveListingQueryEmbedder({
      baseUrl: 'https://embed.test/v1',
      apiKey: 'secret-key',
      model: 'qwen3.7-text-embedding',
      fetchFn: async () => {
        calls += 1
        return okEmbeddingResponse(unitVector(0))
      },
    })

    expect(await embedder.embedQuery('%')).toBeNull()
    expect(await embedder.embedQuery('_')).toBeNull()
    expect(await embedder.embedQuery('\\')).toBeNull()
    expect(calls).toBe(0)
  })

  test('同词并发请求只发一次上游，结果共享', async () => {
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const embedder = createLiveListingQueryEmbedder({
      baseUrl: 'https://embed.test/v1',
      apiKey: 'secret-key',
      model: 'qwen3.7-text-embedding',
      fetchFn: async () => {
        calls += 1
        await gate
        return okEmbeddingResponse(unitVector(7))
      },
    })

    const p1 = embedder.embedQuery('自行车')
    const p2 = embedder.embedQuery('  自行车 ')
    release()
    const [v1, v2] = await Promise.all([p1, p2])
    expect(calls).toBe(1)
    expect(v1).toEqual(unitVector(7))
    expect(v2).toEqual(unitVector(7))
  })

  test('上游失败（HTTP 500 / 超时 / 维度不符）全部 fail-open 返回 null、不缓存失败且不泄露查询词或密钥', async () => {
    const reasons: string[] = []
    let mode: 'http500' | 'timeout' | 'badDim' | 'ok' = 'http500'

    const embedder = createLiveListingQueryEmbedder({
      baseUrl: 'https://embed.test/v1',
      apiKey: 'super-secret-api-key',
      model: 'qwen3.7-text-embedding',
      onFailure: (reason) => reasons.push(reason),
      fetchFn: async () => {
        if (mode === 'http500') return new Response('upstream error detail', { status: 500 })
        if (mode === 'timeout') {
          const error = new Error('timed out')
          error.name = 'TimeoutError'
          throw error
        }
        if (mode === 'badDim') {
          return new Response(JSON.stringify({ data: [{ embedding: [1, 2, 3] }] }), { status: 200 })
        }
        return okEmbeddingResponse(unitVector(3))
      },
    })

    expect(await embedder.embedQuery('敏感查询词')).toBeNull()
    mode = 'timeout'
    expect(await embedder.embedQuery('敏感查询词')).toBeNull()
    mode = 'badDim'
    expect(await embedder.embedQuery('敏感查询词')).toBeNull()

    // 失败结果不缓存：恢复后立即能拿到真实向量。
    mode = 'ok'
    expect(await embedder.embedQuery('敏感查询词')).toEqual(unitVector(3))

    expect(reasons).toEqual(['http_status(500)', 'timeout(2500ms)', 'dimension_mismatch(3)'])
    for (const reason of reasons) {
      expect(reason).not.toContain('敏感查询词')
      expect(reason).not.toContain('super-secret-api-key')
    }
  })

  test('拒绝超出 pgvector float4 范围的数值与全零向量，在入 SQL 前降级回 null', async () => {
    const reasons: string[] = []
    let mode: 'overflow' | 'negOverflow' | 'zero' = 'overflow'

    const embedder = createLiveListingQueryEmbedder({
      baseUrl: 'https://embed.test/v1',
      apiKey: 'secret-key',
      model: 'qwen3.7-text-embedding',
      onFailure: (reason) => reasons.push(reason),
      fetchFn: async () => {
        if (mode === 'overflow') {
          const vec = unitVector(0)
          vec[1] = 1e40
          return okEmbeddingResponse(vec)
        }
        if (mode === 'negOverflow') {
          const vec = unitVector(0)
          vec[2] = -1e308
          return okEmbeddingResponse(vec)
        }
        return okEmbeddingResponse(Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0))
      },
    })

    expect(await embedder.embedQuery('自行车')).toBeNull()
    mode = 'negOverflow'
    expect(await embedder.embedQuery('公路车')).toBeNull()
    mode = 'zero'
    expect(await embedder.embedQuery('山地车')).toBeNull()
    expect(reasons).toEqual(['invalid_response', 'invalid_response', 'zero_vector'])
  })

  test('查询词命中手机号、邮箱、微信号、宿舍号或网址等敏感模式时跳过外发', async () => {
    let calls = 0
    const embedder = createLiveListingQueryEmbedder({
      baseUrl: 'https://embed.test/v1',
      apiKey: 'secret-key',
      model: 'qwen3.7-text-embedding',
      fetchFn: async () => {
        calls += 1
        return okEmbeddingResponse(unitVector(0))
      },
    })

    expect(containsSensitiveQueryPattern('自行车')).toBe(false)
    expect(containsSensitiveQueryPattern('美利达勇士500d')).toBe(false)
    expect(containsSensitiveQueryPattern('13812345678')).toBe(true)

    for (const sensitive of [
      '联系 13812345678',
      'test@gzasc.edu.cn',
      'vx: abcd1234',
      '3栋宿舍出书',
      'https://example.com/item',
    ]) {
      expect(await embedder.embedQuery(sensitive)).toBeNull()
    }
    expect(calls).toBe(0)
  })

  test('未命中缓存的调用受单调用方限流、全局限流与并发上限保护；命中缓存不扣配额', async () => {
    let calls = 0
    const reasons: string[] = []
    const nowMs = 10_000

    const embedder = createLiveListingQueryEmbedder({
      baseUrl: 'https://embed.test/v1',
      apiKey: 'secret-key',
      model: 'qwen3.7-text-embedding',
      now: () => nowMs,
      callerRateLimit: { capacity: 2, refillPerSecond: 0.001 },
      globalRateLimit: { capacity: 3, refillPerSecond: 0.001 },
      onFailure: (reason) => reasons.push(reason),
      fetchFn: async () => {
        calls += 1
        return okEmbeddingResponse(unitVector(calls))
      },
    })

    // 同一调用方连续查 2 个不同词通过，第 3 个被单调用方限流降级为 null。
    expect(await embedder.embedQuery('词1', 'user:a')).toEqual(unitVector(1))
    expect(await embedder.embedQuery('词2', 'user:a')).toEqual(unitVector(2))
    expect(await embedder.embedQuery('词3', 'user:a')).toBeNull()
    expect(calls).toBe(2)

    // 命中缓存不扣配额：即使用户 a 已被限流，已缓存的词仍能拿到向量。
    expect(await embedder.embedQuery('词1', 'user:a')).toEqual(unitVector(1))
    expect(calls).toBe(2)

    // 其他正常用户不受用户 a 刷词影响（直到全局桶耗尽）。
    expect(await embedder.embedQuery('词4', 'user:b')).toEqual(unitVector(3))
    expect(await embedder.embedQuery('词5', 'user:c')).toBeNull()
    expect(reasons).toEqual(['rate_limited', 'rate_limited'])
  })

  test('不同查询同时在途数达到 maxInFlight 时超出的请求直接 fail-open', async () => {
    let calls = 0
    const reasons: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const embedder = createLiveListingQueryEmbedder({
      baseUrl: 'https://embed.test/v1',
      apiKey: 'secret-key',
      model: 'qwen3.7-text-embedding',
      maxInFlight: 2,
      onFailure: (reason) => reasons.push(reason),
      fetchFn: async () => {
        calls += 1
        await gate
        return okEmbeddingResponse(unitVector(calls))
      },
    })

    const p1 = embedder.embedQuery('词A', 'user:1')
    const p2 = embedder.embedQuery('词B', 'user:2')
    const overflow = await embedder.embedQuery('词C', 'user:3')
    expect(overflow).toBeNull()
    expect(reasons).toEqual(['concurrency_limited'])

    release()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(calls).toBe(2)
    expect(r1).not.toBeNull()
    expect(r2).not.toBeNull()
  })
})
