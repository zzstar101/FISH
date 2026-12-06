import { describe, expect, test } from 'bun:test'

import {
  isPanelDismissTap,
  PANEL_DISMISS_TAP_SLOP_PX,
} from '../src/pkg-social/pages/conversation/view'

describe('会话页「+」面板点外部收起（#541/#597）', () => {
  test('点击与拖动的分界（纯函数）：位移超阈值就是滚动，不收起面板', () => {
    const at = (x: number, y: number) => ({ x, y })
    expect(isPanelDismissTap(null, at(10, 10))).toBe(false)
    expect(isPanelDismissTap(at(10, 10), null)).toBe(false)
    expect(isPanelDismissTap(at(Number.NaN, 10), at(10, 10))).toBe(false)
    expect(isPanelDismissTap(at(10, 10), at(Number.NaN, Number.NaN))).toBe(false)
    expect(isPanelDismissTap(at(120, 400), at(120, 400))).toBe(true)
    expect(isPanelDismissTap(at(120, 400), at(120 + PANEL_DISMISS_TAP_SLOP_PX, 400))).toBe(true)
    expect(isPanelDismissTap(at(120, 400), at(120, 400 - PANEL_DISMISS_TAP_SLOP_PX))).toBe(true)
    expect(isPanelDismissTap(at(120, 400), at(120, 400 - PANEL_DISMISS_TAP_SLOP_PX - 1))).toBe(
      false,
    )
    expect(isPanelDismissTap(at(120, 400), at(120, 200))).toBe(false)
    expect(isPanelDismissTap(at(120, 400), at(120 + PANEL_DISMISS_TAP_SLOP_PX + 1, 400))).toBe(
      false,
    )
  })
})
