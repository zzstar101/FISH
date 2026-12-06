import type { RentalCard, RentalDetail } from '@fish/contracts/rentals/schema'
import { Button, Image, Input, ScrollView, Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePageScroll, usePullDownRefresh } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import rentalStore from '@/assets/page-illustrations/home-rental.png'
import BackTop, { BACK_TOP_THRESHOLD } from '@/components/back-top'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import { fetchRentalFeed, RENTAL_LISTING_STATUS_CHANGED } from '@/features/rental/api'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import {
  classifyRentalProduct,
  RENTAL_PRODUCT_TYPES,
  type RentalProductType,
} from '@/features/rental/product-types'
import { formatAmount } from '@/lib/money'
import './index.scss'

/**
 * 租赁广场（#706 RNT-02）。
 *
 * ## 与首页 / 分类页的关系
 *
 * 广场是**独立页面**（`pkg-rental` 分包），不复用首页的瀑布流：出租卡片的字段集不同
 * （日租价、押金、可租天数区间），复用会让每张卡都带「这是出售还是出租」的分支。
 *
 * ## 分页
 *
 * 服务端游标分页。每批最多取 5 页，分类应用于已加载的商品。
 */
export default function RentalSquarePage() {
  const [items, setItems] = useState<RentalCard[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [productType, setProductType] = useState<RentalProductType | 'all'>('all')
  const [searching, setSearching] = useState(false)
  const [showBackTop, setShowBackTop] = useState(false)

  /** 请求代次：切筛选 / 卸载后，旧响应不得覆盖新结果（与首页同一手法）。 */
  const requestSeq = useRef(0)
  const requestedQuery = useRef('')
  const loadedQuery = useRef<string | null>(null)
  const loadedBatches = useRef(0)
  const refreshing = useRef(false)
  const returningFromDetail = useRef(false)

  const load = useCallback(
    async (options: { silent?: boolean; keyword?: string } = {}) => {
      const activeKeyword = options.silent
        ? requestedQuery.current
        : (options.keyword ?? keyword).trim()
      requestedQuery.current = activeKeyword
      const seq = ++requestSeq.current
      const refreshLoadedQuery = options.silent === true && loadedQuery.current === activeKeyword
      const keepResults = refreshLoadedQuery && items.length > 0
      const batches = refreshLoadedQuery ? loadedBatches.current : 1
      refreshing.current = true
      setLoadingMore(keepResults)
      setLoading(!keepResults)
      setFailed(false)
      setSearching(Boolean(activeKeyword))
      try {
        const page = await fetchRentalFeed(activeKeyword ? { keyword: activeKeyword } : {}, batches)
        if (seq !== requestSeq.current) return
        setItems(page.items)
        setNextCursor(page.nextCursor)
        loadedQuery.current = activeKeyword
        loadedBatches.current = batches
        setFailed(false)
      } catch {
        if (seq !== requestSeq.current) return
        if (keepResults) {
          void Taro.showToast({ title: '刷新失败，请重试', icon: 'none' })
        } else {
          setFailed(true)
        }
      } finally {
        if (seq === requestSeq.current) {
          refreshing.current = false
          setLoadingMore(false)
          setLoading(false)
        }
      }
    },
    [items.length, keyword],
  )

  async function loadMore() {
    if (!nextCursor || loadedQuery.current === null || refreshing.current || loadingMore) return
    const seq = ++requestSeq.current
    setLoadingMore(true)
    try {
      const page = await fetchRentalFeed({
        keyword: loadedQuery.current || undefined,
        cursor: nextCursor,
      })
      if (seq !== requestSeq.current) return
      setItems((previous) => [...previous, ...page.items])
      setNextCursor(page.nextCursor)
      loadedBatches.current += 1
    } catch {
      if (seq === requestSeq.current) {
        void Taro.showToast({ title: '加载失败，请重试', icon: 'none' })
      }
    } finally {
      if (seq === requestSeq.current) setLoadingMore(false)
    }
  }

  useEffect(() => {
    const refreshListing = (id: string, status: RentalDetail['status']) => {
      if (status === 'OFFLINE') {
        setItems((previous) => previous.filter((item) => item.id !== id))
      }
      void load({ silent: true })
    }
    Taro.eventCenter.on(RENTAL_LISTING_STATUS_CHANGED, refreshListing)
    return () => {
      Taro.eventCenter.off(RENTAL_LISTING_STATUS_CHANGED, refreshListing)
    }
  }, [load])

  // 从卡片打开详情时保留列表，上下架由状态事件刷新。
  // 从发布流程返回时刷新已提交的搜索，同时保留分页深度。
  useDidShow(() => {
    if (returningFromDetail.current) {
      returningFromDetail.current = false
      return
    }
    void load({ silent: true })
  })

  usePullDownRefresh(async () => {
    await load({ silent: true })
    await Taro.stopPullDownRefresh()
  })

  usePageScroll((event) => {
    setShowBackTop(event.scrollTop > BACK_TOP_THRESHOLD)
  })

  const openDetail = useCallback(async (id: string) => {
    if (returningFromDetail.current) return
    returningFromDetail.current = true
    try {
      await Taro.navigateTo({ url: `/pkg-rental/pages/rental-detail/index?id=${id}` })
    } catch {
      returningFromDetail.current = false
      void Taro.showToast({ title: '详情打开失败，请重试', icon: 'none' })
    }
  }, [])

  const goPublish = useCallback(async () => {
    await Taro.navigateTo({ url: '/pkg-rental/pages/rental-publish/index' })
  }, [])

  const filtered = searching || productType !== 'all'
  const visibleItems =
    productType === 'all'
      ? items
      : items.filter((item) => classifyRentalProduct(item.title) === productType)

  return (
    <View className="rs">
      <TopBar variant="glass" spacer back center={<Text className="rs__title">租赁广场</Text>} />

      <View className="rs__hero">
        <View className="rs__hero-copy">
          <Text className="rs__hero-title">校园数码租赁</Text>
          <Text className="rs__hero-note">按天租用，校内取还</Text>
          <Button
            className="rs__orders"
            onClick={() => void Taro.navigateTo({ url: '/pkg-rental/pages/rental-orders/index' })}
          >
            我的租赁
            <Image className="rs__orders-arrow" src={ICONS.chevronRightMuted} mode="aspectFit" />
          </Button>
        </View>
        <View className="rs__hero-art">
          <Image className="rs__hero-icon" src={rentalStore} mode="aspectFit" />
        </View>
      </View>

      <View className="rs__filters">
        <View className="rs__search">
          <Image className="rs__search-icon" src={ICONS.searchMuted} mode="aspectFit" />
          <Input
            className="rs__search-input"
            value={keyword}
            placeholder="搜索想租的东西"
            maxlength={50}
            confirmType="search"
            onInput={(event) => setKeyword(String(event.detail.value))}
            onConfirm={() => void load()}
          />
          <Button className="rs__search-submit" onClick={() => void load()}>
            搜索
          </Button>
        </View>
        <ScrollView
          className="rs__types"
          aria-label="商品分类"
          scrollX
          enableFlex
          scrollIntoView={productType === 'all' ? 'rs-type-all' : undefined}
        >
          <View className="rs__types-inner">
            {RENTAL_PRODUCT_TYPES.map((option) => (
              <Button
                key={option.value}
                id={`rs-type-${option.value}`}
                className={`rs__type${productType === option.value ? ' is-on' : ''}`}
                aria-pressed={productType === option.value}
                onClick={() => setProductType(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </View>
        </ScrollView>
      </View>

      <View className="rs__section">
        <Text className="rs__section-title">{filtered ? '筛选结果' : '可租好物'}</Text>
        {!loading && !failed && visibleItems.length > 0 ? (
          <Text className="rs__count">
            {nextCursor ? '已加载 ' : ''}
            {visibleItems.length} 件
          </Text>
        ) : null}
      </View>

      {failed ? (
        <LoadError onRetry={() => void load({ silent: true })} />
      ) : loading ? (
        <View className="rs__skeleton">
          {/* 骨架是静态装饰，用固定 key 而不是数组下标（下标 key 在数量变化时会复用错节点）。 */}
          {SKELETON_KEYS.map((key) => (
            <View key={key} className="rs__skeleton-card" />
          ))}
        </View>
      ) : visibleItems.length === 0 ? (
        <View className="rs__empty">
          <Image className="rs__empty-icon" src={rentalStore} mode="aspectFit" />
          <Text className="rs__empty-title">
            {nextCursor
              ? '当前未找到匹配商品'
              : filtered
                ? '没有找到符合条件的物品'
                : '还没有人出租'}
          </Text>
          <Text className="rs__empty-hint">
            {nextCursor
              ? '可以继续查看更早发布的商品'
              : filtered
                ? '试试其他关键词或分类'
                : '相机、手机、平板，都可以按天出租'}
          </Text>
          {filtered ? (
            <Button
              className="rs__empty-btn"
              onClick={() => {
                setKeyword('')
                setProductType('all')
                if (searching) void load({ keyword: '' })
              }}
            >
              清除筛选
            </Button>
          ) : RENTAL_ENTRY_ENABLED ? (
            <Button className="rs__empty-btn" onClick={goPublish}>
              发布出租
            </Button>
          ) : null}
        </View>
      ) : (
        <View className="rs__list">
          {visibleItems.map((item) => (
            <View key={item.id} className="rs__card" onClick={() => void openDetail(item.id)}>
              <View className="rs__cover">
                {item.coverUrl ? (
                  <Image className="rs__cover-img" src={item.coverUrl} mode="aspectFill" lazyLoad />
                ) : (
                  <View className="rs__cover-empty">
                    <Image className="rs__placeholder" src={rentalStore} mode="aspectFit" />
                    <Text>暂无图片</Text>
                  </View>
                )}
              </View>
              <View className="rs__info">
                <Text className="rs__name">{item.title}</Text>
                <View className="rs__price-row">
                  <Text className="rs__price">¥{formatAmount(item.dailyPriceCents)}</Text>
                  <Text className="rs__unit">/天</Text>
                </View>
                <View className="rs__meta">
                  <Text className="rs__meta-item">
                    {item.depositCents === 0 ? '免押' : `押金 ¥${formatAmount(item.depositCents)}`}
                  </Text>
                  <Text className="rs__meta-item">
                    {item.minDays}–{item.maxDays} 天
                  </Text>
                </View>
                <View className="rs__owner">
                  <Text className="rs__owner-name">{item.owner.nickname}</Text>
                  {item.owner.authStatus === 'VERIFIED' ? (
                    <Text className="rs__owner-badge">已认证</Text>
                  ) : null}
                </View>
              </View>
            </View>
          ))}
          {!nextCursor ? <Text className="rs__end">已经到底了</Text> : null}
        </View>
      )}

      {!loading && !failed && nextCursor ? (
        <Button
          className="rs__load-more"
          loading={loadingMore}
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          加载更多商品
        </Button>
      ) : null}

      {showBackTop ? (
        <BackTop
          show={showBackTop}
          // 发布钮比安全区高 20rpx，加 L 档高和 40rpx 间距。
          bottom="calc(156rpx + env(safe-area-inset-bottom))"
          onTop={() => void Taro.pageScrollTo({ scrollTop: 0 })}
        />
      ) : null}

      {RENTAL_ENTRY_ENABLED ? (
        <Button className="rs__fab" onClick={goPublish}>
          <Image className="rs__fab-icon" src={ICONS.plusWhite} mode="aspectFit" />
          发布出租
        </Button>
      ) : null}
    </View>
  )
}

/** 骨架占位的固定 key（见渲染处的说明）。 */
const SKELETON_KEYS = ['s1', 's2', 's3', 's4'] as const
