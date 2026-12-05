import type { RentalCard, RentalSort } from '@fish/contracts/rentals/schema'
import {
  classifyRentalProduct,
  formatRentalFilterSummary,
  type RentalProductType,
} from '@/features/rental/product-types'

export type RentalQueryKey = {
  keyword: string
  sort: RentalSort
  days: number | undefined
}

export function sameRentalQuery(a: RentalQueryKey | null, b: RentalQueryKey): boolean {
  return a !== null && a.keyword === b.keyword && a.sort === b.sort && a.days === b.days
}

/**
 * 仅在「静默刷新 + 当前屏幕上没有错屏 + 已有条目 + 查询条件与屏幕完全一致」时留用旧列表；
 * 切换关键词 / 排序 / 起租天数或从失败态恢复时，必须清空旧结果避免跨条件复活或吞掉错态。
 */
export function shouldKeepRentalListOnReload(input: {
  silent: boolean
  failed: boolean
  itemsLength: number
  loadedQuery: RentalQueryKey | null
  nextQuery: RentalQueryKey
}): boolean {
  return (
    input.silent &&
    !input.failed &&
    input.itemsLength > 0 &&
    sameRentalQuery(input.loadedQuery, input.nextQuery)
  )
}

/** 拆出首页租赁频道展示所需的分类过滤、Hero 独立条、双列网格与筛选摘要。 */
export function deriveRentalFeedSlices(input: {
  items: readonly RentalCard[]
  productType: RentalProductType | 'all'
  appliedKeyword: string
  sort: RentalSort
  days: number | undefined
  loading: boolean
  failed: boolean
}) {
  const visibleItems =
    input.productType === 'all'
      ? [...input.items]
      : input.items.filter((item) => classifyRentalProduct(item.title) === input.productType)

  const isDefaultView =
    input.productType === 'all' &&
    input.appliedKeyword === '' &&
    input.sort === 'newest' &&
    input.days === undefined

  // 筛选和搜索共用画报位置，首件结果只在画报展示一次。
  const heroItem = !input.loading && !input.failed ? (visibleItems[0] ?? null) : null
  const gridItems = heroItem ? visibleItems.slice(1) : visibleItems
  const filterSummary = formatRentalFilterSummary(input.sort, input.days)
  const hasAnyFilter = !isDefaultView

  return {
    visibleItems,
    isDefaultView,
    heroItem,
    gridItems,
    filterSummary,
    hasAnyFilter,
  }
}
