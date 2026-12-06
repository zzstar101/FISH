import type { AiAssistantEnv } from '@fish/shared/env'

/**
 * 助手上游调用。形状照 `../ai/provider.ts`：裸 `fetch`、`AbortSignal.timeout`、
 * **不重试**、绝不把上游响应体写进错误消息（外部响应文本不可信，可能回显用户原文）。
 *
 * 与润色 provider 的差别：助手是多轮对话，入参是完整 messages 数组，出参是单段
 * 回复文本（润色是「系统/用户两段 → === 分段候选」，两者协议不同，不共用实现）。
 * stub 与 live 走同一个实现，只差配置与本地 stub 服务。
 */
const TIMEOUT_MS = 20000
/** 流式整体超时（首个 token 到收尾都可能较慢，比非流式放宽）。 */
const STREAM_TIMEOUT_MS = 30000
const MAX_TOKENS = 1200
const TEMPERATURE = 0.6
const THINKING = { type: 'disabled' } as const

export type AssistantFailureReason =
  | 'timeout'
  | 'network'
  | 'http_status'
  | 'bad_payload'
  | 'empty_content'

export class AssistantUpstreamError extends Error {
  constructor(
    readonly reason: AssistantFailureReason,
    readonly status?: number,
  ) {
    super(
      status === undefined
        ? `AI 助手上游调用失败（${reason}）`
        : `AI 助手上游调用失败（${reason}, status=${status}）`,
    )
  }
}

export type AssistantChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

export type AssistantUsage = { promptTokens?: number; completionTokens?: number }

export type AssistantProvider = {
  readonly name: 'stub' | 'live'
  complete(messages: AssistantChatMessage[]): Promise<{ content: string; usage: AssistantUsage }>
  /** 流式补全：逐 token 回调 onDelta；不支持流式的 provider 可不实现。 */
  completeStream?(
    messages: AssistantChatMessage[],
    onDelta: (delta: string) => void,
  ): Promise<{ content: string; usage: AssistantUsage }>
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

function readContent(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null)
    throw new AssistantUpstreamError('bad_payload')
  const choices = (payload as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0)
    throw new AssistantUpstreamError('bad_payload')
  const first = choices[0]
  if (typeof first !== 'object' || first === null) throw new AssistantUpstreamError('bad_payload')
  const content = (first as { message?: { content?: unknown } }).message?.content
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new AssistantUpstreamError('empty_content')
  }
  return content.trim()
}

function readUsage(payload: unknown): AssistantUsage {
  if (typeof payload !== 'object' || payload === null) return {}
  const usage = (payload as { usage?: unknown }).usage
  if (typeof usage !== 'object' || usage === null) return {}
  const { prompt_tokens: promptTokens, completion_tokens: completionTokens } = usage as {
    prompt_tokens?: unknown
    completion_tokens?: unknown
  }
  return {
    ...(typeof promptTokens === 'number' ? { promptTokens } : {}),
    ...(typeof completionTokens === 'number' ? { completionTokens } : {}),
  }
}

export function createAssistantProvider(env: AiAssistantEnv): AssistantProvider {
  const endpoint = `${env.baseUrl.replace(/\/+$/, '')}/chat/completions`

  return {
    name: env.transport,

    async complete(messages) {
      let response: Response
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(env.transport === 'live' ? { authorization: `Bearer ${env.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: env.transport === 'live' ? env.model : 'stub',
            messages,
            max_tokens: MAX_TOKENS,
            temperature: TEMPERATURE,
            thinking: THINKING,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
      } catch (error) {
        throw new AssistantUpstreamError(isAbortError(error) ? 'timeout' : 'network')
      }

      if (!response.ok) {
        await response.body?.cancel()
        throw new AssistantUpstreamError('http_status', response.status)
      }

      const payload: unknown = await response.json().catch((error: unknown) => {
        throw new AssistantUpstreamError(
          isAbortError(error) ? 'timeout' : 'bad_payload',
          response.status,
        )
      })

      return { content: readContent(payload), usage: readUsage(payload) }
    },

    async completeStream(messages, onDelta) {
      const endpointUrl = `${env.baseUrl.replace(/\/+$/, '')}/chat/completions`
      let response: Response
      try {
        response = await fetch(endpointUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(env.transport === 'live' ? { authorization: `Bearer ${env.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: env.transport === 'live' ? env.model : 'stub',
            messages,
            max_tokens: MAX_TOKENS,
            temperature: TEMPERATURE,
            thinking: THINKING,
            stream: true,
          }),
          signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
        })
      } catch (error) {
        throw new AssistantUpstreamError(isAbortError(error) ? 'timeout' : 'network')
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new AssistantUpstreamError('http_status', response.status)
      }
      if (!response.body) throw new AssistantUpstreamError('bad_payload')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let content = ''
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          for (;;) {
            const idx = buffer.indexOf('\n')
            if (idx < 0) break
            const line = buffer.slice(0, idx).replace(/\r$/, '').trim()
            buffer = buffer.slice(idx + 1)
            if (!line.startsWith('data:')) continue
            const data = line.slice(5).trim()
            if (!data || data === '[DONE]') continue
            try {
              const json = JSON.parse(data) as {
                choices?: Array<{ delta?: { content?: unknown } }>
              }
              const delta = json.choices?.[0]?.delta?.content
              if (typeof delta === 'string' && delta.length > 0) {
                content += delta
                onDelta(delta)
              }
            } catch {
              // 非 JSON 控制行忽略
            }
          }
        }
      } catch (error) {
        throw new AssistantUpstreamError(isAbortError(error) ? 'timeout' : 'network')
      }
      if (content.trim().length === 0) throw new AssistantUpstreamError('empty_content')
      return { content, usage: {} }
    },
  }
}
