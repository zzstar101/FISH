import type { RentalDispute } from '@fish/contracts/rentals/disputes'
import { Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePullDownRefresh, useReachBottom } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import AuthRequired from '@/components/auth-required'
import EmptyState from '@/components/empty-state'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { fetchMyRentalDisputePage } from '@/features/rental/disputes-api'
import {
  RENTAL_DISPUTE_STATUS_META,
  RENTAL_DISPUTE_TYPE_META,
} from '@/features/rental/disputes-meta'
import { formatYuan } from '@/lib/money'
import './index.scss'

/**
 * 我的租赁争议（#710 RNT-06）：我发起的 + 我被诉的，游标分页、触底加载。
 *
 * 与交易争议（`pkg-trade/pages/my-disputes`）同一套作用域纪律：`useAuthGuard()` 驱动、
 * 换号在渲染期清空列表并用加载代次丢弃迟到响应。
 */
export default function RentalDisputesPage() {
  const authStatus = useAuthGuard()
  const { user } = useAuth()
  const userId = user?.id ?? null

  const [items, setItems] = useState<RentalDispute[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)

  const loadEpoch = useRef(0)
  const loadMoreLock = useRef(false)
  const [prevUserId, setPrevUserId] = useState<string | null>(userId)
  if (prevUserId !== userId) {
    setPrevUserId(userId)
    loadEpoch.current += 1
    loadMoreLock.current = false
    setItems([])
    setNextCursor(null)
    setLoading(true)
    setLoadingMore(false)
  }

  const load = useCallback(async () => {
    if (userId === null) return
    const epoch = ++loadEpoch.current
    setFailed(false)
    setLoading(true)
    try {
      const page = await fetchMyRentalDisputePage()
      if (epoch !== loadEpoch.current) return
      setItems(page.items)
      setNextCursor(page.nextCursor)
    } catch {
      if (epoch === loadEpoch.current) setFailed(true)
    } finally {
      if (epoch === loadEpoch.current) setLoading(false)
    }
  }, [userId])

  useEffect(() => {
    if (authStatus === 'authed' && userId) void load()
    return () => {
      loadEpoch.current += 1
    }
  }, [authStatus, userId, load])

  // 从详情页（撤回 / 补材料）返回时重读：退回的是列表，数据可能已变。
  useDidShow(() => {
    if (authStatus === 'authed' && userId && !loading) void load()
  })

  usePullDownRefresh(async () => {
    await load()
    await Taro.stopPullDownRefresh()
  })

  async function loadMore() {
    if (!nextCursor || loadMoreLock.current || loading) return
    loadMoreLock.current = true
    setLoadingMore(true)
    const epoch = loadEpoch.current
    try {
      const page = await fetchMyRentalDisputePage(nextCursor)
      if (epoch !== loadEpoch.current) return
      setItems((current) => [...current, ...page.items])
      setNextCursor(page.nextCursor)
    } catch {
      // 触底失败不打断已有列表：用户再拉一次即可（cursor 未前进，不会跳项）。
    } finally {
      if (epoch === loadEpoch.current) setLoadingMore(false)
      loadMoreLock.current = false
    }
  }

  useReachBottom(() => void loadMore())

  if (authStatus !== 'authed' || !user) return <AuthRequired restoring={authStatus === 'unknown'} />

  return (
    <View className="rdsp">
      <TopBar
        variant="glass"
        spacer
        back
        center={<Text className="rdsp__nav-title">我的租赁争议</Text>}
      />
      <View className="rdsp__body">
        {failed ? <LoadError onRetry={() => void load()} /> : null}
        {!failed && !loading && items.length === 0 ? (
          <EmptyState title="还没有租赁争议" text="在租赁订单里可以发起争议" />
        ) : null}
        {items.map((item) => {
          const status = RENTAL_DISPUTE_STATUS_META[item.status]
          return (
            <View
              key={item.id}
              className="rdsp__card"
              onClick={() =>
                void Taro.navigateTo({
                  url: `/pkg-rental/pages/rental-dispute/index?id=${item.id}`,
                })
              }
            >
              <View className="rdsp__top">
                <Text className={`rdsp__chip is-${status.tone}`}>{status.label}</Text>
                <Text className="rdsp__type">{RENTAL_DISPUTE_TYPE_META[item.type].label}</Text>
                <Text className="rdsp__role">{item.isInitiator ? '我发起' : '我被诉'}</Text>
              </View>
              <Text className="rdsp__title">{item.order.listingTitle}</Text>
              <Text className="rdsp__line">
                {item.order.startDate} 起 · 租金 {formatYuan(item.order.rentCents)}
              </Text>
              <View className="rdsp__footer">
                <Text className="rdsp__line">
                  对方 {item.isInitiator ? item.respondent.nickname : item.initiator.nickname}
                </Text>
                <Text className="rdsp__link">查看详情</Text>
              </View>
            </View>
          )
        })}
        {loadingMore ? <Text className="rdsp__more">加载中…</Text> : null}
        {!nextCursor && items.length > 0 ? <Text className="rdsp__more">已经到底了</Text> : null}
      </View>
    </View>
  )
}
