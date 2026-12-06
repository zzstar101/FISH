import type { TrendingWishesResponse } from '@fish/contracts/wishes/schema'
import { Button, ScrollView, Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePageScroll } from '@tarojs/taro'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import AuthRequired from '@/components/auth-required'
import BackTop, { BACK_TOP_THRESHOLD } from '@/components/back-top'
import PublishSheet from '@/components/publish-sheet'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { loadWishes, type WishHitList } from '@/features/fetchers'
import {
  closeWish as closeWishApi,
  fetchTrendingWishes,
  fulfillWish as fulfillWishApi,
} from '@/features/wish/api'
import { consumeWishesDirty, consumeWishReturnToMine } from '@/features/wish/refresh'
import { categoryLabel, WISH_CATEGORIES } from '@/lib/listing-labels'
import { readNavMetrics } from '@/lib/nav-metrics'
import { isApiError } from '@/lib/request'
import { useTabTransition } from '@/lib/use-tab-transition'
import type { MockWish, MockWishPoolItem } from '@/mock/types'
import WishBasin, { BASIN_TRENDING_LIMIT, POOL_RULE } from './basin'
import { MineCard, PoolCard } from './cards'
import { wishPoolKeyword } from './list-state'
import './index.scss'

type TabKey = 'mine' | 'pool'
type PoolFilter = 'ALL' | MockWishPoolItem['category']

const WISH_STATUS_ORDER: Record<MockWish['status'], number> = {
  ACTIVE: 0,
  FULFILLED: 1,
  CLOSED: 2,
}

export default function Wish() {
  // 愿望列表要登录（GET /wishes、GET /wishes/pool）；Tab 页只能用 navigateTo 跳登录页
  const authStatus = useAuthGuard({ tab: true })
  const nav = useMemo(() => readNavMetrics(), [])
  /** 当前账号：换账号时 effect 要重拉（Tab 页实例跨登录态存活） */
  const { user: authedUser } = useAuth()
  const [tab, setTab] = useState<TabKey>('mine')
  const [poolFilter, setPoolFilter] = useState<PoolFilter>('ALL')
  const [focusKeyword, setFocusKeyword] = useState<string | null>(null)
  const [toss, setToss] = useState(0)
  const pendingHighlight = useRef<string | null>(null)
  const highlightRevision = useRef(0)
  const [highlight, setHighlight] = useState<{ id: string; revision: number } | null>(null)
  const highlightWish = useCallback((id: string) => {
    setHighlight({ id, revision: ++highlightRevision.current })
  }, [])
  useEffect(() => {
    if (!highlight) return
    const timer = setTimeout(() => setHighlight(null), 1500)
    return () => clearTimeout(timer)
  }, [highlight])
  const [hotOpen, setHotOpen] = useState(false)
  const [trending, setTrending] = useState<TrendingWishesResponse['items']>([])
  const trendSeq = useRef(0)
  const refreshTrending = useCallback(async () => {
    const seq = ++trendSeq.current
    try {
      const items = await fetchTrendingWishes()
      if (seq === trendSeq.current) setTrending(items)
    } catch {
      if (seq === trendSeq.current) setTrending([])
    }
  }, [])
  useEffect(
    () => () => {
      trendSeq.current++
    },
    [],
  )
  useDidShow(() => {
    void refreshTrending()
  })
  const [mine, setMine] = useState<MockWish[]>([])
  const [pool, setPool] = useState<MockWishPoolItem[]>([])
  /** 回到顶部钮（共享组件）：滚过一屏浮现；Tab 页抬到底栏上方 */
  const [showTop, setShowTop] = useState(false)
  usePageScroll(({ scrollTop }) => setShowTop(scrollTop > BACK_TOP_THRESHOLD))
  const backToTop = () => {
    void Taro.pageScrollTo({ scrollTop: 0, duration: 300 })
  }
  /** 每条 ACTIVE 愿望的命中（key = wishId），与卡片上的「N 件命中」同源 */
  const [hits, setHits] = useState<Record<string, WishHitList>>({})
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')

  /**
   * 取数：我的愿望 + 愿望池 + 每条 ACTIVE 愿望的命中。
   *
   * 自增序号用来丢弃过期响应：连点重试、或从发布页返回时上一轮还在飞，
   * 先发的请求可能后到，不能让它把新数据覆盖回去。
   * 关闭愿望的连点用 `closingRef` 挡（页面没有「关闭中」的展示位，不需要重渲染）。
   *
   * `silent` = 静默刷新：切 Tab / 从二级页返回时保留屏上数据，不要闪一下「正在加载…」。
   */
  const loadSeq = useRef(0)
  const closingRef = useRef(false)
  const load = useCallback(
    async (silent = false) => {
      const seq = loadSeq.current + 1
      loadSeq.current = seq
      if (!silent) setState('loading')
      const result = await loadWishes()
      if (loadSeq.current !== seq) return
      if (result.status === 'failed') {
        setState('failed')
        return
      }
      const publishedId = pendingHighlight.current
      pendingHighlight.current = null
      if (publishedId && result.mine.some((wish) => wish.id === publishedId)) {
        highlightWish(publishedId)
      }
      setMine(result.mine)
      setPool(result.pool)
      setHits(result.hits)
      setState('ready')
    },
    [highlightWish],
  )

  /**
   * 登录态就绪后取数；把 `authedUser` 放进判据与依赖，换账号时也重拉。
   * 返回本页（发布成功 / 从匹配结果页回来）由 `useDidShow` 兜住 ——
   * Tab 页被返回时不会重新挂载，只重新显示。
   * 首次显示由这个 effect 负责；`useDidShow` 只在**有写操作**（发布页置的脏标记）时
   * 静默重拉 —— 无条件重拉会让每次切 Tab 都发 `2 + N` 个请求，见 `features/wish/refresh.ts`。
   */
  useEffect(() => {
    if (authStatus !== 'authed' || !authedUser) return
    void load()
  }, [authStatus, authedUser, load])
  useDidShow(() => {
    if (authStatus !== 'authed') return
    const publishedId = consumeWishReturnToMine()
    if (publishedId) {
      pendingHighlight.current = publishedId
      setTab('mine')
      setToss((value) => value + 1)
      void Taro.pageScrollTo({ scrollTop: 0, duration: 0 })
    }
    if (consumeWishesDirty()) void load(true)
  })
  // 底栏选中态的真源是页面路径：本页 onShow 时广播一次（见 lib/tabbar-sync）
  const tabContentClass = useTabTransition()

  const mineList = useMemo(
    () => [...mine].sort((a, b) => WISH_STATUS_ORDER[a.status] - WISH_STATUS_ORDER[b.status]),
    [mine],
  )
  const focusItems = focusKeyword
    ? pool.filter((item) => wishPoolKeyword(item.keyword) === focusKeyword)
    : pool
  const poolList =
    poolFilter === 'ALL' ? focusItems : focusItems.filter((item) => item.category === poolFilter)
  const poolCount = (key: PoolFilter) =>
    key === 'ALL' ? focusItems.length : focusItems.filter((item) => item.category === key).length

  const activeWishes = mineList.filter((wish) => wish.status === 'ACTIVE')
  const totalHits = activeWishes.reduce(
    (total, wish) => total + (hits[wish.id]?.total ?? wish.matchCount),
    0,
  )
  const previews = activeWishes
    .flatMap((wish) => {
      const hit = hits[wish.id]
      const listing = hit?.items[0]?.listing
      return hit && listing ? [{ wishId: wish.id, title: listing.title, total: hit.total }] : []
    })
    .slice(0, 2)
  const empty = tab === 'mine' ? mineList.length === 0 : poolList.length === 0
  const moreTrending =
    tab === 'pool'
      ? trending.slice(empty ? 0 : BASIN_TRENDING_LIMIT)
      : trending.length > BASIN_TRENDING_LIMIT
        ? trending
        : []
  const resetPoolFilter = () => {
    setFocusKeyword(null)
    setPoolFilter('ALL')
  }
  const focusPool = (keyword: string) => {
    setFocusKeyword((current) => (current === keyword ? null : keyword))
    setPoolFilter('ALL')
  }
  const revealWish = (id: string) => {
    highlightWish(id)
    void Taro.pageScrollTo({ selector: `#wish-card-${id}`, duration: 300 })
  }
  const retry = () => {
    void load()
    void refreshTrending()
  }
  const goPublish = () => void Taro.navigateTo({ url: '/pkg-social/pages/wish-publish/index' })

  const goSearch = (keyword: string) => {
    // 搜索页读的是 `q`（`pages/search/index.tsx`），不是稿里的 `kw`
    void Taro.navigateTo({ url: `/pkg-browse/pages/search/index?q=${encodeURIComponent(keyword)}` })
  }

  const closeWish = async (wish: MockWish) => {
    if (wish.status !== 'ACTIVE' || closingRef.current) return
    closingRef.current = true
    try {
      await closeWishApi(wish.id)
      void Taro.showToast({ title: '已关闭这条愿望', icon: 'none' })
      // 静默重拉：状态胶囊由服务端结果决定，不闪加载态
      await Promise.all([load(true), refreshTrending()])
    } catch (error) {
      // 服务端给的是可读中文（不存在 / 无权 / 已终态冲突），原样透出
      void Taro.showToast({
        title: isApiError(error) ? error.message : '关闭失败，请重试',
        icon: 'none',
      })
    } finally {
      closingRef.current = false
    }
  }

  /**
   * 「许愿达成」：ACTIVE → FULFILLED（端点早已在契约与 API 里，只是此前没有入口）。
   * 与关闭共用同一把在飞锁（两者都是「愿望终态迁移」，同时只发一个）；
   * 成功后的静默重拉与关闭同口径。
   */
  const fulfillWish = async (wish: MockWish) => {
    if (wish.status !== 'ACTIVE' || closingRef.current) return
    closingRef.current = true
    try {
      await fulfillWishApi(wish.id)
      void Taro.showToast({ title: '已标记愿望达成', icon: 'none' })
      await Promise.all([load(true), refreshTrending()])
    } catch (error) {
      void Taro.showToast({
        title: isApiError(error) ? error.message : '操作没成功，请重试',
        icon: 'none',
      })
    } finally {
      closingRef.current = false
    }
  }

  const openWishActions = async (wish: MockWish) => {
    const itemsList =
      wish.status === 'ACTIVE' ? ['按关键词搜索', '标记愿望达成', '关闭愿望'] : ['按关键词搜索']
    try {
      const result = await Taro.showActionSheet({ itemList: itemsList })
      if (result.tapIndex === 0) goSearch(wish.keyword)
      else if (result.tapIndex === 1 && wish.status === 'ACTIVE') void fulfillWish(wish)
      else if (result.tapIndex === 2 && wish.status === 'ACTIVE') void closeWish(wish)
    } catch {
      // 用户取消 ActionSheet
    }
  }

  if (authStatus !== 'authed') {
    return (
      <>
        <AuthRequired restoring={authStatus === 'unknown'} />
        <PublishSheet route="pages/wish/index" />
      </>
    )
  }

  return (
    <View className="wish">
      <View
        className={`wish__body ${tabContentClass}`}
        style={{ paddingTop: `${nav.totalHeight + 12}px` }}
      >
        <View className="wish__page-heading">
          <View className="wish__page-title-wrap">
            <Text className="wish__page-title">许愿回响</Text>
            <Text className="wish__page-sub">投币入池，同校有货自动推给你</Text>
          </View>
          <View className="wish__tabs">
            {(
              [
                { key: 'mine', label: '我的', count: mine.length },
                { key: 'pool', label: '愿望池', count: pool.length },
              ] as const
            ).map((item) => (
              <Button
                key={item.key}
                className={`wish__tab${item.key === tab ? ' is-on' : ''}`}
                aria-pressed={item.key === tab}
                onClick={() => setTab(item.key)}
              >
                <Text>{item.label}</Text>
                <Text className="wish__tab-n">{state === 'ready' ? item.count : '—'}</Text>
              </Button>
            ))}
          </View>
        </View>

        <WishBasin
          content={
            state !== 'ready'
              ? { kind: state }
              : empty
                ? { kind: 'empty' }
                : tab === 'mine'
                  ? { kind: 'mine', totalHits, previews }
                  : { kind: 'pool' }
          }
          activeWishes={state === 'ready' ? activeWishes.length : 0}
          toss={toss}
          trending={trending}
          focusKeyword={tab === 'pool' ? focusKeyword : null}
          onPublish={goPublish}
          onRetry={retry}
          onFocus={focusPool}
          onReveal={revealWish}
        />

        {state === 'ready' && tab === 'pool' ? (
          <View className="wish__filters">
            <ScrollView className="wish__subs" scrollX enableFlex>
              <View className="wish__subs-inner">
                {(['ALL', ...WISH_CATEGORIES] as const).map((key) => (
                  <Button
                    key={key}
                    className={`wish__sub${key === poolFilter ? ' is-on' : ''}`}
                    aria-pressed={key === poolFilter}
                    onClick={() => setPoolFilter(key)}
                  >
                    <Text>{key === 'ALL' ? '全部' : categoryLabel(key)}</Text>
                    <Text className="wish__sub-n">{poolCount(key)}</Text>
                  </Button>
                ))}
              </View>
            </ScrollView>
            {focusKeyword ? (
              <Button className="wish__clear wish-small-button" onClick={resetPoolFilter}>
                显示全部
              </Button>
            ) : null}
          </View>
        ) : null}

        {state !== 'ready' ? (
          <View className="wish__notice">
            <Text aria-role="status">
              {state === 'loading' ? '正在加载愿望' : '愿望加载失败，请检查网络'}
            </Text>
            {state === 'failed' ? (
              <Button className="wish-small-button" onClick={retry}>
                重试
              </Button>
            ) : null}
          </View>
        ) : empty ? (
          <View className="wish__notice">
            <Text>
              {tab === 'mine'
                ? '不必一直刷，有货自动推给你。'
                : focusKeyword
                  ? `池底暂时没有「${focusKeyword}」的求购。 ${POOL_RULE}`
                  : POOL_RULE}
            </Text>
          </View>
        ) : tab === 'mine' ? (
          <View className="wish__list">
            {mineList.map((wish) => (
              <MineCard
                key={wish.id}
                wish={wish}
                hitList={hits[wish.id]}
                highlightKey={highlight?.id === wish.id ? highlight.revision : undefined}
                onActions={() => void openWishActions(wish)}
              />
            ))}
          </View>
        ) : (
          <View className="wish__list">
            {poolList.map((item) => (
              <PoolCard key={`${item.keyword}: ${item.category}`} item={item} />
            ))}
          </View>
        )}
        {state === 'ready' && trending.length > 0 && moreTrending.length > 0 && (
          <View className="wish__more-trending">
            <Button
              className="wish-small-button wish__more-button"
              aria-expanded={hotOpen}
              onClick={() => setHotOpen((open) => !open)}
            >
              {hotOpen ? '收起热门词' : '查看更多热门词 ›'}
            </Button>
            {hotOpen ? (
              <View className="wish__trending-list">
                {moreTrending.map((item) => (
                  <Button
                    key={item.keyword}
                    className="wish-small-button"
                    onClick={() => goSearch(item.keyword)}
                  >
                    <Text className="wish__trending-keyword">{item.keyword}</Text>
                    <Text className="wish__sub-n">{item.wisherCount} 人</Text>
                  </Button>
                ))}
              </View>
            ) : null}
          </View>
        )}
      </View>
      <BackTop show={showTop} onTop={backToTop} bottom="147rpx" />
      <PublishSheet route="pages/wish/index" />
    </View>
  )
}
