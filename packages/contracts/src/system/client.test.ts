import { describe, expect, test } from 'bun:test'
import {
  CLIENT_CAPABILITIES,
  CLIENT_HEADERS,
  compareClientVersions,
  formatCapabilitiesHeader,
  hasClientCapability,
  isMiniappBelowMinVersion,
  isStrictSemverCore,
  parseCapabilitiesHeader,
  parseClientContext,
  parseClientVersionCore,
} from './client'

function makeHeaderGetter(headers: Record<string, string>) {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return (name: string) => lower.get(name.toLowerCase())
}

describe('client version parsing & comparison', () => {
  test('strict semver core accepts only X.Y.Z', () => {
    expect(isStrictSemverCore('1.1.2')).toBe(true)
    expect(isStrictSemverCore('0.0.1')).toBe(true)
    expect(isStrictSemverCore('v1.1.2')).toBe(false)
    expect(isStrictSemverCore('1.1.2-rc.1')).toBe(false)
    expect(isStrictSemverCore('01.1.2')).toBe(false)
    expect(isStrictSemverCore('1.2')).toBe(false)
  })

  test('parseClientVersionCore extracts core tuple from formal and rc versions', () => {
    expect(parseClientVersionCore('1.1.2')).toEqual([1, 1, 2])
    expect(parseClientVersionCore('v1.1.2-rc.3')).toEqual([1, 1, 2])
    expect(parseClientVersionCore('2.10.0+deadbeef')).toEqual([2, 10, 0])
    expect(parseClientVersionCore('版本未知')).toBeNull()
    expect(parseClientVersionCore('')).toBeNull()
  })

  test('compareClientVersions compares numerically by major, minor, patch', () => {
    expect(compareClientVersions('1.1.2', '1.1.2')).toBe(0)
    expect(compareClientVersions('1.1.2-rc.3', '1.1.2')).toBe(0)
    expect(compareClientVersions('1.1.2', '1.1.10')).toBe(-1)
    expect(compareClientVersions('1.2.0', '1.1.9')).toBe(1)
    expect(compareClientVersions('bad', '1.1.2')).toBeNull()
  })
})

describe('capabilities header', () => {
  test('parses and formats normalized capabilities', () => {
    const parsed = parseCapabilitiesHeader(
      ' Rental-Notifications, VISUAL-SUBJECT-BOX ,, growth-notifications , rental-notifications ',
    )
    expect([...parsed]).toEqual([
      'rental-notifications',
      'visual-subject-box',
      'growth-notifications',
    ])
    expect(
      formatCapabilitiesHeader([
        CLIENT_CAPABILITIES.rentalNotifications,
        'VISUAL-SUBJECT-BOX',
        CLIENT_CAPABILITIES.rentalNotifications,
        ' ',
      ]),
    ).toBe('rental-notifications, visual-subject-box')
  })
})

describe('parseClientContext & minimum miniapp version gate', () => {
  test('parses miniapp headers and capabilities', () => {
    const ctx = parseClientContext(
      makeHeaderGetter({
        [CLIENT_HEADERS.client]: 'miniapp',
        [CLIENT_HEADERS.appVersion]: '1.1.3',
        [CLIENT_HEADERS.env]: 'trial',
        [CLIENT_HEADERS.capabilities]: `${CLIENT_CAPABILITIES.rentalNotifications}, ${CLIENT_CAPABILITIES.visualSubjectBox}`,
      }),
    )
    expect(ctx.kind).toBe('miniapp')
    expect(ctx.version).toBe('1.1.3')
    expect(ctx.env).toBe('trial')
    expect(ctx.isLegacyMiniappUa).toBe(false)
    expect(hasClientCapability(ctx, CLIENT_CAPABILITIES.rentalNotifications)).toBe(true)
    expect(hasClientCapability(ctx, CLIENT_CAPABILITIES.growthNotifications)).toBe(false)
  })

  test('ignores unknown client/env values safely', () => {
    const ctx = parseClientContext(
      makeHeaderGetter({
        [CLIENT_HEADERS.client]: 'ios',
        [CLIENT_HEADERS.env]: 'staging',
      }),
    )
    expect(ctx.kind).toBeNull()
    expect(ctx.env).toBeNull()
    expect(ctx.isLegacyMiniappUa).toBe(false)
  })

  test('enforces MIN_MINIAPP_VERSION only on miniapp traffic and legacy miniProgram UA', () => {
    const oldMiniapp = parseClientContext(
      makeHeaderGetter({
        [CLIENT_HEADERS.client]: 'miniapp',
        [CLIENT_HEADERS.appVersion]: '1.1.2',
        [CLIENT_HEADERS.env]: 'release',
      }),
    )
    const newMiniapp = parseClientContext(
      makeHeaderGetter({
        [CLIENT_HEADERS.client]: 'miniapp',
        [CLIENT_HEADERS.appVersion]: '1.2.0',
        [CLIENT_HEADERS.env]: 'trial',
      }),
    )
    const missingVersionMiniapp = parseClientContext(
      makeHeaderGetter({
        [CLIENT_HEADERS.client]: 'miniapp',
      }),
    )
    const legacyMiniapp = parseClientContext(
      makeHeaderGetter({
        'User-Agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) MicroMessenger/8.0.50 miniProgram/wx61b67a115826647e',
      }),
    )
    const webPc = parseClientContext(
      makeHeaderGetter({
        [CLIENT_HEADERS.client]: 'web-pc',
        'User-Agent': 'Mozilla/5.0',
      }),
    )
    const probe = parseClientContext(makeHeaderGetter({ 'User-Agent': 'Uptime-Kuma/1.23' }))

    // 未配置时一律不拦截
    expect(isMiniappBelowMinVersion(oldMiniapp, null)).toBe(false)
    expect(isMiniappBelowMinVersion(legacyMiniapp, '')).toBe(false)

    // 配置为 1.2.0 时仅拦截旧小程序和历史 miniProgram UA
    expect(isMiniappBelowMinVersion(oldMiniapp, '1.2.0')).toBe(true)
    expect(isMiniappBelowMinVersion(missingVersionMiniapp, '1.2.0')).toBe(true)
    expect(isMiniappBelowMinVersion(legacyMiniapp, '1.2.0')).toBe(true)
    expect(isMiniappBelowMinVersion(newMiniapp, '1.2.0')).toBe(false)
    expect(isMiniappBelowMinVersion(webPc, '1.2.0')).toBe(false)
    expect(isMiniappBelowMinVersion(probe, '1.2.0')).toBe(false)
  })
})
