import { createFileRoute, Outlet } from '@tanstack/react-router'

/**
 * 单件出租的布局（`/rental/$listingId`）。
 *
 * 详情（`index`）与预约（`book`）是同级子路由，父节点只渲染 `<Outlet />`。
 *
 * 最初的写法把详情**直接**渲染在父路由里，于是 `/rental/:id/book` 匹配到的是「父路由 + 子路由」，
 * 而父路由没有 `<Outlet />` —— 子路由组件永远不挂载，URL 换了但页面还是详情（实测发现）。
 */
export const Route = createFileRoute('/rental/$listingId')({ component: RentalListingLayout })

function RentalListingLayout() {
  return <Outlet />
}
