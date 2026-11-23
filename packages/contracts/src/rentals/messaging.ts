import { z } from 'zod'
import { RentalOrderIdSchema } from '../system/public-id'

/** Published milestones from the order event log. Partial handover confirmations stay in order detail. */
export const rentalMessagingEventSchema = z.enum([
  'REQUESTED',
  'ACCEPTED',
  'REJECTED',
  'WITHDRAWN',
  'CANCELLED',
  'EXPIRED',
  'TERMS_RECONFIRMED',
  'PICKUP_COMPLETED',
  'PICKUP_BLOCKED',
  'RETURN_STARTED',
  'RETURN_COMPLETED',
])
export type RentalMessagingEvent = z.infer<typeof rentalMessagingEventSchema>

export const rentalMessageSchema = z.object({
  orderId: RentalOrderIdSchema,
  event: rentalMessagingEventSchema,
  startDate: z.iso.date(),
  endDateExclusive: z.iso.date(),
})

export const RENTAL_MESSAGING_TITLES: Record<RentalMessagingEvent, string> = {
  REQUESTED: '已发起租赁预约',
  ACCEPTED: '租赁预约已接受',
  REJECTED: '租赁预约已拒绝',
  WITHDRAWN: '租赁预约已撤回',
  CANCELLED: '租赁预约已取消',
  EXPIRED: '租赁预约已过期',
  TERMS_RECONFIRMED: '租赁条款已重新确认',
  PICKUP_COMPLETED: '双方已确认取物',
  PICKUP_BLOCKED: '物品尚未归还，暂无法取物',
  RETURN_STARTED: '已发起归还确认',
  RETURN_COMPLETED: '双方已确认物品归还',
}
