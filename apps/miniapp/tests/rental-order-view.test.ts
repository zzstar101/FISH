import { expect, test } from 'bun:test'
import type { RentalOrder } from '@fish/contracts/rentals/orders'
import {
  applyRentalHandoverStatus,
  receiptAmount,
  rentalOrderActions,
  rentalStatusLabel,
  rentalTermsChanges,
  rentalTermsComparison,
} from '@/pkg-rental/order-view'

const terms = {
  termsVersion: 1,
  dailyPriceCents: 500,
  depositCents: 2000,
  rules: null,
  minDays: 1,
  maxDays: 7,
}

const order: RentalOrder = {
  id: 'rno_01j0000000e008000000000001',
  listingId: 'lst_01j0000000e008000000000002',
  title: '相机',
  ownerId: 'usr_01j0000000e008000000000003',
  renterId: 'usr_01j0000000e008000000000004',
  role: 'renter',
  status: 'REQUESTED',
  startDate: '2026-11-30',
  endDateExclusive: '2026-12-02',
  rentCents: 1000,
  terms,
  currentTerms: null,
  expiresAt: '2026-11-21T07:00:00Z',
  requestExpired: false,
  createdAt: '2026-11-21T05:00:00Z',
  acceptedAt: null,
  canCancel: false,
}

test('租赁小票保留两位小数和千分位，免押金也显示零元', () => {
  expect(receiptAmount(0)).toBe('¥0.00')
  expect(receiptAmount(3900)).toBe('¥39.00')
  expect(receiptAmount(123450)).toBe('¥1,234.50')
  expect(receiptAmount(1)).toBe('¥0.01')
})

test('进单只走纸一次，减少动态效果时直接显示完整小票', async () => {
  const sheet = await Bun.file(
    new URL('../src/pkg-rental/pages/rental-order/receipt.scss', import.meta.url),
  ).text()
  expect(sheet).toMatch(/\.rental-printer__feed\s*\{[^}]*overflow:\s*hidden/)
  const animation = sheet.match(/\.rental-receipt\s*\{[^}]*animation:\s*([^;]+);/)?.[1]
  expect(animation).toContain('rental-paper-feed')
  expect(animation).not.toContain('infinite')
  expect(sheet).toMatch(
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.rental-receipt\s*\{\s*animation:\s*none/,
  )
})

test('重确认展示金额与规则差异，只有承租人能确认新条款', () => {
  const latest = { ...terms, termsVersion: 2, dailyPriceCents: 700, rules: '面交时检查' }
  const changed: RentalOrder = { ...order, currentTerms: latest }
  expect(rentalTermsChanges(order.terms, latest, 2)).toEqual([
    { field: '日租金', before: '¥5/天', after: '¥7/天' },
    { field: '出租规则', before: '无额外规则', after: '面交时检查' },
    { field: '租金合计', before: '¥10', after: '¥14' },
  ])
  expect(rentalOrderActions(changed)).toEqual(['withdraw', 'reconfirm'])
  expect(rentalOrderActions({ ...changed, role: 'owner' })).toEqual(['reject'])
  const reconfirmed = { ...order, terms: latest, currentTerms: null }
  expect(rentalTermsComparison(reconfirmed, order.terms)).toEqual({ before: terms, after: latest })
})

test('沿用服务端过期判定和取物限制', () => {
  expect(rentalStatusLabel({ ...order, requestExpired: true })).toBe('已过期')
  expect(rentalOrderActions({ ...order, requestExpired: true })).toEqual([])
  expect(rentalOrderActions({ ...order, status: 'ACCEPTED', canCancel: true })).toEqual(['cancel'])
  expect(rentalOrderActions({ ...order, status: 'ACCEPTED' })).toEqual([])
})

test('交接读取同步外层取消资格和状态，旧读结果不能恢复取消或倒退状态', () => {
  const accepted: RentalOrder = { ...order, status: 'ACCEPTED', canCancel: true }
  const partial = applyRentalHandoverStatus(accepted, { status: 'ACCEPTED', canCancel: false })
  expect(partial.canCancel).toBe(false)
  expect(applyRentalHandoverStatus(partial, { status: 'ACCEPTED', canCancel: true })).toBe(partial)
  const inUse = applyRentalHandoverStatus(partial, { status: 'IN_USE', canCancel: false })
  expect(inUse.status).toBe('IN_USE')
  expect(applyRentalHandoverStatus(inUse, { status: 'ACCEPTED', canCancel: true })).toBe(inUse)
  const completed = applyRentalHandoverStatus(inUse, { status: 'COMPLETED', canCancel: false })
  expect(completed.status).toBe('COMPLETED')
  const cancelled = applyRentalHandoverStatus(accepted, { status: 'CANCELLED', canCancel: false })
  expect(cancelled.status).toBe('CANCELLED')
  expect(applyRentalHandoverStatus(cancelled, { status: 'ACCEPTED', canCancel: true })).toBe(
    cancelled,
  )
})
