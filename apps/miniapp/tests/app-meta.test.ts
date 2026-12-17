import { describe, expect, mock, test } from 'bun:test'

let account: { miniProgram: { envVersion: string; version: string } } | undefined
let throws = false
mock.module('@tarojs/taro', () => ({
  default: {
    getAccountInfoSync: () => {
      if (throws) throw new Error('unavailable')
      return account
    },
  },
}))
const { buildMiniappClientHeaders, readAppMeta } = await import('../src/lib/app-meta')

describe('实际版本与独立环境标记', () => {
  test('微信实际版本优先于构建版本，正式版无胶囊', () => {
    account = { miniProgram: { envVersion: 'release', version: '0.0.7' } }
    expect(readAppMeta('0.0.6')).toEqual({ version: '0.0.7', environment: null })
  })
  test.each(['', '1.2.3'])('体验版显示完整 RC，微信版本为「%s」时请求头仍为纯版本号', (version) => {
    account = { miniProgram: { envVersion: 'trial', version } }
    expect(readAppMeta('1.2.3', '1.2.3-rc.12')).toEqual({
      version: '1.2.3-rc.12',
      environment: '体验版',
    })
    expect(buildMiniappClientHeaders('1.2.3')['X-Fish-App-Version']).toBe('1.2.3')
  })
  test.each(['release', 'develop'])('%s 不显示同一构建的 RC 后缀', (envVersion) => {
    account = { miniProgram: { envVersion, version: '' } }
    expect(readAppMeta('1.2.3', '1.2.3-rc.12').version).toBe('1.2.3')
  })
  test('体验版不展示与微信版本不符的 RC', () => {
    account = { miniProgram: { envVersion: 'trial', version: '1.2.4' } }
    expect(readAppMeta('1.2.3', '1.2.3-rc.12').version).toBe('1.2.4')
  })
  test.each([
    ['develop', '开发版'],
    ['trial', '体验版'],
  ])('%s 缺少微信版本时仍显示本次构建版本并另带胶囊', (envVersion, environment) => {
    account = { miniProgram: { envVersion, version: '' } }
    expect(readAppMeta('0.0.6')).toEqual({ version: '0.0.6', environment })
    account.miniProgram.version = '0.0.8'
    expect(readAppMeta('0.0.6')).toEqual({ version: '0.0.8', environment })
  })
  test('没有任何版本来源时不伪造版本', () => {
    account = { miniProgram: { envVersion: 'develop', version: '' } }
    expect(readAppMeta('')).toEqual({ version: '版本未知', environment: '开发版' })
  })
  test('API 不可用时仍可显示构建版本，环境未知不冒充正式版', () => {
    account = undefined
    expect(readAppMeta('0.0.6')).toEqual({ version: '0.0.6', environment: null })
    throws = true
    try {
      expect(readAppMeta('')).toEqual({ version: '版本未知', environment: null })
    } finally {
      throws = false
    }
  })

  test('buildMiniappClientHeaders 透传端类型、版本、环境与统一能力清单', () => {
    account = { miniProgram: { envVersion: 'trial', version: '' } }
    const headers = buildMiniappClientHeaders('1.1.3')
    expect(headers['X-Fish-Client']).toBe('miniapp')
    expect(headers['X-Fish-App-Version']).toBe('1.1.3')
    expect(headers['X-Fish-Env']).toBe('trial')
    expect(headers['X-Fish-Capabilities']).toContain('rental-notifications')
    expect(headers['X-Fish-Capabilities']).toContain('growth-notifications')
    expect(headers['X-Fish-Capabilities']).toContain('visual-subject-box')

    account = undefined
    const noVersionHeaders = buildMiniappClientHeaders('')
    expect(noVersionHeaders['X-Fish-Client']).toBe('miniapp')
    expect(noVersionHeaders['X-Fish-App-Version']).toBeUndefined()
    expect(noVersionHeaders['X-Fish-Env']).toBeUndefined()
  })
})
