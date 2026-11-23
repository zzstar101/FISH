import { createFileRoute } from '@tanstack/react-router'
import { RentalBookingPage } from '../features/rental/booking-page'

/**
 * `/rental/$listingId/book`：预约页是详情页的子路由。
 *
 * 为什么不与详情合并成一个页面：详情是公开读、预约要求登录且要拉可用性（多一次请求 +
 * 一份日期状态）。拆开后未登录访客不会为「点按钮才用得到」的查询付代价。
 */
export const Route = createFileRoute('/rental/$listingId/book')({
  component: RentalBookingRoute,
})

function RentalBookingRoute() {
  const { listingId } = Route.useParams()
  return <RentalBookingPage listingId={listingId} />
}
