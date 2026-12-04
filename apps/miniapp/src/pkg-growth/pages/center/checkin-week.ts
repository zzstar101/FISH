import type { GrowthCheckinResponse, GrowthOverview } from '@fish/contracts/growth/schema'

export type SavedCheckin = {
  basedOn: Pick<GrowthOverview, 'checkin'>
  receipt: GrowthCheckinResponse
  day: number
}

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 86_400_000

export function shanghaiCheckinDay(nowMs: number): number {
  return Math.floor((nowMs + SHANGHAI_OFFSET_MS) / DAY_MS)
}

export function millisecondsUntilNextCheckinDay(nowMs: number): number {
  return (shanghaiCheckinDay(nowMs) + 1) * DAY_MS - SHANGHAI_OFFSET_MS - nowMs
}

export function currentCheckinReceipt(
  saved: SavedCheckin | null,
  overview: Pick<GrowthOverview, 'checkin'> | null,
  nowMs: number,
) {
  return saved && saved.basedOn === overview && saved.day === shanghaiCheckinDay(nowMs)
    ? saved.receipt
    : null
}

export type CheckinWeekDay = {
  day: number
  complete: boolean
  bonus: boolean
  label: string
}

export function checkinWeek(streakDays: number, checkedInToday: boolean): CheckinWeekDay[] {
  const streakAfterNextCheckin = streakDays + (checkedInToday ? 0 : 1)
  const currentCycleDays = checkedInToday
    ? streakDays % 7 || (streakDays > 0 ? 7 : 0)
    : streakDays % 7
  const bonusDue = streakAfterNextCheckin > 0 && streakAfterNextCheckin % 7 === 0

  return Array.from({ length: 7 }, (_, index) => {
    const day = index + 1
    const bonus = day === 7 && bonusDue

    return {
      day,
      complete: day <= currentCycleDays,
      bonus,
      label: bonus ? '+15 EXP' : `第${day}天`,
    }
  })
}
