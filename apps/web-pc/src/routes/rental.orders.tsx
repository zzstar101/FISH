import { createFileRoute, Outlet } from '@tanstack/react-router'

export type RentalOrdersSearch = { role: 'renter' | 'owner' }

/**
 * 租赁订单区布局（#712）。
 *
 * `role` 只接受 `renter` / `owner` 两个字面量；非法值回落 `renter`（与 `/orders` 的
 * `role` 校验同一手法 —— URL 是用户可编辑的，不能让一个乱填的值把页面打成空态）。
 */
export const Route = createFileRoute('/rental/orders')({
  validateSearch: (search: Record<string, unknown>): RentalOrdersSearch => ({
    role: search.role === 'owner' ? 'owner' : 'renter',
  }),
  component: RentalOrdersLayout,
})

function RentalOrdersLayout() {
  return <Outlet />
}
