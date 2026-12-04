import { describe, expect, test } from 'bun:test'

const homePage = new URL('../src/pages/home/index.tsx', import.meta.url)
const homeStyle = new URL('../src/pages/home/index.scss', import.meta.url)

describe('首页搜索与拍照识图', () => {
  test('搜索胶囊内的相机独立命中，先阻断冒泡再进入拍照识图', async () => {
    const source = await Bun.file(homePage).text()
    expect(source).toContain('<View className="home__search" onClick={onSearchTap}>')
    expect(source).toMatch(/className="home__search-cam-hit"[^>]*onClick=\{onCameraTap\}/)
    expect(source).toMatch(/event\.stopPropagation\(\)\s+void visionSearch\(\)/)
    expect(source).toContain("Taro.navigateTo({ url: scanPageUrl('photo') })")
  })

  test('闲置文字搜索跳转，租赁文字搜索展开页内输入并显示已应用关键词', async () => {
    const source = await Bun.file(homePage).text()
    expect(source).toContain("Taro.navigateTo({ url: '/pkg-browse/pages/search/index' })")
    expect(source).toMatch(/if \(channel === 'IDLE'\) \{\s+goSearch\(\)\s+return/)
    expect(source).toMatch(
      /rental\.toggleSearch\(\)\s+if \(scrollTopRef.current > 0\) \{\s+void Taro.pageScrollTo/,
    )
    expect(source).toContain('rental.appliedKeyword || RENTAL_SEARCH_PLACEHOLDER')
  })

  test('识图入口防止连续点击重复打开页面', async () => {
    const source = await Bun.file(homePage).text()
    const handler = source.slice(
      source.indexOf('const visionSearch = async () => {'),
      source.indexOf('const onCameraTap = '),
    )
    expect(handler).toMatch(/if \(visionBusy\) return\s+setVisionBusy\(true\)/)
    expect(handler).toMatch(/finally \{\s+setVisionBusy\(false\)/)
  })

  test('相机热区为 56×64，补偿横向宽度以保持图标原位', async () => {
    const style = await Bun.file(homeStyle).text()
    const rule = style.match(/\.home__search-cam-hit \{([^}]+)\}/)?.[1]
    expect(rule).toContain('width: 56px')
    expect(rule).toContain('height: 64px')
    expect(rule).toContain('margin: 0 -12px')
  })
})
