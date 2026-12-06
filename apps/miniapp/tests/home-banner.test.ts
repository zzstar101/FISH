import { describe, expect, test } from 'bun:test'
import { canAutoPlayBanner, nextHeroListings, selectHeroFeatured } from '../src/pages/home/banners'

describe('首页 Today Hero 轮播', () => {
  test('nextHeroListings 在切分类与失败时保持 Hero 稳定，仅在 ALL 成功或兜底时更新', () => {
    const allItems = [{ id: 'a1', status: 'ACTIVE' }]
    const bookItems = [{ id: 'b1', status: 'ACTIVE' }]
    const refreshedAll = [{ id: 'a2', status: 'ACTIVE' }]

    expect(nextHeroListings(allItems, 'TRANSPORT', [], false)).toBe(allItems)
    expect(nextHeroListings(allItems, 'BOOKS', bookItems, false)).toBe(allItems)

    expect(nextHeroListings(allItems, 'ALL', refreshedAll, false)).toBe(refreshedAll)
    expect(nextHeroListings(allItems, 'ALL', [], true)).toBe(allItems)
    expect(nextHeroListings([], 'TRANSPORT', [], true)).toEqual([])

    expect(nextHeroListings([], 'BOOKS', bookItems, false)).toBe(bookItems)
  })

  test('selectHeroFeatured 跳过下架、隐藏或无商品图的候选', () => {
    const sold = { id: 'sold-1', status: 'SOLD', images: ['/sold.jpg'] }
    const noPhoto = { id: 'no-photo', status: 'ACTIVE', images: [] }
    const first = { id: 'active-1', status: 'ACTIVE', images: ['/first.jpg'] }
    const second = { id: 'active-2', status: 'ACTIVE', images: ['/second.jpg'] }
    const list = [sold, noPhoto, first, second]

    expect(selectHeroFeatured(list, [])).toBe(first)
    expect(selectHeroFeatured(list, [first.id])).toBe(second)
    expect(selectHeroFeatured(list, [first.id, second.id])).toBeUndefined()
  })

  test('只在首页与轮播都可见，且用户未手动切换时自动播放', () => {
    expect(canAutoPlayBanner(true, true, false)).toBe(true)
    expect(canAutoPlayBanner(false, true, false)).toBe(false)
    expect(canAutoPlayBanner(true, false, false)).toBe(false)
    expect(canAutoPlayBanner(true, true, true)).toBe(false)
  })
})
