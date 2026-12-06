import { describe, expect, test } from 'bun:test'
import { groupLedgerByDay } from '../src/pkg-growth/pages/ledger/group-ledger'

describe('成长账本分日', () => {
  test('按上海本地日历日分组并保留接口顺序', () => {
    const entries = [
      { id: 'a', createdAt: '2026-11-30T16:30:00.000Z' },
      { id: 'b', createdAt: '2026-11-30T16:20:00.000Z' },
      { id: 'c', createdAt: '2026-11-29T15:59:00.000Z' },
    ]

    expect(groupLedgerByDay(entries)).toEqual([
      { day: '2026-12-01', label: '12月1日', items: [entries[0], entries[1]] },
      { day: '2026-11-29', label: '11月29日', items: [entries[2]] },
    ])
  })

  test('兼容后端 6 位微秒时间戳、带时区偏移、上海午夜边界与非法/越界年份时间戳', () => {
    const entries = [
      { id: 'midnight-after', createdAt: '2026-11-30T16:00:00.000000Z' },
      { id: 'midnight-before', createdAt: '2026-11-30T15:59:59.999999Z' },
      { id: 'offset', createdAt: '2026-12-01T00:30:00.123456+08:00' },
      { id: 'bad', createdAt: 'not-a-timestamp' },
      { id: 'overflow', createdAt: '+275760-09-13T00:00:00.000Z' },
      { id: 'extended', createdAt: '+010000-01-01T00:00:00.000Z' },
      { id: 'negative', createdAt: '-000001-06-15T00:00:00.000Z' },
    ]

    expect(groupLedgerByDay(entries)).toEqual([
      { day: '2026-12-01', label: '12月1日', items: [entries[0], entries[2]] },
      { day: '2026-11-30', label: '11月30日', items: [entries[1]] },
      {
        day: 'unknown',
        label: '未知日期',
        items: [entries[3], entries[4], entries[5], entries[6]],
      },
    ])
  })
})
