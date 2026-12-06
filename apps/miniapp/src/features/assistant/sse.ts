/**
 * 流式解析工具（无 Taro 依赖，便于单测）：
 * - `createUtf8StreamDecoder`：分块 ArrayBuffer 增量解码，正确处理被 chunk 切断的多字节汉字。
 * - `createSseDeltaParser`：解析 OpenAI 兼容 SSE，逐条吐出 `choices[0].delta.content`。
 * - `createEventStreamParser`：解析后端自研 SSE（`event: delta/done/error` + `data: {...}`）。
 */

export function createUtf8StreamDecoder(): (chunk: ArrayBuffer | Uint8Array | string) => string {
  let rest: number[] = []
  return (chunk) => {
    if (typeof chunk === 'string') return chunk
    const bytes =
      chunk instanceof Uint8Array ? Array.from(chunk) : Array.from(new Uint8Array(chunk))
    const all = rest.length > 0 ? rest.concat(bytes) : bytes
    let out = ''
    let i = 0
    while (i < all.length) {
      const b = all[i] as number
      if (b < 0x80) {
        out += String.fromCharCode(b)
        i += 1
        continue
      }
      let need: number
      let cp: number
      if (b >= 0xc0 && b < 0xe0) {
        need = 1
        cp = b & 0x1f
      } else if (b >= 0xe0 && b < 0xf0) {
        need = 2
        cp = b & 0x0f
      } else if (b >= 0xf0) {
        need = 3
        cp = b & 0x07
      } else {
        i += 1
        continue
      }
      if (i + need >= all.length) break // 不完整，留到下一块
      for (let k = 1; k <= need; k++) cp = (cp << 6) | ((all[i + k] as number) & 0x3f)
      if (need === 3) {
        cp -= 0x10000
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
      } else {
        out += String.fromCharCode(cp)
      }
      i += need + 1
    }
    rest = all.slice(i)
    return out
  }
}

export function createSseDeltaParser(): (text: string) => string[] {
  let buffer = ''
  return (text) => {
    buffer += text
    const deltas: string[] = []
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
        if (typeof delta === 'string' && delta.length > 0) deltas.push(delta)
      } catch {
        // 非 JSON 的控制行忽略
      }
    }
    return deltas
  }
}

export type StreamEvent = { event: string | null; data: string }

/** 解析后端自研 SSE：`event: delta|done|error` + 紧随的 `data: {...}`。 */
export function createEventStreamParser(): (text: string) => StreamEvent[] {
  let buffer = ''
  let pendingEvent: string | null = null
  return (text) => {
    buffer += text
    const events: StreamEvent[] = []
    for (;;) {
      const idx = buffer.indexOf('\n')
      if (idx < 0) break
      const line = buffer.slice(0, idx).replace(/\r$/, '')
      buffer = buffer.slice(idx + 1)
      if (line.startsWith('event:')) {
        pendingEvent = line.slice(6).trim() || null
        continue
      }
      if (!line.startsWith('data:')) continue
      events.push({ event: pendingEvent, data: line.slice(5).trim() })
      pendingEvent = null
    }
    return events
  }
}
