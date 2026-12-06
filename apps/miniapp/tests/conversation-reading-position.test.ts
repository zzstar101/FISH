import { describe, expect, test } from 'bun:test'
import { resolveScrollTarget } from '../src/pkg-social/pages/conversation/view'

describe('resolveScrollTarget —— 尾行锚点只在「跟随最新」时下发（#633）', () => {
  const tail = 'conv-tail-e-42-a'

  test('贴着底：指向尾行锚点，新消息照旧跟随到底（#540 的行为不变）', () => {
    expect(resolveScrollTarget({ jumpTarget: null, tailAnchorId: tail, stickToBottom: true })).toBe(
      tail,
    )
  })

  test('翻历史：什么都不指 —— 属性值不变，原生层不重滚，阅读位置留在原地', () => {
    expect(
      resolveScrollTarget({ jumpTarget: null, tailAnchorId: tail, stickToBottom: false }),
    ).toBe('')
  })

  test('摘引跳转优先于贴底判据：翻着历史点摘引照样跳过去（#540）', () => {
    expect(
      resolveScrollTarget({ jumpTarget: 'e-3', tailAnchorId: tail, stickToBottom: false }),
    ).toBe('e-3')
  })

  test('摘引跳转优先于跟随：贴着底点摘引同样跳到被引用那条（#540）', () => {
    expect(
      resolveScrollTarget({ jumpTarget: 'e-3', tailAnchorId: tail, stickToBottom: true }),
    ).toBe('e-3')
  })

  test('空会话（没有尾行）：两种贴底态都不指，与改前一致', () => {
    expect(resolveScrollTarget({ jumpTarget: null, tailAnchorId: '', stickToBottom: true })).toBe(
      '',
    )
    expect(resolveScrollTarget({ jumpTarget: null, tailAnchorId: '', stickToBottom: false })).toBe(
      '',
    )
  })
})
