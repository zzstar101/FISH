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
