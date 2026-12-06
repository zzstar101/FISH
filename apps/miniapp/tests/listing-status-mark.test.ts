import { describe, expect, test } from 'bun:test'
import { outOfMarketLabel } from '../src/features/listing/status-mark'

describe('outOfMarketLabel —— 哪些状态要打「已出局」标记', () => {
  test('已售出 / 已下架各自给一句', () => {
    expect(outOfMarketLabel('SOLD')).toBe('卖掉了')
    expect(outOfMarketLabel('OFFLINE')).toBe('下架了')
  })

  test('在售与待成交不打标记（`RESERVED` 只是有人拍下，仍在售卖流程里）', () => {
    expect(outOfMarketLabel('ACTIVE')).toBeNull()
    expect(outOfMarketLabel('RESERVED')).toBeNull()
  })
})
