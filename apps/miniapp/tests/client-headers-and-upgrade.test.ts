import { beforeEach, describe, expect, mock, test } from 'bun:test'
import {
  CLIENT_CAPABILITIES,
  CLIENT_HEADERS,
  CLIENT_UPGRADE_REQUIRED_CODE,
  CLIENT_UPGRADE_REQUIRED_MESSAGE,
} from '@fish/contracts/system/client'

type CapturedRequest = {
  url: string
  header: Record<string, string>
}

type CapturedModal = {
  title?: string
  content?: string
  confirmText?: string
  showCancel?: boolean
  success?: (res: { confirm: boolean; cancel: boolean }) => void
}

const requests: CapturedRequest[] = []
const modals: CapturedModal[] = []
let nextResponse: { statusCode: number; data: unknown } = { statusCode: 200, data: { ok: true } }
let account = { miniProgram: { envVersion: 'release', version: '1.1.3' } }
let updateReadyCallback: (() => void) | null = null
let applyUpdateCalls = 0
let getUpdateManagerCalls = 0

mock.module('@tarojs/taro', () => ({
  default: {
    getAccountInfoSync: () => account,
    getStorageSync: () => '',
    setStorageSync: () => {},
    removeStorageSync: () => {},
    request: async (options: { url: string; header?: Record<string, string> }) => {
      requests.push({ url: options.url, header: options.header ?? {} })
      return {
        statusCode: nextResponse.statusCode,
        data: nextResponse.data,
        header: {},
        cookies: [],
      }
    },
    showModal: (options: CapturedModal) => {
      modals.push(options)
    },
    getUpdateManager: () => {
      getUpdateManagerCalls += 1
      return {
        onUpdateReady: (cb: () => void) => {
          updateReadyCallback = cb
        },
        onUpdateFailed: () => {},
        applyUpdate: () => {
          applyUpdateCalls += 1
        },
      }
    },
  },
}))

const { apiRequest, isClientUpgradeRequiredError } = await import('@/lib/request')
const { resetUpdateManagerForTests, startMiniappUpdateCheck } = await import('@/lib/update-manager')

beforeEach(() => {
  requests.length = 0
  modals.length = 0
  nextResponse = { statusCode: 200, data: { ok: true } }
  account = { miniProgram: { envVersion: 'release', version: '1.1.3' } }
  updateReadyCallback = null
  applyUpdateCalls = 0
  getUpdateManagerCalls = 0
  resetUpdateManagerForTests()
})

describe('miniapp unified client headers & upgrade flow', () => {
  test('apiRequest attaches unified client identity, env, version, and capabilities headers', async () => {
    account = { miniProgram: { envVersion: 'trial', version: '1.2.0' } }
    await apiRequest('/listings')

    expect(requests).toHaveLength(1)
    const header = requests[0]?.header ?? {}
    expect(header[CLIENT_HEADERS.client]).toBe('miniapp')
    expect(header[CLIENT_HEADERS.appVersion]).toBe('1.2.0')
    expect(header[CLIENT_HEADERS.env]).toBe('trial')
    expect(header[CLIENT_HEADERS.capabilities]).toContain(CLIENT_CAPABILITIES.rentalNotifications)
    expect(header[CLIENT_HEADERS.capabilities]).toContain(CLIENT_CAPABILITIES.visualSubjectBox)
    expect(header[CLIENT_HEADERS.capabilities]).toContain(CLIENT_CAPABILITIES.campusVerifyGate)
  })

  test('426 CLIENT_UPGRADE_REQUIRED shows a deduplicated upgrade modal and throws ApiError', async () => {
    nextResponse = {
      statusCode: 426,
      data: {
        error: {
          code: CLIENT_UPGRADE_REQUIRED_CODE,
          message: CLIENT_UPGRADE_REQUIRED_MESSAGE,
        },
      },
    }

    const [first, second] = await Promise.allSettled([
      apiRequest('/listings', { dedupe: false }),
      apiRequest('/me', { dedupe: false }),
    ])

    expect(first.status).toBe('rejected')
    expect(second.status).toBe('rejected')
    if (first.status === 'rejected') {
      expect(isClientUpgradeRequiredError(first.reason)).toBe(true)
    }
    // 并发 426 只弹一次模态窗，避免堆叠打断用户
    expect(modals).toHaveLength(1)
    expect(modals[0]?.title).toBe('需要更新版本')
    expect(modals[0]?.content).toBe(CLIENT_UPGRADE_REQUIRED_MESSAGE)
  })

  test('startMiniappUpdateCheck registers UpdateManager idempotently and applies update on confirm', () => {
    startMiniappUpdateCheck()
    startMiniappUpdateCheck()
    expect(getUpdateManagerCalls).toBe(1)
    expect(updateReadyCallback).not.toBeNull()

    updateReadyCallback?.()
    expect(modals).toHaveLength(1)
    expect(modals[0]?.title).toBe('发现新版本')
    expect(modals[0]?.confirmText).toBe('立即更新')

    modals[0]?.success?.({ confirm: true, cancel: false })
    expect(applyUpdateCalls).toBe(1)
  })
})
