import type { AssistantIconAnchor } from '@/components/assistant-entry'

/**
 * 聊天面板自适应避让的**纯几何计算**（单位 px）。抽成纯函数便于单测
 * （先例 `tests/conversation-keyboard-panel-geometry.test.ts`）：组件只负责把
 * `Taro.getWindowInfo()` 的量喂进来、把结果套成内联样式。
 *
 * 设计：把面板放到圆形悬浮窗的**对侧**——
 * - 竖向：取图标上方/下方空间更大的一侧，面板整块落在图标上沿之上或下沿之下，
 *   因此无论图标在哪个角落都不会压住它；
 * - 横向：**水平居中、左右留白相等**；
 * - 上下左右都被安全区 / Tab 栏 / 键盘收紧，面板不会被屏幕边缘或键盘裁掉。
 * 「我的」页没有悬浮窗（不传 iconRect）时不走本函数，用样式表里的默认位置。
 */
export type PanelRect = { left: number; top: number; width: number; height: number }

export const PANEL_MARGIN_RPX = 24
export const PANEL_GAP_RPX = 24
export const PANEL_TOP_RPX = 120
export const PANEL_BOTTOM_RESERVE_RPX = 176
/** 面板宽度上限（rpx）：600rpx = 屏宽 80%，让「横向贴对侧」真正产生可见位移。 */
export const PANEL_MAX_WIDTH_RPX = 600
export const PANEL_MAX_HEIGHT_RPX = 1040

export function computePanelRect(
  icon: AssistantIconAnchor,
  winW: number,
  winH: number,
  safeTop: number,
  safeBottom: number,
  keyboardHeight: number,
): PanelRect {
  const rpx = (value: number) => (value * winW) / 750
  const margin = rpx(PANEL_MARGIN_RPX)
  const gap = rpx(PANEL_GAP_RPX)
  // 顶部让开状态栏与自绘导航；底部让开 Tab 栏，键盘弹起时抬到键盘之上。
  const topInset = safeTop + rpx(PANEL_TOP_RPX)
  const bottomInset = Math.max(safeBottom + rpx(PANEL_BOTTOM_RESERVE_RPX), keyboardHeight + gap)
  // 键盘 / 底栏一起把「可视区底部」抬高。**两个放置分支都必须以它为下界**：
  // 否则图标在下方（面板放到图标上方）时下界贴着图标上沿，底部会越过键盘被盖住。
  const viewportBottom = winH - bottomInset

  const iconBottom = icon.top + icon.size

  // 竖向：选图标上方/下方空间更大的一侧，保证整块面板都在图标之外（不压图标）。
  const belowSpace = viewportBottom - (iconBottom + gap)
  const aboveSpace = icon.top - gap - topInset
  const placeBelow = belowSpace >= aboveSpace
  const availTop = placeBelow ? iconBottom + gap : topInset
  const availBottom = placeBelow ? viewportBottom : Math.min(icon.top - gap, viewportBottom)
  // 高度严格不超过所选一侧的可用空间：**绝不为了凑高度越过图标**（宁可面板变矮、
  // 甚至极端退化视口下不显示，也不压住图标）。常规竖屏下侧向空间充足，不受影响。
  const sideSpan = Math.max(0, availBottom - availTop)
  const height = Math.min(sideSpan, rpx(PANEL_MAX_HEIGHT_RPX))

  // 横向：水平居中、左右留白相等（需求：展开后左右等宽）。
  const width = Math.min(winW - margin * 2, rpx(PANEL_MAX_WIDTH_RPX))
  const left = (winW - width) / 2

  // 竖向贴图标那一侧：下方则顶边贴着图标下沿，上方则底边贴着图标上沿。
  let top = placeBelow ? availTop : availBottom - height
  if (top < topInset) top = topInset
  if (top + height > viewportBottom) top = Math.max(topInset, viewportBottom - height)

  return { left, top, width, height }
}
