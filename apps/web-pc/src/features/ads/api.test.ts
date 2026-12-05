import { expect, spyOn, test } from 'bun:test'
import { setNativeAdStatus, updateNativeAd } from './api'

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

test('广告状态请求超时会中止，并提示先确认更新结果', async () => {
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
    await expect(setNativeAdStatus('nad_01jc000000e00800000000000a', 'PAUSED')).rejects.toThrow(
      '更新广告状态超时。请先刷新广告列表确认状态，再重试。',
    )
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    timeout.mockRestore()
    fetch.mockRestore()
  }
})
