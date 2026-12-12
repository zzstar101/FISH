import { ASSISTANT_ROUTES } from '@fish/contracts/assistant/routes'
import type {
  AssistantMessage,
  AssistantSendMessageResponse,
  AssistantSession,
} from '@fish/contracts/assistant/schema'
import { API_BASE } from '@/lib/api-base'
import { ApiError, apiRequest } from '@/lib/request'
import { sessionCookieHeader } from '@/lib/session'
import { createEventStreamParser, createUtf8StreamDecoder } from './sse'

/**
 * 助手 API 客户端：路径只认契约 `ASSISTANT_ROUTES`。
 * 返回值按契约 DTO 收窄；错误由 `apiRequest` 抛 `ApiError`，面板按 code 分流
 * （429 限频 / 503 未配置 / 502·504 上游失败给重试）。
 */

export async function createSession(): Promise<AssistantSession> {
  return (await apiRequest(ASSISTANT_ROUTES.sessions, { method: 'POST' })) as AssistantSession
}

export async function listSessions(): Promise<AssistantSession[]> {
  const body = (await apiRequest(ASSISTANT_ROUTES.sessions)) as { sessions: AssistantSession[] }
  return body.sessions
}

export async function listMessages(sessionId: string): Promise<AssistantMessage[]> {
  const body = (await apiRequest(ASSISTANT_ROUTES.sessionMessages.replace(':id', sessionId))) as {
    messages: AssistantMessage[]
  }
  return body.messages
}

export async function sendMessage(
  sessionId: string,
  content: string,
): Promise<AssistantSendMessageResponse> {
  return (await apiRequest(ASSISTANT_ROUTES.sessionMessages.replace(':id', sessionId), {
    method: 'POST',
    body: { content },
  })) as AssistantSendMessageResponse
}

type WxStreamTask = {
  onChunkReceived?: (cb: (res: { data: ArrayBuffer | string }) => void) => void
}

/**
 * 真·SSE：用微信 `wx.request` 的 `enableChunked` 读 `/assistant/sessions/:id/messages/stream`，
 * 逐 token 回调 onDelta；宿主不支持分块时回退到普通 `sendMessage`（整包，仍可用）。
 */
export async function sendMessageStreamBackend(
  sessionId: string,
  content: string,
  onDelta: (delta: string) => void,
): Promise<AssistantSendMessageResponse> {
  const wxApi = (
    globalThis as unknown as {
      wx?: { request: (options: Record<string, unknown>) => WxStreamTask }
    }
  ).wx
  if (!wxApi || typeof wxApi.request !== 'function') {
    const result = await sendMessage(sessionId, content)
    onDelta(result.message.content)
    return result
  }
  const cookie = sessionCookieHeader()
  const decode = createUtf8StreamDecoder()
  const parse = createEventStreamParser()
  const url = `${API_BASE}${ASSISTANT_ROUTES.sessionMessagesStream.replace(
    ':id',
    encodeURIComponent(sessionId),
  )}`
  return await new Promise<AssistantSendMessageResponse>((resolve, reject) => {
    let settled = false
    const task = wxApi.request({
      url,
      method: 'POST',
      header: { 'content-type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      data: { content },
      enableChunked: true,
      timeout: 30000,
      success: () => {
        if (!settled) {
          settled = true
          reject(new Error('流式连接结束但未收到结果'))
        }
      },
      fail: (err: { errMsg?: string }) => {
        if (!settled) {
          settled = true
          reject(new Error(err?.errMsg || '流式请求失败'))
        }
      },
    })
    if (typeof task?.onChunkReceived !== 'function') {
      settled = true
      void sendMessage(sessionId, content).then((result) => {
        onDelta(result.message.content)
        resolve(result)
      }, reject)
      return
    }
    task.onChunkReceived((res) => {
      for (const ev of parse(decode(res.data))) {
        if (ev.event === 'delta') {
          try {
            const json = JSON.parse(ev.data) as { delta?: unknown }
            if (typeof json.delta === 'string' && json.delta.length > 0) onDelta(json.delta)
          } catch {
            // 忽略坏包
          }
        } else if (ev.event === 'done') {
          try {
            const body = JSON.parse(ev.data) as AssistantSendMessageResponse
            if (!settled) {
              settled = true
              resolve(body)
            }
          } catch {
            // 忽略坏包
          }
        } else if (ev.event === 'error') {
          try {
            const json = JSON.parse(ev.data) as {
              code?: string
              status?: number
              message?: string
            }
            if (!settled) {
              settled = true
              reject(
                new ApiError(
                  json.code || 'ASSISTANT_UPSTREAM_ERROR',
                  json.status || 502,
                  json.message || '智能问答暂时不可用',
                ),
              )
            }
          } catch {
            // 忽略坏包
          }
        }
      }
    })
  })
}

/** 商品详情页伴随导购点评（后端正式接口）。未登录/未配置由上层静默降级。 */
export async function fetchListingComments(listingId: string): Promise<string[]> {
  const body = (await apiRequest(
    ASSISTANT_ROUTES.listingComments.replace(':id', encodeURIComponent(listingId)),
  )) as { comments: string[] }
  return body.comments
}
