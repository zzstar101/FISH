import { describe, expect, test } from 'bun:test'
import {
  InviteAcceptInputSchema,
  InviteCodeSchema,
  MyInviteRecordsQuerySchema,
  normalizeInviteCode,
} from './schema'

describe('invitations contracts schema', () => {
  test('InviteCodeSchema 自动 trim 并转大写，拒绝易混淆字符与错误长度', () => {
    expect(normalizeInviteCode('  ab23cd45  ')).toBe('AB23CD45')
    expect(InviteCodeSchema.parse('  k7m9p2xq ')).toBe('K7M9P2XQ')

    for (const invalid of [
      '',
      'SHORT',
      'TOOLONG99',
      '0ABCDEFG',
      'OABCDEFG',
      '1ABCDEFG',
      'IABCDEFG',
      'LABCDEFG',
    ]) {
      expect(InviteCodeSchema.safeParse(invalid).success).toBe(false)
    }
  })

  test('InviteAcceptInputSchema 默认 channel 为 CODE 并拒绝多余字段', () => {
    expect(InviteAcceptInputSchema.parse({ code: 'k7m9p2xq' })).toEqual({
      code: 'K7M9P2XQ',
      channel: 'CODE',
    })
    expect(InviteAcceptInputSchema.parse({ code: 'K7M9P2XQ', channel: 'LINK' })).toEqual({
      code: 'K7M9P2XQ',
      channel: 'LINK',
    })
    expect(InviteAcceptInputSchema.safeParse({ code: 'K7M9P2XQ', extra: true }).success).toBe(false)
  })

  test('MyInviteRecordsQuerySchema 默认参数与边界校验', () => {
    expect(MyInviteRecordsQuerySchema.parse({})).toEqual({
      limit: 20,
      status: 'ALL',
    })
    expect(MyInviteRecordsQuerySchema.parse({ limit: '10', status: 'QUALIFIED' })).toEqual({
      limit: 10,
      status: 'QUALIFIED',
    })
    expect(MyInviteRecordsQuerySchema.safeParse({ limit: '51' }).success).toBe(false)
    expect(MyInviteRecordsQuerySchema.safeParse({ unknown: '1' }).success).toBe(false)
  })
})
