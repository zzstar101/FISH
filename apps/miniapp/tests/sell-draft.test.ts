import { describe, expect, test } from 'bun:test'
import { AiListingDraftResponseSchema } from '@fish/contracts/ai/schema'
import {
  applyDraft,
  decideModelPrice,
  draftButtonState,
  draftFailureMessage,
  mergeAiFields,
} from '../src/pages/sell/draft'

describe('自动识别回填（#735 / 只填空字段）', () => {
  test('空表单：四个字段都填并标出 AI 生成', () => {
    const applied = applyDraft(
      { title: '', description: '', category: null, condition: 'LIKE_NEW' },
      {
        title: '罗技 K380 无线键盘',
        description: '九成新，配件齐全',
        category: 'DIGITAL',
        condition: 'LIKE_NEW',
      },
    )

    expect(applied.state).toEqual({
      title: '罗技 K380 无线键盘',
      description: '九成新，配件齐全',
      category: 'DIGITAL',
      condition: 'LIKE_NEW',
    })
    expect(applied.aiFields).toEqual(['title', 'description', 'category', 'condition'])
  })

  test('已有内容不覆盖：只填空字段', () => {
    const applied = applyDraft(
      { title: '旧标题', description: '旧描述', category: 'BOOKS', condition: 'GOOD' },
      {
        title: '新标题',
        description: '新描述',
        category: 'DIGITAL',
        condition: 'LIKE_NEW',
      },
      { conditionTouched: true },
    )

    expect(applied.state).toEqual({
      title: '旧标题',
      description: '旧描述',
      category: 'BOOKS',
      condition: 'GOOD',
    })
    expect(applied.aiFields).toEqual([])
  })

  test('成色被用户手动选过后不覆盖（默认值不等于空白）', () => {
    const applied = applyDraft(
      { title: '', description: '', category: null, condition: 'FAIR' },
      { condition: 'LIKE_NEW' },
      { conditionTouched: true },
    )

    expect(applied.state.condition).toBe('FAIR')
    expect(applied.aiFields).toEqual([])
  })

  test('只写回响应里出现的空白字段', () => {
    const applied = applyDraft(
      { title: '', description: '旧描述', category: null, condition: 'LIKE_NEW' },
      { title: '新标题' },
    )

    expect(applied.state).toEqual({
      title: '新标题',
      description: '旧描述',
      category: null,
      condition: 'LIKE_NEW',
    })
    expect(applied.aiFields).toEqual(['title'])
  })

  test('响应里夹带 priceCents 也会被契约剥离（模型不直接定价格）', () => {
    const parsed = AiListingDraftResponseSchema.parse({
      provider: 'stub',
      fields: { title: '无线键盘', priceCents: 19900, free: true },
    })

    expect(parsed.fields).toEqual({ title: '无线键盘' })
  })

  test('第二次识别只返回部分字段时，旧字段的 AI 角标保留', () => {
    expect(mergeAiFields(['description', 'category'], ['title'])).toEqual([
      'description',
      'category',
      'title',
    ])
    expect(mergeAiFields(['title'], ['title', 'condition'])).toEqual(['title', 'condition'])
  })
})

describe('模型估价是否填入价格', () => {
  test('价格为空、非免费送且有有效估价时填入', () => {
    expect(decideModelPrice({ suggestedPriceCents: 12000, priceEmpty: true, free: false })).toBe(
      12000,
    )
  })

  test('免费送 / 价格已填 / 无有效估价 → 不填', () => {
    expect(
      decideModelPrice({ suggestedPriceCents: 12000, priceEmpty: true, free: true }),
    ).toBeNull()
    expect(
      decideModelPrice({ suggestedPriceCents: 12000, priceEmpty: false, free: false }),
    ).toBeNull()
    expect(
      decideModelPrice({ suggestedPriceCents: undefined, priceEmpty: true, free: false }),
    ).toBeNull()
    expect(decideModelPrice({ suggestedPriceCents: 0, priceEmpty: true, free: false })).toBeNull()
    expect(
      decideModelPrice({ suggestedPriceCents: Number.NaN, priceEmpty: true, free: false }),
    ).toBeNull()
  })
})

describe('自动识别按钮状态（#735）', () => {
  const base = {
    donePhotoCount: 1,
    pendingPhoto: false,
    submitting: false,
    loading: false,
    cooldown: null,
  }

  test('至少一张上传完成的图才可点', () => {
    expect(draftButtonState({ ...base, donePhotoCount: 0 }).disabled).toBe(true)
    expect(draftButtonState(base)).toEqual({ disabled: false, text: '自动识别' })
  })

  test('上传中 / 提交中禁用，识别中显示「识别中…」', () => {
    expect(draftButtonState({ ...base, pendingPhoto: true }).disabled).toBe(true)
    expect(draftButtonState({ ...base, submitting: true }).disabled).toBe(true)
    expect(draftButtonState({ ...base, loading: true })).toEqual({
      disabled: true,
      text: '识别中…',
    })
  })

  test('与 AI 润色共享的 429 冷却：短倒计时 / 粗粒度 / 未知三种文案', () => {
    expect(draftButtonState({ ...base, cooldown: { kind: 'short', secondsLeft: 4 } })).toEqual({
      disabled: true,
      text: '4s',
    })
    expect(draftButtonState({ ...base, cooldown: { kind: 'coarse' } })).toEqual({
      disabled: true,
      text: '今日次数已用完',
    })
    expect(draftButtonState({ ...base, cooldown: { kind: 'unknown' } })).toEqual({
      disabled: true,
      text: '请稍后再试',
    })
  })
})

describe('自动识别失败文案（#735）', () => {
  test('识别失败说识别，不沿用润色的文案', () => {
    expect(draftFailureMessage('AI_TIMEOUT')).toBe('识别超时了，重试一下')
    expect(draftFailureMessage('AI_UPSTREAM_ERROR')).toBe('识别服务暂时不可用，稍后再试')
    expect(draftFailureMessage('AI_NOT_CONFIGURED')).toBe('识别功能暂未开放')
  })

  test('配额文案区分短冷却与当日用完', () => {
    expect(draftFailureMessage('AI_POLISH_QUOTA', 4)).toBe('识别太频繁，4 秒后再试')
    expect(draftFailureMessage('AI_POLISH_QUOTA', 3600)).toBe('今天的识别次数用完了，明天再来')
  })
})
