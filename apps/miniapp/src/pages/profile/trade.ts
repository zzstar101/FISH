import type { RealCounts } from '@/features/profile/counts'

export type TradeCell = {
  key: 'onsale' | 'sold' | 'bought' | 'rental' | 'review'
  label: string
  url: string
  count: number | null
  ariaLabel?: string
}

export function profileTradeCells(counts: RealCounts, activeRentals?: number): TradeCell[] {
  const cells: TradeCell[] = [
    {
      key: 'onsale',
      label: '在售',
      url: '/pkg-browse/pages/mylist/index',
      count: counts.activeListings,
    },
    {
      key: 'sold',
      label: '卖出',
      url: '/pkg-trade/pages/orders-sell/index',
      count: counts.pendingMeetupSell,
    },
    {
      key: 'bought',
      label: '买入',
      url: '/pkg-trade/pages/orders-buy/index',
      count: counts.pendingMeetupBuy,
    },
  ]
  if (activeRentals !== undefined) {
    cells.push({
      key: 'rental',
      label: '租赁',
      url: '/pkg-rental/pages/rental-orders/index',
      count: activeRentals,
      ariaLabel: activeRentals > 0 ? `我的租赁档期，${activeRentals} 笔进行中` : '我的租赁档期',
    })
  }
  cells.push({
    key: 'review',
    label: '评价',
    url: '/pkg-browse/pages/comments/index',
    count: null,
  })
  return cells
}
