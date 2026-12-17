import {
  addRentalDays,
  type RentalAvailabilityChange,
  rentalDays,
  shanghaiRentalDate,
} from '@fish/contracts/rentals/orders'
import { RENTAL_MAX_DAYS } from '@fish/contracts/rentals/schema'
import { Button, Image, ScrollView, Text, View } from '@tarojs/components'
import { useEffect, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { useAuth } from '@/features/auth/store'
import {
  changeRentalAvailability,
  fetchOwnerRentalAvailability,
} from '@/features/rental/orders-api'
import { isApiError } from '@/lib/request'
import RentalCalendar, { nextRentalMonth, rentalMonth } from './calendar'

type Mark = 'booked' | 'paused'
type ShownMonth = { month: string; attempt: number; failed: boolean }
type ChangeAction = RentalAvailabilityChange['action']

export default function ManageAvailabilitySheet({
  listingId,
  onClose,
  onChanged,
  offline,
}: {
  listingId: string
  onClose: () => void
  onChanged: () => void
  offline: boolean
}) {
  const { user } = useAuth()
  const [today, setToday] = useState(shanghaiRentalDate)
  const [month, setMonth] = useState(() => rentalMonth(today))
  const [marks, setMarks] = useState(new Map<string, Mark>())
  const [shown, setShown] = useState<ShownMonth | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [selected, setSelected] = useState<string[]>([])
  const [rangeMode, setRangeMode] = useState(false)
  const [rangeStart, setRangeStart] = useState('')
  const [message, setMessage] = useState('')
  const [loadingRange, setLoadingRange] = useState(false)
  const [saving, setSaving] = useState<ChangeAction | null>(null)
  const busy = useRef(false)
  const current = shown?.month === month && shown.attempt === attempt ? shown : null

  useEffect(() => {
    let active = true
    const end = nextRentalMonth(month)
    void fetchOwnerRentalAvailability(listingId, month, end)
      .then((result) => {
        if (!active) return
        setToday(result.today)
        setSelected((dates) => dates.filter((date) => date >= result.today))
        setRangeStart((date) => (date >= result.today ? date : ''))
        if (month < rentalMonth(result.today)) {
          setMonth(rentalMonth(result.today))
          return
        }
        setMarks((previous) => {
          const next = new Map(previous)
          for (const date of next.keys()) {
            if (date >= month && date < end) next.delete(date)
          }
          for (const date of result.bookedDates) next.set(date, 'booked')
          for (const date of result.pausedDates) next.set(date, 'paused')
          return next
        })
        setShown({ month, attempt, failed: false })
      })
      .catch(() => {
        if (active) setShown({ month, attempt, failed: true })
      })
    return () => {
      active = false
    }
  }, [listingId, month, attempt])

  async function pick(date: string) {
    if (busy.current) return
    setMessage('')
    if (!rangeMode) {
      if (!selected.includes(date) && selected.length === RENTAL_MAX_DAYS) {
        setMessage(`一次最多选择 ${RENTAL_MAX_DAYS} 天`)
        return
      }
      setSelected((previous) =>
        previous.includes(date) ? previous.filter((value) => value !== date) : [...previous, date],
      )
      return
    }
    if (!rangeStart) {
      setSelected([])
      setRangeStart(date)
      return
    }
    const from = rangeStart < date ? rangeStart : date
    const to = rangeStart < date ? date : rangeStart
    const days = rentalDays(from, to) + 1
    if (days > RENTAL_MAX_DAYS) {
      setMessage(`一次最多选择 ${RENTAL_MAX_DAYS} 天，请重新选择结束日期`)
      return
    }
    busy.current = true
    setLoadingRange(true)
    try {
      const end = addRentalDays(to, 1)
      const status = await fetchOwnerRentalAvailability(listingId, from, end)
      setToday(status.today)
      setMarks((previous) => {
        const next = new Map(previous)
        for (const date of next.keys()) {
          if (date >= from && date < end) next.delete(date)
        }
        for (const date of status.bookedDates) next.set(date, 'booked')
        for (const date of status.pausedDates) next.set(date, 'paused')
        return next
      })
      setSelected(
        Array.from({ length: days }, (_, day) => addRentalDays(from, day)).filter(
          (value) => value >= status.today,
        ),
      )
      setRangeStart('')
    } catch {
      setMessage('档期查询失败，请重新选择结束日期')
    } finally {
      setLoadingRange(false)
      busy.current = false
    }
  }

  const booked = selected.filter((date) => marks.get(date) === 'booked')
  const toPause = selected.filter((date) => !marks.has(date))
  const toRestore = selected.filter((date) => marks.get(date) === 'paused')

  async function save(action: ChangeAction) {
    if (busy.current || !guardCampusVerified(user, '修改出租档期')) return
    busy.current = true
    setSaving(action)
    setMessage('')
    try {
      const dates = action === 'pause' ? toPause : toRestore
      const result = await changeRentalAvailability(listingId, {
        action,
        dates,
      })
      const changed = result.changedDates.length
      const skipped = booked.length + result.skippedBookedDates.length
      const unchanged = dates.length - changed - result.skippedBookedDates.length
      const count = action === 'pause' ? '暂停' : '恢复'
      setMessage(
        [
          changed ? `已${count} ${changed} 天` : '档期未变更',
          skipped ? `跳过 ${skipped} 天锁定日期` : '',
          unchanged ? `${unchanged} 天已是目标状态` : '',
        ]
          .filter(Boolean)
          .join('，'),
      )
      const sent = new Set([...dates, ...booked])
      setSelected((previous) => previous.filter((date) => !sent.has(date)))
      setMarks((previous) => {
        const next = new Map(previous)
        const skippedDates = new Set(result.skippedBookedDates)
        for (const date of dates) {
          if (skippedDates.has(date)) next.set(date, 'booked')
          else if (action === 'pause') next.set(date, 'paused')
          else next.delete(date)
        }
        return next
      })
      setAttempt((value) => value + 1)
      onChanged()
    } catch (error) {
      if (handleCampusVerificationError(error, '修改出租档期')) return
      setMessage(isApiError(error) ? error.message : '保存失败，请重试')
      if (isApiError(error) && error.code === 'RENTAL_DATE_PASSED') {
        setAttempt((value) => value + 1)
      }
    } finally {
      setSaving(null)
      busy.current = false
    }
  }

  const hint =
    message ||
    (loadingRange ? '正在查询所选日期…' : '') ||
    (booked.length > 0 && booked.length === selected.length
      ? `档期未变更，跳过 ${booked.length} 天锁定日期`
      : '') ||
    (rangeStart
      ? `起日 ${rangeStart.slice(5)}，请选择结束日期`
      : selected.length
        ? `已选 ${selected.length} 天${booked.length ? ` · ${booked.length} 天已接单` : ''}`
        : '选择日期后，可暂停或恢复出租')
  const disabled = !current || current.failed || Boolean(saving) || Boolean(rangeStart)

  return (
    <View className="rd-av" role="dialog" aria-label="管理可租日期">
      <View className="rd-av__header">
        <Text className="rd-av__title">管理可租日期</Text>
        <Button className="rd-av__close" aria-label="关闭" onClick={onClose}>
          <Image className="rd-av__icon" src={ICONS.closeFg} mode="aspectFit" />
        </Button>
      </View>
      <ScrollView className="rd-av__body" scrollY>
        <View className="rd-av__selection">
          <Button
            className={`rd-av__date${rangeMode ? ' is-on' : ''}`}
            disabled={Boolean(saving) || loadingRange}
            aria-pressed={rangeMode}
            onClick={() => {
              setRangeMode(!rangeMode)
              setSelected([])
              setRangeStart('')
              setMessage('')
            }}
          >
            {rangeMode ? '返回逐日选' : '选连续日期'}
          </Button>
        </View>
        {offline ? <Text className="rd-av__hint">重新上架后生效</Text> : null}
        <RentalCalendar
          month={month}
          minMonth={rentalMonth(today)}
          navigationDisabled={
            Boolean(saving) || loadingRange || Boolean(rangeStart && (!current || current.failed))
          }
          onMonth={setMonth}
        >
          {(date) => {
            const mark = marks.get(date)
            const status =
              date < today
                ? '已过期'
                : mark === 'booked'
                  ? '已接单'
                  : mark === 'paused'
                    ? '已暂停'
                    : '可租'
            const chosen = selected.includes(date) || date === rangeStart
            return (
              <Button
                key={date}
                id={`manage-rental-day-${date}`}
                className={`rd-av__day rd-av__day--manage${mark ? ` is-${mark}` : ''}${chosen ? ' is-on' : ''}`}
                aria-label={`${date} ${status}`}
                aria-pressed={chosen}
                disabled={
                  !current ||
                  current.failed ||
                  date < today ||
                  (!rangeMode && mark === 'booked') ||
                  Boolean(saving) ||
                  loadingRange
                }
                onClick={() => void pick(date)}
              >
                <Text>{Number(date.slice(8))}</Text>
                {current && !current.failed && date >= today && mark ? (
                  <Text className="rd-av__day-state">{status}</Text>
                ) : null}
              </Button>
            )
          }}
        </RentalCalendar>
        {!current || current.failed ? (
          <Text className="rd-av__hint">{current?.failed ? '档期加载失败' : '正在查询档期…'}</Text>
        ) : null}
        {current?.failed ? (
          <Button className="rd-av__retry" onClick={() => setAttempt((value) => value + 1)}>
            重试
          </Button>
        ) : null}
      </ScrollView>
      <View className="rd-av__footer">
        <Text className="rd-av__manage-feedback" aria-live="polite">
          {hint}
        </Text>
        <View className="rd-av__manage-actions">
          {toPause.length || !toRestore.length ? (
            <Button
              className="rd-av__continue"
              disabled={disabled || !toPause.length}
              loading={saving === 'pause'}
              onClick={() => void save('pause')}
            >
              暂停出租{toPause.length ? ` · ${toPause.length} 天` : ''}
            </Button>
          ) : null}
          {toRestore.length ? (
            <Button
              className="rd-av__continue"
              disabled={disabled}
              loading={saving === 'restore'}
              onClick={() => void save('restore')}
            >
              恢复出租 · {toRestore.length} 天
            </Button>
          ) : null}
        </View>
      </View>
    </View>
  )
}
