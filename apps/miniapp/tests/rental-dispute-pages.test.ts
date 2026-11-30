import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { RENTAL_DISPUTE_EVIDENCE_RETENTION_DAYS } from '@fish/contracts/rentals/disputes'
import {
  RENTAL_DISPUTE_STATUS_META,
  RENTAL_DISPUTE_TYPE_META,
  RENTAL_DISPUTE_TYPE_ORDER,
} from '../src/features/rental/disputes-meta'
import { disputeEligible } from '../src/pkg-rental/order-view'

/**
 * 租赁争议端上守卫（#710）。
 *
 * 两类断言：
 * 1. **纯函数**：枚举 → 文案的完整性（契约加一种类型而这里漏写，`Record` 会让 typecheck 红；
 *    这条再保证**顺序枚举**也覆盖全，否则发起页会少一个选项）。
 * 2. **源码结构**：订单内申诉入口的资格判据必须与 service 同口径 —— 端上放宽会让用户点进
 *    必然 409 的入口，收紧会让已完成的单看不到申诉（票面验收第 1 条）。这条只存在于渲染
 *    结构里，只能对源码断言（与 `rental-page-wiring.test.ts` 同一手法）。
 */
const SRC = path.join(import.meta.dir, '..', 'src')
const read = (...segments: string[]) => readFileSync(path.join(SRC, ...segments), 'utf8')

const orderPage = read('pkg-rental', 'pages', 'rental-order', 'index.tsx')
const ordersPage = read('pkg-rental', 'pages', 'rental-orders', 'index.tsx')
const detailPage = read('pkg-rental', 'pages', 'rental-dispute', 'index.tsx')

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
  /*
   * 判据必须与 service 的 `assertOrderDisputable` 同源（只看履约事实 `canCancel === false`），
   * 不能只看状态白名单 —— 那会漏掉「出租人单方确认取物、状态仍是 ACCEPTED」的单
   * （服务端允许发起、端上却没入口），见 #710 审查 P2-6。
   */
  test('入口调用 shared 的 disputeEligible()，而不是页面内自写状态白名单', () => {
    expect(orderPage).toContain('disputeEligible(order)')
    const start = orderPage.indexOf('rental-dispute-create/index?orderId=')
    const block = orderPage.slice(Math.max(0, start - 1200), start)
    expect(block).toContain('disputeEligible(order)')
    // 不能退回「只认 IN_USE / COMPLETED」的写法。
    expect(block).not.toContain("['IN_USE', 'COMPLETED'].includes")
  })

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
    // 已完成 / 租用中 → 可以发起
    expect(disputeEligible({ ...base, status: 'COMPLETED' })).toBe(true)
    expect(disputeEligible({ ...base, status: 'IN_USE' })).toBe(true)
    // 已接单且**已开始取物确认**（canCancel === false）→ 可以发起（P2-6 的关键场景）
    expect(disputeEligible({ ...base, status: 'ACCEPTED', canCancel: false })).toBe(true)
    // 已接单但还没取物（canCancel === true）→ 没有履约事实
    expect(disputeEligible({ ...base, status: 'ACCEPTED', canCancel: true })).toBe(false)
    // 未接单 / 其他终态 → 不可以
    expect(disputeEligible({ ...base, status: 'REQUESTED', canCancel: false })).toBe(false)
    expect(disputeEligible({ ...base, status: 'CANCELLED', canCancel: false })).toBe(false)
    expect(disputeEligible({ ...base, status: 'EXPIRED', canCancel: false })).toBe(false)
  })

  test('租赁订单列表有「我的租赁争议」入口', () => {
    expect(ordersPage).toContain('/pkg-rental/pages/rental-disputes/index')
  })
})

describe('争议详情页的证据展示', () => {
  test('url 为 null（已过保存期）时渲染占位说明，不渲染 <Image>', () => {
    // 结构：`attachment.url ? <Image …/> : <View …>占位</View>`
    expect(detailPage).toMatch(/attachment\.url\s*\?/)
    expect(detailPage).toContain('RENTAL_DISPUTE_EVIDENCE_EXPIRED')
  })

  test('撤回按钮只对发起人可见', () => {
    expect(detailPage).toMatch(/dispute\.isInitiator\s*\?/)
  })
})

describe('争议详情页的举证入口（#749）', () => {
  test('发起人在 PENDING 时能补充图片和引用聊天记录', () => {
    expect(detailPage).toContain('uploadRentalDisputeAttachment')
    expect(detailPage).toContain('补充图片')
    expect(detailPage).toContain('选聊天证据')
    expect(detailPage).toContain('findRentalDisputeConversation')
  })

  test('图片上限取契约常量，不写死 6', () => {
    expect(detailPage).toContain('MAX_RENTAL_DISPUTE_ATTACHMENTS')
    expect(detailPage).not.toContain('attachments.length >= 6')
    expect(detailPage).not.toContain('图片最多 6 张')
  })
})
