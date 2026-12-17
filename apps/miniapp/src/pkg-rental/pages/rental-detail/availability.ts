import {
  addRentalDays,
  type RentalAvailability,
  type RentalAvailabilityQuery,
  rentalDays,
} from '@fish/contracts/rentals/orders'
import { RENTAL_MAX_DAYS } from '@fish/contracts/rentals/schema'

export type RentalSelection = RentalAvailabilityQuery & { days: number; rentCents: number }

export function rentalSelection(
  startDate: string,
  endDateExclusive: string,
  dailyPriceCents: number,
): RentalSelection {
  const days = rentalDays(startDate, endDateExclusive)
  return { startDate, endDateExclusive, days, rentCents: days * dailyPriceCents }
}

export function pickupMonthQuery(windowStart: string) {
  const pickupEnd = `${addRentalDays(windowStart, 32).slice(0, 7)}-01`
  const firstQueryEnd = addRentalDays(windowStart, RENTAL_MAX_DAYS)
  // 归还日当天不计入租期，查到下月首日往后 89 天即覆盖本月最后一天的最长租期。
  const windowEnd = addRentalDays(pickupEnd, RENTAL_MAX_DAYS - 1)
  return { windowStart, firstQueryEnd, pickupEnd, windowEnd }
}

export function availableReturns(
  snapshot: RentalAvailability,
  firstDay: string,
  pickupEnd: string,
  windowEnd: string,
) {
  const starts = new Map<string, { earliest: string; latest: string }>()
  const first = snapshot.today > firstDay ? snapshot.today : firstDay
  const occupied = new Set(snapshot.occupiedDates)
  let nextOccupied = windowEnd

  for (let date = addRentalDays(windowEnd, -1); date >= first; date = addRentalDays(date, -1)) {
    if (occupied.has(date)) {
      nextOccupied = date
      continue
    }

    if (date >= pickupEnd) continue
    const earliest = addRentalDays(date, snapshot.terms.minDays)
    if (earliest > nextOccupied) continue
    const daysUntilOccupied = rentalDays(date, nextOccupied)
    // 归还日不计入租期，可以在下一笔租赁的取物日归还。
    starts.set(date, {
      earliest,
      latest: addRentalDays(date, Math.min(snapshot.terms.maxDays, daysUntilOccupied)),
    })
  }

  return starts
}
