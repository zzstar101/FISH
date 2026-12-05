import type { ListingCategory } from '@fish/contracts/listings/schema'
import dorm from '@/assets/page-illustrations/banner-dorm.jpg'
import exchange from '@/assets/page-illustrations/banner-exchange.jpg'
import textbooks from '@/assets/page-illustrations/banner-textbooks.jpg'

export const BANNERS = [
  { title: '校园闲置交换站', image: exchange },
  { title: '教材交换', image: textbooks },
  { title: '宿舍好物', image: dorm },
] as const

export function canAutoPlayBanner(pageVisible: boolean, inView: boolean, manual: boolean): boolean {
  return pageVisible && inView && !manual
}

/**
 * 推导首页 Today Hero 的候选商品列表。
 *
 * Hero 固定绑定首页推荐流（`ALL`），切分类时不随分类列表清空或跳换；
 * 仅当请求失败时保底不动，以及在尚无候选时允许非 `ALL` 分类成功返回后兜底填充。
 */
export function nextHeroListings<T>(
  prev: readonly T[],
  scope: ListingCategory | 'ALL',
  nextItems: readonly T[],
  failed: boolean,
): readonly T[] {
  if (failed) return prev
  if (scope === 'ALL') return nextItems
  return prev.length > 0 ? prev : nextItems
}

/**
 * 从 Hero 候选列表里挑第一件有商品图、在售且未被本机隐藏的商品。
 */
export function selectHeroFeatured<
  T extends { id: string; status: string; images: readonly string[] },
>(heroListings: readonly T[], hiddenIds: readonly string[]): T | undefined {
  return heroListings.find(
    (item) => item.status === 'ACTIVE' && item.images.length > 0 && !hiddenIds.includes(item.id),
  )
}
