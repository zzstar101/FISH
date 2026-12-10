import { afterEach, describe, expect, test } from 'bun:test'
import { CLIENT_CAPABILITIES, CLIENT_HEADERS } from '@fish/contracts/system/client'
import { apiRequest } from './api-client'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('web-pc apiRequest unified client headers', () => {
  test('attaches X-Fish-Client=web-pc and unified capabilities header', async () => {
    const seenHeaders: Headers[] = []
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      seenHeaders.push(new Headers(init?.headers))
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    await apiRequest('/health')

    expect(seenHeaders).toHaveLength(1)
    const headers = seenHeaders[0]
    expect(headers?.get(CLIENT_HEADERS.client)).toBe('web-pc')
    const caps = headers?.get(CLIENT_HEADERS.capabilities) ?? ''
    expect(caps).toContain(CLIENT_CAPABILITIES.rentalNotifications)
    expect(caps).toContain(CLIENT_CAPABILITIES.growthNotifications)
    expect(caps).toContain(CLIENT_CAPABILITIES.adminAdAudit)
    expect(caps).toContain(CLIENT_CAPABILITIES.visualSubjectBox)
  })
})
