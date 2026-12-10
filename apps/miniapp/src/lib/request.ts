/**
 * 统一请求入口。
 *
 * 与 Web 端 `apps/web-pc/src/lib/api-client.ts` **同一套契约语义**，差异只有两处，都是平台决定的：
 * 1. 小程序没有同源代理，必须拼绝对地址（`API_BASE`）；
 * 2. 小程序不会自动带 cookie，登录态手动放进 `Cookie` 头（见 `./session`）。
 *
 * 调用方只依赖 `ApiError.code` 做分支，不各自判断 `statusCode`、也不解析不同形状。
 */

// 必须是第一条：本模块值导入契约（zod schema），JIT 必须先关掉，见该模块的说明
import './zod-jitless'
import { CLIENT_UPGRADE_REQUIRED_CODE } from '@fish/contracts/system/client'
import { type ApiErrorDetail, ApiErrorSchema } from '@fish/contracts/system/error'
import Taro from '@tarojs/taro'
import { API_BASE } from './api-base'
import { buildMiniappClientHeaders } from './app-meta'
import {
  clearSession,
  pickSessionCookie,
  saveSession,
  sessionCookieHeader,
  sessionEpoch,
} from './session'
import { promptClientUpgradeRequired } from './update-manager'

/**
 * 契约里的错误信封（`{ error: { code, message, details? } }`）。所有非 2xx 响应都解析成它，
 * 调用方只依赖 `code` 做分支，不再各自判断 `res.ok` 或解析不同形状。
 *
 * `details` 是**可选**的字段级错误（#6 契约：商品域 / 上传域的 422 校验类失败都带它）：
 * 发布页据此把 BLOCK 原因贴到对应输入框，而不是只给一句页面级通用错误。
 *
 * `retryAfterSeconds` 是**可选**的 429 剩余等待秒数（契约字段见
 * `packages/contracts/src/system/error.ts:35`，#141 起结构化返回）：AI 润色的入口按钮靠它
 * 做倒计时，不必解析 message 文案。全仓此前没有这个字段位，不传即不出现。
 */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly details?: ApiErrorDetail[],
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/**
 * 契约冻结的「跳登录」判据：**401 且 code 为 `UNAUTHENTICATED`**。
 * 裸 401 不算 —— 带业务错误码的 401 是页面内的行内错误，
 * 不代表「当前会话失效」，不该触发清本地会话。
 */
export function isUnauthenticatedError(error: unknown): boolean {
  return isApiError(error) && error.status === 401 && error.code === 'UNAUTHENTICATED'
}

/** 服务端开启 `MIN_MINIAPP_VERSION` 强制升级保险丝时的统一判据（426 + `CLIENT_UPGRADE_REQUIRED`）。 */
export function isClientUpgradeRequiredError(error: unknown): boolean {
  return isApiError(error) && error.status === 426 && error.code === CLIENT_UPGRADE_REQUIRED_CODE
}

/**
 * 判断一个异常是不是本模块抛出的 `ApiError`。
 *
 * **为什么不只用 `instanceof`**：小程序产物按页面分 chunk 打包，`ApiError` 这个类在不同 chunk
 * 里可能不是同一个构造函数实例，`error instanceof ApiError` 会静默为 false —— 于是页面里的
 * 错误分支全部走不到（表现为「错误码明明对，但界面上什么也不显示」）。
 * 所以再按**形状**兜一层：`name` + `code` + `status` 三个特征同时成立才算。
 */
export function isApiError(error: unknown): error is ApiError {
  if (error instanceof ApiError) return true
  if (typeof error !== 'object' || error === null) return false
  const shaped = error as { name?: unknown; code?: unknown; status?: unknown }
  return (
    shaped.name === 'ApiError' &&
    typeof shaped.code === 'string' &&
    typeof shaped.status === 'number'
  )
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  /** 查询参数；值为 undefined 的键会被跳过 */
  query?: Record<string, string | number | boolean | undefined>
  body?: unknown
  bodyContentType?: 'application/octet-stream'
  /**
   * 额外的请求头。推荐域用它带匿名会话标识（`x-anonymous-session-id`）——
   * 那是跟着**别人的**请求走的带外上下文，塞进任何业务 body 都会给该契约加无关字段。
   */
  headers?: Record<string, string>
  /**
   * 单次请求超时（毫秒），缺省用 `REQUEST_TIMEOUT_MS`（15s）。
   *
   * 只有「服务端自己就可能跑得比 15s 更久」的端点才需要覆盖它 —— 目前只有手机号绑定
   * （`features/auth/api.ts` 的 `bindPhone`：服务端最坏 ≈ 20s，token 冷启动与换号各自
   * 5s、凭证失效再各一次）。客户端先超时会让用户看到「网络异常」，而号码其实已经落库。
   */
  timeout?: number
  /**
   * 同一时刻完全相同的 GET 在途请求默认合并为一次网络往返（响应返回即清理，不做过期缓存）。
   * 仅当明确需要同时并发发两笔独立 GET 时传 `false`。
   */
  dedupe?: boolean
}

/**
 * 单次请求超时（毫秒）。
 *
 * 必须显式设：`Taro.request` 默认不超时，`GET /me` 一旦悬挂，冷启动的登录态就会
 * 永远停在 `unknown` —— 受限页一直显示「正在恢复登录状态…」，既不跳转也不报错。
 * 15s 足够覆盖弱网首包，又不至于让用户干等。
 */
const REQUEST_TIMEOUT_MS = 15_000

/** 把 query 拼成 `?a=1&b=2`，空对象返回空串 */
function buildQuery(query: RequestOptions['query']): string {
  if (!query) return ''
  const parts: string[] = []
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
  }
  return parts.length > 0 ? `?${parts.join('&')}` : ''
}

/**
 * 响应元信息：调用方除了响应体，有时还要响应头 —— 推荐 Feed 会在
 * `x-anonymous-session-id` 里补发匿名会话标识，客户端必须采纳（见 `features/recommendation/api.ts`）。
 */
export type ApiResponseMeta = {
  data: unknown
  /** 响应头；宿主对头名大小写处理不一致，取值请走 `readResponseHeader` */
  headers: Record<string, string>
}

/**
 * 按名读响应头。
 *
 * 小程序宿主对头名的处理不一致：微信把响应头名统一成小写，H5 预览原样保留。
 * 直接 `headers[name]` 会在其中一端静默取不到，所以按大小写不敏感查一遍。
 */
export function readResponseHeader(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

const inflightGetRequests = new Map<string, Promise<ApiResponseMeta>>()

function buildInflightGetKey(
  epoch: number,
  url: string,
  cookie: string | undefined,
  headers: Record<string, string> | undefined,
  timeout: number,
): string {
  const extra = headers
    ? Object.keys(headers)
        .sort()
        .map((k) => `${k}:${headers[k] ?? ''}`)
        .join('\n')
    : ''
  return `${epoch}\0${url}\0${timeout}\0${cookie ?? ''}\0${extra}`
}

async function performRequestWithMeta(
  url: string,
  method: NonNullable<RequestOptions['method']>,
  header: Record<string, string>,
  cookie: string | undefined,
  epoch: number,
  options: RequestOptions,
): Promise<ApiResponseMeta> {
  const response = await Taro.request({
    url,
    method,
    header,
    data: options.body === undefined ? undefined : options.body,
    timeout: options.timeout ?? REQUEST_TIMEOUT_MS,
    enableHttp2: true,
  })

  // 登录成功会下发新的会话 cookie，这里接住并持久化。
  // 代次已变（用户已退出）时**丢弃**：迟到的响应不能把已清除的会话写回来。
  const issued = pickSessionCookie(response.cookies)
  if (issued && epoch === sessionEpoch()) saveSession(issued)

  const { statusCode } = response
  const headers = (response.header ?? {}) as Record<string, string>

  // 204 无正文（例如 `POST /auth/logout`）
  if (statusCode === 204) return { data: null, headers }

  const payload: unknown = response.data

  if (statusCode < 200 || statusCode >= 300) {
    const parsed = ApiErrorSchema.safeParse(payload)
    if (parsed.success) {
      // 会话失效就地清掉，避免后续请求一直带着一个已废弃的 cookie。
      // 但**只清「本次请求用的那一份」**：这个 401 可能是一次迟到的响应，
      // 而用户在这期间已经重新登录 —— 那时清掉的就是刚建立的新会话。
      if (
        statusCode === 401 &&
        parsed.data.error.code === 'UNAUTHENTICATED' &&
        sessionCookieHeader() === cookie
      ) {
        clearSession()
      }
      if (statusCode === 426 && parsed.data.error.code === CLIENT_UPGRADE_REQUIRED_CODE) {
        promptClientUpgradeRequired(parsed.data.error.message)
      }
      throw new ApiError(
        parsed.data.error.code,
        statusCode,
        parsed.data.error.message,
        parsed.data.error.details,
        parsed.data.error.retryAfterSeconds,
      )
    }
    throw new ApiError('INTERNAL_ERROR', statusCode, '请求失败，请稍后重试')
  }

  return { data: payload, headers }
}

/**
 * 发一次请求并返回**未解析**的响应体与响应头。
 *
 * 之所以不在这里 parse 成具体契约类型：每个域的形状不同（列表 / 详情 / 空 204），
 * 由各自的 `api.ts` 用对应 schema 收口，这里只负责传输、错误信封与登录态。
 */
export async function apiRequestWithMeta(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResponseMeta> {
  const method = options.method ?? 'GET'
  const url = `${API_BASE}${path}${buildQuery(options.query)}`
  const header: Record<string, string> = {
    ...buildMiniappClientHeaders(),
    ...options.headers,
    'content-type': options.bodyContentType ?? 'application/json',
  }
  const cookie = sessionCookieHeader()
  if (cookie) header.Cookie = cookie

  // 记下发请求前的会话代次：回来时若已变化，说明用户在这次请求飞行途中退出了登录
  const epoch = sessionEpoch()

  const canDedupe = method === 'GET' && options.body === undefined && options.dedupe !== false
  if (!canDedupe) {
    return performRequestWithMeta(url, method, header, cookie, epoch, options)
  }

  const timeout = options.timeout ?? REQUEST_TIMEOUT_MS
  const key = buildInflightGetKey(epoch, url, cookie, options.headers, timeout)
  const existing = inflightGetRequests.get(key)
  if (existing) return existing

  const promise = performRequestWithMeta(url, method, header, cookie, epoch, options).finally(
    () => {
      inflightGetRequests.delete(key)
    },
  )
  inflightGetRequests.set(key, promise)
  return promise
}

/** 只关心响应体的调用方走这个；需要响应头的（推荐 Feed）走 `apiRequestWithMeta` */
export async function apiRequest(path: string, options: RequestOptions = {}): Promise<unknown> {
  return (await apiRequestWithMeta(path, options)).data
}
