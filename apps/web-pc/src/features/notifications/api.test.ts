import { afterEach, describe, expect, mock, test } from 'bun:test'
import { fetchNotifications, fetchUnreadNotificationCount, markNotificationRead } from './api'

const originalFetch = globalThis.fetch

const notification = {
  id: 'ntf_01jc000000e00800000000002a',
  type: 'MATCH',
  payload: {
    matchId: 'mtc_01jc000000e00800000000003a',
    listingId: 'lst_01jc000000e00800000000000t',
    wishId: 'wsh_01jc000000e00800000000003t',
  },
  readAt: null,
  createdAt: '2026-09-26T00:00:00.000Z',
} as const

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('notifications API', () => {
  test('loads the capped list and unread count from the contract endpoints', async () => {
    const calls: string[] = []
    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      if (url === '/api/notifications?limit=50') {
        return Response.json({ items: [notification] })
      }
      if (url === '/api/notifications/unread-count') {
        return Response.json({ unreadCount: 3 })
      }
      return new Response(null, { status: 500 })
    }) as unknown as typeof fetch

    await expect(fetchNotifications()).resolves.toEqual({ items: [notification] })
    await expect(fetchUnreadNotificationCount()).resolves.toBe(3)
    expect(calls).toEqual(['/api/notifications?limit=50', '/api/notifications/unread-count'])
  })

  test('marks one notification read and parses the updated DTO', async () => {
    const calls: Array<{ url: string; method: string }> = []
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push({ url, method: init?.method ?? 'GET' })
      return Response.json({ ...notification, readAt: '2026-09-26T01:00:00.000Z' })
    }) as unknown as typeof fetch

    const updated = await markNotificationRead('ntf_01jc000000e00800000000002a')
    expect(updated.readAt).toBe('2026-09-26T01:00:00.000Z')
    expect(calls).toEqual([
      { url: '/api/notifications/ntf_01jc000000e00800000000002a/read', method: 'POST' },
    ])
  })
})

/**
 * #711 审查 F6 回归：租赁类通知必须带 `X-Fish-Rental-Notifications` 才可见。
 *
 * 服务端 `projectable` 默认过滤 `type = 'RENTAL'`；PC 此前不带该头，导致租赁订单里程碑
 * 与到期提醒在 PC 上永远看不到（而 `notification-view.ts` 已为其写了文案分支 = 死代码）。
 */
describe('租赁通知请求头', () => {
  test('列表 / 未读数 / 标记已读都带 X-Fish-Rental-Notifications', async () => {
    const calls: { url: string; headers?: HeadersInit }[] = []
    const original = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: init?.headers })
      const body =
        String(input).includes('unread-count') || String(input).includes('/unread')
          ? { unreadCount: 0 }
          : { items: [], nextCursor: undefined }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    try {
      const { fetchNotifications, fetchUnreadNotificationCount, markNotificationRead } =
        await import('./api')
      await fetchNotifications()
      await fetchUnreadNotificationCount()
      await markNotificationRead('ntf_00000000000000000000000000').catch(() => undefined)
    } finally {
      globalThis.fetch = original
    }
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const call of calls) {
      const headers = new Headers(call.headers)
      expect(headers.get('X-Fish-Rental-Notifications')).toBe('1')
    }
  })
})
