import type { AiPolishEnv } from '@fish/shared/env'
import type { SniffedImageMime } from '@fish/shared/image-mime'
import { AiUpstreamError, isAbortError, type PolishUsage, readContent, readUsage } from './provider'

/**
 * 图片识别草稿的上游调用（#735）。
 *
 * 与润色（`provider.ts`）的差别只有两点：**多模态**（user content 是文本 + `image_url` 的
 * 分段数组，图片以 data URL 内联）与**更长的超时**（单张 5MB 的图 + 视觉推理，8s 不够；
 * 与 worker 的图片审核 25s 同一量级，这里取 15s）。其余口径相同：裸 `fetch`、不重试、
 * 绝不把上游响应体写进错误消息。`thinking:{type:'disabled'}` 与润色保持一致。
 */
const TIMEOUT_MS = 15_000
const MAX_TOKENS = 800
/** 识别要求稳定复现，不追求文采；低温减少"自由发挥"。 */
const TEMPERATURE = 0.2
const THINKING = { type: 'disabled' } as const

export type DraftImage = {
  mime: SniffedImageMime
  bytes: Uint8Array
}

export type DraftCompletion = {
  /** 上游返回的原始文本；JSON 解析与字段过滤在 service 里做。 */
  content: string
  usage: PolishUsage
}

export type DraftProvider = {
  readonly name: 'stub' | 'live'
  complete(input: { system: string; text: string; image: DraftImage }): Promise<DraftCompletion>
}

export function createDraftProvider(env: AiPolishEnv): DraftProvider {
  const endpoint = `${env.baseUrl.replace(/\/+$/, '')}/chat/completions`

  return {
    name: env.transport,

    async complete(input) {
      const body = {
        model: env.transport === 'live' ? env.model : 'stub',
        messages: [
          { role: 'system', content: input.system },
          {
            role: 'user',
            content: [
              { type: 'text', text: input.text },
              {
                type: 'image_url',
                image_url: {
                  // 图片在私有对象存储里，上游拿不到我们的地址，只能传字节。
                  url: `data:${input.image.mime};base64,${Buffer.from(input.image.bytes).toString('base64')}`,
                },
              },
            ],
          },
        ],
        max_tokens: MAX_TOKENS,
        temperature: TEMPERATURE,
        thinking: THINKING,
        response_format: { type: 'json_object' },
      }

      let response: Response
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(env.transport === 'live' ? { authorization: `Bearer ${env.apiKey}` } : {}),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
      } catch (error) {
        throw new AiUpstreamError(isAbortError(error) ? 'timeout' : 'network')
      }

      if (!response.ok) {
        await response.body?.cancel()
        throw new AiUpstreamError('http_status', response.status)
      }

      const payload: unknown = await response.json().catch((error: unknown) => {
        // 15s 的 signal 也会中止 body 读取：超时必须仍然报 504，不能混成"上游违约"。
        throw new AiUpstreamError(isAbortError(error) ? 'timeout' : 'bad_payload', response.status)
      })

      return {
        content: readContent(payload).content,
        usage: readUsage(payload),
      }
    },
  }
}
