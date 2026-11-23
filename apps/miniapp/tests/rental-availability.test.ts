import { expect, test } from 'bun:test'
import type { RentalAvailability } from '@fish/contracts/rentals/orders'
import {
  availableReturns,
  pickupMonthQuery,
} from '../src/pkg-rental/pages/rental-detail/availability'

const snapshot: RentalAvailability = {
  today: '2026-11-24',
  occupiedDates: ['2026-11-27', '2026-11-28'],
  terms: {
    minDays: 2,
    maxDays: 4,
    dailyPriceCents: 2800,
    depositCents: 30000,
    termsVersion: 1,
    rules: null,
  },
}

test('档期只允许足够的连续空闲日，归还日可以是下一笔租赁的取物日', () => {
  const starts = availableReturns(snapshot, '2026-11-23', '2026-12-05', '2026-12-05')

  expect(starts.has('2026-11-23')).toBe(false)
  expect(starts.get('2026-11-25')).toEqual({
    earliest: '2026-11-27',
    latest: '2026-11-27',
  })
  expect(starts.has('2026-11-26')).toBe(false)
  expect(starts.has('2026-11-27')).toBe(false)
  expect(starts.get('2026-11-29')?.latest).toBe('2026-12-03')
  expect(starts.get('2026-12-03')?.latest).toBe('2026-12-05')
  expect(starts.has('2026-12-04')).toBe(false)
})

test('最后一天仍可取物，归还日可以跨出取物窗口', () => {
  const starts = availableReturns(
    {
      ...snapshot,
      occupiedDates: ['2026-11-24'],
      terms: { ...snapshot.terms, minDays: 90, maxDays: 90 },
    },
    '2026-11-24',
    '2027-02-22',
    '2027-05-22',
  )

  expect(starts.get('2026-11-25')?.earliest).toBe('2027-02-23')
  expect(starts.get('2027-02-21')?.latest).toBe('2027-05-22')
  expect(starts.has('2027-02-22')).toBe(false)
})

test('翻到三个月后的取物月份仍能选择该月最后一天，并租满最长租期', () => {
  const { windowStart, firstQueryEnd, pickupEnd, windowEnd } = pickupMonthQuery('2027-04-01')
  expect({ windowStart, firstQueryEnd, pickupEnd, windowEnd }).toEqual({
    windowStart: '2027-04-01',
    firstQueryEnd: '2027-06-30',
    pickupEnd: '2027-05-01',
    windowEnd: '2027-07-29',
  })
  const starts = availableReturns(
    { ...snapshot, terms: { ...snapshot.terms, minDays: 90, maxDays: 90 } },
    windowStart,
    pickupEnd,
    windowEnd,
  )
  expect(starts.get('2027-04-30')).toEqual({ earliest: windowEnd, latest: windowEnd })
})

test('取物日期以服务端的北京时间为准，月查询覆盖当天之前的日期', () => {
  const { windowStart, pickupEnd, windowEnd } = pickupMonthQuery('2026-11-01')
  const starts = availableReturns(snapshot, windowStart, pickupEnd, windowEnd)
  expect(windowStart).toBe('2026-11-01')
  expect(starts.has('2026-11-23')).toBe(false)
  expect(starts.has('2026-11-24')).toBe(true)
})
