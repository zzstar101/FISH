import {
  NOTIFICATION_ROUTES,
  RENTAL_NOTIFICATION_HEADER,
} from '@fish/contracts/notifications/routes'
import {
  type NotificationDto,
  type NotificationListResponse,
  notificationDtoSchema,
  notificationListResponseSchema,
  notificationUnreadCountSchema,
} from '@fish/contracts/notifications/schema'
import { apiRequest } from '../../lib/api-client'

export const NOTIFICATION_PAGE_LIMIT = 50

/**
 * 租赁类通知（订单里程碑 + 到期提醒）需要显式声明「本客户端能渲染」才由服务端放出。
 *
 * 服务端的 `projectable` 默认过滤 `type = 'RENTAL'`，只有带这个头的请求才包含它们
 * （见 `apps/api/src/modules/notifications/store.ts`）。PC 此前没带，导致 #711 的到期提醒
 * 与 #709 的订单里程碑在 PC 上永远看不到 —— 而 `notification-view.ts` 又为它们写了文案分支
 * （死代码）。这里与小程序 `features/chat/api.ts` 对齐。
 */
const rentalNotificationHeaders = { [RENTAL_NOTIFICATION_HEADER]: '1' }

export async function fetchNotifications(
  limit = NOTIFICATION_PAGE_LIMIT,
): Promise<NotificationListResponse> {
  const payload = await apiRequest(`${NOTIFICATION_ROUTES.base}?limit=${limit}`, {
    headers: rentalNotificationHeaders,
  })
  return notificationListResponseSchema.parse(payload)
}

export async function fetchUnreadNotificationCount(): Promise<number> {
  const payload = await apiRequest(NOTIFICATION_ROUTES.unreadCount, {
    headers: rentalNotificationHeaders,
  })
  return notificationUnreadCountSchema.parse(payload).unreadCount
}

/** 标记单条通知已读；服务端幂等，返回更新后的通知。 */
export async function markNotificationRead(id: string): Promise<NotificationDto> {
  const payload = await apiRequest(NOTIFICATION_ROUTES.markRead(id), {
    method: 'POST',
    headers: rentalNotificationHeaders,
  })
  return notificationDtoSchema.parse(payload)
}
