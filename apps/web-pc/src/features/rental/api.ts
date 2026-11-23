import { RentalHandoverSchema } from '@fish/contracts/rentals/handover'
import {
  RentalAvailabilitySchema,
  type RentalOrder,
  type RentalOrderList,
  RentalOrderListSchema,
  type RentalOrderRole,
  RentalOrderSchema,
  type RentalRequestInput,
  RentalRequestInputSchema,
} from '@fish/contracts/rentals/orders'
import {
  RENTAL_HANDOVER_ROUTES,
  RENTAL_ORDER_ROUTES,
  RENTAL_ROUTES,
} from '@fish/contracts/rentals/routes'
import {
  type RentalCard,
  type RentalDetail,
  RentalDetailSchema,
  type RentalFeedResponse,
  RentalFeedResponseSchema,
  type RentalSort,
} from '@fish/contracts/rentals/schema'
import { apiRequest } from '../../lib/api-client'

/**
 * 租赁域 API 适配器（#712 RNT-08）。
 *
 * PC 与小程序共用同一份契约（`@fish/contracts/rentals/*`），路径一律取自契约常量。
 * **不复用出售域的 `fetchListingFeed`**：出租的价格是日租单价、没有「免费送 / 可议价」，
 * 两个端点的查询参数与计数口径都不同（服务端就是两个端点）。
 */

/** 广场单页条数。契约 `RentalFeedQuerySchema.limit` 上限 50。 */
export const RENTAL_PAGE_LIMIT = 24

export type RentalFeedArgs = {
  q?: string
  sort?: RentalSort
  /** 只列出「能租满 N 天」的商品。 */
  days?: number
  cursor?: string
}

/** 广场查询路径（导出便于测试参数拼装）。 */
export function rentalFeedPath(args: RentalFeedArgs): string {
  const params = new URLSearchParams()
  if (args.q) params.set('q', args.q)
  params.set('sort', args.sort ?? 'newest')
  params.set('limit', String(RENTAL_PAGE_LIMIT))
  if (args.days !== undefined) params.set('days', String(args.days))
  if (args.cursor !== undefined) params.set('cursor', args.cursor)
  return `${RENTAL_ROUTES.base}?${params.toString()}`
}

export async function fetchRentalFeed(args: RentalFeedArgs = {}): Promise<RentalFeedResponse> {
  return RentalFeedResponseSchema.parse(await apiRequest(rentalFeedPath(args)))
}

/**
 * 出租详情。404 返回 `null` 而不是抛错：页面据此显示「已下架 / 不可见」空态
 * （与出售详情的 `?404 → null` 同一取舍）。
 */
export async function fetchRentalDetail(id: string): Promise<RentalDetail | null> {
  try {
    return RentalDetailSchema.parse(await apiRequest(RENTAL_ROUTES.detail(id)))
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

/** 「我发布的出租」（本人作用域，含待审 / 已下架）。 */
export async function fetchMyRentals(): Promise<RentalCard[]> {
  return RentalFeedResponseSchema.parse(await apiRequest(RENTAL_ROUTES.mine)).items
}

export async function fetchRentalAvailability(
  listingId: string,
  startDate: string,
  endDateExclusive: string,
) {
  const params = new URLSearchParams({ startDate, endDateExclusive })
  return RentalAvailabilitySchema.parse(
    await apiRequest(`${RENTAL_ORDER_ROUTES.availability(listingId)}?${params.toString()}`),
  )
}

export async function requestRentalOrder(input: {
  listingId: string
  body: RentalRequestInput
}): Promise<RentalOrder> {
  return RentalOrderSchema.parse(
    await apiRequest(RENTAL_ORDER_ROUTES.request(input.listingId), {
      method: 'POST',
      body: JSON.stringify(RentalRequestInputSchema.parse(input.body)),
    }),
  )
}

export async function fetchRentalOrdersPage(
  role: RentalOrderRole,
  cursor?: string,
): Promise<RentalOrderList> {
  const params = new URLSearchParams({ role, limit: '20' })
  if (cursor !== undefined) params.set('cursor', cursor)
  return RentalOrderListSchema.parse(
    await apiRequest(`${RENTAL_ORDER_ROUTES.base}?${params.toString()}`),
  )
}

export async function fetchRentalOrder(id: string): Promise<RentalOrder> {
  return RentalOrderSchema.parse(await apiRequest(RENTAL_ORDER_ROUTES.detail(id)))
}

export type RentalOrderAction =
  | { type: 'accept' | 'reconfirm'; termsVersion: number }
  | { type: 'reject' | 'withdraw' | 'cancel' }

export async function actOnRentalOrder(
  id: string,
  action: RentalOrderAction,
): Promise<RentalOrder> {
  return RentalOrderSchema.parse(
    await apiRequest(RENTAL_ORDER_ROUTES[action.type](id), {
      method: 'POST',
      body:
        'termsVersion' in action
          ? JSON.stringify({ termsVersion: action.termsVersion })
          : JSON.stringify({}),
    }),
  )
}

/** 交接状态（取物 / 归还的双确认与证据）。 */
export async function fetchRentalHandover(orderId: string) {
  return RentalHandoverSchema.parse(await apiRequest(RENTAL_HANDOVER_ROUTES.detail(orderId)))
}

export type RentalHandoverAction = 'pickup' | 'startReturn' | 'confirmReturn'

/** 交接动作（服务端幂等；重复确认返回当前状态）。 */
export async function actOnRentalHandover(orderId: string, action: RentalHandoverAction) {
  const path =
    action === 'pickup'
      ? RENTAL_HANDOVER_ROUTES.pickup(orderId)
      : action === 'startReturn'
        ? RENTAL_HANDOVER_ROUTES.startReturn(orderId)
        : RENTAL_HANDOVER_ROUTES.confirmReturn(orderId)
  return RentalHandoverSchema.parse(await apiRequest(path, { method: 'POST', body: '{}' }))
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error as { status: unknown }).status === 404
  )
}
