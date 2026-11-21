import { type RentalOrder, rentalDays } from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE } from '@fish/contracts/rentals/schema'
import { Button, Text, View } from '@tarojs/components'
import Taro, { usePullDownRefresh, useRouter } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import AuthRequired from '@/components/auth-required'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import {
  actOnRentalOrder,
  fetchRentalOrder,
  type RentalOrderAction,
} from '@/features/rental/orders-api'
import { formatYuan } from '@/lib/money'
import { isApiError } from '@/lib/request'
import {
  RENTAL_ACTION_LABELS,
  rentalOrderActions,
  rentalStatusLabel,
  rentalTermsChanges,
} from '../../order-view'
import '../../rental-orders.scss'

function OrderDetail({ id }: { id: string }) {
  const [order, setOrder] = useState<RentalOrder | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [pendingAction, setPendingAction] = useState<RentalOrderAction | null>(null)
  const busy = useRef(false)
  const revision = useRef(0)

  const load = useCallback(async () => {
    const request = ++revision.current
    setFailed(false)
    setLoading(true)
    try {
      const result = await fetchRentalOrder(id)
      if (revision.current === request) setOrder(result)
    } catch {
      if (revision.current === request) setFailed(true)
    } finally {
      if (revision.current === request) setLoading(false)
    }
  }, [id])

  useEffect(() => {
    if (id) void load()
    return () => {
      revision.current += 1
    }
  }, [id, load])
  usePullDownRefresh(async () => {
    if (id && !busy.current) await load()
    await Taro.stopPullDownRefresh()
  })

  async function act(action: RentalOrderAction) {
    if (!order || busy.current || loading) return
    const termsVersion =
      action === 'reconfirm' ? order.currentTerms?.termsVersion : order.terms.termsVersion
    if (termsVersion === undefined) return
    const mutation: Parameters<typeof actOnRentalOrder>[1] =
      action === 'accept' || action === 'reconfirm'
        ? { type: action, termsVersion }
        : { type: action }
    busy.current = true
    setPendingAction(action)
    setMessage('')
    try {
      const result = await Taro.showModal({
        title: RENTAL_ACTION_LABELS[action],
        content:
          action === 'reconfirm'
            ? '确认后，出租人可以按新条款接单。'
            : `确认${RENTAL_ACTION_LABELS[action]}？`,
      })
      if (!result.confirm) return
      setOrder(await actOnRentalOrder(order.id, mutation))
    } catch (error) {
      setMessage(isApiError(error) ? error.message : '操作结果未确认，请刷新订单后重试')
      await load()
    } finally {
      setPendingAction(null)
      busy.current = false
    }
  }

  if (!id)
    return (
      <View className="rental-order__content">
        <Text>找不到该订单</Text>
      </View>
    )
  if (!order) {
    return failed ? (
      <View className="rental-order__content">
        <LoadError onRetry={() => void load()} />
      </View>
    ) : (
      <View className="rental-order__content">
        <Text>正在加载订单…</Text>
      </View>
    )
  }

  const actions = rentalOrderActions(order)
  const changes = rentalTermsChanges(order)
  const days = rentalDays(order.startDate, order.endDateExclusive)

  return (
    <View className="rental-order__content">
      <View className="rental-order__card">
        <View className="rental-order__row">
          <Text className="rental-order__title">{order.title}</Text>
          <Text className="rental-order__status">{rentalStatusLabel(order)}</Text>
        </View>
        <Text className="rental-order__body">取物日期 {order.startDate}</Text>
        <Text className="rental-order__body">归还日期 {order.endDateExclusive}</Text>
        <Text className="rental-order__muted">订单号 {order.id}</Text>
      </View>

      <View className="rental-order__card">
        <Text className="rental-order__title">订单约定</Text>
        <Text className="rental-order__body">
          租金 {formatYuan(order.rentCents)}（{days} 天）
        </Text>
        <Text className="rental-order__body">约定押金 {formatYuan(order.terms.depositCents)}</Text>
        <Text className="rental-order__body">出租规则 · {order.terms.rules ?? '无额外规则'}</Text>
        <Text className="rental-order__muted">租金与押金由双方自行线下结算。</Text>
        <Text className="rental-order__muted">{RENTAL_DEPOSIT_NOTICE.full}</Text>
      </View>

      {order.currentTerms ? (
        <View className="rental-order__card">
          <Text className="rental-order__title">出租条款已更新</Text>
          <Text className="rental-order__muted">承租人确认最新条款后，出租人才可以接单。</Text>
          {changes.map((change) => (
            <View key={change.field}>
              <Text className="rental-order__status">{change.field}</Text>
              <View>
                <Text className="rental-order__body">原条款 · {change.before}</Text>
              </View>
              <View>
                <Text className="rental-order__body">新条款 · {change.after}</Text>
              </View>
            </View>
          ))}
          {days < order.currentTerms.minDays || days > order.currentTerms.maxDays ? (
            <Text className="rental-order__error">
              原租期超出新条款范围，请重新选择日期发起预约。
            </Text>
          ) : null}
        </View>
      ) : null}
      {failed ? <LoadError onRetry={() => void load()} /> : null}
      {message ? <Text className="rental-order__error">{message}</Text> : null}
      {actions.length ? (
        <View className="rental-order__row">
          {actions.map((action) => {
            const primary = action === 'accept' || action === 'reconfirm'
            const invalidReconfirm =
              action === 'reconfirm' &&
              order.currentTerms !== null &&
              (days < order.currentTerms.minDays || days > order.currentTerms.maxDays)
            return (
              <Button
                key={action}
                className={`rental-order__button${primary ? ' is-primary' : ''}`}
                disabled={pendingAction !== null || loading || failed || invalidReconfirm}
                loading={pendingAction === action}
                onClick={() => void act(action)}
              >
                {RENTAL_ACTION_LABELS[action]}
              </Button>
            )
          })}
        </View>
      ) : null}
    </View>
  )
}

export default function RentalOrderPage() {
  const id = useRouter().params.id ?? ''
  const status = useAuthGuard()
  const { user } = useAuth()
  if (status !== 'authed' || !user) return <AuthRequired restoring={status === 'unknown'} />
  return (
    <View className="rental-order">
      <TopBar variant="glass" spacer back center={<Text>租赁订单详情</Text>} />
      <OrderDetail key={`${user.id}/${id}`} id={id} />
    </View>
  )
}
