import { describe, expect, test } from 'bun:test'
import {
  BAR_GAP_RPX,
  resolveBottomInset,
  resolveBottomReserveStyles,
} from '../src/pkg-social/pages/conversation/view'

describe('底座让高的纯函数（#577）', () => {
  const idleInset = [0, -1, Number.NaN]

  test('收起态整段不内联：安全区交给 scss，不能返回 0px', () => {
    for (const bottomInset of idleInset) {
      const style = resolveBottomReserveStyles(bottomInset)
      expect(style.bottom).toBeUndefined()
      expect(style.bar).toBeUndefined()
    }
  })

  test('占用态：底座安全区清零，输入栏下内边距 = 占位 + 基础间距', () => {
    const style = resolveBottomReserveStyles(280)
    expect(style.bottom).toEqual({ paddingBottom: '0px' })
    expect(style.bar).toEqual({ paddingBottom: `calc(280px + ${BAR_GAP_RPX}rpx)` })
  })

  test('占用态不叠安全区：内联值里不出现 env（键盘高度已经盖住了 home indicator）', () => {
    for (const bottomInset of [236, 280, 300]) {
      const style = resolveBottomReserveStyles(bottomInset)
      expect(style.bottom?.paddingBottom).not.toContain('env(')
      expect(style.bar?.paddingBottom).not.toContain('env(')
    }
  })

  test('让高样式只由占位高度决定：同一个占位就是同一份样式（与谁占用无关）', () => {
    const keyboardUp = resolveBottomInset({
      panelOpen: false,
      keyboardHeight: 280,
      panelHeight: 97,
    })
    const panelOpen = resolveBottomInset({ panelOpen: true, keyboardHeight: 0, panelHeight: 97 })
    expect(keyboardUp).toBe(280)
    expect(panelOpen).toBe(97)
    expect(resolveBottomReserveStyles(keyboardUp)).toEqual(resolveBottomReserveStyles(280))
    expect(resolveBottomReserveStyles(panelOpen)).toEqual(resolveBottomReserveStyles(97))
    expect(keyboardUp - panelOpen).toBe(183)
  })

  test('占位越大，让出的下内边距越大（单调，不出现反向两拍）', () => {
    const pad = (bottomInset: number) =>
      Number(
        /calc\((\d+(?:\.\d+)?)px/.exec(
          resolveBottomReserveStyles(bottomInset).bar?.paddingBottom ?? '',
        )?.[1],
      )
    const insets = [16, 60, 180, 236, 280, 300]
    const pads = insets.map(pad)
    for (let i = 1; i < pads.length; i += 1) {
      expect(pads[i]).toBeGreaterThan(pads[i - 1])
    }
  })
})
