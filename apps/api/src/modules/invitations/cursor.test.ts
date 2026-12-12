import { describe, expect, test } from 'bun:test'
import { decodeInvitationCursor, encodeInvitationCursor } from './cursor'

describe('invitation cursor codec', () => {
  test('合法游标编解码往返一致', () => {
    const original = {
      createdAt: new Date('2026-12-10T10:00:00.123Z'),
      id: '01930000-0000-7000-8000-000000000001',
    }
    const encoded = encodeInvitationCursor(original)
    const decoded = decodeInvitationCursor(encoded)
    expect(decoded).not.toBeNull()
    expect(decoded?.id).toBe(original.id)
    expect(decoded?.createdAt.toISOString()).toBe(original.createdAt.toISOString())
  })

  test('非法游标一律返回 null', () => {
    expect(decodeInvitationCursor('not-valid-base64!')).toBeNull()
    expect(decodeInvitationCursor(Buffer.from('{}').toString('base64url'))).toBeNull()
    expect(
      decodeInvitationCursor(
        Buffer.from(
          JSON.stringify({ t: 'invalid-date', id: '01930000-0000-7000-8000-000000000001' }),
        ).toString('base64url'),
      ),
    ).toBeNull()
    expect(
      decodeInvitationCursor(
        Buffer.from(JSON.stringify({ t: '2026-12-10T10:00:00Z', id: 'not-a-uuid' })).toString(
          'base64url',
        ),
      ),
    ).toBeNull()
  })
})
