import { Button, Image, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { HOME_CATEGORY_ICONS } from '@/assets/home-icons'
import { ICONS } from '@/assets/lib-icons'
import type { WishHit } from '@/features/match/adapt'
import { WISH_HIT_ROWS, type WishHitList } from '@/features/wish/load'
import { categoryLabel, conditionLabel } from '@/lib/listing-labels'
import { formatAmount, formatYuan } from '@/lib/money'
import type { MockWish, MockWishPoolItem } from '@/mock/types'
import { wishHitLink } from './list-state'

/** 预算区间文案：设计稿是「¥30–50」（中间用 en dash，不是 hyphen） */
function budgetRange(minCents: number, maxCents: number): string {
  return `¥${formatAmount(minCents)}–${formatAmount(maxCents)}`
}

/** 命中行的发布时间：稿是「2 小时前发布」，视图只给相对小时数 */
function timeAgo(hoursAgo: number): string {
  if (hoursAgo < 1) return '刚刚'
  if (hoursAgo < 24) return `${Math.round(hoursAgo)} 小时前`
  const days = Math.round(hoursAgo / 24)
  return days <= 1 ? '昨天' : `${days} 天前`
}

/** 命中商品行（`.mw` 卡内嵌的「愿望成真」列表） */
function HitRow({ view }: { view: WishHit }) {
  const { listing } = view
  return (
    <View
      className="wishhit"
      onClick={() =>
        void Taro.navigateTo({ url: `/pkg-browse/pages/listing-detail/index?id=${listing.id}` })
      }
    >
      <View className="wishhit__thumb">
        <Image className="wishhit__img" src={listing.coverUrl} mode="aspectFill" lazyLoad />
      </View>
      <View className="wishhit__main">
        <Text className="wishhit__title">{listing.title}</Text>
        <View className="wishhit__sub">
          <Text className="wishhit__price">{formatYuan(listing.priceCents)}</Text>
          <Text className="wishhit__time">
            · {conditionLabel(listing.condition)} · {timeAgo(listing.createdHoursAgo)}
          </Text>
        </View>
      </View>
      <View className="wishhit__cta">
        <Text>去看看</Text>
      </View>
    </View>
  )
}

export function MineCard({
  wish,
  hitList,
  highlightKey,
  onActions,
}: {
  wish: MockWish
  hitList?: WishHitList
  highlightKey?: number
  onActions: () => void
}) {
  /**
   * 命中数优先用 `/matches` 的 `total`（与匹配结果页同一口径：阈值过滤 +
   * 排除下架/超预算），拿不到（终态愿望不拉、或单条请求失败）才退回契约的
   * `matchCount`。两者可能不同：`matchCount` 数的是库里的行数，`/matches`
   * 另有阈值与商品状态过滤，且**终态愿望的 /matches 恒为空**。
   */
  const hitCount = hitList?.total ?? wish.matchCount
  // 门禁抽成纯函数（`list-state.ts`）：终态不给死链接、失败不静默、
  // 0 命中仍给提示。判定与测试都在那里。
  const hitLink = wishHitLink(wish, hitList)
  // 审核态与生命周期正交：待审/被驳回的愿望不会进入愿望池与匹配。
  // `pendingReview` 只表示「编辑正在复审」，公开字段仍是被批准的旧版本。
  // 初始待审（从未有公开通过版本）即使又被编辑，也不能说「展示已通过版本」。
  const moderationNote =
    wish.moderationStatus === 'PENDING_REVIEW'
      ? '审核中，通过后进入愿望池与匹配'
      : wish.moderationStatus === 'REJECTED'
        ? '未通过审核，不会公开展示'
        : wish.pendingReview
          ? '修改审核中，当前展示已通过的版本'
          : null
  const cardTone =
    wish.status === 'CLOSED'
      ? ' mw--dim'
      : wish.status === 'FULFILLED'
        ? ' mw--fulfilled'
        : hitCount > 0
          ? ' mw--hit'
          : ''
  const statusText =
    wish.status === 'CLOSED'
      ? '已关闭'
      : wish.status === 'FULFILLED'
        ? '✦ 已圆梦'
        : hitCount > 0
          ? `已命中 ${hitCount} 件${hitLink === 'linked' ? ' ›' : ''}`
          : '寻物中'
  const pillTone =
    wish.status === 'CLOSED' ? 'is-cancel' : wish.status === 'FULFILLED' ? 'is-done' : 'is-pending'
  return (
    <View id={`wish-card-${wish.id}`} className={`mw${cardTone}`}>
      {highlightKey !== undefined ? (
        <View key={highlightKey} className="mw__highlight" aria-hidden />
      ) : null}
      <View className="mw__top">
        <View className="mw__main">
          <Text className="mw__kw">{wish.keyword}</Text>
          <Text className="mw__subline">
            预算 {budgetRange(wish.budgetMinCents, wish.budgetMaxCents)} ·{' '}
            {categoryLabel(wish.category)}
          </Text>
        </View>
        <View className="mw__top-right">
          {hitLink === 'linked' || hitLink === 'empty' ? (
            <Button
              className={`mw__pill ${pillTone} is-clickable${hitLink === 'empty' ? ' is-seeking' : ''}`}
              onClick={() => {
                if (hitLink === 'empty') {
                  void Taro.showToast({ title: '还没命中：先调整预算或关键词', icon: 'none' })
                  return
                }
                void Taro.navigateTo({ url: `/pkg-browse/pages/match/index?wishId=${wish.id}` })
              }}
            >
              {statusText}
            </Button>
          ) : (
            <Text className={`mw__pill ${pillTone}`}>{statusText}</Text>
          )}
          <Button className="mw__more" aria-label="愿望操作" onClick={onActions}>
            ···
            <Text className="wish__assistive-text">愿望操作</Text>
          </Button>
        </View>
      </View>
      {moderationNote !== null ? (
        <Text className={`mw__mod${wish.moderationStatus === 'REJECTED' ? ' is-rejected' : ''}`}>
          {moderationNote}
        </Text>
      ) : null}
      {wish.status === 'ACTIVE' && hitList && hitList.items.length > 0 ? (
        <View className="mw__truth">
          <View className="mw__truth-hd">
            <Image className="mw__truth-ic" src={ICONS.checkBrand} mode="aspectFit" />
            <Text>{`愿望成真 · 同校命中 ${hitCount} 件`}</Text>
          </View>
          {hitList.items.slice(0, WISH_HIT_ROWS).map((view) => (
            <HitRow key={view.match.id} view={view} />
          ))}
        </View>
      ) : null}
    </View>
  )
}

export function PoolCard({ item }: { item: MockWishPoolItem }) {
  const keyword = encodeURIComponent(item.keyword)
  return (
    <View className="pool">
      <View className="pool__top">
        <View className="pool__main">
          <Text className="pool__kw">{item.keyword}</Text>
          <View className="pool__cat">
            <Image
              className="pool__cat-ic"
              src={HOME_CATEGORY_ICONS[item.category]}
              mode="aspectFit"
            />
            <Text>{categoryLabel(item.category)}</Text>
          </View>
        </View>
        <Text className={`pool__badge${item.wantCount >= 10 ? ' is-hot' : ''}`}>
          {item.wantCount} 条同求
        </Text>
      </View>
      <View className="pool__meta">
        <Text className="pool__budget">
          常见预算 <Text className="pool__budget-val">{formatYuan(item.medianBudgetCents)}</Text>
        </Text>
        <View className="pool__actions">
          <Button
            className="wish-small-button pool__buy"
            onClick={() =>
              void Taro.navigateTo({
                url: `/pkg-social/pages/wish-publish/index?keyword=${keyword}&category=${item.category}`,
              })
            }
          >
            + 我也想要
          </Button>
          <Button
            className="wish-small-button"
            onClick={() =>
              void Taro.navigateTo({
                url: `/pages/sell/index?title=${keyword}&category=${item.category}`,
              })
            }
          >
            我有闲置 ›
          </Button>
        </View>
      </View>
    </View>
  )
}
