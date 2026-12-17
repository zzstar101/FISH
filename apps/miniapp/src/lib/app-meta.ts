import {
  CLIENT_CAPABILITIES,
  CLIENT_HEADERS,
  type ClientEnv,
  formatCapabilitiesHeader,
} from '@fish/contracts/system/client'
import Taro from '@tarojs/taro'

declare const __APP_VERSION__: string | undefined
declare const __APP_RELEASE_VERSION__: string | undefined

/**
 * 当前小程序构建支持的能力清单。
 *
 * 与统一请求头 `X-Fish-Capabilities` 配合使用：后端按此判断该客户端是否支持
 * 某项新响应字段/新枚举/新交互门控，未声明的旧正式版自动走保守向后兼容路径。
 */
export const MINIAPP_CLIENT_CAPABILITIES = [
  CLIENT_CAPABILITIES.rentalNotifications,
  CLIENT_CAPABILITIES.growthNotifications,
  CLIENT_CAPABILITIES.visualSubjectBox,
  CLIENT_CAPABILITIES.campusVerifyGate,
  CLIENT_CAPABILITIES.clientUpgradeRequired,
] as const

const MINIAPP_CAPABILITIES_HEADER_VALUE = formatCapabilitiesHeader(MINIAPP_CLIENT_CAPABILITIES)

/** 读取供请求头使用的结构化运行时元信息（缺失项返回 null，不返回中文占位文案）。 */
export function readClientRuntimeMeta(
  buildVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '',
): { version: string | null; env: ClientEnv | null } {
  const fallbackVersion = buildVersion.trim() || null
  try {
    const miniProgram =
      typeof Taro.getAccountInfoSync === 'function'
        ? Taro.getAccountInfoSync()?.miniProgram
        : undefined
    const rawEnv = miniProgram?.envVersion
    const env: ClientEnv | null =
      rawEnv === 'release' || rawEnv === 'trial' || rawEnv === 'develop' ? rawEnv : null
    const version = miniProgram?.version?.trim() || fallbackVersion
    return { version, env }
  } catch {
    return { version: fallbackVersion, env: null }
  }
}

/** 构造所有小程序 HTTP / WebSocket 请求默认携带的客户端上下文与能力协商头。 */
export function buildMiniappClientHeaders(
  buildVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '',
): Record<string, string> {
  const { version, env } = readClientRuntimeMeta(buildVersion)
  const headers: Record<string, string> = {
    [CLIENT_HEADERS.client]: 'miniapp',
    [CLIENT_HEADERS.capabilities]: MINIAPP_CAPABILITIES_HEADER_VALUE,
  }
  if (version) headers[CLIENT_HEADERS.appVersion] = version
  if (env) headers[CLIENT_HEADERS.env] = env
  return headers
}

/** 微信实际版本优先；开发/体验包未返回版本时使用与上传版本同源的构建值。 */
export function readAppMeta(
  buildVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '',
  releaseVersion = typeof __APP_RELEASE_VERSION__ === 'string' ? __APP_RELEASE_VERSION__ : '',
): { version: string; environment: '开发版' | '体验版' | null } {
  const { version, env } = readClientRuntimeMeta(buildVersion)
  const rc = /^(\d+\.\d+\.\d+)-rc\.[1-9]\d*$/.exec(releaseVersion)
  return {
    version: env === 'trial' && rc?.[1] === version ? releaseVersion : (version ?? '版本未知'),
    environment: env === 'develop' ? '开发版' : env === 'trial' ? '体验版' : null,
  }
}
