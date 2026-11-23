import type { RentalDisputeType } from '@fish/contracts/rentals/disputes'
import { MAX_RENTAL_DISPUTE_DETAIL_LENGTH } from '@fish/contracts/rentals/disputes'
import { type RentalOrder, RentalOrderSchema } from '@fish/contracts/rentals/orders'
import { RENTAL_ORDER_ROUTES } from '@fish/contracts/rentals/routes'
import { RentalOrderIdSchema } from '@fish/contracts/system/public-id'
import { Button, Text, Textarea, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import AuthRequired from '@/components/auth-required'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { createRentalDispute } from '@/features/rental/disputes-api'
import {
  RENTAL_DISPUTE_TYPE_META,
  RENTAL_DISPUTE_TYPE_ORDER,
  rentalDisputeFailureText,
} from '@/features/rental/disputes-meta'
import { formatYuan } from '@/lib/money'
import { apiRequest, isApiError } from '@/lib/request'
import './index.scss'

/**
 * 发起租赁争议（#710 RNT-06）。
 *
 * 从租赁订单详情进来，带 `orderId`。提交成功后 `redirectTo` 争议详情：发起页没有回去的
 * 价值，返回键应回到订单页；服务端返回 `created:false`（同订单同方向已有未决争议）也直接
 * 进详情 —— 用户看到的是同一条争议。
 *
 * 「其他」必须填说明：契约侧同口径，端上先拦一次，避免必然 422 的往返。
 */
type LoadState = 'loading' | 'ok' | 'notFound' | 'failed'

export default function RentalDisputeCreatePage() {
  const authStatus = useAuthGuard()
  const { user } = useAuth()
  if (authStatus !== 'authed' || !user) return <AuthRequired restoring={authStatus === 'unknown'} />
  return (
    <View className="rdc">
      <TopBar
        variant="glass"
        spacer
        back
        center={<Text className="rdc__nav-title">发起租赁争议</Text>}
      />
      <Form key={user.id} />
    </View>
  )
}

function Form() {
  // `useRouter().params` 是 `Record<string, string>`：契约 id 只在运行期校验。
  // 非法值 → `null`，页面按「订单不存在」渲染（与 `RentalOrderIdSchema` 同一判据）。
  const parsedOrderId = RentalOrderIdSchema.safeParse(useRouter().params.orderId ?? '')
  const orderId = parsedOrderId.success ? parsedOrderId.data : null
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [order, setOrder] = useState<RentalOrder | null>(null)
  const [type, setType] = useState<RentalDisputeType | null>(null)
  const [detailText, setDetailText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const loadEpoch = useRef(0)

  const load = useCallback(async () => {
    if (orderId === null) {
      setLoadState('notFound')
      return
    }
    const epoch = ++loadEpoch.current
    setLoadState('loading')
    try {
      const payload = await apiRequest(RENTAL_ORDER_ROUTES.detail(orderId))
      if (epoch !== loadEpoch.current) return
      setOrder(RentalOrderSchema.parse(payload))
      setLoadState('ok')
    } catch (caught) {
      if (epoch !== loadEpoch.current) return
      setLoadState(isApiError(caught) && caught.status === 404 ? 'notFound' : 'failed')
    }
  }, [orderId])

  useEffect(() => {
    void load()
    return () => {
      loadEpoch.current += 1
    }
  }, [load])

  async function submit() {
    if (!type || submitting || orderId === null) return
    if (type === 'OTHER' && detailText.trim().length === 0) {
      setError('选择「其他」时必须填写说明')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const result = await createRentalDispute({
        orderId,
        type,
        ...(detailText.trim() ? { detailText: detailText.trim() } : {}),
      })
      await Taro.redirectTo({
        url: `/pkg-rental/pages/rental-dispute/index?id=${result.dispute.id}`,
      })
    } catch (caught) {
      setError(rentalDisputeFailureText(caught))
      setSubmitting(false)
    }
  }

  if (loadState === 'loading') {
    return (
      <View className="rdc__body">
        <Text className="rdc__muted">加载中…</Text>
      </View>
    )
  }
  if (loadState === 'notFound') {
    return (
      <View className="rdc__body">
        <Text className="rdc__muted">订单不存在，或不属于你</Text>
      </View>
    )
  }
  if (loadState === 'failed' || !order) {
    return (
      <View className="rdc__body">
        <LoadError onRetry={() => void load()} />
      </View>
    )
  }

  return (
    <View className="rdc__body">
      <View className="rdc__card rdc__card--ticket">
        <Text className="rdc__muted">关联订单</Text>
        <Text className="rdc__title">{order.title}</Text>
        <Text className="rdc__line">
          租期 {order.startDate} ~ {order.endDateExclusive}
        </Text>
        <Text className="rdc__line">租金 {formatYuan(order.rentCents)}</Text>
      </View>

      <View className="rdc__card">
        <Text className="rdc__section">发生了什么？</Text>
        {RENTAL_DISPUTE_TYPE_ORDER.map((item) => {
          const meta = RENTAL_DISPUTE_TYPE_META[item]
          return (
            <View
              key={item}
              className={`rdc__option${type === item ? ' is-on' : ''}`}
              onClick={() => {
                setType(item)
                setError(null)
              }}
            >
              <View className="rdc__choice-dot" />
              <View className="rdc__choice">
                <Text className="rdc__option-label">{meta.label}</Text>
                <Text className="rdc__option-hint">{meta.hint}</Text>
              </View>
            </View>
          )
        })}
      </View>

      <View className="rdc__card">
        <Text className="rdc__section">补充说明{type === 'OTHER' ? '（必填）' : '（选填）'}</Text>
        <Textarea
          className="rdc__textarea"
          value={detailText}
          maxlength={MAX_RENTAL_DISPUTE_DETAIL_LENGTH}
          placeholder={type ? RENTAL_DISPUTE_TYPE_META[type].placeholder : '先选择上面的类型'}
          onInput={(event) => setDetailText(event.detail.value)}
        />
        <Text className="rdc__count">
          {detailText.length}/{MAX_RENTAL_DISPUTE_DETAIL_LENGTH}
        </Text>
      </View>

      <Text className="rdc__notice">
        平台只记录争议与处理结论，不代收、不托管押金，也不执行自动赔付。请如实陈述。
      </Text>
      {error ? <Text className="rdc__error">{error}</Text> : null}
      <Button
        className="rdc__button"
        disabled={!type || submitting}
        loading={submitting}
        onClick={() => void submit()}
      >
        提交争议
      </Button>
    </View>
  )
}
