import { describe, expect, test } from 'bun:test'
import { wantsLabel } from '../src/components/product-card/wants-label'

describe('wantsLabel（「N 人想要」的渲染判据）', () => {
  test('拿到真数就画', () => {
    expect(wantsLabel(7)).toBe('7人想要')
  })

  test('0 是真数：0 表示"没人收藏"，不是"没有这个数"', () => {
    expect(wantsLabel(0)).toBe('0人想要')
  })

  test('null（契约里"没有这个计数"的表示法）不画', () => {
    expect(wantsLabel(null)).toBeNull()
  })

  test('undefined 不画，绝不能漏成「undefined人想要」', () => {
    expect(wantsLabel(undefined)).toBeNull()
  })

  test('NaN / Infinity 同样不画，而不是漏成「NaN人想要」', () => {
    expect(wantsLabel(Number.NaN)).toBeNull()
    expect(wantsLabel(Number.POSITIVE_INFINITY)).toBeNull()
  })
})
