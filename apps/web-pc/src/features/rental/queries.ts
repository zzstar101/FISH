import type { RentalOrderRole } from '@fish/contracts/rentals/orders'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  actOnRentalHandover,
  actOnRentalOrder,
  fetchRentalDetail,
  fetchRentalFeed,
  fetchRentalHandover,
  fetchRentalOrder,
  fetchRentalOrdersPage,
  type RentalFeedArgs,
  requestRentalOrder,
} from './api'

/**
 * 租赁域的查询/变更 hooks（#712）。
 *
 * 与出售域同一套 queryClient 纪律：key 带 `pc` 前缀与账号无关的维度（角色/筛选），
 * 切号由 `session-cache` 的代际机制统一清理（见 `lib/query-client.ts`）。
 */
export const rentalKeys = {
  all: ['pc', 'rentals'] as const,
  feed: (args: RentalFeedArgs) => ['pc', 'rentals', 'feed', args] as const,
  detail: (listingId: string) => ['pc', 'rentals', 'detail', listingId] as const,
  orders: (role: RentalOrderRole) => ['pc', 'rentals', 'orders', role] as const,
  order: (orderId: string) => ['pc', 'rentals', 'order', orderId] as const,
  handover: (orderId: string) => ['pc', 'rentals', 'handover', orderId] as const,
}

export function useRentalFeed(args: RentalFeedArgs) {
  return useInfiniteQuery({
    queryKey: rentalKeys.feed(args),
    queryFn: ({ pageParam }) => fetchRentalFeed({ ...args, cursor: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 30_000,
  })
}

export function useRentalDetail(listingId: string) {
  return useQuery({
    queryKey: rentalKeys.detail(listingId),
    // 404 → null（页面显示「不存在 / 已下架」空态，不当成请求失败）。
    queryFn: () => fetchRentalDetail(listingId),
    staleTime: 15_000,
  })
}

export function useRentalOrders(role: RentalOrderRole, enabled = true) {
  return useInfiniteQuery({
    queryKey: rentalKeys.orders(role),
    queryFn: ({ pageParam }) => fetchRentalOrdersPage(role, pageParam ?? undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 15_000,
    enabled,
  })
}

export function useRentalOrder(orderId: string) {
  return useQuery({
    queryKey: rentalKeys.order(orderId),
    queryFn: () => fetchRentalOrder(orderId),
    staleTime: 10_000,
  })
}

/** 发起预约。成功后让广场与两角色的订单列表失效（新单会同时出现在双方列表里）。 */
export function useRequestRental() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: requestRentalOrder,
    onSuccess: (order) => {
      queryClient.setQueryData(rentalKeys.order(order.id), order)
      void queryClient.invalidateQueries({ queryKey: rentalKeys.all })
    },
  })
}

/** 订单动作（接单 / 拒绝 / 撤回 / 取消 / 重确认）。成功后直接写回详情缓存。 */
export function useRentalOrderAction(orderId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (action: Parameters<typeof actOnRentalOrder>[1]) =>
      actOnRentalOrder(orderId, action),
    onSuccess: (order) => {
      queryClient.setQueryData(rentalKeys.order(orderId), order)
      void queryClient.invalidateQueries({ queryKey: rentalKeys.all })
    },
  })
}

/** 交接状态（取物 / 归还）。只在 ACCEPTED / IN_USE 的单上启用。 */
export function useRentalHandover(orderId: string, enabled: boolean) {
  return useQuery({
    queryKey: rentalKeys.handover(orderId),
    queryFn: () => fetchRentalHandover(orderId),
    staleTime: 5_000,
    enabled,
  })
}

/** 交接动作。成功后刷新交接状态与订单详情（状态会随双确认推进）。 */
export function useRentalHandoverAction(orderId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (action: Parameters<typeof actOnRentalHandover>[1]) =>
      actOnRentalHandover(orderId, action),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: rentalKeys.handover(orderId) })
      void queryClient.invalidateQueries({ queryKey: rentalKeys.order(orderId) })
    },
  })
}
