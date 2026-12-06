import { describe, expect, test } from 'bun:test'
import { applyRentalDraft } from '../src/pkg-rental/pages/rental-publish/form'

describe('出租页 AI 识别回填（只填空字段）', () => {
  test('空表单：标题/描述/成色都填', () => {
    const applied = applyRentalDraft(
      { title: '', description: '', condition: 'GOOD' },
      { title: 'iPad Air 5 出租', description: '九成新，含保护壳', condition: 'LIKE_NEW' },
    )
    expect(applied.state).toEqual({
      title: 'iPad Air 5 出租',
      description: '九成新，含保护壳',
      condition: 'LIKE_NEW',
    })
    expect(applied.filled).toEqual(['title', 'description', 'condition'])
  })

  test('已有内容不覆盖', () => {
    const applied = applyRentalDraft(
      { title: '旧标题', description: '旧描述', condition: 'FAIR' },
      { title: '新标题', description: '新描述', condition: 'LIKE_NEW' },
      { conditionTouched: true },
    )
    expect(applied.state).toEqual({ title: '旧标题', description: '旧描述', condition: 'FAIR' })
    expect(applied.filled).toEqual([])
  })

  test('成色手动选过后不覆盖', () => {
    const applied = applyRentalDraft(
      { title: '', description: '', condition: 'FAIR' },
      { condition: 'LIKE_NEW' },
      { conditionTouched: true },
    )
    expect(applied.state.condition).toBe('FAIR')
    expect(applied.filled).toEqual([])
  })
})
