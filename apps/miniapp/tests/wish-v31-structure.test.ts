import { describe, expect, test } from 'bun:test'
import {
  consumeWishesDirty,
  consumeWishReturnToMine,
  markWishesDirty,
} from '../src/features/wish/refresh'
import { wishPoolKeyword } from '../src/pages/wish/list-state'

const page = (file: string) =>
  Bun.file(new URL(`../src/pages/wish/${file}`, import.meta.url)).text()

describe('晴光锦鲤许愿池', () => {
  test('顶栏、许愿池和清单顺次布局，并保留安全区与底栏行为', async () => {
    const [source, basin] = await Promise.all([page('index.tsx'), page('basin.tsx')])
    expect(source).toContain('<Text className="wish__page-title">许愿回响</Text>')
    expect(source).toContain('readNavMetrics')
    expect(source).toMatch(/paddingTop:.*nav\.totalHeight \+ 12/)
    expect(source.indexOf('<WishBasin')).toBeGreaterThan(source.indexOf('wish__page-heading'))
    expect(source.indexOf('wish__list')).toBeGreaterThan(source.indexOf('<WishBasin'))
    expect(source).toContain('bottom="147rpx"')
    expect(source).toContain('<PublishSheet route="pages/wish/index" />')
    expect(basin).toContain('✦ 投一枚心愿')
    expect(basin).toContain('广应科锦鲤池')
    expect(basin).toContain('WISH_POOL_ASSETS.koiGold')
    expect(basin).toContain('WISH_POOL_ASSETS.koiIce')
  })

  test('命中和圆梦卡各有状态色，内容卡禁止实时模糊', async () => {
    const [style, cards] = await Promise.all([page('index.scss'), page('cards.tsx')])
    expect(style).toMatch(/\.mw\.mw--hit \{[^}]+border-color: var\(--gold-border\)/)
    expect(style).toMatch(/\.mw\.mw--fulfilled \{[^}]+border-color: var\(--ok-line\)/)
    expect(style).not.toMatch(/backdrop-filter\s*:/)
    expect(cards).toContain('wishHitLink(wish, hitList)')
    expect(cards).toContain('wishhit__cta')
    expect(cards).toContain('+ 我也想要')
    expect(cards).toContain('我有闲置 ›')
  })

  test('空态虚线圈是独立元素，转动边框不受原生按钮边框重置影响', async () => {
    const [basin, style] = await Promise.all([page('basin.tsx'), page('index.scss')])
    expect(basin).toContain('<View className="wish-basin__drop-ring" aria-hidden />')
    expect(style).toMatch(/\.wish-basin__drop-ring \{[^}]+border: 2px dashed[^}]+wish-drop-spin/)
  })

  test('热词能匹配全角和带多余空白的池底数据', () => {
    expect(wishPoolKeyword('  ｉＰａｄ　 电容笔 ')).toBe('ipad 电容笔')
    expect(wishPoolKeyword('机械键盘')).not.toBe(wishPoolKeyword('无线机械键盘'))
  })

  test('发布回流把实际创建的 ID 一次性交给许愿页', () => {
    markWishesDirty('wsh_created')
    expect(consumeWishReturnToMine()).toBe('wsh_created')
    expect(consumeWishReturnToMine()).toBeNull()
    expect(consumeWishesDirty()).toBe(true)
    expect(consumeWishesDirty()).toBe(false)
  })
})

test('提交愿望前提示公开聚合的字段和触发条件', async () => {
  const source = await Bun.file(
    new URL('../src/pkg-social/pages/wish-publish/index.tsx', import.meta.url),
  ).text()
  expect(source).toContain('同一关键词和分类至少有 {POOL_MIN_COUNT} 位同学求购时')
  expect(source.indexOf('会以汇总形式公开展示')).toBeLessThan(source.indexOf('发布愿望</Text>'))
})
