import type { RentalOrder } from '@fish/contracts/rentals/orders'
import type { RentalDetail } from '@fish/contracts/rentals/schema'
import { formatPrice } from '../../lib/format'

/**
 * 租赁域的展示文案与派生视图（#712 RNT-08）。
 *
 * PC 与小程序**读同一份契约**，但端上文案各自维护（小程序有 Taro 侧的历史包袱）。
 * 这里只放纯函数，便于直接单测。
 */

type RentalStatusCopy = { label: string; tone: 'warn' | 'ok' | 'off' | 'brand' }

/** 订单状态 → 文案 + 胶囊基调。 */
export const RENTAL_ORDER_STATUS_META: Record<RentalOrder['status'], RentalStatusCopy> = {
  REQUESTED: { label: '待接单', tone: 'warn' },
  ACCEPTED: { label: '已接单', tone: 'brand' },
  REJECTED: { label: '已拒绝', tone: 'off' },
  WITHDRAWN: { label: '已撤回', tone: 'off' },
  CANCELLED: { label: '已取消', tone: 'off' },
  EXPIRED: { label: '已过期', tone: 'off' },
  IN_USE: { label: '租用中', tone: 'ok' },
  COMPLETED: { label: '已完成', tone: 'ok' },
}

/**
 * 服务端错误码 → PC 端提示。
 *
 * 每一条都给出「下一步能做什么」，而不是复述服务端 message：例如
 * `RENTAL_TERMS_CHANGED` 的真实含义是「卖家改了条款，刷新看差异后重新确认」。
 */
export const RENTAL_ERROR_COPY: Record<string, string> = {
  RENTAL_NOT_FOUND: '出租商品不存在或已下架',
  RENTAL_NOT_ELIGIBLE: '需要先完成校园邮箱认证才能租借',
  RENTAL_NOT_BOOKABLE: '该商品当前无法预约',
  RENTAL_SELF_REQUEST: '不能预约自己发布的出租',
  RENTAL_DATES_OCCUPIED: '所选日期已被占用，请换一段日期',
  RENTAL_DURATION_INVALID: '所选租期超出商品允许范围',
  RENTAL_DATE_PASSED: '取物日期不能早于今天',
  RENTAL_REQUEST_EXPIRED: '该预约申请已过期',
  RENTAL_TERMS_CHANGED: '出租条款已更新，请查看差异后重新确认',
  RENTAL_TERMS_LOCKED: '存在履约中的订单，价格与押金暂不能修改',
  RENTAL_ORDER_NOT_FOUND: '租赁订单不存在或无权查看',
  RENTAL_ORDER_ACTION_FORBIDDEN: '当前角色不能执行该操作',
  RENTAL_ORDER_STATUS_CONFLICT: '当前订单状态无法执行该操作',
  RENTAL_PICKUP_STARTED: '已开始取物确认，不能取消预约',
  RENTAL_ITEM_NOT_RETURNED: '上一单物品尚未归还，暂时无法取物',
  IDEMPOTENCY_KEY_REUSED: '该申请标识已用于另一笔预约',
  CONVERSATION_UNAVAILABLE: '当前无法提交预约',
  USER_RESTRICTED: '账号受限，暂不能操作',
  USER_GUARD_BUSY: '操作繁忙，请稍后重试',
  VALIDATION_FAILED: '请检查填写的内容',
}

/**
 * 日租价文案。
 *
 * 不能直接用 `formatPrice`：它对 0 返回「免费送」——那是**出售**语义，出租里 0 元日租
 * 是「免费借出」，写「免费送」会让用户以为东西白给（票面验收第 2 条：出租不得以售价
 * 样式混入出售语义）。
 */
export function formatDailyPrice(cents: number): string {
  return cents === 0 ? '¥0' : formatPrice(cents)
}

export function rentalErrorCopy(error: unknown, fallback = '操作失败，请稍后重试'): string {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return (typeof code === 'string' ? RENTAL_ERROR_COPY[code] : undefined) ?? fallback
}

/** 详情页是否显示「预约」按钮：本人商品、已下架、审核中、治理下架都不显示。 */
export function rentalBookable(detail: RentalDetail): boolean {
  return !detail.isOwner && detail.status === 'ACTIVE' && detail.moderationStatus === null
}

/**
 * 对某个角色当前可执行的动作顺序（与小程序 `rentalOrderActions` 同口径）。
 *
 * 只按角色 + 状态派生；服务端仍会再判一次 —— 这里的目的是不显示按下去必然 409 的按钮。
 */
export function rentalOrderActions(
  order: RentalOrder,
): ReadonlyArray<'accept' | 'reject' | 'withdraw' | 'cancel' | 'reconfirm'> {
  if (order.role === 'owner') {
    if (order.status === 'REQUESTED') {
      return order.currentTerms ? ['reconfirm', 'accept', 'reject'] : ['accept', 'reject']
    }
    return order.canCancel ? ['cancel'] : []
  }
  if (order.status === 'REQUESTED') return order.currentTerms ? ['reconfirm'] : ['withdraw']
  return order.canCancel ? ['cancel'] : []
}

export const RENTAL_ORDER_ACTION_LABELS = {
  accept: '接受预约',
  reject: '拒绝',
  withdraw: '撤回申请',
  cancel: '取消预约',
  reconfirm: '确认最新条款',
} as const

/**
 * 条款差异（`currentTerms` 与订单快照对比）。`null` = 没有变更。
 *
 * 只比较**会影响金额或约束**的三项：日租价、押金、租期区间。规则文字的改动不进金额快照，
 * 不需要用户重新确认（与 #707 服务端的判定一致）。
 */
export function rentalTermsChanges(order: RentalOrder): {
  dailyPriceCents?: { before: number; after: number }
  depositCents?: { before: number; after: number }
  range?: { before: [number, number]; after: [number, number] }
} | null {
  const next = order.currentTerms
  if (!next) return null
  const changes: ReturnType<typeof rentalTermsChanges> = {}
  if (next.dailyPriceCents !== order.terms.dailyPriceCents) {
    changes.dailyPriceCents = {
      before: order.terms.dailyPriceCents,
      after: next.dailyPriceCents,
    }
  }
  if (next.depositCents !== order.terms.depositCents) {
    changes.depositCents = { before: order.terms.depositCents, after: next.depositCents }
  }
  if (next.minDays !== order.terms.minDays || next.maxDays !== order.terms.maxDays) {
    changes.range = {
      before: [order.terms.minDays, order.terms.maxDays],
      after: [next.minDays, next.maxDays],
    }
  }
  return Object.keys(changes ?? {}).length > 0 ? changes : null
}
