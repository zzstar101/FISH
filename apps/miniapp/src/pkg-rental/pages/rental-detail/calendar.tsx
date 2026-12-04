import { addRentalDays, rentalDays } from '@fish/contracts/rentals/orders'
import { Button, Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import './availability-sheet.scss'

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

export function rentalMonth(date: string) {
  return `${date.slice(0, 7)}-01`
}

export function nextRentalMonth(month: string) {
  return rentalMonth(addRentalDays(month, 32))
}

export default function RentalCalendar({
  title,
  month,
  minMonth,
  maxMonth,
  navigationDisabled = false,
  onMonth,
  children,
}: {
  title?: string
  month: string
  minMonth: string
  maxMonth?: string
  navigationDisabled?: boolean
  onMonth: (month: string) => void
  children: (date: string) => ReactNode
}) {
  const nextMonth = nextRentalMonth(month)
  const firstWeekday = (new Date(month).getUTCDay() + 6) % 7
  return (
    <>
      <View className={`rd-av__month${title ? ' rd-av__month--titled' : ''}`}>
        {title ? <Text className="rd-av__month-title">{title}</Text> : null}
        <View className="rd-av__month-ctrl">
          <Button
            className="rd-av__month-nav"
            aria-label="上个月"
            disabled={navigationDisabled || month <= minMonth}
            onClick={() => onMonth(rentalMonth(addRentalDays(month, -1)))}
          >
            ‹
          </Button>
          <Text className="rd-av__month-label">
            {month.slice(0, 4)} · {Number(month.slice(5, 7))} 月
          </Text>
          <Button
            className="rd-av__month-nav"
            aria-label="下个月"
            disabled={navigationDisabled || Boolean(maxMonth && month >= maxMonth)}
            onClick={() => onMonth(nextMonth)}
          >
            ›
          </Button>
        </View>
      </View>
      <View className="rd-av__calendar">
        {WEEKDAYS.map((day) => (
          <Text key={day} className="rd-av__weekday">
            {day}
          </Text>
        ))}
        {WEEKDAYS.slice(0, firstWeekday).map((day) => (
          <View key={day} />
        ))}
        {Array.from({ length: rentalDays(month, nextMonth) }, (_, day) =>
          children(addRentalDays(month, day)),
        )}
      </View>
    </>
  )
}
