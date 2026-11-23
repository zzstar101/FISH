import { describe, expect, test } from 'bun:test'
import type { RentalOrder } from '@fish/contracts/rentals/orders'
import type { RentalDetail } from '@fish/contracts/rentals/schema'
import { rentalFeedPath } from './api'
import { rentalBookingButtonState } from './components'
import {
  formatDailyPrice,
  formatDeposit,
  rentalBookable,
  rentalErrorCopy,
  rentalOrderActions,
  rentalStatusCopy,
  rentalTermsChanges,
} from './view'

/**
 * PC 租赁展示层（#712）。
 *
 * 这些断言守的是票面点名的几件事：
 * 1. 出租不得以**售价语义**渲染（「免费送」是出售文案，0 元日租/免押金不能复用）；
 * 2. 角色动作与服务端状态机逐项同口径（不显示按下去必然 403/409 的按钮）；
 * 3. `requestExpired` 必须被识别（服务端状态列仍是 REQUESTED）；
 * 4. 条款变更包含**出租规则**（服务端 rules 改动同样 `termsVersion + 1`）。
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

describe('金额文案（出租 ≠ 出售）', () => {
  test('0 元日租显示 ¥0，不能复用出售的「免费送」', () => {
    expect(formatDailyPrice(0)).toBe('¥0')
    expect(formatDailyPrice(2500)).toBe('¥25')
  })

  test('0 押金是「免押金」而不是「免费送」', () => {
    expect(formatDeposit(0)).toBe('免押金')
    expect(formatDeposit(10000)).toBe('¥100')
  })
})

describe('订单状态文案', () => {
  test('requestExpired 优先于状态列：已过期的 REQUESTED 显示「已过期」', () => {
    expect(rentalStatusCopy(order()).label).toBe('待接单')
    expect(rentalStatusCopy(order({ requestExpired: true })).label).toBe('已过期')
  })

  test('条款变更的待接单显示「待重确认」', () => {
    const changed = order({
      currentTerms: {
        termsVersion: 2,
        dailyPriceCents: 2500,
        depositCents: 10000,
        rules: null,
        minDays: 1,
        maxDays: 30,
      },
    })
    expect(rentalStatusCopy(changed).label).toBe('待重确认')
  })
})

describe('订单动作派生（与服务端状态机同口径）', () => {
  test('出租人在待接单时可接受 / 拒绝；承租人只能撤回', () => {
    expect(rentalOrderActions(order({ role: 'owner' }))).toEqual(['reject', 'accept'])
    expect(rentalOrderActions(order({ role: 'renter' }))).toEqual(['withdraw'])
  })

  /*
   * 服务端 `(withdraw|reconfirm) && actorId !== renterId → 403`：
   * 出租人**没有** reconfirm，条款变更时只能拒绝；承租人必须同时保留 withdraw。
   */
  test('条款变更：出租人只能拒绝（无 reconfirm，避免必 403）', () => {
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
    expect(rentalOrderActions(changed)).toEqual(['reject'])
    expect(rentalOrderActions(changed)).not.toContain('reconfirm')
    expect(rentalOrderActions(changed)).not.toContain('accept')
  })

  test('条款变更：承租人可撤回 + 重确认（withdraw 不能被丢掉）', () => {
    const changed = order({
      role: 'renter',
      currentTerms: {
        termsVersion: 2,
        dailyPriceCents: 3000,
        depositCents: 10000,
        rules: null,
        minDays: 1,
        maxDays: 30,
      },
    })
    expect(rentalOrderActions(changed)).toEqual(['withdraw', 'reconfirm'])
  })

  test('requestExpired 时一个动作都不给', () => {
    expect(rentalOrderActions(order({ requestExpired: true }))).toEqual([])
    expect(rentalOrderActions(order({ requestExpired: true, role: 'owner' }))).toEqual([])
  })

  test('已接单可取消时两边都只有取消；取物确认后无动作', () => {
    expect(
      rentalOrderActions(order({ role: 'owner', status: 'ACCEPTED', canCancel: true })),
    ).toEqual(['cancel'])
    expect(
      rentalOrderActions(order({ role: 'owner', status: 'ACCEPTED', canCancel: false })),
    ).toEqual([])
    expect(rentalOrderActions(order({ status: 'IN_USE', canCancel: false }))).toEqual([])
    expect(rentalOrderActions(order({ status: 'COMPLETED' }))).toEqual([])
  })
})

describe('条款变更比较（含出租规则）', () => {
  test('只改出租规则也算变更（服务端 rules 改动同样 termsVersion+1）', () => {
    const changed = order({
      terms: {
        termsVersion: 1,
        dailyPriceCents: 2500,
        depositCents: 10000,
        rules: '旧规则',
        minDays: 1,
        maxDays: 30,
      },
      currentTerms: {
        termsVersion: 2,
        dailyPriceCents: 2500,
        depositCents: 10000,
        rules: '新规则',
        minDays: 1,
        maxDays: 30,
      },
    })
    expect(rentalTermsChanges(changed)).toEqual({
      rules: { before: '旧规则', after: '新规则' },
    })
  })

  test('三项金额/区间各自独立报告', () => {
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

  test('完全没有变化（含规则相同）→ null；无 currentTerms 也 null', () => {
    expect(rentalTermsChanges(order())).toBeNull()
    const same = order({
      currentTerms: {
        termsVersion: 2,
        dailyPriceCents: 2500,
        depositCents: 10000,
        rules: null,
        minDays: 1,
        maxDays: 30,
      },
    })
    expect(rentalTermsChanges(same)).toBeNull()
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
    expect(rentalBookingButtonState(detail({ moderationStatus: 'REVIEW' })).reason).toContain(
      '审核中',
    )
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
