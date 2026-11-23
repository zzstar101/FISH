import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { RENTAL_DISPUTE_EVIDENCE_RETENTION_DAYS } from '@fish/contracts/rentals/disputes'
import {
  RENTAL_DISPUTE_STATUS_META,
  RENTAL_DISPUTE_TYPE_META,
  RENTAL_DISPUTE_TYPE_ORDER,
} from '../src/features/rental/disputes-meta'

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
  test('入口只在已开始履约的单上出现（IN_USE / COMPLETED），与 service 资格同口径', () => {
    /*
     * 判据取「争议入口那一段源码」而不是整页：同页还有交接面板
     * `['ACCEPTED', 'IN_USE', 'COMPLETED', 'CANCELLED']`（#708 的既有代码），
     * 对整页断言白名单会命中那一行，测的就变成了别的东西。
     */
    const start = orderPage.indexOf('rental-dispute-create/index?orderId=')
    expect(start).toBeGreaterThan(-1)
    // 往前取 1200 字符覆盖入口容器的条件数组。
    const block = orderPage.slice(Math.max(0, start - 1200), start)
    expect(block).toContain("['IN_USE', 'COMPLETED']")
    // 不能放宽到 REQUESTED / ACCEPTED（那两种状态没有履约事实，服务端会 409）。
    expect(block).not.toContain("'REQUESTED'")
    expect(block).not.toContain("'ACCEPTED'")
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
