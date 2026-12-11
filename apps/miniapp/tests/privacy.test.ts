import { beforeEach, describe, expect, mock, test } from 'bun:test'

/**
 * 隐私授权闸的行为（#516）。
 *
 * 两套投影共用一次查询：
 * - `ensurePrivacyAuthorized` 是 #86 头像页的历史契约，查询失败 fail-open；
 * - 语音路径用三态 `getPrivacyAuthorizationState` + 纯判据 `canEnterVoiceMode`，
 *   查询失败 fail-closed。
 */

type PrivacySetting = { needAuthorization: boolean; privacyContractName?: string }
type GetPrivacySettingOptions = {
  success?: (setting: PrivacySetting) => void
  fail?: (error: { errMsg: string }) => void
}
type AuthorizeOptions = {
  success?: () => void
  fail?: (error: { errMsg: string }) => void
}
type OpenContractOptions = {
  success?: () => void
  fail?: (error: { errMsg: string }) => void
}

let needAuthorization = false
let privacyContractName: string | undefined = '《鱼小应小程序隐私保护指引》'
let getFails = false
let getThrows = false
let authorizeFails = false
let authorizeThrows = false
let authorizeMissing = false
let authorizeCalls = 0
let openContractFails = false
let openContractThrows = false
let openContractMissing = false
let openContractCalls = 0

mock.module('@tarojs/taro', () => ({
  default: {
    getPrivacySetting: (options: GetPrivacySettingOptions) => {
      if (getThrows) throw new Error('getPrivacySetting boom')
      if (getFails) {
        options.fail?.({ errMsg: 'getPrivacySetting:fail' })
        return
      }
      options.success?.({ needAuthorization, privacyContractName })
    },
    get requirePrivacyAuthorize() {
      if (authorizeMissing) return undefined
      return (options: AuthorizeOptions) => {
        authorizeCalls += 1
        if (authorizeThrows) throw new Error('requirePrivacyAuthorize boom')
        if (authorizeFails) {
          options.fail?.({ errMsg: 'requirePrivacyAuthorize:fail' })
          return
        }
        options.success?.()
      }
    },
    get openPrivacyContract() {
      if (openContractMissing) return undefined
      return (options: OpenContractOptions) => {
        openContractCalls += 1
        if (openContractThrows) throw new Error('openPrivacyContract boom')
        if (openContractFails) {
          options.fail?.({ errMsg: 'openPrivacyContract:fail' })
          return
        }
        options.success?.()
      }
    },
  },
}))

const {
  DEFAULT_PRIVACY_CONTRACT_NAME,
  canEnterVoiceMode,
  ensurePrivacyAuthorized,
  getPrivacyAuthorizationState,
  openPrivacyContract,
  readPrivacySetting,
  requestPrivacyAuthorize,
} = await import('../src/lib/privacy')

beforeEach(() => {
  needAuthorization = false
  privacyContractName = '《鱼小应小程序隐私保护指引》'
  getFails = false
  getThrows = false
  authorizeFails = false
  authorizeThrows = false
  authorizeMissing = false
  authorizeCalls = 0
  openContractFails = false
  openContractThrows = false
  openContractMissing = false
  openContractCalls = 0
})

describe('ensurePrivacyAuthorized —— #86 头像页的 fail-open 契约', () => {
  test('平台说不需要授权：直接放行', async () => {
    await expect(ensurePrivacyAuthorized()).resolves.toBe(true)
  })

  test('需要授权且用户同意：放行', async () => {
    needAuthorization = true
    await expect(ensurePrivacyAuthorized()).resolves.toBe(true)
  })

  test('用户拒绝：拒绝', async () => {
    needAuthorization = true
    authorizeFails = true
    await expect(ensurePrivacyAuthorized()).resolves.toBe(false)
  })

  test('查询失败：放行（不误伤头像页，平台会在真正调用接口时拦）', async () => {
    getFails = true
    await expect(ensurePrivacyAuthorized()).resolves.toBe(true)
  })

  test('查询异常：放行', async () => {
    getThrows = true
    await expect(ensurePrivacyAuthorized()).resolves.toBe(true)
  })
})

describe('getPrivacyAuthorizationState —— 拒绝与未知必须分开', () => {
  test('平台说不需要授权：authorized', async () => {
    await expect(getPrivacyAuthorizationState()).resolves.toBe('authorized')
  })

  test('用户拒绝：denied', async () => {
    needAuthorization = true
    authorizeFails = true
    await expect(getPrivacyAuthorizationState()).resolves.toBe('denied')
  })

  test('查询失败：unknown（不是 denied）', async () => {
    getFails = true
    await expect(getPrivacyAuthorizationState()).resolves.toBe('unknown')
  })

  test('查询异常：unknown', async () => {
    getThrows = true
    await expect(getPrivacyAuthorizationState()).resolves.toBe('unknown')
  })
})

describe('requestPrivacyAuthorize —— 录音阶段失败后的授权入口', () => {
  test('用户同意：true', async () => {
    await expect(requestPrivacyAuthorize()).resolves.toBe(true)
  })

  test('用户拒绝：false', async () => {
    authorizeFails = true
    await expect(requestPrivacyAuthorize()).resolves.toBe(false)
  })

  test('API 不存在：false，不能让按钮卡住', async () => {
    authorizeMissing = true
    await expect(requestPrivacyAuthorize()).resolves.toBe(false)
  })

  test('同步异常：false，必须收口', async () => {
    authorizeThrows = true
    await expect(requestPrivacyAuthorize()).resolves.toBe(false)
  })
})

describe('canEnterVoiceMode —— 授权 gate 的纯判据', () => {
  test('授权通过、代次最新、页面存活：才允许进入语音态', () => {
    expect(canEnterVoiceMode('authorized', 3, 3, true)).toBe(true)
  })

  test('用户拒绝或状态未知：不允许', () => {
    expect(canEnterVoiceMode('denied', 3, 3, true)).toBe(false)
    expect(canEnterVoiceMode('unknown', 3, 3, true)).toBe(false)
  })

  test('授权期间用户点了「+」/切了面板：旧代次不允许', () => {
    expect(canEnterVoiceMode('authorized', 3, 4, true)).toBe(false)
  })

  test('授权期间离开页面：不允许', () => {
    expect(canEnterVoiceMode('authorized', 3, 3, false)).toBe(false)
  })
})

describe('readPrivacySetting —— 只读查询隐私设置与指引名称', () => {
  test('返回 needAuthorization 与官方指引名称，且绝不顺手拉起 requirePrivacyAuthorize', async () => {
    needAuthorization = true
    await expect(readPrivacySetting()).resolves.toEqual({
      needAuthorization: true,
      privacyContractName: '《鱼小应小程序隐私保护指引》',
    })
    expect(authorizeCalls).toBe(0)
  })

  test('平台未返回指引名称或为空串时兜底默认名称', async () => {
    privacyContractName = '   '
    await expect(readPrivacySetting()).resolves.toEqual({
      needAuthorization: false,
      privacyContractName: DEFAULT_PRIVACY_CONTRACT_NAME,
    })
  })

  test('查询失败或同步异常时返回 null', async () => {
    getFails = true
    await expect(readPrivacySetting()).resolves.toBeNull()
    getFails = false
    getThrows = true
    await expect(readPrivacySetting()).resolves.toBeNull()
  })
})

describe('openPrivacyContract —— 打开官方隐私保护指引页与兜底', () => {
  test('官方接口成功时不走兜底', () => {
    let fallbackCalls = 0
    openPrivacyContract(() => {
      fallbackCalls += 1
    })
    expect(openContractCalls).toBe(1)
    expect(fallbackCalls).toBe(0)
  })

  test('官方接口失败、抛错或缺失时走兜底回调', () => {
    let fallbackCalls = 0
    const fallback = () => {
      fallbackCalls += 1
    }

    openContractFails = true
    openPrivacyContract(fallback)
    expect(fallbackCalls).toBe(1)

    openContractFails = false
    openContractThrows = true
    openPrivacyContract(fallback)
    expect(fallbackCalls).toBe(2)

    openContractThrows = false
    openContractMissing = true
    openPrivacyContract(fallback)
    expect(fallbackCalls).toBe(3)
  })
})
