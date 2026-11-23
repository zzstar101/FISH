import type { RentalCard } from '@fish/contracts/rentals/schema'
import { Button, Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow, usePullDownRefresh } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import AuthRequired from '@/components/auth-required'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { fetchMyRentals } from '@/features/rental/api'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import { formatAmount } from '@/lib/money'
import '../../rental-orders.scss'

const STATUS: Record<NonNullable<RentalCard['ownerStatus']>, string> = {
  ACTIVE: '出租中',
  OFFLINE: '已下架',
  REVIEW: '审核中',
  BLOCKED: '未通过审核',
  DELISTED: '平台下架',
}

function MyRentals() {
  const [items, setItems] = useState<RentalCard[] | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [failure, setFailure] = useState<'initial' | 'more' | null>(null)
  const [loading, setLoading] = useState(true)

  const sequence = useRef(0)
  const hidden = useRef(false)
  const pending = useRef(false)

  const load = useCallback(async (cursor?: string) => {
    if (cursor && pending.current) return
    const request = ++sequence.current
    pending.current = true
    setLoading(true)
    setFailure(null)
    try {
      const rentals = await fetchMyRentals(cursor)
      if (request !== sequence.current) return
      setItems((previous) => (cursor && previous ? [...previous, ...rentals.items] : rentals.items))
      setNextCursor(rentals.nextCursor)
    } catch {
      if (request === sequence.current) setFailure(cursor ? 'more' : 'initial')
    } finally {
      if (request === sequence.current) {
        pending.current = false
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void load()
    return () => {
      sequence.current += 1
    }
  }, [load])
  useDidHide(() => {
    hidden.current = true
  })
  useDidShow(() => {
    if (hidden.current) void load()
    hidden.current = false
  })
  usePullDownRefresh(async () => {
    await load()
    await Taro.stopPullDownRefresh()
  })

  return (
    <View className="rental-order__content">
      {failure === 'initial' ? <LoadError onRetry={() => void load()} /> : null}
      {items === null && loading ? <Text className="rental-order__muted">正在加载…</Text> : null}
      {items?.length === 0 && !nextCursor && !failure ? (
        <View className="rental-order__empty">
          <Text className="rental-order__title">还没有发布出租</Text>
          {RENTAL_ENTRY_ENABLED ? (
            <Button
              className="rental-order__button"
              onClick={() =>
                void Taro.navigateTo({ url: '/pkg-rental/pages/rental-publish/index' })
              }
            >
              发布出租
            </Button>
          ) : null}
        </View>
      ) : null}
      {items?.map((item) => (
        <View className="rental-order__card" key={item.id}>
          <View className="rental-order__pair">
            <Text className="rental-order__title">{item.title}</Text>
            <Text className="rental-order__muted">{STATUS[item.ownerStatus ?? item.status]}</Text>
          </View>
          <View className="rental-order__pair">
            <Text>¥{formatAmount(item.dailyPriceCents)} / 天</Text>
            <Button
              className="rental-order__help"
              onClick={() =>
                void Taro.navigateTo({
                  url: `/pkg-rental/pages/rental-detail/index?id=${item.id}`,
                })
              }
            >
              查看详情
            </Button>
          </View>
        </View>
      ))}
      {!loading && nextCursor && failure !== 'initial' ? (
        <Button className="rental-order__button" onClick={() => void load(nextCursor)}>
          {failure === 'more' ? '加载失败，重试' : '加载更多'}
        </Button>
      ) : null}
    </View>
  )
}

export default function RentalMinePage() {
  const status = useAuthGuard()
  const { user } = useAuth()
  return (
    <View className="rental-order">
      <TopBar
        variant="glass"
        spacer
        back
        center={<Text className="rental-order__nav-title">我的出租</Text>}
      />
      {status === 'authed' && user ? (
        <MyRentals key={user.id} />
      ) : (
        <AuthRequired restoring={status === 'unknown'} />
      )}
    </View>
  )
}
