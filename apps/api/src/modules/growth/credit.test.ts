import { expect, test } from 'bun:test'
import { computeTier, deriveCredit, goodRate, isFeaturedSeller } from '@fish/db/growth/credit'

test('认证锁定和五档 EXP 阈值', () => {
  expect(computeTier('UNVERIFIED', 3000)).toBe(1)
  for (const [exp, tier] of [
    [0, 2],
    [249, 2],
    [250, 3],
    [599, 3],
    [600, 4],
    [1299, 4],
    [1300, 5],
    [2499, 5],
    [2500, 6],
  ] as const) {
    expect(computeTier('VERIFIED', exp)).toBe(tier)
  }
})

test('信用六档、样本门槛和名仕严选', () => {
  const level = (completedTradeCount: number, faultCancelCount = 0, upheldDisputeCount = 0) =>
    deriveCredit({ completedTradeCount, faultCancelCount, upheldDisputeCount }, 'VERIFIED', false)

  expect(level(2)).toEqual({ creditLevel: 'NEW', fulfillmentRateBp: null })
  expect(level(2, 1)).toEqual({ creditLevel: 'NORMAL', fulfillmentRateBp: 6667 })
  expect(level(3).creditLevel).toBe('GOOD')
  expect(level(19, 1).creditLevel).toBe('HIGH')
  expect(level(49, 1).creditLevel).toBe('EXCELLENT')
  expect(level(49, 0, 1).creditLevel).toBe('HIGH')
  expect(
    deriveCredit(
      { completedTradeCount: 50, faultCancelCount: 0, upheldDisputeCount: 0 },
      'VERIFIED',
      true,
    ).creditLevel,
  ).toBe('RESTRICTED')
  expect(
    deriveCredit(
      { completedTradeCount: 3, faultCancelCount: 0, upheldDisputeCount: 0 },
      'UNVERIFIED',
      false,
    ).creditLevel,
  ).toBe('NORMAL')
  expect(goodRate(2, 2)).toBeNull()
  expect(goodRate(2, 3)).toBe(67)
  expect(isFeaturedSeller(4, 'EXCELLENT')).toBe(false)
  expect(isFeaturedSeller(6, 'RESTRICTED')).toBe(false)
  expect(isFeaturedSeller(5, 'HIGH')).toBe(true)
})
