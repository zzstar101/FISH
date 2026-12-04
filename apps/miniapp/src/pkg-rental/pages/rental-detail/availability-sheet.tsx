import {
  type RentalAvailability,
  type RentalAvailabilityQuery,
  rentalDays,
  shanghaiRentalDate,
} from '@fish/contracts/rentals/orders'
import { Button, ScrollView, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchRentalAvailability } from '@/features/rental/orders-api'
import { formatAmount } from '@/lib/money'
import { availableReturns, pickupMonthQuery } from './availability'
import RentalCalendar, { rentalMonth } from './calendar'
import './availability-sheet.scss'

export default function AvailabilitySheet({
  listingId,
  onClose,
  initialDates,
  onConfirm,
  onSelectionChange,
  embedded = false,
  dailyPriceCents = 0,
}: {
  listingId: string
  onClose: () => void
  initialDates?: RentalAvailabilityQuery
  onConfirm?: (dates: RentalAvailabilityQuery) => void
  onSelectionChange?: (dates: RentalAvailabilityQuery | null) => void
  embedded?: boolean
  dailyPriceCents?: number
}) {
  const [today, setToday] = useState(shanghaiRentalDate)
  const [pickupMonth, setPickupMonth] = useState(() =>
    rentalMonth(initialDates?.startDate ?? today),
  )
  const { windowStart, firstQueryEnd, pickupEnd, windowEnd } = pickupMonthQuery(pickupMonth)
  const [result, setResult] = useState<{
    month: string
    availability: RentalAvailability | null
  } | null>(null)
  const snapshot = result?.month === pickupMonth ? result.availability : null
  const failed = result?.month === pickupMonth && !snapshot
  const [attempt, setAttempt] = useState(0)
  const [displayDate, setDisplayDate] = useState(initialDates?.startDate ?? today)
  const [startDate, setStartDate] = useState(initialDates?.startDate ?? '')
  const [endDateExclusive, setEndDate] = useState(initialDates?.endDateExclusive ?? '')
  const [selectingEnd, setSelectingEnd] = useState(false)
  const [navigating, setNavigating] = useState(false)
  const navigationInFlight = useRef(false)
  const initialMonth = useRef(true)

  // biome-ignore lint/correctness/useExhaustiveDependencies: 重试时重新获取档期
  useEffect(() => {
    let active = true
    void Promise.all([
      fetchRentalAvailability(listingId, windowStart, firstQueryEnd),
      firstQueryEnd < windowEnd
        ? fetchRentalAvailability(listingId, firstQueryEnd, windowEnd)
        : null,
    ])
      .then(([first, later]) => {
        if (!active) return
        const serverToday = later && later.today > first.today ? later.today : first.today
        setToday(serverToday)
        const initialize = initialMonth.current
        if (initialize) {
          initialMonth.current = false
          const currentMonth = `${serverToday.slice(0, 7)}-01`
          if (!initialDates || pickupMonth < currentMonth) setDisplayDate(serverToday)
          if ((!initialDates && pickupMonth !== currentMonth) || pickupMonth < currentMonth) {
            setPickupMonth(currentMonth)
            setStartDate('')
            setEndDate('')
            return
          }
        }
        const availability = {
          today: serverToday,
          terms:
            later && later.terms.termsVersion > first.terms.termsVersion
              ? later.terms
              : first.terms,
          occupiedDates: later
            ? [...first.occupiedDates, ...later.occupiedDates]
            : first.occupiedDates,
        }
        if (initialDates && initialize) {
          const range = availableReturns(availability, windowStart, pickupEnd, windowEnd).get(
            initialDates.startDate,
          )
          setStartDate(range ? initialDates.startDate : '')
          const validEnd =
            range &&
            initialDates.endDateExclusive >= range.earliest &&
            initialDates.endDateExclusive <= range.latest
          setEndDate(validEnd ? initialDates.endDateExclusive : '')
          setSelectingEnd(Boolean(range && !validEnd))
          setDisplayDate(range && !validEnd ? range.earliest : initialDates.startDate)
        }
        setResult({ month: pickupMonth, availability })
      })
      .catch(() => {
        if (active) setResult({ month: pickupMonth, availability: null })
      })
    return () => {
      active = false
    }
  }, [
    listingId,
    pickupMonth,
    windowStart,
    firstQueryEnd,
    pickupEnd,
    windowEnd,
    initialDates,
    attempt,
  ])

  const starts = useMemo(
    () => (snapshot ? availableReturns(snapshot, windowStart, pickupEnd, windowEnd) : null),
    [snapshot, windowStart, pickupEnd, windowEnd],
  )
  const returnRange = starts?.get(startDate)
  const calendarStart = selectingEnd && returnRange ? returnRange.earliest : today
  const canContinue = Boolean(
    returnRange &&
      endDateExclusive >= returnRange.earliest &&
      endDateExclusive <= returnRange.latest,
  )

  function changeMonth(date: string) {
    setDisplayDate(date)
    if (!selectingEnd) {
      onSelectionChange?.(null)
      initialMonth.current = false
      setResult(null)
      setPickupMonth(`${date.slice(0, 7)}-01`)
      setStartDate('')
      setEndDate('')
    }
  }

  function resetEmbeddedStart() {
    const visibleMonth = rentalMonth(displayDate)
    setStartDate('')
    setEndDate('')
    setSelectingEnd(false)
    onSelectionChange?.(null)
    if (visibleMonth !== pickupMonth) {
      initialMonth.current = false
      setResult(null)
      setPickupMonth(visibleMonth)
    }
  }

  function selectDate(date: string) {
    if (selectingEnd) {
      const validEnd = Boolean(
        returnRange && date >= returnRange.earliest && date <= returnRange.latest,
      )
      if (embedded && (endDateExclusive || !validEnd) && starts?.has(date)) {
        const range = starts.get(date)
        if (!range) return
        setStartDate(date)
        setEndDate('')
        onSelectionChange?.(null)
        setDisplayDate(range.earliest)
        setSelectingEnd(true)
        return
      }
      if (!validEnd) return
      setEndDate(date)
      onSelectionChange?.({ startDate, endDateExclusive: date })
      return
    }
    const range = starts?.get(date)
    if (!range) return
    setStartDate(date)
    setEndDate('')
    onSelectionChange?.(null)
    setDisplayDate(range.earliest)
    setSelectingEnd(true)
  }

  async function continueBooking() {
    if (!canContinue || navigationInFlight.current) return
    if (onConfirm) {
      onConfirm({ startDate, endDateExclusive })
      return
    }
    navigationInFlight.current = true
    setNavigating(true)
    try {
      await Taro.navigateTo({
        url: `/pkg-rental/pages/rental-booking/index?id=${listingId}&startDate=${startDate}&endDateExclusive=${endDateExclusive}`,
      })
      onClose()
    } catch {
      await Taro.showToast({ title: '打开预约页失败，请重试', icon: 'none' })
    } finally {
      navigationInFlight.current = false
      setNavigating(false)
    }
  }

  const selectedDays = canContinue ? rentalDays(startDate, endDateExclusive) : 0

  return (
    <View
      className={`rd-av${embedded ? ' rd-av--embedded' : ''}`}
      role={embedded ? undefined : 'dialog'}
      aria-label="选择租赁档期"
    >
      <View className="rd-av__header">
        <Text className="rd-av__title">选择租赁档期</Text>
        <Button className="rd-av__close" onClick={onClose} aria-label="关闭档期">
          ×
        </Button>
      </View>
      <ScrollView className="rd-av__body" scrollY={!embedded}>
        <View className="rd-av__selection">
          <Button
            className={`rd-av__date${!selectingEnd ? ' is-on' : ''}`}
            onClick={() => {
              setDisplayDate(startDate || pickupMonth)
              setSelectingEnd(false)
            }}
          >
            <Text>取物日期</Text>
            <Text className="rd-av__date-value">{startDate || '请选择'}</Text>
          </Button>
          <Button
            className={`rd-av__date${selectingEnd ? ' is-on' : ''}`}
            disabled={!startDate}
            onClick={() => {
              if (!returnRange) return
              setDisplayDate(endDateExclusive || returnRange.earliest)
              setSelectingEnd(true)
            }}
          >
            <Text>归还日期</Text>
            <Text className="rd-av__date-value">{endDateExclusive || '请选择'}</Text>
          </Button>
        </View>
        <RentalCalendar
          title={embedded ? '选择档期' : undefined}
          month={rentalMonth(displayDate)}
          minMonth={rentalMonth(calendarStart)}
          maxMonth={selectingEnd && returnRange ? rentalMonth(returnRange.latest) : undefined}
          onMonth={changeMonth}
        >
          {(date) => {
            const validStart = starts?.has(date) ?? false
            const validReturn = Boolean(
              returnRange && date >= returnRange.earliest && date <= returnRange.latest,
            )
            const enabled = selectingEnd
              ? embedded
                ? endDateExclusive
                  ? validStart || validReturn
                  : validReturn || validStart
                : validReturn
              : validStart
            const isStart = Boolean(startDate && date === startDate)
            const isEnd = Boolean(endDateExclusive && date === endDateExclusive)
            const selected = isStart || isEnd
            const inside = Boolean(
              startDate && endDateExclusive && date > startDate && date < endDateExclusive,
            )
            const rangeClass =
              isStart && isEnd
                ? ' is-on is-single'
                : isStart
                  ? endDateExclusive
                    ? ' is-on is-start'
                    : ' is-on is-single'
                  : isEnd
                    ? ' is-on is-end'
                    : inside
                      ? ' is-between'
                      : ''
            return (
              <Button
                key={date}
                id={`rental-day-${date}`}
                className={`rd-av__day${rangeClass}`}
                disabled={!enabled}
                aria-label={date}
                aria-pressed={selected}
                onClick={() => {
                  if (enabled) selectDate(date)
                }}
              >
                {Number(date.slice(8))}
              </Button>
            )
          }}
        </RentalCalendar>
        <Text className="rd-av__hint" aria-live="polite">
          {failed
            ? '档期加载失败'
            : !snapshot
              ? '正在查询档期…'
              : starts?.size
                ? `${snapshot.terms.minDays}–${snapshot.terms.maxDays} 天可租 · 归还当天不计租金`
                : '本月暂无可取物日期'}
        </Text>
        {failed ? (
          <Button
            className="rd-av__retry"
            onClick={() => {
              setResult(null)
              setAttempt((value) => value + 1)
            }}
          >
            重试
          </Button>
        ) : null}
      </ScrollView>
      <View className="rd-av__footer">
        {embedded ? (
          <View className="rd-av__summary">
            <View className="rd-av__summary-left">
              <Text className="rd-av__summary-dates">
                {canContinue
                  ? `${startDate.slice(5).replace('-', '.')} 取机 → ${endDateExclusive.slice(5).replace('-', '.')} 归还 · ${selectedDays} 天`
                  : startDate
                    ? `${startDate.slice(5).replace('-', '.')} 取机 · 请点选归还日期`
                    : '点选起租日与归还日'}
              </Text>
              {startDate ? (
                <Text className="rd-av__summary-reset" onClick={resetEmbeddedStart}>
                  重选
                </Text>
              ) : null}
            </View>
            <Text className="rd-av__summary-price">
              {canContinue ? `¥${formatAmount(dailyPriceCents * selectedDays)}` : '—'}
            </Text>
          </View>
        ) : (
          <Button
            className="rd-av__continue"
            disabled={!canContinue || navigating}
            loading={navigating}
            onClick={continueBooking}
          >
            {onConfirm ? '确认日期' : '继续预约'}
            {canContinue ? ` · ${selectedDays} 天` : ''}
          </Button>
        )}
      </View>
    </View>
  )
}
