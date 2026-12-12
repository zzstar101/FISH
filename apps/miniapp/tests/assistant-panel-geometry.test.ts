import { describe, expect, test } from 'bun:test'
import { computePanelRect, type PanelRect } from '../src/components/assistant-panel/geometry'

/**
 * 聊天面板自适应避让几何（AI 助手「小应」UI 调整）。
 *
 * 需求：图标（圆形悬浮窗）被拖到左上/右上/左下/右下四个角（及任意位置）时，
 * 聊天面板要自适应放到对侧——既**不遮挡图标**，也**不被屏幕边缘/状态栏安全区/
 * 底部 Tab 栏/软键盘裁掉**。
 *
 * 断言的是**几何不变量**，且安全区/底栏的期望值在这里**用字面量独立表达**
 * （不复用实现常量），这样实现里把 120rpx / 176rpx 预留改成 0 时用例会变红，
 * 而不是跟着实现一起放水。
 */

const EPS = 1e-6
/** 与实现无关的期望口径（rpx）：顶部让开状态栏+自绘导航、底部让开自绘 Tab 栏、左右留边。 */
const TOP_RPX = 120
const BOTTOM_RESERVE_RPX = 176
const MARGIN_RPX = 24
/** 入口图标直径固定 116rpx（展开只是内层 scale(1.12)，锚点尺寸不变）。 */
const ENTRY_RPX = 116

type Icon = { left: number; top: number; size: number }

const rpx = (value: number, winW: number) => (value * winW) / 750

function withinViewport(rect: PanelRect, winW: number, winH: number): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.left >= -EPS &&
    rect.top >= -EPS &&
    rect.left + rect.width <= winW + EPS &&
    rect.top + rect.height <= winH + EPS
  )
}

/** 面板必须在安全区内：顶边让开「状态栏+导航」，底边让开「Tab 栏+底部安全区」。 */
function withinSafeBox(
  rect: PanelRect,
  winW: number,
  winH: number,
  safeTop: number,
  safeBottom: number,
): boolean {
  const topBound = safeTop + rpx(TOP_RPX, winW)
  const bottomBound = winH - (safeBottom + rpx(BOTTOM_RESERVE_RPX, winW))
  return rect.top >= topBound - EPS && rect.top + rect.height <= bottomBound + EPS
}

/** 竖向是否与图标相交；false = 竖向完全在图标上方或下方，两个矩形必不相交。 */
function verticallyOverlaps(rect: PanelRect, icon: Icon): boolean {
  return rect.top < icon.top + icon.size && rect.top + rect.height > icon.top
}

/** 四角图标锚点：边距沿用 AssistantEntry.clampPos（左右 8px、顶部让开安全区、底部让开 176rpx）。 */
function cornerIcons(
  winW: number,
  winH: number,
  safeTop: number,
  size: number,
): Record<string, Icon> {
  const bottomTop = winH - rpx(BOTTOM_RESERVE_RPX, winW) - size
  return {
    topLeft: { left: 8, top: safeTop + 8, size },
    topRight: { left: winW - 8 - size, top: safeTop + 8, size },
    bottomLeft: { left: 8, top: bottomTop, size },
    bottomRight: { left: winW - 8 - size, top: bottomTop, size },
  }
}

describe('computePanelRect：多屏宽 × 两档图标尺寸 × 四角 × 有无键盘', () => {
  for (const winW of [320, 375, 414]) {
    const winH = 812
    const safeTop = 44
    const safeBottom = 34
    for (const [tier, sizeRpx] of [['图标', ENTRY_RPX]] as const) {
      const icons = cornerIcons(winW, winH, safeTop, rpx(sizeRpx, winW))
      for (const [corner, icon] of Object.entries(icons)) {
        for (const keyboard of [0, 300]) {
          test(`w=${winW} ${tier} ${corner} kbd=${keyboard}：不遮挡图标、落在安全区内`, () => {
            const rect = computePanelRect(icon, winW, winH, safeTop, safeBottom, keyboard)
            expect(withinViewport(rect, winW, winH)).toBe(true)
            expect(withinSafeBox(rect, winW, winH, safeTop, safeBottom)).toBe(true)
            expect(verticallyOverlaps(rect, icon)).toBe(false)
            // 键盘弹起时底边不能落到键盘下方（键盘顶 = winH - keyboard）
            expect(rect.top + rect.height).toBeLessThanOrEqual(winH - keyboard + EPS)
          })
        }
      }
    }
  }
})

describe('computePanelRect：自适应方向', () => {
  const winW = 375
  const winH = 812
  const safeTop = 44
  const safeBottom = 34
  const icons = cornerIcons(winW, winH, safeTop, rpx(ENTRY_RPX, winW))

  test('图标在上方 → 面板放到图标下沿之下', () => {
    const rect = computePanelRect(icons.topLeft, winW, winH, safeTop, safeBottom, 0)
    expect(rect.top).toBeGreaterThanOrEqual(icons.topLeft.top + icons.topLeft.size - EPS)
  })

  test('图标在下方 → 面板放到图标上沿之上', () => {
    const rect = computePanelRect(icons.bottomLeft, winW, winH, safeTop, safeBottom, 0)
    expect(rect.top + rect.height).toBeLessThanOrEqual(icons.bottomLeft.top + EPS)
  })

  test('水平居中、左右留白相等（与图标在左/右无关）', () => {
    const margin = rpx(MARGIN_RPX, winW)
    for (const icon of [icons.topLeft, icons.topRight]) {
      const rect = computePanelRect(icon, winW, winH, safeTop, safeBottom, 0)
      const leftGap = rect.left
      const rightGap = winW - (rect.left + rect.width)
      expect(leftGap).toBeCloseTo(rightGap, 5) // 左右等宽
      expect(leftGap).toBeGreaterThanOrEqual(margin - EPS) // 不贴边
      expect(rect.left + rect.width / 2).toBeCloseTo(winW / 2, 5) // 居中
    }
  })
})

describe('computePanelRect：边界与退化', () => {
  const safeTop = 44
  const safeBottom = 34

  test('图标接近屏幕中部时仍不遮挡且不出界（竖屏大屏）', () => {
    const winW = 375
    const winH = 812
    const icon: Icon = {
      left: winW / 2 - 44,
      top: winH / 2 - 44,
      size: rpx(ENTRY_RPX, winW),
    }
    const rect = computePanelRect(icon, winW, winH, safeTop, safeBottom, 0)
    expect(withinViewport(rect, winW, winH)).toBe(true)
    expect(verticallyOverlaps(rect, icon)).toBe(false)
  })

  test('默认右下角图标 + 键盘：面板底边不落在键盘下方（P0 回归）', () => {
    const winW = 375
    const winH = 812
    const icon = cornerIcons(winW, winH, safeTop, rpx(ENTRY_RPX, winW)).bottomRight
    const rect = computePanelRect(icon, winW, winH, safeTop, safeBottom, 300)
    expect(rect.top + rect.height).toBeLessThanOrEqual(winH - 300 + EPS)
    expect(withinViewport(rect, winW, winH)).toBe(true)
  })

  // 小屏 + 键盘 + 图标在中部：键盘压缩了侧向空间，面板宁可变矮也绝不能越过图标上沿。
  for (const [winW, winH, keyboard] of [
    [375, 667, 300],
    [320, 568, 260],
  ] as const) {
    test(`小屏 ${winW}×${winH} 中部图标 + 键盘 ${keyboard}：不覆盖图标且不落键盘下`, () => {
      const size = rpx(ENTRY_RPX, winW)
      const icon: Icon = { left: winW / 2 - size / 2, top: winH / 2 - size / 2, size }
      const rect = computePanelRect(icon, winW, winH, safeTop, safeBottom, keyboard)
      expect(withinViewport(rect, winW, winH)).toBe(true)
      expect(verticallyOverlaps(rect, icon)).toBe(false)
      expect(rect.top + rect.height).toBeLessThanOrEqual(winH - keyboard + EPS)
    })
  }

  test('极端退化视口（横屏 + 大键盘）：绝不覆盖图标、不越出屏幕（允许不可见）', () => {
    const landscapeW = 812
    const landscapeH = 375
    const icon: Icon = { left: 500, top: 100, size: rpx(ENTRY_RPX, landscapeW) }
    const rect = computePanelRect(icon, landscapeW, landscapeH, safeTop, safeBottom, 200)
    expect(rect.height).toBeGreaterThanOrEqual(0)
    expect(rect.left).toBeGreaterThanOrEqual(-EPS)
    expect(rect.top).toBeGreaterThanOrEqual(-EPS)
    expect(rect.left + rect.width).toBeLessThanOrEqual(landscapeW + EPS)
    expect(rect.top + rect.height).toBeLessThanOrEqual(landscapeH + EPS)
    // 只要有可见高度，就不能与图标相交。
    if (rect.height > 0) expect(verticallyOverlaps(rect, icon)).toBe(false)
  })
})
