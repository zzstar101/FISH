import { describe, expect, test } from 'bun:test'
import type { ListingDetail } from '@fish/contracts/listings/schema'
import { errorBody } from '@fish/contracts/system/error'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import type { MiddlewareHandler } from 'hono'
import { Hono } from 'hono'
import type { AuthVariables } from '../auth/middleware'
import type { RestrictionGuard } from '../governance/guard'
import { allowRestrictionGuard } from '../governance/testing'
import { createListingsRouter } from './router'
import { type ListingService, ListingServiceError } from './service'

const RAW_LISTING_ID = '01930000-0000-7000-8000-000000000011'
const LISTING_ID = encodePublicId(PUBLIC_ID_PREFIX.listing, RAW_LISTING_ID)
const SELLER_ID = '01930000-0000-7000-8000-00000000000a'

const detail = {
  id: LISTING_ID,
  listingNo: '638294017526',
  title: '罗技 K380 键盘',
  description: '宿舍用了一学期，功能正常。',
  priceCents: 16000,
  category: 'DIGITAL',
  condition: 'GOOD',
  status: 'ACTIVE',
  listingType: 'SALE' as const,
  urgent: false,
  negotiable: true,
  free: false,
  coverUrl: null,
  createdAt: '2026-09-12T03:40:10.000Z',
  updatedAt: '2026-09-12T03:40:10.000Z',
  images: [],
  seller: {
    id: encodePublicId(PUBLIC_ID_PREFIX.user, SELLER_ID),
    nickname: '阿岚',
    avatarUrl: null,
    authStatus: 'VERIFIED',
  },
  isOwner: false,
  moderationStatus: null,
  wants: 0,
  views: 0,
} satisfies ListingDetail

function fakeService(overrides: Partial<ListingService> = {}): ListingService {
  return {
    listFeed: async () => ({ items: [], nextCursor: null }),
    listCardsByIds: async () => new Map(),
    getDetail: async () => detail,
    createListing: async () => ({ created: true, detail }),
    relistListing: async () => ({ created: true, detail }),
    updateListing: async () => detail,
    transition: async () => detail,
    deleteListing: async () => {},
    ...overrides,
  }
}

/**
 * 测试用的父 app 模拟 `app.ts` 的接线：只在写路由上挂登录守卫，读路由不挂。
 * 这正是契约 §0.2 的分界（读匿名可用、写必须登录），所以要在路由器层验证。
 */
/** 手机号门禁替身：默认放行，只有专门测门禁挂载点的用例才换成拒绝版。 */
const allowPhone: MiddlewareHandler<{ Variables: AuthVariables }> = async (_c, next) => {
  await next()
}

function buildApp(options: {
  service: ListingService
  authed?: boolean
  viewerId?: string | null
  requirePhone?: MiddlewareHandler<{ Variables: AuthVariables }>
  guard?: RestrictionGuard
}) {
  const authed = options.authed ?? true
  const root = new Hono()

  const requireAuth: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
    if (!authed) return c.json(errorBody('UNAUTHENTICATED', '请先登录'), 401)
    c.set('userId', SELLER_ID)
    await next()
  }

  root.route(
    '/listings',
    createListingsRouter({
      service: options.service,
      guard: options.guard ?? allowRestrictionGuard,
      requireAuth,
      requirePhone: options.requirePhone ?? allowPhone,
      resolveViewerId: async () => options.viewerId ?? null,
      resolveClientIp: () => '127.0.0.1',
      numberLookup: {
        lookup: async () => ({ id: LISTING_ID }),
      },
    }),
  )

  return root
}

function json(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

const validCreateBody = {
  title: '罗技 K380 键盘',
  description: '宿舍用了一学期，功能正常。',
  priceCents: 16000,
  category: 'DIGITAL',
  condition: 'GOOD',
  objectKeys: [`listings/${SELLER_ID}/a.jpg`],
}

describe('listings router — 读接口匿名可用', () => {
  test('GET /listings works without a session', async () => {
    const app = buildApp({ service: fakeService(), authed: false })
    const res = await app.request('/listings')

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ items: [], nextCursor: null })
  })

  test('GET /listings/:id works without a session and reports isOwner=false', async () => {
    const app = buildApp({ service: fakeService(), authed: false, viewerId: null })
    const res = await app.request(`/listings/${LISTING_ID}`)

    expect(res.status).toBe(200)
    expect((await res.json()) as ListingDetail).toMatchObject({ isOwner: false })
  })

  test('passes the resolved viewer id to the service', async () => {
    let viewer: string | null = 'unset'
    const app = buildApp({
      authed: true,
      viewerId: SELLER_ID,
      service: fakeService({
        getDetail: async (viewerId) => {
          viewer = viewerId
          return detail
        },
      }),
    })

    await app.request(`/listings/${LISTING_ID}`)
    expect(viewer).toBe(SELLER_ID)
  })

  test('12 位编号走独立入口，格式错误 422 且不消耗精确查询额度', async () => {
    let calls = 0
    const app = new Hono()
    app.route(
      '/listings',
      createListingsRouter({
        service: fakeService(),
        guard: allowRestrictionGuard,
        requirePhone: allowPhone,
        requireAuth: async (c, next) => {
          c.set('userId', SELLER_ID)
          await next()
        },
        resolveViewerId: async () => null,
        resolveClientIp: () => '127.0.0.1',
        numberLookup: {
          lookup: async () => {
            calls++
            return { id: LISTING_ID }
          },
        },
      }),
    )
    const invalid = await app.request('/listings/by-number/012345678901')
    expect(invalid.status).toBe(422)
    expect(calls).toBe(0)
    const valid = await app.request('/listings/by-number/123456789012')
    expect(valid.status).toBe(200)
    expect(await valid.json()).toEqual({ id: LISTING_ID })
    expect(calls).toBe(1)
  })

  // 非 UUID 的 :id 曾经直达 uuid 列 → PostgreSQL 类型错误 → 500；契约 §3 要求 404。
  // 这条路径任何匿名请求都能稳定触发，所以五个带 :id 的端点都要覆盖。
  test('returns 404 (not 500) for a non-UUID listing id', async () => {
    const app = buildApp({ service: fakeService(), authed: true })

    const responses = await Promise.all([
      app.request('/listings/not-a-uuid'),
      // body 必须是**合法**的，否则会先被请求体校验拦住（422），测不到 id 校验这条路径
      app.request('/listings/not-a-uuid', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ priceCents: 100 }),
      }),
      app.request('/listings/not-a-uuid/offline', { method: 'POST' }),
      app.request('/listings/not-a-uuid/online', { method: 'POST' }),
      app.request('/listings/not-a-uuid', { method: 'DELETE' }),
    ])

    for (const res of responses) {
      expect(res.status).toBe(404)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'LISTING_NOT_FOUND',
      )
    }
  })

  test('never reaches the service when the listing id is malformed', async () => {
    let calls = 0
    const app = buildApp({
      authed: true,
      service: fakeService({
        getDetail: async () => {
          calls += 1
          return detail
        },
      }),
    })

    await app.request('/listings/123')
    expect(calls).toBe(0)
  })

  test('rejects an invalid query with field-level details', async () => {
    const app = buildApp({ service: fakeService(), authed: false })
    const res = await app.request('/listings?status=SOLD')

    expect(res.status).toBe(422)
    const body = (await res.json()) as { error: { code: string; details?: { field: string }[] } }
    expect(body.error.code).toBe('VALIDATION_FAILED')
    expect(body.error.details?.[0]?.field).toBe('status')
  })

  // #451：`free` 必须在路由层被解析成布尔位再透传给 service。契约用的是
  // `z.enum(['true','false']).transform(...)`；若被换成 `z.coerce.boolean()`，
  // `?free=false` 会静默变成 true，筛选结果整体反转 —— 所以这里把两个字面量都钉住。
  test('passes free through as a boolean and rejects non-literal values', async () => {
    const seen: (boolean | undefined)[] = []
    const app = buildApp({
      authed: false,
      service: fakeService({
        listFeed: async (_viewerId, query) => {
          seen.push(query.free)
          return { items: [], nextCursor: null }
        },
      }),
    })

    expect((await app.request('/listings?free=true')).status).toBe(200)
    expect((await app.request('/listings?free=false')).status).toBe(200)
    expect(seen).toEqual([true, false])

    // 非法值在契约层就被拒，不该到达 service
    expect((await app.request('/listings?free=1')).status).toBe(422)
    expect(seen).toHaveLength(2)
  })
})

describe('listings router — 写接口要求登录', () => {
  test('rejects anonymous writes with UNAUTHENTICATED', async () => {
    const app = buildApp({ service: fakeService(), authed: false })

    for (const [path, init] of [
      ['/listings', json(validCreateBody)],
      [
        `/listings/${LISTING_ID}`,
        { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      ],
      [`/listings/${LISTING_ID}/offline`, { method: 'POST' }],
      [`/listings/${LISTING_ID}/online`, { method: 'POST' }],
      [`/listings/${LISTING_ID}/relist`, json({})],
      [`/listings/${LISTING_ID}`, { method: 'DELETE' }],
    ] as [string, RequestInit][]) {
      const res = await app.request(path, init)
      expect(res.status).toBe(401)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED')
    }
  })

  // #514：手机号门禁只挂「新建」「重新上架（online）」与「再次上架（relist）」，且在治理守卫之前。
  test('mounts the phone gate on create, re-online and relist only, ahead of the restriction guard', async () => {
    const guarded: string[] = []
    const recordingGuard: MiddlewareHandler = async (c, next) => {
      guarded.push(`${c.req.method} ${c.req.path}`)
      await next()
    }
    const app = buildApp({
      service: fakeService(),
      authed: true,
      requirePhone: async (c) => c.json(errorBody('PHONE_REQUIRED', '发布前请先绑定手机号'), 403),
      guard: { publish: recordingGuard, write: recordingGuard },
    })

    for (const [path, init] of [
      ['/listings', json(validCreateBody)],
      [`/listings/${LISTING_ID}/online`, { method: 'POST' }],
      [`/listings/${LISTING_ID}/relist`, json({})],
    ] as [string, RequestInit][]) {
      const res = await app.request(path, init)
      expect(res.status).toBe(403)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('PHONE_REQUIRED')
    }
    expect(guarded).toEqual([])

    for (const [path, init] of [
      [
        `/listings/${LISTING_ID}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: '新标题' }),
        },
      ],
      [`/listings/${LISTING_ID}/offline`, { method: 'POST' }],
    ] as [string, RequestInit][]) {
      expect((await app.request(path, init)).status).not.toBe(403)
    }
  })

  test('returns 201 on first create and 200 when the submit was deduplicated', async () => {
    const created = buildApp({ service: fakeService(), authed: true })
    expect((await created.request('/listings', json(validCreateBody))).status).toBe(201)

    const duplicate = buildApp({
      service: fakeService({ createListing: async () => ({ created: false, detail }) }),
      authed: true,
    })
    expect((await duplicate.request('/listings', json(validCreateBody))).status).toBe(200)
  })

  test('relist 走独立端点：201/200 与解码后的 id，且请求体不接受 objectKeys', async () => {
    const received: { userId?: string; id?: string } = {}
    const app = buildApp({
      service: fakeService({
        relistListing: async (userId, id) => {
          received.userId = userId
          received.id = id
          return { created: true, detail }
        },
      }),
      authed: true,
      viewerId: SELLER_ID,
    })

    expect((await app.request(`/listings/${LISTING_ID}/relist`, json({}))).status).toBe(201)
    expect(received).toEqual({ userId: SELLER_ID, id: RAW_LISTING_ID })
    const duplicate = buildApp({
      service: fakeService({ relistListing: async () => ({ created: false, detail }) }),
      authed: true,
    })
    expect((await duplicate.request(`/listings/${LISTING_ID}/relist`, json({}))).status).toBe(200)

    const extra = await app.request(
      `/listings/${LISTING_ID}/relist`,
      json({ objectKeys: [`listings/${SELLER_ID}/a.jpg`] }),
    )
    expect(extra.status).toBe(422)

    const invalid = await app.request(`/listings/${LISTING_ID}/relist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json',
    })
    expect(invalid.status).toBe(422)
  })

  test('maps service errors onto the frozen error codes and statuses', async () => {
    const app = buildApp({
      service: fakeService({
        updateListing: async () => {
          throw new ListingServiceError(422, 'VALIDATION_FAILED', '0 元送时价格必须为 0', [
            { field: 'priceCents', message: '0 元送时价格必须为 0' },
          ])
        },
      }),
      authed: true,
    })

    const res = await app.request(`/listings/${LISTING_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ free: true, priceCents: 100 }),
    })

    expect(res.status).toBe(422)
    const body = (await res.json()) as { error: { code: string; details?: { field: string }[] } }
    expect(body.error.code).toBe('VALIDATION_FAILED')
    expect(body.error.details?.[0]?.field).toBe('priceCents')
  })

  test('rejects an empty PATCH body instead of silently succeeding', async () => {
    const app = buildApp({ service: fakeService(), authed: true })
    const res = await app.request(`/listings/${LISTING_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })

    expect(res.status).toBe(422)
  })

  test('maps offline and online onto the transition targets', async () => {
    const targets: string[] = []
    const app = buildApp({
      service: fakeService({
        transition: async (_userId, _id, to) => {
          targets.push(to)
          return { ...detail, status: to }
        },
      }),
      authed: true,
    })

    await app.request(`/listings/${LISTING_ID}/offline`, { method: 'POST' })
    await app.request(`/listings/${LISTING_ID}/online`, { method: 'POST' })

    expect(targets).toEqual(['OFFLINE', 'ACTIVE'])
  })

  test('物理删除成功回 204 空响应体，并把解码后的 UUID 传给 service', async () => {
    const received: { userId?: string; id?: string } = {}
    const app = buildApp({
      service: fakeService({
        deleteListing: async (userId, id) => {
          received.userId = userId
          received.id = id
        },
      }),
      authed: true,
    })
    const res = await app.request(`/listings/${LISTING_ID}`, { method: 'DELETE' })

    expect(res.status).toBe(204)
    expect(await res.text()).toBe('')
    expect(received).toEqual({ userId: SELLER_ID, id: RAW_LISTING_ID })
  })

  test('删除被状态机拒绝时按契约错误信封返回 409', async () => {
    const app = buildApp({
      service: fakeService({
        deleteListing: async () => {
          throw new ListingServiceError(
            409,
            'LISTING_NOT_DELETABLE',
            '只有未通过审核且没有交易记录的商品可以删除',
          )
        },
      }),
      authed: true,
    })
    const res = await app.request(`/listings/${LISTING_ID}`, { method: 'DELETE' })

    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'LISTING_NOT_DELETABLE',
    )
  })
})
