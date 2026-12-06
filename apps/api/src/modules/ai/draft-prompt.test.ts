import { describe, expect, test } from 'bun:test'
import { buildDraftPrompt, DRAFT_PROMPT_VERSION } from './draft-prompt'

describe('图片识别草稿 prompt', () => {
  test('版本号随口径升级', () => {
    expect(DRAFT_PROMPT_VERSION).toBe('2026-12-06-v4')
  })

  test('字段白名单包含价格估价与理由；禁止把价格写成文本', () => {
    const { system } = buildDraftPrompt()
    expect(system).toContain('suggestedPriceCents')
    expect(system).toContain('suggestedPriceReason')
    expect(system).toContain('只能用 suggestedPriceCents 数字字段')
  })

  test('无原价：估价只按图片与常识', () => {
    const { system } = buildDraftPrompt()
    expect(system).toContain('用户没有提供原价')
    expect(system).not.toContain('不得超过原价')
  })

  test('有原价：以原价为上限参考，且回显金额', () => {
    const { system } = buildDraftPrompt({ originalPriceCents: 20000 })
    expect(system).toContain('原价是 20000 分')
    expect(system).toContain('¥200.00')
    expect(system).toContain('不得超过原价')
  })

  test('描述要求自然成段，禁止模板栏目', () => {
    const { system } = buildDraftPrompt()
    expect(system).toContain('自然通顺中文')
    expect(system).toContain('禁止使用【物品】')
    expect(system).not.toContain('每段一行')
  })

  test('示例不含被多转义的字面量反斜杠 n', () => {
    const { system } = buildDraftPrompt()
    expect(system).not.toContain('\\n')
  })
})
