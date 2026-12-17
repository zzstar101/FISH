import { addRentalDays, rentalDays } from '@fish/contracts/rentals/orders'
import { Button, Image, Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import { ICONS } from '@/assets/lib-icons'
import './availability-sheet.scss'

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

export function rentalMonth(date: string) {
  return `${date.slice(0, 7)}-01`
}

export function nextRentalMonth(month: string) {
  return rentalMonth(addRentalDays(month, 32))
}

export default function RentalCalendar({
  month,
  minMonth,
  maxMonth,
  navigationDisabled = false,
  onMonth,
  children,
}: {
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
      <View className="rd-av__month">
        <Button
          className="rd-av__month-nav"
          aria-label="上个月"
          disabled={navigationDisabled || month <= minMonth}
          onClick={() => onMonth(rentalMonth(addRentalDays(month, -1)))}
        >
          <Image className="rd-av__icon" src={ICONS.backFg} mode="aspectFit" />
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
          <Image className="rd-av__icon" src={ICONS.chevronRightFg} mode="aspectFit" />
        </Button>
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
