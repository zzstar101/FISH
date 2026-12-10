import { z } from 'zod'

/**
 * 统一客户端上下文与能力协商协议。
 *
 * 鱼小应的微信小程序「体验版」与「正式版」共用同一套生产 API 与数据库，且体验版往往
 * 先于正式版更新。通过这组统一请求头，服务端可以：
 * 1. 识别请求来自哪个端（`miniapp` / `web-pc`）、什么版本号与运行环境（`release` / `trial` / `develop`）；
 * 2. 按客户端显式声明的能力集合（`X-Fish-Capabilities`）决定是否下发新字段/新枚举/新行为，
 *    取代各业务域散落的一次性兼容头，同时区分同一版本号下的不同 RC 构建；
 * 3. 在极少数必须阻断旧版的场景下，配合服务端 `MIN_MINIAPP_VERSION` 返回统一 `426 CLIENT_UPGRADE_REQUIRED`。
 */
export const CLIENT_HEADERS = {
  client: 'X-Fish-Client',
  appVersion: 'X-Fish-App-Version',
  env: 'X-Fish-Env',
  capabilities: 'X-Fish-Capabilities',
} as const

export const ClientKindSchema = z.enum(['miniapp', 'web-pc'])
export type ClientKind = z.infer<typeof ClientKindSchema>

export const ClientEnvSchema = z.enum(['release', 'trial', 'develop'])
export type ClientEnv = z.infer<typeof ClientEnvSchema>

/**
 * 已登记的跨端能力位（全部小写 kebab-case）。
 *
 * 新增需要前后端配合的新字段、新枚举或交互门控时，在此登记一个能力位：
 * - 新客户端在 `X-Fish-Capabilities` 中声明该能力；
 * - 未声明该能力的旧版正式端自动走保守向后兼容路径。
 */
export const CLIENT_CAPABILITIES = {
  rentalNotifications: 'rental-notifications',
  growthNotifications: 'growth-notifications',
  visualSubjectBox: 'visual-subject-box',
  adminAdAudit: 'admin-ad-audit',
  campusVerifyGate: 'campus-verify-gate',
  clientUpgradeRequired: 'client-upgrade-required',
} as const

export type ClientCapability = (typeof CLIENT_CAPABILITIES)[keyof typeof CLIENT_CAPABILITIES]

export const CLIENT_UPGRADE_REQUIRED_CODE = 'CLIENT_UPGRADE_REQUIRED'
export const CLIENT_UPGRADE_REQUIRED_MESSAGE = '当前版本过旧，请重启小程序更新到最新版本后继续使用'

const STRICT_SEMVER_CORE_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const CLIENT_SEMVER_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const LEGACY_MINIAPP_UA_PATTERN = /miniprogram/i

export type SemverCore = readonly [major: number, minor: number, patch: number]

/** 校验严格的 `X.Y.Z` 最低版本号配置（用于服务端 `MIN_MINIAPP_VERSION`）。 */
export function isStrictSemverCore(raw: string): boolean {
  return STRICT_SEMVER_CORE_PATTERN.test(raw.trim())
}

/**
 * 解析客户端上报的版本号（兼容 `1.1.2`、`v1.1.2`、`1.1.2-rc.3` 等格式），
 * 提取用于兼容性比较的核心三段 `[major, minor, patch]`。无法解析时返回 `null`。
 */
export function parseClientVersionCore(raw: string | null | undefined): SemverCore | null {
  if (!raw) return null
  const match = CLIENT_SEMVER_PATTERN.exec(raw.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** 比较两个版本号核心三段：`a < b` 返回 `-1`，相等返回 `0`，`a > b` 返回 `1`；任一非法返回 `null`。 */
export function compareClientVersions(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseClientVersionCore(a)
  const pb = parseClientVersionCore(b)
  if (!pa || !pb) return null
  for (let i = 0; i < 3; i += 1) {
    const da = pa[i] ?? 0
    const db = pb[i] ?? 0
    if (da < db) return -1
    if (da > db) return 1
  }
  return 0
}

/** 解析逗号分隔的 `X-Fish-Capabilities` 头为规范化（小写去重）集合。 */
export function parseCapabilitiesHeader(raw: string | null | undefined): ReadonlySet<string> {
  if (!raw) return new Set<string>()
  const set = new Set<string>()
  for (const part of raw.split(',')) {
    const token = part.trim().toLowerCase()
    if (token.length > 0) set.add(token)
  }
  return set
}

/** 序列化客户端能力清单为 `X-Fish-Capabilities` 头值（小写、去重、稳定输出）。 */
export function formatCapabilitiesHeader(capabilities: readonly string[]): string {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const item of capabilities) {
    const token = item.trim().toLowerCase()
    if (token.length === 0 || seen.has(token)) continue
    seen.add(token)
    unique.push(token)
  }
  return unique.join(', ')
}

export interface ClientContext {
  /** 显式上报的端类型；旧正式版或外部探针未带头时为 `null`。 */
  readonly kind: ClientKind | null
  /** 原始版本号字符串（已 trim）；缺失时为 `null`。 */
  readonly version: string | null
  /** 小程序运行环境（`release` / `trial` / `develop`）；缺失或非法时为 `null`。 */
  readonly env: ClientEnv | null
  /** 经 `X-Fish-Capabilities` 声明的能力集合（小写）。 */
  readonly capabilities: ReadonlySet<string>
  /**
   * 是否为未携带 `X-Fish-Client` 但 User-Agent 明确带 `miniProgram` 的历史旧版微信小程序。
   * 仅在管理员显式开启 `MIN_MINIAPP_VERSION` 强制升级保险丝时，用于把未升级到统一头之前的
   * 历史正式包一并纳入 426 引导范围，不影响 PC Web、健康探针和机器人。
   */
  readonly isLegacyMiniappUa: boolean
}

export function parseClientContext(getHeader: (name: string) => string | undefined): ClientContext {
  const rawKind = getHeader(CLIENT_HEADERS.client)?.trim().toLowerCase()
  const kindParsed = rawKind ? ClientKindSchema.safeParse(rawKind) : null
  const kind = kindParsed?.success ? kindParsed.data : null

  const rawVersion = getHeader(CLIENT_HEADERS.appVersion)?.trim()
  const version = rawVersion && rawVersion.length > 0 ? rawVersion : null

  const rawEnv = getHeader(CLIENT_HEADERS.env)?.trim().toLowerCase()
  const envParsed = rawEnv ? ClientEnvSchema.safeParse(rawEnv) : null
  const env = envParsed?.success ? envParsed.data : null

  const capabilities = parseCapabilitiesHeader(getHeader(CLIENT_HEADERS.capabilities))
  const userAgent = getHeader('User-Agent') ?? getHeader('user-agent') ?? ''
  const isLegacyMiniappUa = kind === null && LEGACY_MINIAPP_UA_PATTERN.test(userAgent)

  return { kind, version, env, capabilities, isLegacyMiniappUa }
}

/** 判断客户端是否通过统一能力头声明了某项能力。 */
export function hasClientCapability(client: ClientContext, capability: string): boolean {
  return client.capabilities.has(capability.trim().toLowerCase())
}

/**
 * 判断该请求是否命中 `MIN_MINIAPP_VERSION` 最低版本拦截。
 *
 * - 未配置 `minVersion` 时恒返回 `false`；
 * - 仅针对小程序请求（显式 `X-Fish-Client: miniapp` 或历史微信 `miniProgram` UA）；
 * - PC Web、健康检查探针、审核机器人及无客户端标识的内部/测试请求均不受影响。
 */
export function isMiniappBelowMinVersion(
  client: ClientContext,
  minVersion: string | null | undefined,
): boolean {
  const target = minVersion?.trim()
  if (!target) return false
  if (client.kind === 'miniapp') {
    if (!client.version) return true
    const cmp = compareClientVersions(client.version, target)
    return cmp === null || cmp < 0
  }
  return client.isLegacyMiniappUa
}
