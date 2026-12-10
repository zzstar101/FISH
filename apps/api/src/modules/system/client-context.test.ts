import { describe, expect, test } from 'bun:test'
import {
  CLIENT_CAPABILITIES,
  CLIENT_HEADERS,
  CLIENT_UPGRADE_REQUIRED_CODE,
  CLIENT_UPGRADE_REQUIRED_MESSAGE,
} from '@fish/contracts/system/client'
import { Hono } from 'hono'
import {
  type ClientContextVariables,
  createClientContextMiddleware,
  readRequestClientContext,
} from './client-context'

function buildTestApp(minMiniappVersion?: string | null) {
  const app = new Hono<{ Variables: ClientContextVariables }>()
  app.use('*', createClientContextMiddleware({ minMiniappVersion }))
  app.get('/health', (c) => c.json({ status: 'ok' }, 200))
  app.get('/brand/logo.png', (c) => c.text('png', 200))
  app.get('/echo', (c) => {
    const client = readRequestClientContext(c)
    return c.json(
      {
        kind: client.kind,
        version: client.version,
        env: client.env,
        capabilities: [...client.capabilities],
      },
      200,
    )
  })
  return app
}

describe('createClientContextMiddleware', () => {
  test('parses client context headers and makes them available to handlers', async () => {
    const app = buildTestApp()
    const res = await app.request('/echo', {
      headers: {
        [CLIENT_HEADERS.client]: 'miniapp',
        [CLIENT_HEADERS.appVersion]: '1.1.3',
        [CLIENT_HEADERS.env]: 'trial',
        [CLIENT_HEADERS.capabilities]: `${CLIENT_CAPABILITIES.rentalNotifications}, ${CLIENT_CAPABILITIES.visualSubjectBox}`,
      },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      kind: 'miniapp',
      version: '1.1.3',
      env: 'trial',
      capabilities: ['rental-notifications', 'visual-subject-box'],
    })
  })

  test('does not block any version when minMiniappVersion is not set', async () => {
    const app = buildTestApp(null)
    const res = await app.request('/echo', {
      headers: {
        [CLIENT_HEADERS.client]: 'miniapp',
        [CLIENT_HEADERS.appVersion]: '0.0.1',
        [CLIENT_HEADERS.env]: 'release',
      },
    })
    expect(res.status).toBe(200)
  })

  test('returns 426 CLIENT_UPGRADE_REQUIRED for miniapp below minMiniappVersion', async () => {
    const app = buildTestApp('1.2.0')
    const res = await app.request('/echo', {
      headers: {
        [CLIENT_HEADERS.client]: 'miniapp',
        [CLIENT_HEADERS.appVersion]: '1.1.2',
        [CLIENT_HEADERS.env]: 'release',
      },
    })
    expect(res.status).toBe(426)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(await res.json()).toEqual({
      error: {
        code: CLIENT_UPGRADE_REQUIRED_CODE,
        message: CLIENT_UPGRADE_REQUIRED_MESSAGE,
      },
    })
  })

  test('returns 426 for legacy miniProgram UA without X-Fish-Client header', async () => {
    const app = buildTestApp('1.2.0')
    const res = await app.request('/echo', {
      headers: {
        'User-Agent': 'MicroMessenger/8.0.50 miniProgram/wx61b67a115826647e',
      },
    })
    expect(res.status).toBe(426)
  })

  test('allows compliant miniapp, PC Web, health checks, and brand assets under minMiniappVersion', async () => {
    const app = buildTestApp('1.2.0')

    const okMiniapp = await app.request('/echo', {
      headers: {
        [CLIENT_HEADERS.client]: 'miniapp',
        [CLIENT_HEADERS.appVersion]: '1.2.0',
        [CLIENT_HEADERS.env]: 'trial',
      },
    })
    expect(okMiniapp.status).toBe(200)

    const webPc = await app.request('/echo', {
      headers: {
        [CLIENT_HEADERS.client]: 'web-pc',
      },
    })
    expect(webPc.status).toBe(200)

    const healthFromOldMiniapp = await app.request('/health', {
      headers: {
        [CLIENT_HEADERS.client]: 'miniapp',
        [CLIENT_HEADERS.appVersion]: '1.0.0',
      },
    })
    expect(healthFromOldMiniapp.status).toBe(200)

    const brandFromOldMiniapp = await app.request('/brand/logo.png', {
      headers: {
        [CLIENT_HEADERS.client]: 'miniapp',
        [CLIENT_HEADERS.appVersion]: '1.0.0',
      },
    })
    expect(brandFromOldMiniapp.status).toBe(200)
  })
})
