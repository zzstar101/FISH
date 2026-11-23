import { createFileRoute, Outlet } from '@tanstack/react-router'

/**
 * 租赁区布局（#712）：`/rental` 列表、`/rental/$listingId` 详情、
 * `/rental/$listingId/book` 预约、`/rental/orders*` 订单，都挂在这个父节点下。
 *
 * 父路由只渲染子路由，不持有页面状态（与 `/orders`、`/disputes` 同一结构）。
 */
export const Route = createFileRoute('/rental')({ component: RentalLayout })

function RentalLayout() {
  return <Outlet />
}
