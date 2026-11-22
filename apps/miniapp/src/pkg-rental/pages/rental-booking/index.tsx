import {
  addRentalDays,
  type RentalAvailability,
  type RentalOrderTerms,
  rentalDays,
  shanghaiRentalDate,
} from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE, RENTAL_MAX_DAYS } from '@fish/contracts/rentals/schema'
import { Button, Picker, Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow, useRouter, useUnload } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import AuthRequired from '@/components/auth-required'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import { fetchRentalAvailability, requestRentalOrder } from '@/features/rental/orders-api'
import { formatYuan } from '@/lib/money'
import { isApiError } from '@/lib/request'
import { randomUuidV4 } from '@/lib/uuid'
import RentalTermsChanges from '../../terms-changes'
import {
  loadPendingRentalRequests,
  type PendingRentalRequest,
  savePendingRentalRequest,
  updatePendingRentalRequests,
} from './pending'
import '../../rental-orders.scss'

const ORDER_DETAIL = '/pkg-rental/pages/rental-order/index'

function BookingForm({ listingId, userId }: { listingId: string; userId: string }) {
  const [pending, setPending] = useState(() => loadPendingRentalRequests(userId, listingId))
  const [startDate, setStartDate] = useState(shanghaiRentalDate)
  const [endDateExclusive, setEndDate] = useState('')
  const [availability, setAvailability] = useState<{
    key: string
    value: RentalAvailability
  } | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [message, setMessage] = useState('')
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
  const days = endDateExclusive ? rentalDays(startDate, endDateExclusive) : 0
  const through = addRentalDays(startDate, Math.max(30, days))
  const availabilityKey = `${startDate}/${through}/${attempt}`
  const snapshot = availability?.key === availabilityKey ? availability.value : null
  const today = availability?.value.today ?? shanghaiRentalDate()
  const terms = snapshot?.terms
  const conflict = snapshot?.occupiedDates.some((date) => date < endDateExclusive) ?? false
  const validDuration = terms !== undefined && days >= terms.minDays && days <= terms.maxDays
  const datesAlreadyPending = pending.some(
    ({ input }) => input.startDate === startDate && input.endDateExclusive === endDateExclusive,
  )
  const canSubmit =
    validDuration && !conflict && startDate >= today && !submitting && !datesAlreadyPending

  useEffect(() => {
    let active = true
    setLoadError('')
    void fetchRentalAvailability(listingId, startDate, through)
      .then((result) => {
        if (active) setAvailability({ key: availabilityKey, value: result })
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
    if (submitted || busy.current) return
    busy.current = true
    setSubmitting(true)
    setMessage('')
    record(request, false)
    try {
      const order = await requestRentalOrder(listingId, request.input)
      record(request, true)
      setSubmitted(order.id)
      if (visible.current) await openOrder(order.id)
    } catch (error) {
      setMessage(isApiError(error) ? error.message : '提交结果未确认，可重试原申请')
      if (isApiError(error)) {
        // A network or server failure can occur after the order was already committed.
        if (error.status === 422 || error.status === 409 || error.code === 'RENTAL_NOT_FOUND') {
          record(request, true)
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

  return (
    <View className="rental-order__content">
      {pending.length > 0 && !submitted && !submitting ? (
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
      ) : null}
      <View className="rental-order__card">
        <Text className="rental-order__title">选择取物和归还日期</Text>
        <Text className="rental-order__muted">按北京时间的自然日计费，归还当天不计入租期。</Text>
        <Picker
          mode="date"
          start={today}
          value={startDate}
          disabled={submitting || submitted !== null}
          onChange={({ detail }) => {
            setStartDate(String(detail.value))
            setEndDate('')
            setMessage('')
            setPreviousTerms(null)
          }}
        >
          <View className="rental-order__picker">
            <Text className="rental-order__muted">取物日期</Text>
            <Text>{startDate}</Text>
          </View>
        </Picker>
        <Picker
          mode="date"
          start={addRentalDays(startDate, 1)}
          end={addRentalDays(startDate, RENTAL_MAX_DAYS)}
          value={endDateExclusive || addRentalDays(startDate, terms?.minDays ?? 1)}
          disabled={submitting || submitted !== null}
          onChange={({ detail }) => {
            setEndDate(String(detail.value))
            setMessage('')
            setPreviousTerms(null)
          }}
        >
          <View className="rental-order__picker">
            <Text className="rental-order__muted">归还日期</Text>
            <Text>{endDateExclusive || '请选择'}</Text>
          </View>
        </Picker>
        {loadError ? <LoadError onRetry={() => setAttempt((value) => value + 1)} /> : null}
        {loadError ? <Text className="rental-order__error">{loadError}</Text> : null}
        {snapshot ? (
          <Text className={conflict ? 'rental-order__error' : 'rental-order__muted'}>
            {snapshot.occupiedDates.length
              ? `已占用日期 · ${snapshot.occupiedDates.join('、')}`
              : '当前查询区间暂无占用'}
          </Text>
        ) : loadError ? null : (
          <Text className="rental-order__muted">正在查询档期…</Text>
        )}
      </View>

      {terms ? (
        <View className="rental-order__card">
          <Text className="rental-order__title">费用与出租条款</Text>
          {previousTerms && terms.termsVersion !== previousTerms.termsVersion ? (
            <RentalTermsChanges before={previousTerms} after={terms} days={days} />
          ) : null}
          <Text className="rental-order__body">
            日租金 {formatYuan(terms.dailyPriceCents)} / 天
          </Text>
          <Text className="rental-order__body">
            可租 {terms.minDays}–{terms.maxDays} 天
          </Text>
          {validDuration ? (
            <Text className="rental-order__body">
              租金合计 {formatYuan(days * terms.dailyPriceCents)}（{days} 天）
            </Text>
          ) : endDateExclusive ? (
            <Text className="rental-order__error">所选租期超出允许天数</Text>
          ) : null}
          <Text className="rental-order__body">约定押金 {formatYuan(terms.depositCents)}</Text>
          {terms.rules ? <Text className="rental-order__body">{terms.rules}</Text> : null}
          <Text className="rental-order__muted">租金与押金由双方自行线下结算。</Text>
          <Text className="rental-order__muted">{RENTAL_DEPOSIT_NOTICE.full}</Text>
        </View>
      ) : null}
      {conflict ? (
        <Text className="rental-order__error">所选租期包含已占用日期，请重新选日。</Text>
      ) : null}
      {message ? <Text className="rental-order__error">{message}</Text> : null}
      {submitted ? (
        <Button
          className="rental-order__button is-primary"
          onClick={() => void openOrder(submitted)}
        >
          查看订单
        </Button>
      ) : (
        <Button
          className="rental-order__button is-primary"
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
  const listingId = useRouter().params.id ?? ''
  const status = useAuthGuard()
  const { user } = useAuth()
  if (status !== 'authed' || !user) return <AuthRequired restoring={status === 'unknown'} />

  return (
    <View className="rental-order">
      <TopBar variant="glass" spacer back center={<Text>预约租赁</Text>} />
      {listingId && RENTAL_ENTRY_ENABLED ? (
        <BookingForm key={`${user.id}/${listingId}`} listingId={listingId} userId={user.id} />
      ) : (
        <View className="rental-order__content">
          <Text>当前无法发起预约</Text>
        </View>
      )}
    </View>
  )
}
