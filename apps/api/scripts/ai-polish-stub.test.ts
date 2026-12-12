import { describe, expect, test } from 'bun:test'
import { createAiPolishStub } from './ai-polish-stub'

function request(body: unknown): Request {
  return new Request('http://stub.local/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('AI stub', () => {
  test('助手流式请求返回 SSE 帧，不再走润色脏文案', async () => {
    const stub = createAiPolishStub()
    const response = await stub.fetch(
      request({
        stream: true,
        messages: [
          { role: 'system', content: '你是校园二手交易平台「鱼小应」的 AI 小助手' },
          { role: 'user', content: '你好' },
        ],
      }),
    )
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const text = await response.text()
    expect(text).toContain('data: {')
    expect(text).toContain('data: [DONE]')
    expect(text).not.toContain('===')
  })

  test('助手非流式请求是自然回复，不是润色候选拼装', async () => {
    const stub = createAiPolishStub()
    const response = await stub.fetch(
      request({
        messages: [
          { role: 'system', content: '你是校园二手交易平台「鱼小应」的 AI 小助手' },
          { role: 'user', content: '你好' },
        ],
      }),
    )
    const payload = (await response.json()) as {
      choices: Array<{ message: { content: string } }>
    }
    expect(payload.choices[0]?.message.content).toContain('鱼小应')
    expect(payload.choices[0]?.message.content).not.toContain('===')
  })
})
