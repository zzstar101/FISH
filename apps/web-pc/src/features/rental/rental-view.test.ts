import { describe, expect, test } from 'bun:test'
import type { RentalOrder } from '@fish/contracts/rentals/orders'
import type { RentalDetail } from '@fish/contracts/rentals/schema'
import {
  formatDailyPrice,
  rentalBookable,
  rentalErrorCopy,
  rentalOrderActions,
  RENTAL_ORDER_STATUS_META,
  rentalTermsChanges,
} from './view'
import { rentalFeedPath } from './api'
import { rentalBookingButtonState } from './components'

/**
 * PC 租赁展示层（#712）。
 *
 * 这些断言守的是票面点名的几件事：
 * 1. 出租不得以**售价语义**渲染（「免费送」是出售文案，0 元日租不能复用它）；
 * 2. 角色动作与服务端状态机同口径（不显示按下去必然 409 的按钮）；
 * 3. 条款变更只比较影响金额/约束的三项（规则文字改动不需要重新确认）。
 */

function order(overrides: Partial<RentalOrder> = {}): RentalOrder {
  const base: RentalOrder = {
    id: 'rno_01a20000000000000000000000',
    listingId: 'lst_01a20000000000000000000000',
    title: '校园投影仪',
    ownerId: 'usr_01a20000000000000000000000',
    renterId: 'usr_01a20000000000000000000001',
    role: 'renter',
    status: 'REQUESTED',
    startDate: '2026-12-01',
    endDateExclusive: '2026-12-04',
    rentCents: 7500,
    terms: {
      termsVersion: 1,
      dailyPriceCents: 2500,
      depositCents: 10000,
      rules: null,
      minDays: 1,
      maxDays: 30,
    },
    currentTerms: null,
    expiresAt: '2026-12-01T02:00:00.000Z',
    requestExpired: false,
    createdAt: '2026-11-30T00:00:00.000Z',
    acceptedAt: null,
    canCancel: false,
  }
  return { ...base, ...overrides }
}

describe('日租价文案', () => {
  test('0 元日租显示 ¥0，不能复用出售的「免费送」', () => {
    expect(formatDailyPrice(0)).toBe('¥0')
    expect(formatDailyPrice(2500)).toBe('¥25')
  })
})

describe('订单动作派生', () => {
  test('出租人在待接单时可接受 / 拒绝；承租人只能撤回', () => {
    expect(rentalOrderActions(order({ role: 'owner' }))).toEqual(['accept', 'reject'])
    expect(rentalOrderActions(order({ role: 'renter' }))).toEqual(['withdraw'])
  })

  test('条款变更时先要求重确认（排在接单之前）', () => {
    const changed = order({
      role: 'owner',
      currentTerms: {
        termsVersion: 2,
        dailyPriceCents: 3000,
        depositCents: 10000,
        rules: null,
        minDays: 1,
        maxDays: 30,
      },
    })
    expect(rentalOrderActions(changed)[0]).toBe('reconfirm')
    expect(rentalOrderActions({ ...changed, role: 'renter' })).toEqual(['reconfirm'])
  })

  test('已接单且可取消时两边都只有取消；首次取物确认后不再给任何动作', () => {
    expect(rentalOrderActions(order({ role: 'owner', status: 'ACCEPTED', canCancel: true }))).toEqual(
      ['cancel'],
    )
    expect(
      rentalOrderActions(order({ role: 'owner', status: 'ACCEPTED', canCancel: false })),
    ).toEqual([])
    expect(rentalOrderActions(order({ status: 'IN_USE', canCancel: false }))).toEqual([])
    expect(rentalOrderActions(order({ status: 'COMPLETED' }))).toEqual([])
  })

  test('每种订单状态都有文案与基调', () => {
    for (const status of Object.keys(RENTAL_ORDER_STATUS_META) as RentalOrder['status'][]) {
      expect(RENTAL_ORDER_STATUS_META[status].label.length).toBeGreaterThan(0)
    }
  })
})

describe('条款变更比较', () => {
  test('只比日租价 / 押金 / 租期区间，规则文字改动不算变更', () => {
    const changed = order({
      currentTerms: {
        termsVersion: 2,
        dailyPriceCents: 2500,
        depositCents: 10000,
        rules: '新规则',
        minDays: 1,
        maxDays: 30,
      },
    })
    expect(rentalTermsChanges(changed)).toBeNull()
  })

  test('三项各自独立报告', () => {
    const changed = order({
      currentTerms: {
        termsVersion: 2,
        dailyPriceCents: 3000,
        depositCents: 12000,
        rules: null,
        minDays: 2,
        maxDays: 20,
      },
    })
    const result = rentalTermsChanges(changed)
    expect(result?.dailyPriceCents).toEqual({ before: 2500, after: 3000 })
    expect(result?.depositCents).toEqual({ before: 10000, after: 12000 })
    expect(result?.range).toEqual({ before: [1, 30], after: [2, 20] })
  })

  test('没有 currentTerms（无变更）时返回 null', () => {
    expect(rentalTermsChanges(order())).toBeNull()
  })
})

describe('错误码文案', () => {
  test('已知码给可行动提示，未知码回落默认文案', () => {
    expect(rentalErrorCopy({ code: 'RENTAL_DATES_OCCUPIED' })).toContain('日期已被占用')
    expect(rentalErrorCopy({ code: 'SOMETHING_NEW' })).toBe('操作失败，请稍后重试')
    expect(rentalErrorCopy(null)).toBe('操作失败，请稍后重试')
  })
})

describe('广场查询参数', () => {
  test('始终带 sort 与 limit；可选参数不传时不出现', () => {
    const path = rentalFeedPath({ sort: 'newest' })
    expect(path).toContain('sort=newest')
    expect(path).toContain('limit=24')
    expect(path).not.toContain('q=')
    expect(path).not.toContain('days=')
  })

  test('days 与 cursor 原样拼进查询（days 是数字不是布尔）', () => {
    const path = rentalFeedPath({ sort: 'priceAsc', days: 3, cursor: 'abc' })
    expect(path).toContain('days=3')
    expect(path).toContain('cursor=abc')
    expect(path).toContain('sort=priceAsc')
  })
})

describe('详情页预约按钮', () => {
  function detail(overrides: Partial<RentalDetail> = {}): RentalDetail {
    return {
      id: 'lst_01a20000000000000000000000',
      listingNo: '100000000001',
      title: '投影仪',
      dailyPriceCents: 2500,
      depositCents: 0,
      category: 'DIGITAL' as const,
      condition: 'GOOD' as const,
      status: 'ACTIVE' as const,
      minDays: 1,
      maxDays: 30,
      coverUrl: null,
      createdAt: '2026-11-01T00:00:00.000Z',
      owner: {
        id: 'usr_01a20000000000000000000000',
        nickname: '出租人',
        avatarUrl: null,
        authStatus: 'VERIFIED' as const,
      },
      nextAvailableDate: null,
      description: '',
      images: [],
      rules: null,
      isOwner: false,
      moderationStatus: null,
      governanceDelisted: false,
      updatedAt: '2026-11-01T00:00:00.000Z',
      ...overrides,
    }
  }

  test('本人商品 / 已下架 / 审核中 / 治理下架都禁用并给出原因', () => {
    expect(rentalBookingButtonState(detail({ isOwner: true })).disabled).toBe(true)
    expect(rentalBookingButtonState(detail({ isOwner: true })).reason).toContain('自己发布')
    expect(rentalBookingButtonState(detail({ status: 'OFFLINE' })).disabled).toBe(true)
    expect(
      rentalBookingButtonState(detail({ moderationStatus: 'REVIEW' })).reason,
    ).toContain('审核中')
    expect(
      rentalBookingButtonState(detail({ governanceDelisted: true, moderationStatus: 'BLOCKED' }))
        .reason,
    ).toContain('平台下架')
  })

  test('在架且非本人的商品可预约', () => {
    expect(rentalBookable(detail())).toBe(true)
    expect(rentalBookingButtonState(detail()).disabled).toBe(false)
  })
})
