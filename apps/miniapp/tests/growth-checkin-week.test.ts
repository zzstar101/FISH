import { describe, expect, test } from 'bun:test'
import { checkinWeek } from '../src/pkg-growth/pages/center/checkin-week'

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
