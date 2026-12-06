import { describe, expect, test } from 'bun:test'
import { expandTerms, rankCandidates, scoreCandidate } from './retrieval'

describe('expandTerms', () => {
  test('简称展开成全称（高数 → 高等数学）', () => {
    const terms = expandTerms('高数')
    expect(terms).toContain('高数')
    expect(terms).toContain('高等数学')
  })

  test('核心词包含简称时也展开（高数教材）', () => {
    const terms = expandTerms('高数教材')
    expect(terms).toContain('高等数学')
    expect(terms).toContain('课本')
  })

  test('概念词展开成品类（零食）', () => {
    const terms = expandTerms('零食')
    expect(terms).toContain('薯片')
    expect(terms).toContain('辣条')
  })

  test('复合词把命中的键本身也带上（旧教材 → 教材）', () => {
    const terms = expandTerms('旧教材')
    expect(terms).toContain('教材')
    expect(terms).toContain('课本')
  })

  test('核心词包含概念键时展开（机械键盘含「键盘」）', () => {
    expect(expandTerms('机械键盘')).toEqual(['机械键盘', '键盘', '无线键盘'])
  })

  test('复合词带上词尾品类名（二手相机 → 相机）', () => {
    expect(expandTerms('二手相机')).toContain('相机')
  })

  test('词尾不是已知品类时不截尾展开，免得造出噪声词（自行车 → 行车）', () => {
    expect(expandTerms('自行车')).not.toContain('行车')
    expect(expandTerms('投影仪')).not.toContain('影仪')
  })
})

describe('scoreCandidate / rankCandidates', () => {
  const now = new Date()

  test('标题命中核心词得分最高，描述命中次之', () => {
    const titleHit = scoreCandidate(
      { title: '同济大学高等数学第七版上册', description: '九成新', createdAt: now },
      expandTerms('高数'),
      '高数',
    )
    const descHit = scoreCandidate(
      { title: '数学教材', description: '高数用的，带习题', createdAt: now },
      expandTerms('高数'),
      '高数',
    )
    expect(titleHit).toBeGreaterThan(descHit)
    expect(descHit).toBeGreaterThan(0)
  })

  test('零命中的候选被剔除，同分按时间倒序', () => {
    const older = { id: 'a', title: '高等数学上册', description: '', createdAt: new Date(1000) }
    const newer = { id: 'b', title: '高等数学下册', description: '', createdAt: new Date(2000) }
    const miss = { id: 'c', title: '英语词典', description: '', createdAt: new Date(3000) }
    const ranked = rankCandidates([older, newer, miss], expandTerms('高数'), '高数', 4)
    expect(ranked.map((item) => item.id)).toEqual(['b', 'a'])
  })
})
