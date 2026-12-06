import type { RentalOrder, RentalOrderRole } from '@fish/contracts/rentals/orders'
import { Button, Image, Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePullDownRefresh, useReachBottom } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import AuthRequired from '@/components/auth-required'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { fetchRentalOrders } from '@/features/rental/orders-api'
import { formatYuan } from '@/lib/money'
import { rentalStatusLabel, rentalStatusTone } from '../../order-view'
import '../../rental-orders.scss'
import './index.scss'

const ROLES = [
  { value: 'renter', label: '租入' },
  { value: 'owner', label: '租出' },
] as const

function OrderList() {
  const [role, setRole] = useState<RentalOrderRole>('renter')
  const [items, setItems] = useState<RentalOrder[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<'initial' | 'more' | null>(null)
  const requestSequence = useRef(0)
  const pending = useRef(false)
  const shown = useRef(false)

  const load = useCallback(async (listRole: RentalOrderRole, cursor?: string) => {
    if (cursor && pending.current) return
    const sequence = ++requestSequence.current
    pending.current = true
    setLoading(true)
    setFailure(null)
    try {
      const result = await fetchRentalOrders(listRole, cursor)
      if (sequence !== requestSequence.current) return
      setItems((previous) => (cursor ? [...previous, ...result.items] : result.items))
      setNextCursor(result.nextCursor)
    } catch {
      if (sequence === requestSequence.current) setFailure(cursor ? 'more' : 'initial')
    } finally {
      if (sequence === requestSequence.current) {
        pending.current = false
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void load('renter')
    return () => {
      requestSequence.current += 1
    }
  }, [load])

  useDidShow(() => {
    if (shown.current) void load(role)
    shown.current = true
  })
  usePullDownRefresh(async () => {
    await load(role)
    await Taro.stopPullDownRefresh()
  })
  useReachBottom(() => {
    if (nextCursor && !failure) void load(role, nextCursor)
  })

  function switchRole(next: RentalOrderRole) {
    if (next === role) return
    setRole(next)
    setItems([])
    setNextCursor(null)
    void load(next)
  }

  return (
    <View className="rental-order__content">
      {/* 两个入口在租入和租出视角下均可访问，争议包含发起和被诉记录。 */}
      <View className="rental-order__quick-links">
        <Button
          className="rental-order__quick-link"
          hoverClass="rental-order__quick-link--pressed"
          onClick={() => void Taro.navigateTo({ url: '/pkg-rental/pages/rental-mine/index' })}
        >
          <Image className="rental-order__quick-icon" src={ICONS.boxMuted} mode="aspectFit" />
          <Text>我发布的出租</Text>
          <Image
            className="rental-order__quick-arrow"
            src={ICONS.chevronRightMuted}
            mode="aspectFit"
          />
        </Button>
        <Button
          className="rental-order__quick-link"
          hoverClass="rental-order__quick-link--pressed"
          onClick={() => void Taro.navigateTo({ url: '/pkg-rental/pages/rental-disputes/index' })}
        >
          <Image className="rental-order__quick-icon" src={ICONS.shieldMuted} mode="aspectFit" />
          <Text>我的租赁争议</Text>
          <Image
            className="rental-order__quick-arrow"
            src={ICONS.chevronRightMuted}
            mode="aspectFit"
          />
        </Button>
      </View>
      <View className="rental-order__seg">
        {ROLES.map(({ value, label }) => (
          <Button
            key={value}
            className={`rental-order__tab${role === value ? ' is-on' : ''}`}
            aria-pressed={role === value}
            onClick={() => switchRole(value)}
          >
            {label}
          </Button>
        ))}
      </View>
      {failure === 'initial' && !items.length ? (
        <LoadError onRetry={() => void load(role)} />
      ) : null}
      {items.map((order) => (
        <View key={order.id} className="rental-order__card rental-order__card--ticket">
          <View className="rental-order__row">
            <Text className="rental-order__title">{order.title}</Text>
            <Text className={`rental-order__status is-${rentalStatusTone(order)}`}>
              {rentalStatusLabel(order)}
            </Text>
          </View>
          <View className="rental-order__dates">
            <View className="rental-order__date-block">
              <Text className="rental-order__muted">取物</Text>
              <Text className="rental-order__date">{order.startDate}</Text>
            </View>
            <View className="rental-order__date-block">
              <Text className="rental-order__muted">归还</Text>
              <Text className="rental-order__date">{order.endDateExclusive}</Text>
            </View>
          </View>
          <View className="rental-order__pair rental-order__pair--total">
            <Text>
              租金 <Text className="rental-order__value">{formatYuan(order.rentCents)}</Text>
            </Text>
            <Button
              className="rental-order__help"
              onClick={() => {
                void Taro.navigateTo({ url: `/pkg-rental/pages/rental-order/index?id=${order.id}` })
              }}
            >
              查看订单
            </Button>
          </View>
        </View>
      ))}
      {!loading && !failure && items.length === 0 ? (
        <View className="rental-order__empty">
          <Text className="rental-order__title">暂无{role === 'renter' ? '租入' : '租出'}订单</Text>
          <Text className="rental-order__muted">
            {role === 'renter'
              ? '发出的预约和取还记录会显示在这里'
              : '收到的预约和交接记录会显示在这里'}
          </Text>
        </View>
      ) : null}
      {loading ? <Text className="rental-order__muted">正在加载订单…</Text> : null}
      {failure === 'initial' && items.length > 0 ? (
        <Button className="rental-order__button" onClick={() => void load(role)}>
          刷新失败，重试
        </Button>
      ) : null}
      {!loading && nextCursor && failure !== 'initial' ? (
        <Button className="rental-order__button" onClick={() => void load(role, nextCursor)}>
          {failure === 'more' ? '加载失败，重试' : '加载更多'}
        </Button>
      ) : null}
    </View>
  )
}

export default function RentalOrdersPage() {
  const status = useAuthGuard()
  const { user } = useAuth()
  if (status !== 'authed' || !user) return <AuthRequired restoring={status === 'unknown'} />
  return (
    <View className="rental-order">
      <TopBar
        variant="glass"
        spacer
        back
        center={<Text className="rental-order__nav-title">租赁订单</Text>}
      />
      <OrderList key={user.id} />
    </View>
  )
}
