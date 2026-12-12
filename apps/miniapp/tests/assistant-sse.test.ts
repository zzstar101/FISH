import { describe, expect, test } from 'bun:test'
import { createSseDeltaParser, createUtf8StreamDecoder } from '../src/features/assistant/sse'

describe('流式 UTF-8 解码', () => {
  test('被切开的汉字能正确拼接', () => {
    // “你好” 的 UTF-8：e4 bd a0 e5 a5 bd；故意在中间切开
    const dec = createUtf8StreamDecoder()
    const bytes = new Uint8Array([0xe4, 0xbd, 0xa0, 0xe5, 0xa5, 0xbd])
    expect(dec(bytes.slice(0, 2)) + dec(bytes.slice(2))).toBe('你好')
  })
})

describe('SSE delta 解析', () => {
  test('单行/多行/半包都能解析出 delta', () => {
    const parse = createSseDeltaParser()
    expect(parse('data: {"choices":[{"delta":{"content":"你"}}]}\n')).toEqual(['你'])
    expect(parse('data: {"choices":[{"delta":{"content":"好"}}]}\ndata: [DONE]\n')).toEqual(['好'])
    // 半包：先给半个 JSON，再补齐
    const parse2 = createSseDeltaParser()
    expect(parse2('data: {"choices":[{"delta":{"content":"世')).toEqual([])
    expect(parse2('界"}}]}\n')).toEqual(['世界'])
  })
})
