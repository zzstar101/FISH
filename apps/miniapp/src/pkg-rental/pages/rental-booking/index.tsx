import {
  addRentalDays,
  type RentalAvailability,
  type RentalAvailabilityQuery,
  RentalAvailabilityQuerySchema,
  type RentalOrderTerms,
  rentalDays,
  shanghaiRentalDate,
} from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE } from '@fish/contracts/rentals/schema'
import { Button, PageContainer, Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow, useRouter, useUnload } from '@tarojs/taro'
import { useEffect, useMemo, useRef, useState } from 'react'
import AuthRequired from '@/components/auth-required'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { LOGIN_PAGE, useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { fetchRentalDetail } from '@/features/rental/api'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import { fetchRentalAvailability, requestRentalOrder } from '@/features/rental/orders-api'
import { formatYuan } from '@/lib/money'
import { isApiError } from '@/lib/request'
import { randomUuidV4 } from '@/lib/uuid'
import RentalTermsChanges from '../../terms-changes'
import AvailabilitySheet from '../rental-detail/availability-sheet'
import {
  loadPendingRentalRequests,
  type PendingRentalRequest,
  savePendingRentalRequest,
  updatePendingRentalRequests,
} from './pending'
import '../../rental-orders.scss'

const ORDER_DETAIL = '/pkg-rental/pages/rental-order/index'

function BookingForm({
  listingId,
  userId,
  initialDates,
}: {
  listingId: string
  userId: string
  initialDates?: RentalAvailabilityQuery
}) {
  const { user } = useAuth()
  const [pending, setPending] = useState(() => loadPendingRentalRequests(userId, listingId))
  const [startDate, setStartDate] = useState(() => initialDates?.startDate ?? shanghaiRentalDate())
  const [endDateExclusive, setEndDate] = useState(initialDates?.endDateExclusive ?? '')
  const [availability, setAvailability] = useState<{
    key: string
    value: RentalAvailability
  } | null>(null)
  const [loadError, setLoadError] = useState('')
  const [listingStatus, setListingStatus] = useState<
    'loading' | 'ready' | 'own' | 'missing' | 'error'
  >('loading')
  const [attempt, setAttempt] = useState(0)
  const [editingDates, setEditingDates] = useState(false)
  const [message, setMessage] = useState('')
  const [rejectedDates, setRejectedDates] = useState<RentalAvailabilityQuery>()
  const [previousTerms, setPreviousTerms] = useState<RentalOrderTerms | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState<string | null>(null)
  const busy = useRef(false)
  const visible = useRef(true)
  useDidShow(() => {
    visible.current = true
  })
  useDidHide(() => {
    visible.current = false
  })
  useUnload(() => {
    visible.current = false
  })
  useEffect(() => {
    visible.current = true
    return () => {
      visible.current = false
    }
  }, [])
  const calendarDates = useMemo(
    () => ({ startDate, endDateExclusive }),
    [startDate, endDateExclusive],
  )
  const days = endDateExclusive ? rentalDays(startDate, endDateExclusive) : 0
  const through = addRentalDays(startDate, Math.max(1, days))
  const availabilityKey = `${startDate}/${through}/${attempt}`
  const snapshot = availability?.key === availabilityKey ? availability.value : null
  const today = availability?.value.today ?? shanghaiRentalDate()
  const terms = snapshot?.terms
  const conflict = snapshot
    ? snapshot.occupiedDates.some((date) => date < endDateExclusive)
    : rejectedDates?.startDate === startDate && rejectedDates.endDateExclusive === endDateExclusive
  const validDuration = terms !== undefined && days >= terms.minDays && days <= terms.maxDays
  const datesAlreadyPending = pending.some(
    ({ input }) => input.startDate === startDate && input.endDateExclusive === endDateExclusive,
  )
  const datePassed = startDate < today
  const canSubmit =
    listingStatus === 'ready' &&
    validDuration &&
    !conflict &&
    !datePassed &&
    !submitting &&
    !datesAlreadyPending

  useEffect(() => {
    if (listingStatus !== 'loading') return
    let active = true
    void fetchRentalDetail(listingId)
      .then((listing) => {
        if (!active) return
        if (listing?.owner.id === userId) setListingStatus('own')
        else setListingStatus(listing?.status === 'ACTIVE' ? 'ready' : 'missing')
      })
      .catch(() => {
        if (active) setListingStatus('error')
      })
    return () => {
      active = false
    }
  }, [listingId, userId, listingStatus])

  useEffect(() => {
    let active = true
    setLoadError('')
    void fetchRentalAvailability(listingId, startDate, through)
      .then((result) => {
        if (!active) return
        setAvailability({ key: availabilityKey, value: result })
        if (result.occupiedDates.length === 0) {
          setRejectedDates((dates) =>
            dates?.startDate === startDate && dates.endDateExclusive === through
              ? undefined
              : dates,
          )
        }
      })
      .catch((error: unknown) => {
        if (active) setLoadError(isApiError(error) ? error.message : '档期加载失败')
      })
    return () => {
      active = false
    }
  }, [listingId, startDate, through, availabilityKey])

  async function openOrder(orderId: string) {
    try {
      await Taro.redirectTo({ url: `${ORDER_DETAIL}?id=${orderId}` })
    } catch {
      setMessage('申请已提交，可以再次打开订单')
    }
  }

  function record(request: PendingRentalRequest, resolved: boolean) {
    setPending((previous) => updatePendingRentalRequests(previous, request, resolved))
    savePendingRentalRequest(userId, listingId, request, resolved)
  }

  async function send(request: PendingRentalRequest) {
    if (submitted || busy.current || user?.id !== userId) return
    if (!guardCampusVerified(user, '预约租赁')) return
    busy.current = true
    setSubmitting(true)
    setMessage('')
    const wasPending = pending.some(
      ({ input }) => input.clientRequestId === request.input.clientRequestId,
    )
    record(request, false)
    try {
      const order = await requestRentalOrder(listingId, request.input)
      record(request, true)
      setSubmitted(order.id)
      if (visible.current) await openOrder(order.id)
    } catch (error) {
      if (isApiError(error) && error.code === 'CAMPUS_VERIFICATION_REQUIRED') {
        if (!wasPending) record(request, true)
        if (visible.current) handleCampusVerificationError(error, '预约租赁')
        return
      }
      setMessage(
        isApiError(error) && error.code === 'RENTAL_DATES_OCCUPIED'
          ? ''
          : isApiError(error)
            ? error.message
            : '提交结果未确认，可重试原申请',
      )
      if (isApiError(error)) {
        // A network or server failure can occur after the order was already committed.
        if (error.status === 422 || error.status === 409 || error.code === 'RENTAL_NOT_FOUND') {
          record(request, true)
        }
        if (error.code === 'RENTAL_DATES_OCCUPIED') {
          setRejectedDates(request.input)
          setStartDate(request.input.startDate)
          setEndDate(request.input.endDateExclusive)
        }
        if (error.code === 'RENTAL_TERMS_CHANGED') {
          setPreviousTerms(request.terms)
          setStartDate(request.input.startDate)
          setEndDate(request.input.endDateExclusive)
        }
        if (
          ['RENTAL_TERMS_CHANGED', 'RENTAL_DATES_OCCUPIED', 'RENTAL_DATE_PASSED'].includes(
            error.code,
          )
        ) {
          setAttempt((previous) => previous + 1)
        }
      }
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  function submit() {
    if (!canSubmit || !terms) return
    void send({
      terms,
      input: {
        startDate,
        endDateExclusive,
        termsVersion: terms.termsVersion,
        clientRequestId: randomUuidV4(),
      },
    })
  }

  const pendingPanel =
    pending.length > 0 && !submitted && !submitting ? (
      <View className="rental-order__card">
        <Text className="rental-order__title">有申请待确认结果</Text>
        {pending.map((request) => (
          <View key={request.input.clientRequestId} className="rental-order__row">
            <Text className="rental-order__muted">
              {request.input.startDate} 至 {request.input.endDateExclusive}
            </Text>
            <Button className="rental-order__button" onClick={() => void send(request)}>
              重试原申请
            </Button>
          </View>
        ))}
      </View>
    ) : null

  const requestMessage = message ? <Text className="rental-order__error">{message}</Text> : null
  const viewOrder = submitted ? (
    <Button className="rental-order__submit" onClick={() => void openOrder(submitted)}>
      查看订单
    </Button>
  ) : null

  if (listingStatus !== 'ready') {
    return (
      <View className="rental-order__content">
        {pendingPanel}
        {listingStatus === 'error' ? (
          <LoadError onRetry={() => setListingStatus('loading')} />
        ) : (
          <Text className="rental-order__muted">
            {listingStatus === 'own'
              ? '不能预约自己发布的商品'
              : listingStatus === 'missing'
                ? '这件商品暂时无法预约'
                : '正在确认商品信息…'}
          </Text>
        )}
        {requestMessage}
        {viewOrder}
      </View>
    )
  }

  return (
    <View className="rental-order__content">
      {pendingPanel}
      <View className="rental-order__card rental-order__card--ticket">
        <Text className="rental-order__headline">安排取还日期</Text>
        <Text className="rental-order__muted">按北京时间的自然日计费，归还当天不计入租期。</Text>
        <View className="rental-order__dates">
          <View className="rental-order__picker">
            <Text className="rental-order__muted">取物日期</Text>
            <Text className="rental-order__date">{startDate}</Text>
          </View>
          <View className="rental-order__picker">
            <Text className="rental-order__muted">归还日期</Text>
            <Text className="rental-order__date">{endDateExclusive || '请选择'}</Text>
          </View>
        </View>
        {endDateExclusive ? <Text className="rental-order__muted">共 {days} 天</Text> : null}
        <Button
          className="rental-order__button"
          disabled={submitting || submitted !== null}
          onClick={() => setEditingDates(true)}
        >
          {conflict || datePassed ? '重新选日期' : '修改日期'}
        </Button>
        <PageContainer
          show={editingDates}
          round
          zIndex={200}
          onClickOverlay={() => setEditingDates(false)}
          onBeforeLeave={() => setEditingDates(false)}
        >
          {editingDates ? (
            <AvailabilitySheet
              listingId={listingId}
              initialDates={calendarDates}
              onClose={() => setEditingDates(false)}
              onConfirm={(dates) => {
                setStartDate(dates.startDate)
                setEndDate(dates.endDateExclusive)
                setMessage('')
                setRejectedDates(undefined)
                setPreviousTerms(null)
                setAttempt((value) => value + 1)
                setEditingDates(false)
              }}
            />
          ) : null}
        </PageContainer>
        {loadError ? <LoadError onRetry={() => setAttempt((value) => value + 1)} /> : null}
        {loadError ? <Text className="rental-order__error">{loadError}</Text> : null}
        {!snapshot && !loadError ? (
          <Text className="rental-order__muted">正在查询档期…</Text>
        ) : null}
        {datePassed ? (
          <Text className="rental-order__error">取物日期已过，请重新选择。</Text>
        ) : null}
        {conflict ? (
          <Text className="rental-order__error">所选日期已不可租，请重新选日期。</Text>
        ) : null}
      </View>

      {terms ? (
        <View className="rental-order__card">
          <Text className="rental-order__title">费用与出租条款</Text>
          {previousTerms && terms.termsVersion !== previousTerms.termsVersion ? (
            <RentalTermsChanges before={previousTerms} after={terms} days={days} />
          ) : null}
          <View className="rental-order__pair">
            <Text>日租金</Text>
            <Text className="rental-order__value">{formatYuan(terms.dailyPriceCents)} / 天</Text>
          </View>
          <View className="rental-order__pair">
            <Text>可租天数</Text>
            <Text className="rental-order__value">
              {terms.minDays}–{terms.maxDays} 天
            </Text>
          </View>
          {validDuration ? (
            <View className="rental-order__pair rental-order__pair--total">
              <Text>租金合计（{days} 天）</Text>
              <Text className="rental-order__amount">
                {formatYuan(days * terms.dailyPriceCents)}
              </Text>
            </View>
          ) : endDateExclusive ? (
            <Text className="rental-order__error">所选租期超出允许天数</Text>
          ) : null}
          <View className="rental-order__pair">
            <Text>线下押金</Text>
            <Text className="rental-order__value">{formatYuan(terms.depositCents)}</Text>
          </View>
          {terms.rules ? (
            <View className="rental-order__terms">
              <Text className="rental-order__subtitle">出租规则</Text>
              <Text className="rental-order__body">{terms.rules}</Text>
            </View>
          ) : null}
          <View className="rental-order__notice">
            <Text className="rental-order__subtitle">线下结算</Text>
            <Text>租金与押金由双方自行线下结算。{RENTAL_DEPOSIT_NOTICE.full}</Text>
          </View>
        </View>
      ) : null}
      {requestMessage}
      {viewOrder ?? (
        <Button
          className="rental-order__submit"
          disabled={!canSubmit}
          loading={submitting}
          onClick={submit}
        >
          提交预约
        </Button>
      )}
    </View>
  )
}

export default function RentalBookingPage() {
  const { id: listingId = '', startDate, endDateExclusive } = useRouter().params
  const initialDates = RentalAvailabilityQuerySchema.safeParse({ startDate, endDateExclusive })
  const loginUrl =
    RENTAL_ENTRY_ENABLED && listingId && initialDates.success
      ? `${LOGIN_PAGE}?back=rental-booking&rentalId=${encodeURIComponent(listingId)}&startDate=${initialDates.data.startDate}&endDateExclusive=${initialDates.data.endDateExclusive}`
      : undefined
  const status = useAuthGuard({ loginUrl })
  const { user } = useAuth()
  if (status !== 'authed' || !user) return <AuthRequired restoring={status === 'unknown'} />

  return (
    <View className="rental-order">
      <TopBar
        variant="glass"
        spacer
        back
        center={<Text className="rental-order__nav-title">预约租赁</Text>}
      />
      {listingId && RENTAL_ENTRY_ENABLED ? (
        <BookingForm
          key={`${user.id}/${listingId}`}
          listingId={listingId}
          userId={user.id}
          initialDates={initialDates.data}
        />
      ) : (
        <View className="rental-order__content">
          <Text>当前无法发起预约</Text>
        </View>
      )}
    </View>
  )
}
