import { describe, expect, test } from 'bun:test'
import { canAutoPlayBanner, nextHeroListings, selectHeroFeatured } from '../src/pages/home/banners'

const homePage = new URL('../src/pages/home/index.tsx', import.meta.url)

describe('首页 Today Hero 轮播', () => {
  test('首帧来自 Hero 候选商品流，广告只追加在校内精选之后', async () => {
    const source = await Bun.file(homePage).text()
    const featured = source.indexOf("kind: 'featured' as const, listing: featured")
    const ads = source.indexOf('...ads.hero.slice(0, 2)')
    expect(source).toContain('const featured = selectHeroFeatured(heroListings, hiddenIds)')
    expect(source).toContain('nextHeroListings(')
    expect(source).toContain('setHeroListings([])')
    expect(source).not.toContain("items.find((item) => item.status === 'ACTIVE')")
    expect(source).toContain('src={banner.listing.coverUrl}')
    expect(featured).toBeGreaterThanOrEqual(0)
    expect(ads).toBeGreaterThan(featured)
    expect(source).not.toContain('BANNERS.map')
  })

  test('nextHeroListings 在切分类与失败时保持 Hero 稳定，仅在 ALL 成功或兜底时更新', () => {
    const allItems = [{ id: 'a1', status: 'ACTIVE' }]
    const bookItems = [{ id: 'b1', status: 'ACTIVE' }]
    const refreshedAll = [{ id: 'a2', status: 'ACTIVE' }]

    // 已有 ALL 候选时，切到空分类（如代步出行）或其他有货分类均原样保留 prev
    expect(nextHeroListings(allItems, 'TRANSPORT', [], false)).toBe(allItems)
    expect(nextHeroListings(allItems, 'BOOKS', bookItems, false)).toBe(allItems)

    // 切回 ALL 并成功加载时更新为最新列表；加载失败时保留 prev
    expect(nextHeroListings(allItems, 'ALL', refreshedAll, false)).toBe(refreshedAll)
    expect(nextHeroListings(allItems, 'ALL', [], true)).toBe(allItems)
    expect(nextHeroListings([], 'TRANSPORT', [], true)).toEqual([])

    // prev 为空且非 ALL 分类成功返回时允许兜底填充（如身份重置发生在非 ALL 分类）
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

  test('轮播首屏只展示当前内容，不露出相邻卡片', async () => {
    const page = await Bun.file(homePage).text()
    const swiper = page.slice(page.indexOf('<Swiper'), page.indexOf('</Swiper>'))

    expect(swiper).toContain('className="home__banner-swiper"')
    expect(swiper).not.toMatch(/\b(?:displayMultipleItems|previousMargin|nextMargin)\s*=/)
  })

  test('滑动和指示点同步轮播状态，手动切换后暂停自动播放', async () => {
    const source = (await Bun.file(homePage).text()).replace(/\/\*[\s\S]*?\*\//g, '')
    const swiper = source.slice(source.indexOf('<Swiper'), source.indexOf('</Swiper>'))
    const dots = source.slice(
      source.indexOf('className="home__banner-dots"'),
      source.indexOf('className="home__cats-wrap"'),
    )

    expect(swiper).toContain('current={currentBanner}')
    expect(swiper).toContain(
      'autoplay={canAutoPlayBanner(bannerPageVisible, bannerInView, bannerManuallyChanged)}',
    )
    expect(swiper).toContain('setBannerIndex(detail.current)')
    expect(dots).toContain('setBannerManuallyChanged(true)')
    expect(dots).toContain('setBannerIndex(index)')
    expect(source).toContain('bannerIndex < banners.length ? bannerIndex : 0')
    expect(source).toContain('mountedItems.filter((item) => !hiddenIds.includes(item.id))[7]?.id')
    expect(source).toContain('feedAd && adAnchor === item.id')
  })
})
