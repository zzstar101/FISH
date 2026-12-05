import { describe, expect, test } from 'bun:test'
import {
  canBookRental,
  rentalCalendarDateIntent,
  rentalTopNotice,
} from '../src/pkg-rental/pages/rental-detail/state'

describe('出租详情预约判定与顶部状态文案', () => {
  test('非出租人视角下 moderationStatus 为 null 或 APPROVED 允许预约，其余拒绝分支全部拦截', () => {
    const base = {
      isOwner: false,
      entryEnabled: true,
      status: 'ACTIVE' as const,
      moderationStatus: null as 'APPROVED' | 'REVIEW' | 'BLOCKED' | null,
      governanceDelisted: false,
    }
    expect(canBookRental(base)).toBe(true)
    expect(canBookRental({ ...base, moderationStatus: 'APPROVED' })).toBe(true)
    expect(canBookRental({ ...base, isOwner: true, moderationStatus: 'APPROVED' })).toBe(false)
    expect(canBookRental({ ...base, entryEnabled: false })).toBe(false)
    expect(canBookRental({ ...base, status: 'OFFLINE' })).toBe(false)
    expect(canBookRental({ ...base, moderationStatus: 'REVIEW' })).toBe(false)
    expect(canBookRental({ ...base, moderationStatus: 'BLOCKED' })).toBe(false)
    expect(canBookRental({ ...base, governanceDelisted: true })).toBe(false)
  })

  test('顶部状态条按治理下架 → 审核中 → 未过审 → 已下架与底栏对齐', () => {
    expect(
      rentalTopNotice({
        status: 'OFFLINE',
        moderationStatus: 'REVIEW',
        governanceDelisted: true,
      }),
    ).toBe('已被平台下架，请联系客服')

    expect(
      rentalTopNotice({
        status: 'OFFLINE',
        moderationStatus: 'REVIEW',
        governanceDelisted: false,
      }),
    ).toBe('审核中，通过后自动公开')

    expect(
      rentalTopNotice({
        status: 'OFFLINE',
        moderationStatus: 'BLOCKED',
        governanceDelisted: false,
      }),
    ).toBe('未通过审核，暂不可上架')

    expect(
      rentalTopNotice({
        status: 'OFFLINE',
        moderationStatus: 'APPROVED',
        governanceDelisted: false,
      }),
    ).toBe('当前已下架，其他用户看不到这件出租')

    expect(
      rentalTopNotice({
        status: 'ACTIVE',
        moderationStatus: null,
        governanceDelisted: false,
      }),
    ).toBeNull()
  })
})

test('页内日历优先调整合法归还日，保留已选取物日', () => {
  const day = { selectingEnd: true, embedded: true, validStart: true, validReturn: true }
  expect(rentalCalendarDateIntent(day)).toBe('return')
  expect(rentalCalendarDateIntent({ ...day, validReturn: false })).toBe('pickup')
  expect(rentalCalendarDateIntent({ ...day, validReturn: false, embedded: false })).toBeNull()
})
