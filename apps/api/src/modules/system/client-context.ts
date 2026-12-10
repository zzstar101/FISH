import {
  CLIENT_HEADERS,
  CLIENT_UPGRADE_REQUIRED_CODE,
  CLIENT_UPGRADE_REQUIRED_MESSAGE,
  type ClientContext,
  isMiniappBelowMinVersion,
  parseClientContext,
} from '@fish/contracts/system/client'
import { errorBody } from '@fish/contracts/system/error'
import type { Context, MiddlewareHandler } from 'hono'

export type ClientContextVariables = {
  clientContext: ClientContext
}

/**
 * 读取当前请求的客户端上下文。
 *
 * 优先复用全局中间件已解析好的结果；子路由在单元测试中单独挂载、未经过全局中间件时
 * 也会就地解析请求头，保证模块级单测与全栈装配行为一致。
 */
export function readRequestClientContext(c: Context): ClientContext {
  const cached = (c.get as (key: string) => unknown)('clientContext')
  if (cached && typeof cached === 'object' && 'capabilities' in cached) {
    return cached as ClientContext
  }
  return parseClientContext((name) => c.req.header(name))
}

function isUpgradeGateExemptPath(method: string, path: string): boolean {
  if (method === 'OPTIONS') return true
  if (path === '/health') return true
  if (path === '/brand' || path.startsWith('/brand/')) return true
  return false
}

export type ClientContextMiddlewareOptions = {
  /** 可选的小程序最低兼容版本（来自 `MIN_MINIAPP_VERSION`）；为 `null` 时永不拦 426。 */
  minMiniappVersion?: string | null
}

/**
 * 全局客户端上下文解析与最低版本保险丝中间件。
 *
 * - 统一解析 `X-Fish-Client` / `X-Fish-App-Version` / `X-Fish-Env` / `X-Fish-Capabilities`；
 * - 若配置了 `minMiniappVersion` 且请求来自低于该版本的微信小程序，返回 `426 CLIENT_UPGRADE_REQUIRED`
 *   （豁免 `OPTIONS`、`/health`、`/brand/*`）；PC Web、监控探针及未带小程序标识的请求不受影响。
 */
export function createClientContextMiddleware(
  options: ClientContextMiddlewareOptions = {},
): MiddlewareHandler<{ Variables: ClientContextVariables }> {
  const minMiniappVersion = options.minMiniappVersion?.trim() || null

  return async (c, next) => {
    const client = parseClientContext((name) => c.req.header(name))
    c.set('clientContext', client)

    if (
      minMiniappVersion &&
      !isUpgradeGateExemptPath(c.req.method, c.req.path) &&
      isMiniappBelowMinVersion(client, minMiniappVersion)
    ) {
      c.header('Cache-Control', 'private, no-store')
      c.header('Vary', CLIENT_HEADERS.client, { append: true })
      c.header('Vary', CLIENT_HEADERS.appVersion, { append: true })
      c.header('Vary', 'User-Agent', { append: true })
      return c.json(errorBody(CLIENT_UPGRADE_REQUIRED_CODE, CLIENT_UPGRADE_REQUIRED_MESSAGE), 426)
    }

    await next()
  }
}
