import { expect, spyOn, test } from 'bun:test'
import { updateNativeAd } from './api'

test('广告保存超时会中止请求，并提示先确认保存结果', async () => {
  const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(
    AbortSignal.abort(new DOMException('Timeout', 'TimeoutError')),
  )
  const fetch = spyOn(globalThis, 'fetch').mockImplementation((async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    init?.signal?.throwIfAborted()
    return Response.json({})
  }) as typeof globalThis.fetch)

  try {
    await expect(
      updateNativeAd(
        'nad_01jc000000e00800000000000a',
        { title: '新标题' },
        new AbortController().signal,
      ),
    ).rejects.toThrow('保存请求超时。请先刷新广告列表确认保存结果，再重试。')
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    timeout.mockRestore()
    fetch.mockRestore()
  }
})
