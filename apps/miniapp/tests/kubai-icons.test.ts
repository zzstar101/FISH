import { expect, mock, test } from 'bun:test'
import { join } from 'node:path'
import { ENTRY, entrySource, ICON_PX, OUT_DIR, renderAll } from '../tools/icons/build'

mock.module('@tarojs/taro', () => ({ default: {} }))
const { backButtonGeometry } = await import('../src/lib/nav-metrics')

test('Kubai 图标能重建，导出与本地 PNG 一致，底栏选中态有双色层', async () => {
  const icons = await renderAll()
  expect(await Bun.file(ENTRY).text()).toBe(entrySource(icons))
  expect(new Set(icons.map((icon) => icon.key)).size).toBe(icons.length)
  for (const icon of icons) {
    expect(await Bun.file(join(OUT_DIR, icon.file)).bytes()).toEqual(icon.png)
    expect(icon.pixels.length).toBe(ICON_PX * ICON_PX * 4)
    const alpha = icon.pixels.filter((_, index) => index % 4 === 3)
    expect(alpha.some((value) => value > 0)).toBe(true)
    if (icon.glyph.startsWith('tab-') && icon.tone === 'brand') {
      expect(alpha.filter((value) => value > 90 && value < 115).length).toBeGreaterThan(100)
    }
  }
})

test('返回图标随胶囊缩放，保留整个圆钮的点击范围', () => {
  for (const size of [28, 32, 36]) {
    const geometry = backButtonGeometry(size)
    expect(geometry.btnStyle).toEqual({ width: `${size}px`, height: `${size}px` })
    expect(geometry.chevronStyle.width).toBe(`${size * 0.75}px`)
    expect(geometry.chevronStyle.height).toBe(geometry.chevronStyle.width)
  }
})
