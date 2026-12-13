import { describe, expect, test } from 'bun:test'
import {
  formatInviteTime,
  inviteChannelLabel,
  inviteCodeDisplay,
  inviteErrorMessage,
  inviteStatusLabel,
  normalizeInviteParam,
  sanitizeInviteCodeInput,
} from '../src/lib/invite'

describe('normalizeInviteParam', () => {
  test('统一大小写、去掉首尾与中间空白', () => {
    expect(normalizeInviteParam(' k7m3 9qx2 ')).toBe('K7M39QX2')
    expect(normalizeInviteParam('K7M39QX2')).toBe('K7M39QX2')
  })

  test('排除 0/O/1/I/L 等易混字符与长度不符的值', () => {
    expect(normalizeInviteParam('K7M39QX0')).toBeNull()
    expect(normalizeInviteParam('K7M39QX1')).toBeNull()
    expect(normalizeInviteParam('K7M39QX')).toBeNull()
    expect(normalizeInviteParam('K7M39QX22')).toBeNull()
    expect(normalizeInviteParam(undefined)).toBeNull()
    expect(normalizeInviteParam(42)).toBeNull()
    expect(normalizeInviteParam('')).toBeNull()
  })
})

describe('inviteCodeDisplay', () => {
  test('八位码拆成 4 + 4', () => {
    expect(inviteCodeDisplay('k7m39qx2')).toBe('K7M3 9QX2')
  })

  test('非八位原样返回，方便空态展示占位', () => {
    expect(inviteCodeDisplay('—')).toBe('—')
  })
})

describe('sanitizeInviteCodeInput', () => {
  test('转大写、去空格与标点，并截断到 8 位', () => {
    expect(sanitizeInviteCodeInput(' k7m3 9qx2 ')).toBe('K7M39QX2')
    expect(sanitizeInviteCodeInput('K7M3-9QX2!')).toBe('K7M39QX2')
    expect(sanitizeInviteCodeInput('K7M39QX2EXTRA')).toBe('K7M39QX2')
  })

  test('剔除契约不接受的 0/O/1/I/L', () => {
    expect(sanitizeInviteCodeInput('K7M30QX2')).toBe('K7M3QX2')
    expect(sanitizeInviteCodeInput('O1IL')).toBe('')
  })
})

describe('inviteStatusLabel / inviteChannelLabel', () => {
  test('状态文案与契约一致', () => {
    expect(inviteStatusLabel('BOUND')).toBe('已接受')
    expect(inviteStatusLabel('QUALIFIED')).toBe('已认证')
  })

  test('渠道文案与契约一致', () => {
    expect(inviteChannelLabel('CODE')).toBe('邀请码')
    expect(inviteChannelLabel('LINK')).toBe('分享链接')
  })
})

describe('inviteErrorMessage', () => {
  test('已知错误码给出可读文案', () => {
    expect(inviteErrorMessage({ code: 'INVITE_CODE_INVALID' })).toBe('邀请码不存在或已失效')
    expect(inviteErrorMessage({ code: 'INVITE_SELF_NOT_ALLOWED' })).toBe('不能接受自己的邀请')
    expect(inviteErrorMessage({ code: 'INVITE_ALREADY_BOUND' })).toContain('只能绑定一位')
    expect(inviteErrorMessage({ code: 'RATE_LIMITED' })).toContain('太频繁')
  })

  test('未知形状回退到通用文案', () => {
    expect(inviteErrorMessage(new Error('boom'))).toBe('邀请暂时没有接上，请稍后再试')
    expect(inviteErrorMessage(null)).toBe('邀请暂时没有接上，请稍后再试')
  })
})

describe('formatInviteTime', () => {
  test('合法时间输出 MM-DD HH:mm', () => {
    expect(formatInviteTime('2026-12-12T14:20:00+08:00')).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/)
  })

  test('空值与非法值输出空串', () => {
    expect(formatInviteTime(null)).toBe('')
    expect(formatInviteTime('not-a-date')).toBe('')
  })
})
