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

/** 订单状态 → 文案 + 胶囊基调（`requestExpired` 由 `rentalStatusCopy` 覆写，见下）。 */
export const RENTAL_ORDER_STATUS_META: Record<RentalOrder['status'], RentalStatusCopy> = {
  REQUESTED: { label: '待接单', tone: 'warn' },
  ACCEPTED: { label: '已接单', tone: 'brand' },
  REJECTED: { label: '已拒绝', tone: 'off' },
  WITHDRAWN: { label: '已撤回', tone: 'off' },
  CANCELLED: { label: '已取消', tone: 'off' },
  EXPIRED: { label: '已过期', tone: 'off' },
  IN_USE: { label: '租用中', tone: 'ok' },
  COMPLETED: { label: '已归还', tone: 'ok' },
}

/**
 * 订单状态文案（唯一入口，页面不得直接用 `RENTAL_ORDER_STATUS_META[status]`）。
 *
 * `requestExpired` 必须优先判：服务端 `toOrder` 在 `status === 'REQUESTED'` 且 `expiresAt`
 * 已过时置 `requestExpired: true`，但**状态列仍是 REQUESTED**。只看 `status` 会把已过期的
 * 申请显示成「待接单」，并继续给出按下去必然 409 的按钮（审查 P1-4）。小程序同一判据见
 * `apps/miniapp/src/pkg-rental/order-view.ts` 的 `rentalStatusLabel`。
 */
export function rentalStatusCopy(order: RentalOrder): RentalStatusCopy {
  if (order.requestExpired) return RENTAL_ORDER_STATUS_META.EXPIRED
  if (order.status === 'REQUESTED' && order.currentTerms) {
    return { label: '待重确认', tone: 'warn' }
  }
  return RENTAL_ORDER_STATUS_META[order.status]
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

/**
 * 押金文案：0 是「免押金」而不是「免费送」。
 *
 * `formatPrice(0)` 返回出售语义的「免费送」；押金为 0 是正常数据（`DepositCentsSchema` 允许 0），
 * 直接复用会把「免押金」说成「免费送」（审查 P2-10 的可达路径：押金由 0 改为正数时
 * 条款变更卡片会渲染「押金 免费送 → ¥50」）。
 */
export function formatDeposit(cents: number): string {
  return cents === 0 ? '免押金' : formatPrice(cents)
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
 * 对某个角色当前可执行的动作（**与小程序 `rentalOrderActions` 逐项同口径**）。
 *
 * 服务端仍会再判一次 —— 这里的目的是不显示按下去必然 403/409 的按钮：
 * - `requestExpired` → 一个动作都不给（服务端在锁内会把单落 `EXPIRED` 再回 409，按钮毫无意义）；
 * - `reconfirm` / `withdraw` **只允许承租人**（`order-store.ts` 的角色校验：`(withdraw|reconfirm) &&
 *   actorId !== renterId → 403`），所以出租人在条款变更时**没有** reconfirm，只有 reject
 *   （原实现给了「确认最新条款 → 出租人」，按下必 403，审查 P1-3）；
 * - 承租人条款变更时必须**同时**保留 `withdraw`（撤回不看条款版本），原实现把它丢了；
 * - `accept` 在条款变更时不给：服务端接单要求 `termsVersion` 相等，旧快照必然 409。
 */
export function rentalOrderActions(
  order: RentalOrder,
): ReadonlyArray<'accept' | 'reject' | 'withdraw' | 'cancel' | 'reconfirm'> {
  if (order.requestExpired) return []
  if (order.status === 'REQUESTED') {
    if (order.role === 'owner') {
      // 条款变了：只能拒绝（或等承租人重确认后条款版本追平再接受）。
      return order.currentTerms ? ['reject'] : ['reject', 'accept']
    }
    return order.currentTerms ? ['withdraw', 'reconfirm'] : ['withdraw']
  }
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
 * 比较**全部四项**：日租价、押金、租期区间、**出租规则**。
 *
 * 规则文字也必须比：服务端 `store.ts` 的 `termsChanged` 把 `rules` 改动也算作条款变更
 * （`termsVersion + 1`），接单要求版本相等，所以规则改动**同样**需要用户重确认。
 * 原实现只比前三项并注释「规则不需要重确认（与服务端一致）」—— 事实相反，结果是用户看到
 * 一个「确认最新条款」按钮却没有任何差异说明（审查 P1-5）。
 */
export function rentalTermsChanges(order: RentalOrder): {
  dailyPriceCents?: { before: number; after: number }
  depositCents?: { before: number; after: number }
  range?: { before: [number, number]; after: [number, number] }
  rules?: { before: string | null; after: string | null }
} | null {
  const next = order.currentTerms
  if (!next) return null
  const changes: NonNullable<ReturnType<typeof rentalTermsChanges>> = {}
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
  if (next.rules !== order.terms.rules) {
    changes.rules = { before: order.terms.rules, after: next.rules }
  }
  return Object.keys(changes).length > 0 ? changes : null
}
