import { describe, expect, test } from 'bun:test'
import {
  emptyPage,
  firstPageOf,
  segmentErrorInfo,
  segmentErrorSuffix,
  segmentOfTab,
  segTitleOf,
  shouldRefetch,
  totalOf,
  UNKNOWN_SEGMENT_ERROR,
} from '../src/pkg-browse/pages/user/segment-page'

describe('segmentOfTab —— 深链参数决定首屏看哪一段', () => {
  test('只认字面量 SOLD，其余一律回落在售', () => {
    expect(segmentOfTab('SOLD')).toBe('SOLD')
    for (const tab of ['ACTIVE', undefined, '', 'sold', 'FOO']) {
      expect(segmentOfTab(tab)).toBe('ACTIVE')
    }
  })
})

describe('firstPageOf —— 首屏那一页从哪来', () => {
  const home = { listings: [{ id: 'a' }, { id: 'b' }], nextCursor: 'c1' }

  test('在售段直接吃本次响应里的列表', () => {
    expect(firstPageOf('ACTIVE', home)).toEqual({
      items: home.listings,
      nextCursor: 'c1',
      loaded: true,
      loading: false,
      failed: false,
      error: null,
    })
  })

  test('已售出段不拿在售列表充当首屏，交回空页等 effect 另拉', () => {
    expect(firstPageOf('SOLD', home)).toEqual({
      items: [],
      nextCursor: null,
      loaded: false,
      loading: false,
      failed: false,
      error: null,
    })
  })
})

describe('shouldRefetch / totalOf / segTitleOf —— 口径的单一来源（#582 首轮审查 M1 / M4）', () => {
  const idle = { loaded: false, loading: false, failed: false }

  test('补拉只看加载态与三态：不看口径，失败后不自动重试', () => {
    expect(shouldRefetch('ok', idle)).toBe(true)
    expect(shouldRefetch('loading', idle)).toBe(false)
    expect(shouldRefetch('notFound', idle)).toBe(false)
    expect(shouldRefetch('failed', idle)).toBe(false)
    expect(shouldRefetch('ok', { ...idle, loaded: true })).toBe(false)
    expect(shouldRefetch('ok', { ...idle, loading: true })).toBe(false)
    expect(shouldRefetch('ok', { ...idle, failed: true })).toBe(false)
  })

  test('分段总数取服务端那个数：两段不许互换，也不拿已加载条数冒充', () => {
    const profile = { activeCount: 7, soldCount: 3 }
    expect(totalOf('ACTIVE', profile)).toBe(7)
    expect(totalOf('SOLD', profile)).toBe(3)
    expect(totalOf('ACTIVE', null)).toBe(0)
    expect(totalOf('SOLD', null)).toBe(0)
  })

  test('分段名两段不许互换', () => {
    expect(segTitleOf('ACTIVE')).toBe('在售')
    expect(segTitleOf('SOLD')).toBe('已售出')
  })
})

describe('切段自愈与段级失败（#598）', () => {
  test('emptyPage 在加载成功态下允许重拉，失败 / notFound 态不自动重拉', () => {
    expect(shouldRefetch('ok', emptyPage())).toBe(true)
    expect(shouldRefetch('failed', emptyPage())).toBe(false)
    expect(shouldRefetch('notFound', emptyPage())).toBe(false)
  })

  test('错误标识从 ApiError 的形状里取，取不到就记 UNKNOWN（不伪装成某个码）', () => {
    expect(segmentErrorInfo({ name: 'ApiError', code: 'VALIDATION_FAILED', status: 422 })).toEqual({
      code: 'VALIDATION_FAILED',
      status: 422,
    })
    expect(segmentErrorInfo(new TypeError('request:fail timeout'))).toEqual(UNKNOWN_SEGMENT_ERROR)
    expect(segmentErrorInfo(null)).toEqual(UNKNOWN_SEGMENT_ERROR)
    expect(segmentErrorInfo({ name: 'ApiError', code: 'VALIDATION_FAILED' })).toEqual(
      UNKNOWN_SEGMENT_ERROR,
    )
  })

  test('失败文案把错误码写在脸上：422 / 401 / 5xx 不能长得一样', () => {
    const err422 = segmentErrorSuffix({ code: 'VALIDATION_FAILED', status: 422 })
    expect(err422).toContain('VALIDATION_FAILED')
    expect(err422).toContain('422')
    expect(segmentErrorSuffix({ code: 'UNAUTHENTICATED', status: 401 })).toContain('401')
    expect(segmentErrorSuffix({ code: 'INTERNAL_ERROR', status: 503 })).toContain('503')
    expect(segmentErrorSuffix(null)).toBe('')
    expect(segmentErrorSuffix(UNKNOWN_SEGMENT_ERROR)).not.toContain('错误码')
  })
})
