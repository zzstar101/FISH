import { describe, expect, test } from 'bun:test'
import type { WishDto } from '@fish/contracts/wishes/schema'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import type { MiddlewareHandler } from 'hono'
import { Hono } from 'hono'
import { allowRestrictionGuard } from '../governance/testing'
import { createWishesRouter } from './router'
import type { WishService } from './service'
import type { WishRow, WishStore } from './store'

const USER_UUID = '01930000-0000-7000-8000-00000000000a'
const WISH_UUID = '01930000-0000-7000-8000-000000000021'
const WISH_ID = encodePublicId(PUBLIC_ID_PREFIX.wish, WISH_UUID)
const dto: WishDto = {
  id: WISH_ID,
  userId: encodePublicId(PUBLIC_ID_PREFIX.user, USER_UUID),
  keyword: '机械键盘',
  category: 'DIGITAL',
  budgetMinCents: 10000,
  budgetMaxCents: 20000,
  description: null,
  acceptSimilar: true,
  status: 'ACTIVE',
  matchCount: 0,
  createdAt: '2026-09-12T06:00:00.000Z',
  updatedAt: '2026-09-12T06:00:00.000Z',
}

const service: WishService = {
  createWish: async () => dto,
  listWishes: async () => ({ items: [dto], total: 1 }),
  getWish: async () => dto,
  updateWish: async () => dto,
  closeWish: async () => ({ ...dto, status: 'CLOSED' }),
  fulfillWish: async () => ({ ...dto, status: 'FULFILLED' }),
  getPool: async () => ({ items: [] }),
  invalidatePoolCache: () => undefined,
}

const emptyStore = {} as WishStore
const creatingStore = Object.assign({} as WishStore, {
  // `updated_at` 由数据库 `now()` 生成（见 `apps/api/src/modules/wishes/store.ts` 的 `NewWishRow`），
  // 这个替身补上同一语义，否则 DTO 映射会拿到 `undefined`。
  createOrGetRecent: async (row: WishRow) => ({
    kind: 'created' as const,
    row: { ...row, updated_at: new Date() },
  }),
})
const matchQueue = { enqueue: async () => undefined }
/** 手机号门禁替身：默认放行，只有专门测门禁挂载点的用例才换成拒绝版。 */
const allowPhone: MiddlewareHandler = async (_c, next) => {
  await next()
}
const root = new Hono<{ Variables: { userId: string } }>()
root.use('/wishes/*', async (c, next) => {
  c.set('userId', USER_UUID)
  await next()
})
root.route(
  '/wishes',
  createWishesRouter({
    guard: allowRestrictionGuard,
    requirePhone: allowPhone,
    store: emptyStore,
    matchQueue,
    getUserId: (c) => c.get('userId'),
    service,
  }),
)

function request(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  return root.request(path, { ...init, headers })
}

describe('wishes router', () => {
  test('requires a trusted identity context', async () => {
    const unauthedRoot = new Hono().route(
      '/wishes',
      createWishesRouter({
        guard: allowRestrictionGuard,
        requirePhone: allowPhone,
        store: emptyStore,
        matchQueue,
        getUserId: (c) => c.get('userId'),
        service,
      }),
    )
    expect((await unauthedRoot.request('/wishes')).status).toBe(401)
  })

  test('maps create, list, pool and transition routes', async () => {
    const createResponse = await request('/wishes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        keyword: '机械键盘',
        category: 'DIGITAL',
        budgetMinCents: 10000,
        budgetMaxCents: 20000,
      }),
    })
    expect(createResponse.status).toBe(201)

    const listResponse = await request('/wishes?page=2&pageSize=5')
    expect(listResponse.status).toBe(200)
    expect(await listResponse.json()).toMatchObject({ page: 2, pageSize: 5, total: 1 })

    expect((await request('/wishes/pool')).status).toBe(200)
    expect((await request(`/wishes/${WISH_ID}/close`, { method: 'POST' })).status).toBe(200)
    expect(
      (
        await request(`/wishes/${WISH_ID}/fulfill`, {
          method: 'POST',
        })
      ).status,
    ).toBe(200)
  })

  test('rejects bare UUID, wrong prefix and malformed wish paths before the service', async () => {
    for (const id of [WISH_UUID, encodePublicId(PUBLIC_ID_PREFIX.listing, WISH_UUID), 'bad']) {
      const response = await request(`/wishes/${id}`)
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
    }
  })

  test('defaults to the no-op match queue when none is provided', async () => {
    const app = new Hono<{ Variables: { userId: string } }>()
    app.use('*', async (c, next) => {
      c.set('userId', USER_UUID)
      await next()
    })
    app.route(
      '/wishes',
      createWishesRouter({
        store: creatingStore,
        getUserId: (c) => c.get('userId'),
        guard: allowRestrictionGuard,
        requirePhone: allowPhone,
      }),
    )

    const response = await app.request('/wishes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        keyword: '机械键盘',
        category: 'DIGITAL',
        budgetMinCents: 10000,
        budgetMaxCents: 20000,
      }),
    })

    expect(response.status).toBe(201)
  })

  // #514：手机号门禁只挂「发布求购」，且在治理守卫之前；编辑不挂。
  test('mounts the phone gate on create only, ahead of the restriction guard', async () => {
    const guarded: string[] = []
    const recordingGuard: MiddlewareHandler = async (c, next) => {
      guarded.push(`${c.req.method} ${c.req.path}`)
      await next()
    }
    const app = new Hono<{ Variables: { userId: string } }>()
    app.use('*', async (c, next) => {
      c.set('userId', USER_UUID)
      await next()
    })
    app.route(
      '/wishes',
      createWishesRouter({
        guard: { publish: recordingGuard, write: recordingGuard },
        requirePhone: async (c) =>
          c.json({ error: { code: 'PHONE_REQUIRED', message: '发布前请先绑定手机号' } }, 403),
        store: emptyStore,
        matchQueue,
        getUserId: (c) => c.get('userId'),
        service,
      }),
    )

    const created = await app.request('/wishes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        keyword: '机械键盘',
        category: 'DIGITAL',
        budgetMinCents: 10000,
        budgetMaxCents: 20000,
      }),
    })
    expect(created.status).toBe(403)
    expect(await created.json()).toMatchObject({ error: { code: 'PHONE_REQUIRED' } })
    expect(guarded).toEqual([])

    const patched = await app.request(`/wishes/${WISH_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ budgetMaxCents: 20000 }),
    })
    expect(patched.status).not.toBe(403)
  })

  test('returns 400 for invalid payloads', async () => {
    const response = await request('/wishes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ keyword: '!', category: 'unknown' }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  })

  test('maps a DB CHECK violation (23514) to 409 instead of 500', async () => {
    // 并发 PATCH 各改一端预算时，组合结果可能违反 wishes_budget_range_ordered；
    // 约束兜底保证数据正确，HTTP 语义应是 409 冲突而不是 500。
    const app = new Hono<{ Variables: { userId: string } }>()
    app.use('*', async (c, next) => {
      c.set('userId', USER_UUID)
      await next()
    })
    app.route(
      '/wishes',
      createWishesRouter({
        guard: allowRestrictionGuard,
        requirePhone: allowPhone,
        store: emptyStore,
        matchQueue,
        getUserId: (c) => c.get('userId'),
        service: {
          ...service,
          updateWish: async () => {
            throw Object.assign(new Error('violates check constraint'), { errno: '23514' })
          },
        },
      }),
    )

    const response = await app.request(`/wishes/${WISH_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ budgetMaxCents: 20000 }),
    })

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'CONFLICT' } })
  })
})
