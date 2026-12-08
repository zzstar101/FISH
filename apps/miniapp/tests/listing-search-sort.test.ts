import { describe, expect, mock, test } from 'bun:test'

Object.assign(globalThis, { __DEMO_AUTH__: false, __ALLOW_MOCK_FALLBACK__: false })
mock.module('@tarojs/taro', () => ({ default: {} }))

const seenSearchCalls: Array<{ keyword: string; sort: string }> = []
mock.module('@/features/listing/api', () => ({
  fetchCategoryListings: async () => [],
  fetchListingDetail: async () => null,
  fetchSimilarListings: async () => [],
  searchListings: async (keyword: string, sort: string) => {
    seenSearchCalls.push({ keyword, sort })
    return []
  },
}))

const { loadSearch, toListingSort, toSearchSort } = await import('../src/features/fetchers')

describe('搜索与分类排序映射', () => {
  test('搜索页「综合」走服务端 relevance，「价格」走 priceAsc，其余走 newest', () => {
    expect(toSearchSort('综合')).toBe('relevance')
    expect(toSearchSort('价格')).toBe('priceAsc')
    expect(toSearchSort('最新')).toBe('newest')
    expect(toSearchSort('成色')).toBe('newest')
  })

  test('分类列表无关键词，「综合」继续走 newest', () => {
    expect(toListingSort('综合')).toBe('newest')
    expect(toListingSort('价格')).toBe('priceAsc')
  })

  test('loadSearch 把「综合」映射为 relevance 传给 searchListings', async () => {
    seenSearchCalls.length = 0
    await loadSearch('自行车', '综合')
    await loadSearch('自行车', '最新')
    await loadSearch('自行车', '价格')
    expect(seenSearchCalls).toEqual([
      { keyword: '自行车', sort: 'relevance' },
      { keyword: '自行车', sort: 'newest' },
      { keyword: '自行车', sort: 'priceAsc' },
    ])
  })
})
