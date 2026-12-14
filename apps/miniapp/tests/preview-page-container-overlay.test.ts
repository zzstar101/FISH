import { describe, expect, test } from 'bun:test'

/**
 * 预览桩 `PageContainer` 的遮罩点击规则（PR #809 评审）。
 *
 * 被钉的事实：**点容器空白处要转发 `onClickOverlay`，点弹层内容不转发**。
 * 真机里 PageContainer 自己铺一层遮罩节点；预览桩把 children 直接铺满容器，
 * 没有独立遮罩，只能按「事件目标 === 容器本身」来判定。本仓没有 jsdom，
 * 所以规则抽成了纯函数 `isOverlayTap`，这里直接钉它，不依赖 DOM。
 */

const { isOverlayTap } = await import('../preview/taro-web-stub')

describe('预览 PageContainer 遮罩点击', () => {
  test('点在容器本身（空白/遮罩）→ 视为点遮罩', () => {
    const node = {}
    expect(isOverlayTap(node, node)).toBe(true)
  })

  test('点在弹层内容（子节点）→ 不视为点遮罩', () => {
    expect(isOverlayTap({}, {})).toBe(false)
  })

  test('没有事件目标 → 不误判为点遮罩', () => {
    expect(isOverlayTap(null, {})).toBe(false)
  })
})
