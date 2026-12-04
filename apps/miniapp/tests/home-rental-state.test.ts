import { describe, expect, test } from 'bun:test'
import type { RentalCard } from '@fish/contracts/rentals/schema'
import {
  deriveRentalFeedSlices,
  shouldKeepRentalListOnReload,
} from '../src/pages/home/rental-state'

function rentalCard(id: string, title: string, dailyPriceCents = 2500): RentalCard {
  return {
    id,
    listingNo: '100000000001',
    title,
    dailyPriceCents,
    depositCents: 0,
    category: 'DIGITAL',
    condition: 'LIKE_NEW',
    status: 'ACTIVE',
    minDays: 1,
    maxDays: 14,
    coverUrl: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    owner: {
      id: 'usr_owner_1',
      nickname: '同学A',
      avatarUrl: null,
      authStatus: 'VERIFIED',
    },
    nextAvailableDate: '2026-12-02',
  }
}

describe('shouldKeepRentalListOnReload', () => {
  const baseQuery = { keyword: '', sort: 'newest' as const, days: undefined }

  test('仅在静默刷新、无错误且与当前已加载查询一致时保留列表', () => {
    expect(
      shouldKeepRentalListOnReload({
        silent: true,
        failed: false,
        itemsLength: 3,
        loadedQuery: baseQuery,
        nextQuery: baseQuery,
      }),
    ).toBe(true)
  })

  test('查询条件变化、当前处于错态或非静默加载时绝不留用旧列表', () => {
    expect(
      shouldKeepRentalListOnReload({
        silent: false,
        failed: false,
        itemsLength: 3,
        loadedQuery: baseQuery,
        nextQuery: baseQuery,
      }),
    ).toBe(false)
    expect(
      shouldKeepRentalListOnReload({
        silent: true,
        failed: true,
        itemsLength: 3,
        loadedQuery: baseQuery,
        nextQuery: baseQuery,
      }),
    ).toBe(false)
    expect(
      shouldKeepRentalListOnReload({
        silent: true,
        failed: false,
        itemsLength: 3,
        loadedQuery: baseQuery,
        nextQuery: { keyword: '相机', sort: 'newest', days: undefined },
      }),
    ).toBe(false)
    expect(
      shouldKeepRentalListOnReload({
        silent: true,
        failed: false,
        itemsLength: 3,
        loadedQuery: null,
        nextQuery: baseQuery,
      }),
    ).toBe(false)
  })
})

describe('deriveRentalFeedSlices', () => {
  const items = [
    rentalCard('r1', '佳能 R50 微单相机', 6800),
    rentalCard('r2', 'MacBook Air M2', 5500),
    rentalCard('r3', '索尼 A6400 相机', 6000),
  ]

  test('默认无筛选无错态成功时拆出首卡为 Hero，其余进入网格', () => {
    const res = deriveRentalFeedSlices({
      items,
      productType: 'all',
      appliedKeyword: '',
      sort: 'newest',
      days: undefined,
      loading: false,
      failed: false,
    })
    expect(res.isDefaultView).toBe(true)
    expect(res.heroItem?.id).toBe('r1')
    expect(res.gridItems.map((i) => i.id)).toEqual(['r2', 'r3'])
    expect(res.filterSummary).toBe('')
    expect(res.hasAnyFilter).toBe(false)
  })

  test('有匹配项时画报展示首件真实结果，失败时隐藏画报', () => {
    const byCategory = deriveRentalFeedSlices({
      items,
      productType: 'camera',
      appliedKeyword: '',
      sort: 'priceAsc',
      days: 3,
      loading: false,
      failed: false,
    })
    expect(byCategory.isDefaultView).toBe(false)
    expect(byCategory.heroItem?.id).toBe('r1')
    expect(byCategory.visibleItems.map((i) => i.id)).toEqual(['r1', 'r3'])
    expect(byCategory.gridItems.map((i) => i.id)).toEqual(['r3'])
    expect(byCategory.filterSummary).toBe('低价 · 3天+')
    expect(byCategory.hasAnyFilter).toBe(true)

    const onError = deriveRentalFeedSlices({
      items,
      productType: 'all',
      appliedKeyword: '',
      sort: 'newest',
      days: undefined,
      loading: false,
      failed: true,
    })
    expect(onError.heroItem).toBeNull()
  })
})
