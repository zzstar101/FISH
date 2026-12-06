import { describe, expect, test } from 'bun:test'
import { RENTAL_DISPUTE_EVIDENCE_RETENTION_DAYS } from '@fish/contracts/rentals/disputes'
import {
  RENTAL_DISPUTE_STATUS_META,
  RENTAL_DISPUTE_TYPE_META,
  RENTAL_DISPUTE_TYPE_ORDER,
} from '../src/features/rental/disputes-meta'
import { disputeEligible } from '../src/pkg-rental/order-view'

describe('争议类型枚举', () => {
  test('发起页的顺序枚举覆盖契约全部类型，且不重复', () => {
    expect(new Set(RENTAL_DISPUTE_TYPE_ORDER).size).toBe(RENTAL_DISPUTE_TYPE_ORDER.length)
    expect([...RENTAL_DISPUTE_TYPE_ORDER].sort()).toEqual(
      Object.keys(RENTAL_DISPUTE_TYPE_META).sort(),
    )
  })

  test('每种类型都有非空 label / hint / placeholder', () => {
    for (const type of RENTAL_DISPUTE_TYPE_ORDER) {
      const meta = RENTAL_DISPUTE_TYPE_META[type]
      expect(meta.label.length).toBeGreaterThan(0)
      expect(meta.hint.length).toBeGreaterThan(0)
      expect(meta.placeholder.length).toBeGreaterThan(0)
    }
  })

  test('状态枚举三种都有文案与基调', () => {
    expect(RENTAL_DISPUTE_STATUS_META.PENDING.tone).toBe('warn')
    expect(RENTAL_DISPUTE_STATUS_META.RESOLVED.tone).toBe('ok')
    expect(RENTAL_DISPUTE_STATUS_META.WITHDRAWN.tone).toBe('off')
  })

  test('证据保留期是 M0 冻结的 90 天', () => {
    expect(RENTAL_DISPUTE_EVIDENCE_RETENTION_DAYS).toBe(90)
  })
})

describe('订单内申诉入口', () => {
  test('disputeEligible 的判据：有履约事实即可，含单方取物的 ACCEPTED', () => {
    const base = {
      id: 'rno_x',
      listingId: 'lst_x',
      title: 't',
      ownerId: 'usr_a',
      renterId: 'usr_b',
      role: 'renter' as const,
      startDate: '2026-12-01',
      endDateExclusive: '2026-12-03',
      rentCents: 100,
      terms: {
        termsVersion: 1,
        dailyPriceCents: 100,
        depositCents: 0,
        rules: null,
        minDays: 1,
        maxDays: 30,
      },
      currentTerms: null,
      expiresAt: '2026-12-01T00:00:00.000Z',
      requestExpired: false,
      createdAt: '2026-11-30T00:00:00.000Z',
      acceptedAt: '2026-11-30T00:00:00.000Z',
      canCancel: false,
    }
    expect(disputeEligible({ ...base, status: 'COMPLETED' })).toBe(true)
    expect(disputeEligible({ ...base, status: 'IN_USE' })).toBe(true)
    expect(disputeEligible({ ...base, status: 'ACCEPTED', canCancel: false })).toBe(true)
    expect(disputeEligible({ ...base, status: 'ACCEPTED', canCancel: true })).toBe(false)
    expect(disputeEligible({ ...base, status: 'REQUESTED', canCancel: false })).toBe(false)
    expect(disputeEligible({ ...base, status: 'CANCELLED', canCancel: false })).toBe(false)
    expect(disputeEligible({ ...base, status: 'EXPIRED', canCancel: false })).toBe(false)
  })
})
