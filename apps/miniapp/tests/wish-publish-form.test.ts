import { describe, expect, test } from 'bun:test'
import { validateWishForm } from '../src/pkg-social/pages/wish-publish/form'

describe('许愿发布填写反馈', () => {
  test('最低价可以留空，最高价和关键词分别反馈', () => {
    expect(validateWishForm(' ', '', '').errors).toEqual({
      title: '关键词需要 2–30 个字',
      budgetMax: '请填写最高价',
    })
    expect(validateWishForm('！？', '', '100').errors.title).toContain('标点')
  })

  test('只标出写错的金额', () => {
    expect(validateWishForm('键盘', '20', '10').errors).toEqual({
      budgetMax: '最高价不能低于最低价',
    })
    expect(validateWishForm('键盘', '10.5', '20').errors).toEqual({
      budgetMin: '最低价需为 0 或正整数',
    })
    for (const value of ['0', '1e3', '-1', '1.2', '9007199254740991']) {
      expect(validateWishForm('键盘', '0', value).errors.budgetMax).toBeDefined()
    }
  })

  test('关键词去空格转小写，元转分，允许固定预算', () => {
    expect(validateWishForm('  iPad Air  ', '', '1500')).toEqual({
      keyword: 'ipad air',
      budgetMinCents: 0,
      budgetMaxCents: 150000,
      errors: {},
    })
    expect(validateWishForm('键盘', '100', '100').errors).toEqual({})
  })
})
