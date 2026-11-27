import { describe, expect, test } from 'bun:test'
import type { AiPolishEnv } from '@fish/shared/env'
import { createDraftProvider } from './draft-provider'

type FetchCall = { url: string; init: RequestInit }

const STUB_ENV: AiPolishEnv = { transport: 'stub', baseUrl: 'http://stub.local/' }
const LIVE_ENV: AiPolishEnv = {
  transport: 'live',
  baseUrl: 'https://api.example.com',
  apiKey: 'sk-not-a-real-key',
  model: 'DeepSeek-V4.1-Flash',
}

const IMAGE = { mime: 'image/jpeg' as const, bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) }

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** 与 `provider.test.ts` 同一套打桩/还原惯用写法。 */
async function runWithFetch(
  respond: (call: FetchCall) => Response | Promise<Response>,
  body: (calls: FetchCall[]) => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch
  const calls: FetchCall[] = []
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const call: FetchCall = { url: String(url), init: init ?? {} }
    calls.push(call)
    return respond(call)
  }) as unknown as typeof fetch
  try {
    await body(calls)
  } finally {
    globalThis.fetch = originalFetch
  }
}

describe('图片识别上游调用', () => {
  test('请求形状：多模态 content 数组、data URL、参数常量、超时 signal', async () => {
    await runWithFetch(
      () =>
        jsonResponse({
          choices: [{ message: { content: '{"title":"无线键盘"}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 320, completion_tokens: 180 },
        }),
      async (calls) => {
        const provider = createDraftProvider(STUB_ENV)
        expect(provider.name).toBe('stub')
        const result = await provider.complete({
          system: 'system 提示词',
          text: '识别这张图',
          image: IMAGE,
        })

        const call = calls[0]
        expect(call?.url).toBe('http://stub.local/chat/completions')
        const headers = call?.init.headers as Record<string, string>
        expect(headers.authorization).toBeUndefined()

        const body = JSON.parse(String(call?.init.body)) as Record<string, unknown>
        expect(body.model).toBe('stub')
        expect(body.max_tokens).toBe(800)
        expect(body.temperature).toBe(0.2)
        expect(body.thinking).toEqual({ type: 'disabled' })
        expect(body.response_format).toEqual({ type: 'json_object' })

        const messages = body.messages as Array<{ role: string; content: unknown }>
        expect(messages[0]).toEqual({ role: 'system', content: 'system 提示词' })
        expect(messages[1]?.role).toBe('user')
        expect(messages[1]?.content).toEqual([
          { type: 'text', text: '识别这张图' },
          {
            type: 'image_url',
            image_url: {
              url: `data:image/jpeg;base64,${Buffer.from(IMAGE.bytes).toString('base64')}`,
            },
          },
        ])
        expect(call?.init.signal).toBeInstanceOf(AbortSignal)
        expect(result.content).toBe('{"title":"无线键盘"}')
        expect(result.usage).toEqual({ promptTokens: 320, completionTokens: 180 })
      },
    )
  })

  test('live 带 Bearer 与配置里的 model', async () => {
    await runWithFetch(
      () => jsonResponse({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }),
      async (calls) => {
        const provider = createDraftProvider(LIVE_ENV)
        expect(provider.name).toBe('live')
        await provider.complete({ system: 's', text: 't', image: IMAGE })

        const headers = calls[0]?.init.headers as Record<string, string>
        expect(headers.authorization).toBe('Bearer sk-not-a-real-key')
        expect(JSON.parse(String(calls[0]?.init.body)).model).toBe('DeepSeek-V4.1-Flash')
      },
    )
  })
})
