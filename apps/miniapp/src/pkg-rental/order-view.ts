import type { RentalHandover } from '@fish/contracts/rentals/handover'
import type { RentalOrder, RentalOrderTerms } from '@fish/contracts/rentals/orders'
import type { RentalOrderAction } from '@/features/rental/orders-api'
import { formatYuan } from '@/lib/money'

const STATUS_LABELS: Record<RentalOrder['status'], string> = {
  REQUESTED: '待接单',
  ACCEPTED: '已接单',
  REJECTED: '已拒绝',
  WITHDRAWN: '已撤回',
  CANCELLED: '已取消',
  EXPIRED: '已过期',
  IN_USE: '租用中',
  COMPLETED: '已归还',
}

export function applyRentalHandoverStatus(
  order: RentalOrder,
  handover: Pick<RentalHandover, 'status' | 'canCancel'>,
): RentalOrder {
  if (order.status === 'CANCELLED' || order.status === 'COMPLETED') return order
  if (order.status === 'IN_USE' && handover.status === 'ACCEPTED') return order
  const canCancel = order.canCancel && handover.canCancel
  if (order.status === handover.status && order.canCancel === canCancel) return order
  return { ...order, status: handover.status, canCancel }
}

export function receiptAmount(cents: number) {
  return cents % 100 === 0 ? `${formatYuan(cents)}.00` : formatYuan(cents)
}

export function rentalStatusLabel(order: RentalOrder) {
  if (order.requestExpired) return STATUS_LABELS.EXPIRED
  if (order.status === 'REQUESTED' && order.currentTerms) return '待重确认'
  return STATUS_LABELS[order.status]
}

export function rentalStatusTone(order: RentalOrder) {
  if (order.requestExpired) return 'off'
  switch (order.status) {
    case 'REQUESTED':
      return 'warn'
    case 'COMPLETED':
      return 'ok'
    case 'ACCEPTED':
    case 'IN_USE':
      return 'active'
    default:
      return 'off'
  }
}

export function rentalOrderActions(order: RentalOrder): RentalOrderAction[] {
  if (order.requestExpired) return []
  if (order.status === 'REQUESTED') {
    if (order.role === 'owner') return order.currentTerms ? ['reject'] : ['reject', 'accept']
    return order.currentTerms ? ['withdraw', 'reconfirm'] : ['withdraw']
  }
  return order.canCancel ? ['cancel'] : []
}

export const RENTAL_ACTION_LABELS: Record<RentalOrderAction, string> = {
  accept: '接单',
  reject: '拒绝申请',
  withdraw: '撤回申请',
  cancel: '取消订单',
  reconfirm: '确认新条款',
}

function termsRows(terms: RentalOrderTerms) {
  return [
    { field: '日租金', value: `${formatYuan(terms.dailyPriceCents)}/天` },
    { field: '约定押金', value: formatYuan(terms.depositCents) },
    { field: '可租天数', value: `${terms.minDays}–${terms.maxDays} 天` },
    { field: '出租规则', value: terms.rules ?? '无额外规则' },
  ]
}

export function rentalTermsChanges(
  previousTerms: RentalOrderTerms,
  currentTerms: RentalOrderTerms,
  days: number,
) {
  const before = termsRows(previousTerms)
  const after = termsRows(currentTerms)
  const changes = after.flatMap(({ field, value }, index) => {
    const previous = before[index]?.value
    return previous === undefined || previous === value
      ? []
      : [{ field, before: previous, after: value }]
  })
  if (currentTerms.dailyPriceCents !== previousTerms.dailyPriceCents) {
    changes.push({
      field: '租金合计',
      before: formatYuan(previousTerms.dailyPriceCents * days),
      after: formatYuan(currentTerms.dailyPriceCents * days),
    })
  }
  return changes
}

export function rentalTermsComparison(order: RentalOrder, reviewedTerms: RentalOrderTerms | null) {
  const before = reviewedTerms ?? order.terms
  const after = order.currentTerms ?? order.terms
  return before.termsVersion === after.termsVersion ? null : { before, after }
}

/**
 * 能否对本单发起租赁争议（#710）。
 *
 * 判据与 service 的 `assertOrderDisputable` **同源**：服务端只要求「有履约事实」
 * （`first_pickup_confirmed_at` 非空）。`RentalOrder` DTO 不暴露该列，但 `canCancel` 的定义
 * 正是 `status === 'ACCEPTED' && firstPickupConfirmedAt === null`（见 `order-store.ts` 的
 * `toOrder`），因此可等价表达为：
 *
 * - `canCancel === false` 且状态已进入履约阶段（`ACCEPTED` / `IN_USE` / `COMPLETED`）
 *   → 已有履约事实；
 * - 其余（`REQUESTED` / 终态取消 / 拒绝 / 过期）→ 没有履约事实。
 *
 * 原实现只看 `IN_USE / COMPLETED`，会漏掉「出租人单方确认取物、状态仍是 ACCEPTED」的单
 * （服务端允许发起、端上却没入口），见 #710 审查 P2-6。
 */
export function disputeEligible(order: RentalOrder): boolean {
  if (order.status === 'COMPLETED') return true
  if (order.status === 'ACCEPTED') return !order.canCancel
  return order.status === 'IN_USE'
}
