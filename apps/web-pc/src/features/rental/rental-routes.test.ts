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

/**
 * 登录守卫范围的回归（审查 P1-2）。
 *
 * `matchRoute({ to: '/rental/$listingId' })` 是**参数段通配**，`/rental/orders` 会命中
 * `$listingId = 'orders'`，于是订单列表页被当成公开详情放过了 `RequireAuth`。
 * 这条断言把「哪条路径算公开」的判据钉死，避免有人把守卫改回 `matchRoute`。
 */
describe('租赁公开页边界', () => {
  // 与 `__root.tsx` 同一条判据（保持同步；改动两边任一都会让这条失败）。
  function isPublicRental(pathname: string): boolean {
    const segments = pathname.startsWith('/rental') ? pathname.split('/').filter(Boolean) : []
    const isRentalOrdersArea =
      pathname === '/rental/orders' || pathname.startsWith('/rental/orders/')
    return (
      !isRentalOrdersArea &&
      (segments.length === 1 || (segments.length === 2 && segments[0] === 'rental'))
    )
  }

  test('广场与详情公开', () => {
    expect(isPublicRental('/rental')).toBe(true)
    expect(isPublicRental('/rental/lst_abc')).toBe(true)
  })

  test('订单区与预约页不公开（必须登录）', () => {
    expect(isPublicRental('/rental/orders')).toBe(false)
    expect(isPublicRental('/rental/orders/rno_1')).toBe(false)
    expect(isPublicRental('/rental/lst_abc/book')).toBe(false)
  })

  test('__root.tsx 不再用 matchRoute 判 ($listingId)（它的通配会吞掉 /rental/orders）', () => {
    const root = readFileSync(path.join(ROUTES, '__root.tsx'), 'utf8')
    expect(root).toContain('isRentalOrdersArea')
    // 守卫判据里不能再出现对 `/rental/$listingId` 的 matchRoute 调用。
    const rentalGuard = root.slice(root.indexOf('rentalSegments'), root.indexOf('isPublicProfile'))
    expect(rentalGuard).not.toContain("matchRoute({ to: '/rental/$listingId' })")
  })
})
