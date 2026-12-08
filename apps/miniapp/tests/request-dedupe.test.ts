import { describe, expect, mock, test } from 'bun:test'

type TaroRequestCall = {
  url: string
  method: string
  enableHttp2?: boolean
  timeout?: number
}

const calls: TaroRequestCall[] = []
let releaseRequest: (() => void) | null = null

mock.module('@tarojs/taro', () => ({
  default: {
    getStorageSync: () => '',
    setStorageSync: () => {},
    removeStorageSync: () => {},
    request: async (opts: {
      url: string
      method?: string
      enableHttp2?: boolean
      timeout?: number
    }) => {
      calls.push({
        url: opts.url,
        method: opts.method ?? 'GET',
        enableHttp2: opts.enableHttp2,
        timeout: opts.timeout,
      })
      if (releaseRequest !== null) {
        const wait = new Promise<void>((resolve) => {
          const prev = releaseRequest
          releaseRequest = () => {
            prev?.()
            resolve()
          }
        })
        await wait
      }
      return {
        statusCode: 200,
        data: { ok: true, seq: calls.length },
        header: {},
        cookies: [],
      }
    },
  },
}))

const { apiRequest } = await import('@/lib/request')

describe('miniapp lib/request HTTP/2 与并发 GET 去重', () => {
  test('默认开启 enableHttp2，且同时在飞的相同 GET 请求合并为单次网络往返', async () => {
    calls.length = 0
    releaseRequest = () => {}

    const p1 = apiRequest('/listings/lst_1')
    const p2 = apiRequest('/listings/lst_1')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.enableHttp2).toBe(true)

    releaseRequest?.()
    releaseRequest = null
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toEqual({ ok: true, seq: 1 })
    expect(r2).toEqual({ ok: true, seq: 1 })

    // 响应落地后立即清理在途表，下一次 GET 正常发新请求
    const r3 = await apiRequest('/listings/lst_1')
    expect(calls).toHaveLength(2)
    expect(r3).toEqual({ ok: true, seq: 2 })
  })

  test('非 GET 请求与显式 dedupe: false 不合并', async () => {
    calls.length = 0
    releaseRequest = () => {}

    const p1 = apiRequest('/listings/lst_1', { method: 'POST', body: { a: 1 } })
    const p2 = apiRequest('/listings/lst_1', { method: 'POST', body: { a: 1 } })
    expect(calls).toHaveLength(2)

    releaseRequest?.()
    releaseRequest = null
    await Promise.all([p1, p2])

    const g1 = apiRequest('/listings/lst_1', { dedupe: false })
    const g2 = apiRequest('/listings/lst_1', { dedupe: false })
    await Promise.all([g1, g2])
    expect(calls).toHaveLength(4)
  })

  test('不同 timeout 的并发 GET 不共享在途 Promise；与默认 15s 相同的显式 timeout 仍可合并', async () => {
    calls.length = 0
    releaseRequest = () => {}

    const shortReq = apiRequest('/listings/lst_2', { timeout: 5_000 })
    const longReq = apiRequest('/listings/lst_2', { timeout: 25_000 })
    expect(calls).toHaveLength(2)
    expect(calls.map((c) => c.timeout)).toEqual([5_000, 25_000])

    const defaultA = apiRequest('/listings/lst_3')
    const defaultB = apiRequest('/listings/lst_3', { timeout: 15_000 })
    expect(calls).toHaveLength(3)
    expect(calls[2]?.timeout).toBe(15_000)

    releaseRequest?.()
    releaseRequest = null
    await Promise.all([shortReq, longReq, defaultA, defaultB])
  })
})
