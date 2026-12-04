import type { RentalCard, RentalSort } from '@fish/contracts/rentals/schema'
import { Button, Image, Input, ScrollView, Text, View } from '@tarojs/components'
import { ICONS } from '@/assets/lib-icons'
import EmptyState from '@/components/empty-state'
import LoadError from '@/components/load-error'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import { formatRentalAvailability, RENTAL_PRODUCT_TYPES } from '@/features/rental/product-types'
import { conditionLabel } from '@/lib/listing-labels'
import { formatAmount } from '@/lib/money'
import type { HomeRentalController } from './use-home-rental'

const SORT_OPTIONS: readonly { value: RentalSort; label: string }[] = [
  { value: 'newest', label: '最新' },
  { value: 'priceAsc', label: '低价' },
  { value: 'priceDesc', label: '高价' },
]

const DAYS_OPTIONS: readonly { value: number | undefined; label: string }[] = [
  { value: undefined, label: '不限' },
  { value: 1, label: '1天+' },
  { value: 3, label: '3天+' },
  { value: 7, label: '7天+' },
]

const SKELETON_KEYS = ['rk-1', 'rk-2', 'rk-3', 'rk-4'] as const

export const RENTAL_SEARCH_PLACEHOLDER = '搜相机、Switch、iPad…'

const [all, camera, phone, computer, gaming, ...otherTypes] = RENTAL_PRODUCT_TYPES
const RENTAL_CHIPS = [all, camera, gaming, computer, phone, ...otherTypes]

export function RentalSearch({ rental }: { rental: HomeRentalController }) {
  if (!rental.searchOpen) return null

  return (
    <View className="home__rental-search">
      <Image className="home__rental-search-ic" src={ICONS.searchMuted} mode="aspectFit" />
      <Input
        className="home__rental-search-input"
        value={rental.keyword}
        placeholder={RENTAL_SEARCH_PLACEHOLDER}
        maxlength={50}
        confirmType="search"
        focus={rental.searchFocus}
        onBlur={rental.blurSearch}
        onInput={(e) => rental.setKeyword(String(e.detail.value))}
        onConfirm={(e) => rental.submitSearch(String(e.detail.value))}
      />
      <Text className="home__rental-search-cancel" onClick={rental.clearSearch}>
        取消
      </Text>
    </View>
  )
}

export function RentalHero({ rental }: { rental: HomeRentalController }) {
  const { heroItem } = rental
  if (!heroItem) {
    return <View className="home__rental-hero home__hero-placeholder" aria-hidden />
  }

  const availability = formatRentalAvailability(heroItem.nextAvailableDate)
  return (
    <View className="home__rental-hero" onClick={() => void rental.openDetail(heroItem.id)}>
      {heroItem.coverUrl ? (
        <Image className="home__banner-image" src={heroItem.coverUrl} mode="aspectFill" />
      ) : (
        <View className="home__rental-hero-fallback">
          <Image className="home__rental-hero-key" src={ICONS.keyWhite} mode="aspectFit" />
        </View>
      )}
      <View className="home__hero-scrim" />
      <View className="home__hero-label">
        <View className={`home__rcard-dot${availability.live ? ' is-live' : ''}`} />
        <Text>{availability.text}</Text>
      </View>
      <View className="home__hero-verified home__hero-verified--rental">
        <Text>✦ 校园数码租赁</Text>
      </View>
      <View className="home__hero-footer">
        <View className="home__hero-copy">
          <Text className="home__hero-title">{heroItem.title}</Text>
          <Text className="home__hero-subtitle">
            {conditionLabel(heroItem.condition)} ·{' '}
            {heroItem.depositCents === 0 ? '免押' : `押 ¥${formatAmount(heroItem.depositCents)}`} ·
            可租 {heroItem.minDays}–{heroItem.maxDays} 天
          </Text>
        </View>
        <View className="home__hero-price home__hero-price--rental">
          <Text>¥{formatAmount(heroItem.dailyPriceCents)}</Text>
          <Text className="home__rental-hero-unit">/天</Text>
        </View>
      </View>
    </View>
  )
}

export function RentalFilters({
  rental,
  onOpenOrders,
}: {
  rental: HomeRentalController
  onOpenOrders: () => void
}) {
  return (
    <>
      <View className="home__rental-cats-bar">
        <ScrollView className="home__rental-types" scrollX enableFlex>
          <View className="home__rental-types-inner">
            {RENTAL_CHIPS.map((option) => (
              <View
                key={option.value}
                className={`home__rental-chip${rental.productType === option.value ? ' is-on' : ''}`}
                onClick={() => rental.setProductType(option.value)}
              >
                <Text>{option.label}</Text>
              </View>
            ))}
          </View>
        </ScrollView>
        <View
          className={`home__rental-chip home__rental-filter${rental.filterSummary || rental.filterOpen ? ' is-on' : ''}`}
          onClick={rental.toggleFilter}
        >
          <Text>{rental.filterSummary || '筛选'}</Text>
          <Image className="home__rental-filter-ic" src={ICONS.chevronDownMuted} mode="aspectFit" />
        </View>
        <View className="home__rental-chip home__rental-orders" onClick={onOpenOrders}>
          <Text>我的租赁 ›</Text>
        </View>
      </View>

      {rental.filterOpen ? (
        <View className="home__rental-popover">
          <View className="home__rental-pop-row">
            <Text className="home__rental-pop-label">排序</Text>
            <View className="home__rental-pop-chips">
              {SORT_OPTIONS.map((opt) => (
                <View
                  key={opt.value}
                  className={`home__rental-pop-chip${rental.sort === opt.value ? ' is-on' : ''}`}
                  onClick={() => rental.setSort(opt.value)}
                >
                  <Text>{opt.label}</Text>
                </View>
              ))}
            </View>
          </View>
          <View className="home__rental-pop-row home__rental-pop-row--seam">
            <Text className="home__rental-pop-label">至少可租</Text>
            <View className="home__rental-pop-chips">
              {DAYS_OPTIONS.map((opt) => (
                <View
                  key={String(opt.value ?? 'all')}
                  className={`home__rental-pop-chip${rental.days === opt.value ? ' is-gold-on' : ''}`}
                  onClick={() => rental.setDays(opt.value)}
                >
                  <Text>{opt.label}</Text>
                </View>
              ))}
            </View>
          </View>
        </View>
      ) : null}
    </>
  )
}

function RentalGalleryCard({ item, onOpen }: { item: RentalCard; onOpen: (id: string) => void }) {
  const avail = formatRentalAvailability(item.nextAvailableDate)
  const initial = item.owner.nickname.trim().slice(0, 1) || '鱼'

  return (
    <View className="home__rcard" onClick={() => onOpen(item.id)}>
      <View className="home__rcard-cover">
        {item.coverUrl ? (
          <Image className="home__rcard-img" src={item.coverUrl} mode="aspectFill" lazyLoad />
        ) : (
          <View className="home__rcard-empty">
            <Image className="home__rcard-empty-ic" src={ICONS.imageMuted} mode="aspectFit" />
          </View>
        )}
        <View className="home__rcard-avail">
          <View className={`home__rcard-dot${avail.live ? ' is-live' : ''}`} />
          <Text className="home__rcard-avail-tx">{avail.text}</Text>
        </View>
      </View>

      <View className="home__rcard-body">
        <Text className="home__rcard-title">{item.title}</Text>
        <View className="home__rcard-price-row">
          <View className="home__rcard-price">
            <Text className="home__rcard-amount">¥{formatAmount(item.dailyPriceCents)}</Text>
            <Text className="home__rcard-unit">/天</Text>
          </View>
          <Text className={`home__rcard-deposit${item.depositCents === 0 ? ' is-free' : ''}`}>
            {item.depositCents === 0 ? '免押' : `押 ¥${formatAmount(item.depositCents)}`}
          </Text>
        </View>

        <View className="home__rcard-foot">
          <Text className="home__rcard-days">
            {item.minDays}–{item.maxDays}天 · {conditionLabel(item.condition)}
          </Text>
          <View className="home__rcard-owner">
            <View className="home__rcard-av">
              {item.owner.avatarUrl ? (
                <Image
                  className="home__rcard-av-img"
                  src={item.owner.avatarUrl}
                  mode="aspectFill"
                />
              ) : (
                <Text className="home__rcard-av-ch">{initial}</Text>
              )}
            </View>
            <Text className="home__rcard-owner-name">{item.owner.nickname}</Text>
            {item.owner.authStatus === 'VERIFIED' ? (
              <View className="home__rcard-verified" />
            ) : null}
          </View>
        </View>
      </View>
    </View>
  )
}

export function RentalGridSection({ rental }: { rental: HomeRentalController }) {
  if (rental.failed) {
    return <LoadError onRetry={() => void rental.reload()} />
  }

  if (rental.loading) {
    return (
      <View className="home__rental-grid">
        {SKELETON_KEYS.map((key) => (
          <View key={key} className="home__skel">
            <View className="home__skel-img" />
            <View className="home__skel-bar" style={{ width: '76%' }} />
            <View className="home__skel-bar" style={{ width: '44%' }} />
          </View>
        ))}
      </View>
    )
  }

  if (rental.visibleItems.length === 0) {
    return (
      <EmptyState
        title={
          rental.nextCursor
            ? '这一页没有匹配设备'
            : rental.hasAnyFilter
              ? '没有匹配的在租设备'
              : '还没有人上架出租'
        }
        text={
          rental.nextCursor
            ? '点下方加载更多可继续查找更早发布的设备'
            : rental.hasAnyFilter
              ? '试试放宽租期或换个关键词'
              : '相机、平板、Switch，都可以按天出租给同校同学'
        }
        actionText={
          rental.nextCursor
            ? '加载更多设备'
            : rental.hasAnyFilter
              ? '重置筛选'
              : RENTAL_ENTRY_ENABLED
                ? '去发布出租'
                : undefined
        }
        onAction={
          rental.nextCursor
            ? () => void rental.loadMore()
            : rental.hasAnyFilter
              ? rental.resetFilters
              : rental.openPublish
        }
      />
    )
  }

  return (
    <>
      {rental.gridItems.length > 0 ? (
        <View className="home__rental-grid">
          {rental.gridItems.map((item) => (
            <RentalGalleryCard
              key={item.id}
              item={item}
              onOpen={(id) => void rental.openDetail(id)}
            />
          ))}
        </View>
      ) : null}

      {rental.nextCursor ? (
        <Button
          className="home__rental-more"
          loading={rental.loadingMore}
          disabled={rental.loadingMore}
          onClick={() => void rental.loadMore()}
        >
          加载更多设备
        </Button>
      ) : (
        <Text className="home__rental-end">已经到底了</Text>
      )}
    </>
  )
}
