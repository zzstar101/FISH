import type { RentalHandover } from '@fish/contracts/rentals/handover'
import { type RentalOrder, type RentalOrderTerms, rentalDays } from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE } from '@fish/contracts/rentals/schema'
import { Button, Image, Text, View } from '@tarojs/components'
import Taro, { usePullDownRefresh, useRouter } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { BRAND } from '@/assets/brand'
import AuthRequired from '@/components/auth-required'
import LoadError from '@/components/load-error'
import OrderReference from '@/components/order-reference'
import TopBar from '@/components/top-bar'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import {
  actOnRentalOrder,
  fetchRentalOrder,
  type RentalOrderAction,
} from '@/features/rental/orders-api'
import { isApiError } from '@/lib/request'
import {
  applyRentalHandoverStatus,
  disputeEligible,
  RENTAL_ACTION_LABELS,
  receiptAmount,
  rentalOrderActions,
  rentalStatusLabel,
  rentalTermsComparison,
} from '../../order-view'
import RentalTermsChanges from '../../terms-changes'
import RentalHandoverPanel from './handover-panel'
import '../../rental-orders.scss'
import './receipt.scss'

function OrderDetail({ id }: { id: string }) {
  const { user } = useAuth()
  const [order, setOrder] = useState<RentalOrder | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [reviewedTerms, setReviewedTerms] = useState<RentalOrderTerms | null>(null)
  const [pendingAction, setPendingAction] = useState<RentalOrderAction | null>(null)
  const [handoverBusy, setHandoverBusy] = useState(false)
  const updateHandover = useCallback((handover: RentalHandover) => {
    setOrder((current) => current && applyRentalHandoverStatus(current, handover))
  }, [])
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
    if (id && !busy.current && !handoverBusy) await load()
    await Taro.stopPullDownRefresh()
  })

  async function act(action: RentalOrderAction) {
    if (!order || busy.current || loading || handoverBusy) return
    if (!guardCampusVerified(user, RENTAL_ACTION_LABELS[action])) return
    const shownTerms = action === 'reconfirm' ? order.currentTerms : order.terms
    if (!shownTerms) return
    const mutation: Parameters<typeof actOnRentalOrder>[1] =
      action === 'accept' || action === 'reconfirm'
        ? { type: action, termsVersion: shownTerms.termsVersion }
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
      setReviewedTerms(null)
    } catch (error) {
      if (handleCampusVerificationError(error, RENTAL_ACTION_LABELS[action])) return
      setMessage(isApiError(error) ? error.message : '操作结果未确认，请刷新订单后重试')
      if (isApiError(error) && error.code === 'RENTAL_TERMS_CHANGED') {
        setReviewedTerms(shownTerms)
      }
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
  const comparison = rentalTermsComparison(order, reviewedTerms)
  const days = rentalDays(order.startDate, order.endDateExclusive)

  return (
    <View className="rental-order__content rental-detail-order">
      <View className="rental-printer">
        <View className="rental-printer__feed">
          <View className="rental-receipt">
            <Image
              className="rental-receipt__brand"
              src={BRAND.wordmark}
              mode="aspectFit"
              aria-label="鱼小应"
            />
            <Text className="rental-receipt__caption">*** 租赁清单 ***</Text>
            <View className="rental-receipt__rule" />
            <View className="rental-receipt__line">
              <Text>{order.role === 'owner' ? '我出租的' : '我租入的'}</Text>
              <Text className="rental-receipt__status">{rentalStatusLabel(order)}</Text>
            </View>
            <View className="rental-receipt__line">
              <Text>取物日期</Text>
              <Text>{order.startDate}</Text>
            </View>
            <View className="rental-receipt__line">
              <Text>归还日期</Text>
              <Text>{order.endDateExclusive}</Text>
            </View>
            <View className="rental-receipt__rule" />
            <View className="rental-receipt__columns">
              <Text className="rental-receipt__col-head rental-receipt__col-start">品名</Text>
              <Text className="rental-receipt__col-head">租期</Text>
              <Text className="rental-receipt__col-head">日租金</Text>
              <Text className="rental-receipt__title rental-receipt__col-start">{order.title}</Text>
              <Text>{days} 天</Text>
              <Text>{receiptAmount(order.terms.dailyPriceCents)}</Text>
            </View>
            <View className="rental-receipt__rule rental-receipt__rule--double" />
            <View className="rental-receipt__line rental-receipt__total">
              <Text>租金合计</Text>
              <Text className="rental-receipt__amount">{receiptAmount(order.rentCents)}</Text>
            </View>
            <View className="rental-receipt__line">
              <Text>线下押金（另计）</Text>
              <Text>{receiptAmount(order.terms.depositCents)}</Text>
            </View>
            <View className="rental-receipt__rule" />
            <View className="rental-receipt__bars" aria-hidden />
            <OrderReference id={order.id} />
          </View>
        </View>
      </View>

      {['ACCEPTED', 'IN_USE', 'COMPLETED', 'CANCELLED'].includes(order.status) ? (
        <RentalHandoverPanel
          order={order}
          disabled={loading || failed || pendingAction !== null}
          onChange={updateHandover}
          onBusyChange={setHandoverBusy}
        />
      ) : null}

      <View className="rental-order__card">
        <Text className="rental-order__title">出租规则</Text>
        <Text className="rental-order__body">{order.terms.rules ?? '无额外规则'}</Text>
        <View className="rental-order__notice">
          <Text className="rental-order__subtitle">线下结算提醒</Text>
          <Text>租金与押金由双方自行线下结算。{RENTAL_DEPOSIT_NOTICE.full}</Text>
        </View>
      </View>

      {comparison ? (
        <View className="rental-order__card">
          <RentalTermsChanges before={comparison.before} after={comparison.after} days={days} />
          <Text className="rental-order__muted">
            {order.currentTerms
              ? '承租人确认最新条款后，出租人才可以接单。'
              : '请核对更新后的订单条款。'}
          </Text>
          {order.currentTerms &&
          (days < order.currentTerms.minDays || days > order.currentTerms.maxDays) ? (
            <Text className="rental-order__error">
              原租期超出新条款范围，请重新选择日期发起预约。
            </Text>
          ) : null}
        </View>
      ) : null}
      {/*
        #710 RNT-06：订单内申诉入口。
        判据必须与 service 的 `assertOrderDisputable` **逐字一致**：只要有履约事实
        （`firstPickupConfirmedAt` 非空）就可发起，**不看 status**（审查 P2-6）。
        只看 `IN_USE / COMPLETED` 会漏掉「出租人单方确认取物、状态仍是 ACCEPTED」的单 ——
        那种单服务端允许发起，端上却没有入口。已完成的单同样可以发起（票面验收第 1 条）。
      */}
      {disputeEligible(order) ? (
        <View className="rental-order__card">
          <Text className="rental-order__title">租赁争议</Text>
          <Text className="rental-order__muted">
            物品损坏、未归还或押金结算有分歧，可以向平台发起争议。平台只记录争议与结论，不代收押金。
          </Text>
          <Button
            className="rental-order__button"
            disabled={loading || failed}
            onClick={() =>
              void Taro.navigateTo({
                url: `/pkg-rental/pages/rental-dispute-create/index?orderId=${order.id}`,
              })
            }
          >
            发起争议
          </Button>
        </View>
      ) : null}

      {failed ? <LoadError onRetry={() => void load()} /> : null}
      {message ? <Text className="rental-order__error">{message}</Text> : null}
      {actions.length ? (
        <View className="rental-order__row rental-order__row--wrap">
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
                disabled={
                  pendingAction !== null || handoverBusy || loading || failed || invalidReconfirm
                }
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
    <View className="rental-order rental-order--detail">
      <TopBar
        variant="glass"
        spacer
        back
        titleAlign="center"
        center={<Text className="rental-order__nav-title">租赁订单详情</Text>}
      />
      <OrderDetail key={`${user.id}/${id}`} id={id} />
    </View>
  )
}
