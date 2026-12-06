import { describe, expect, test } from 'bun:test'
import type { ExploreRecallCandidate, PopularRecallCandidate } from '@fish/db/recall-store'
import {
  createGlobalRecallCache,
  pickExploreFromSnapshot,
  pickPopularFromSnapshot,
} from './global-cache'

describe('createGlobalRecallCache', () => {
  test('TTL 内命中缓存、并发未命中单飞合并、过期后自动刷新', async () => {
    let nowMs = 1_000
    let loadCalls = 0
    let release!: (rows: PopularRecallCandidate[]) => void

    const cache = createGlobalRecallCache({
      ttlMs: 30_000,
      now: () => nowMs,
      popularCap: 10,
    })

    const loader = () => {
      loadCalls += 1
      if (loadCalls === 1) {
        return new Promise<PopularRecallCandidate[]>((resolve) => {
          release = resolve
        })
      }
      return Promise.resolve([{ listingId: 'l-2', sellerId: 'u-2', popularity: 9 }])
    }

    const p1 = cache.getPopular(loader)
    const p2 = cache.getPopular(loader)
    expect(loadCalls).toBe(1)

    release([
      { listingId: 'l-1', sellerId: 'u-1', popularity: 10 },
      { listingId: 'l-2', sellerId: 'u-2', popularity: 5 },
    ])

    const [s1, s2] = await Promise.all([p1, p2])
    expect(s1).toBe(s2)
    expect(s1.truncated).toBe(false)
    expect(s1.byId.get('l-1')).toBe(10)

    // TTL 内直接返回
    nowMs = 20_000
    const s3 = await cache.getPopular(loader)
    expect(loadCalls).toBe(1)
    expect(s3).toBe(s1)

    // 过期后刷新
    nowMs = 31_001
    const s4 = await cache.getPopular(loader)
    expect(loadCalls).toBe(2)
    expect(s4.byId.get('l-2')).toBe(9)
  })

  test('pickPopularFromSnapshot 与 pickExploreFromSnapshot 正确排除本人商品并在截断不足时返回 null', () => {
    const popRows: PopularRecallCandidate[] = [
      { listingId: 'l-1', sellerId: 'me', popularity: 20 },
      { listingId: 'l-2', sellerId: 'other', popularity: 10 },
    ]
    const fullSnap = {
      rows: popRows,
      byId: new Map(popRows.map((r) => [r.listingId, r.popularity])),
      truncated: false,
    }
    expect(pickPopularFromSnapshot(fullSnap, 'me', 2)?.map((r) => r.listingId)).toEqual(['l-2'])

    const truncatedSnap = { ...fullSnap, truncated: true }
    // 截断快照排除自己后不足 limit，必须返回 null 触发 SQL 回落
    expect(pickPopularFromSnapshot(truncatedSnap, 'me', 2)).toBeNull()
    expect(pickPopularFromSnapshot(truncatedSnap, 'me', 1)?.map((r) => r.listingId)).toEqual([
      'l-2',
    ])

    const expRows: ExploreRecallCandidate[] = [
      { listingId: 'e-1', sellerId: 'me', exposedIdentities: 0 },
      { listingId: 'e-2', sellerId: 'other', exposedIdentities: 1 },
    ]
    expect(
      pickExploreFromSnapshot({ rows: expRows, truncated: false }, 'me', 2)?.map(
        (r) => r.listingId,
      ),
    ).toEqual(['e-2'])
    expect(pickExploreFromSnapshot({ rows: expRows, truncated: true }, 'me', 2)).toBeNull()
  })
})
