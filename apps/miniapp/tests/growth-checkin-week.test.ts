import { describe, expect, test } from 'bun:test'
import {
  checkinWeek,
  currentCheckinReceipt,
  millisecondsUntilNextCheckinDay,
  shanghaiCheckinDay,
} from '../src/pkg-growth/pages/center/checkin-week'

describe('成长中心连续签到轨道', () => {
  test('第六天后待签到时，第七格提示 +15 EXP 连签奖励', () => {
    const week = checkinWeek(6, false)

    expect(week[5]).toMatchObject({ day: 6, complete: true, bonus: false, label: '第6天' })
    expect(week[6]).toMatchObject({ day: 7, complete: false, bonus: true, label: '+15 EXP' })
  })

  test('连续七天后待签到时，下一格从第一天重新开始且不再提示连签奖励', () => {
    const week = checkinWeek(7, false)

    expect(week[0]).toMatchObject({ day: 1, complete: false, bonus: false, label: '第1天' })
    expect(week[6]).toMatchObject({ day: 7, complete: false, bonus: false, label: '第7天' })
  })

  test('第七天已签到时保留完成态与奖励标记', () => {
    const week = checkinWeek(7, true)

    expect(week[6]).toMatchObject({ day: 7, complete: true, bonus: true, label: '+15 EXP' })
  })
})

test('签到回执只覆盖本次概览，上海跨日后可再次签到', () => {
  const overview = { checkin: { checkedInToday: false, streakDays: 0, todayRewardExp: 0 } }
  const beforeMidnight = Date.parse('2026-12-04T15:59:59.999Z')
  const receipt = {
    alreadyCheckedIn: false,
    awardedExp: 5,
    streakBonusExp: 0,
    streakDays: 1,
    totalExp: 105,
    tier: 2 as const,
    leveledUp: false,
  }
  const saved = { basedOn: overview, receipt, day: shanghaiCheckinDay(beforeMidnight) }
  expect(currentCheckinReceipt(saved, overview, beforeMidnight)).toBe(receipt)
  expect(currentCheckinReceipt(saved, { ...overview }, beforeMidnight)).toBeNull()
  expect(currentCheckinReceipt(saved, overview, beforeMidnight + 1)).toBeNull()
})

test('常驻成长中心在上海零点安排下一次刷新', () => {
  const midnight = Date.parse('2026-12-04T16:00:00.000Z')
  expect(millisecondsUntilNextCheckinDay(midnight - 1)).toBe(1)
  expect(millisecondsUntilNextCheckinDay(midnight)).toBe(86_400_000)
})
