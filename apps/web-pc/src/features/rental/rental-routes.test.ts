import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * 租赁路由结构守卫（#712）。
 *
 * 实测踩过的坑：`rental.$listingId.tsx` 最初**直接渲染详情**而没有 `<Outlet />`，
 * 于是 `/rental/:id/book` 匹配到「父路由 + 子路由」，父路由不渲染出口 → 子组件永不挂载，
 * URL 变了页面还是详情。这类问题不会让 typecheck / 单测失败（路由树本身是合法的），
 * 只会让用户点了「立即预约」看到的是同一个详情页。所以对源码结构断言。
 */
const ROUTES = path.join(import.meta.dir, '..', '..', 'routes')
const read = (file: string) => readFileSync(path.join(ROUTES, file), 'utf8')

describe('租赁路由嵌套', () => {
  test('单件出租的父路由是纯布局（只渲染 Outlet，不含详情组件）', () => {
    const file = read('rental.$listingId.tsx')
    expect(file).toContain('<Outlet />')
    // 父路由不能直接渲染详情页组件：那会让 /book 子路由被吞掉。
    expect(file).not.toContain('RentalDetailPage')
  })

  test('详情是 index 子路由，预约是 book 子路由（同级）', () => {
    expect(read('rental.$listingId.index.tsx')).toContain('RentalDetailPage')
    expect(read('rental.$listingId.book.tsx')).toContain('RentalBookingPage')
  })

  test('订单区父路由同样是纯布局', () => {
    expect(read('rental.orders.tsx')).toContain('<Outlet />')
    expect(read('rental.tsx')).toContain('<Outlet />')
  })
})
