import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createDb, type Db } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { conversations } from '@fish/db/schema/conversations'
import { listings } from '@fish/db/schema/listings'
import { messages } from '@fish/db/schema/messages'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { loadServerEnv } from '@fish/shared/env'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import { createApp } from './app'
import { createTestUser } from './modules/auth/testing'

/**
 * #797 验收：未完成校园认证的用户仅可浏览商品，不允许交流及业务写操作。
 * 走真实装配（`createApp` + 真实 `requireAuth`），并做全路由自审计防遗漏。
 */

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  throw new Error('集成测试需要 DATABASE_URL：先 bun run db:up && bun run db:migrate')
}

const migrationsFolder = Bun.fileURLToPath(
  new URL('../../../packages/db/src/migrations', import.meta.url),
)

const scratchDatabase = `fish_campus_verification_app_test_${process.pid}`
const scratchUrl = (() => {
  const url = new URL(databaseUrl)
  url.pathname = `/${scratchDatabase}`
  return url.toString()
})()

const admin = createDb(databaseUrl)
let db: Db
let app: ReturnType<typeof createApp>

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const DUMMY_ID = '00000000-0000-0000-0000-000000000000'

/** 不挂 `requireAuth` 的匿名/可选身份写路由。 */
const ANONYMOUS_WRITE_ROUTES = new Set([
  'POST /auth/wechat/session',
  'POST /auth/wechat/scan/ticket',
  'POST /auth/wechat/scan/ticket/:ticket/exchange',
  'POST /auth/logout',
  'POST /recommendations/events',
  'POST /visual-search/uploads',
  'POST /visual-search',
])

/** 明确允许未认证用户调用的写路由（白名单）。 */
const ALLOWED_UNVERIFIED_WRITE_ROUTES = new Set([
  'POST /auth/verification/code',
  'POST /auth/verification/verify',
  'POST /auth/phone/bind',
  'POST /auth/wechat/scan/ticket/:ticket/confirm',
  'POST /invites/accept',
  'POST /me/account-deletion',
  'DELETE /me/account-deletion',
  'DELETE /me/view-history',
  'POST /ads/:id/dismiss',
  'POST /me/subscribe-messages/grants',
  'POST /feedback',
  'POST /conversations/:id/read',
  'POST /conversations/:id/messages/:messageId/recall',
  'POST /notifications/:id/read',
  'POST /listings/:id/offline',
  'DELETE /listings/:id',
  'POST /wishes/:id/close',
  'POST /rental-orders/:id/handover/return/start',
  'POST /rental-orders/:id/handover/return/confirm',
  'POST /rental-orders/:id/handover/return/evidence',
  'DELETE /listings/:listingId/favorite',
  'DELETE /users/:userId/follow',
  'DELETE /users/:userId/block',
])

const OUTBOX_PATH = `${import.meta.dir}/.test-campus-verification-outbox-${process.pid}.jsonl`

beforeAll(async () => {
  process.env.MAIL_OUTBOX_PATH = OUTBOX_PATH
  await admin.$client.unsafe(`create database "${scratchDatabase}"`)
  db = createDb(scratchUrl)
  await migrate(db, { migrationsFolder })
  app = createApp(
    { ...loadServerEnv(), DATABASE_URL: scratchUrl },
    { transport: 'outbox' },
    undefined,
    undefined,
    { transport: 'stub' },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { authViewerCacheTtlMs: 3_000 },
  )
})

afterAll(async () => {
  await db.$client.close()
  await admin.$client.unsafe(`drop database if exists "${scratchDatabase}" with (force)`)
  await admin.$client.close()
})

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

function jsonPost(body: unknown, cookie: string): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  }
}

describe('未完成校园认证拦截（#797）', () => {
  test('未认证用户可浏览商品、看评论、看历史会话与标已读，但禁止交流与写操作', async () => {
    const seller = await createTestUser(db, { nickname: '已认证卖家', authStatus: 'VERIFIED' })
    const unverified = await createTestUser(db, {
      nickname: '未认证买家',
      authStatus: 'UNVERIFIED',
    })

    const listingId = newId()
    const listingNo = await reserveTestListingNo(db, listingId)
    await db.insert(listings).values({
      id: listingId,
      listingNo,
      sellerId: seller.userId,
      title: '校园二手显示器',
      description: '成色不错',
      priceCents: 20000,
      category: 'DIGITAL',
      condition: 'GOOD',
      status: 'ACTIVE',
    })
    const publicListingId = encodePublicId(PUBLIC_ID_PREFIX.listing, listingId)

    // 预置一条历史会话与历史消息，验证 2.A
    const conversationId = newId()
    await db.insert(conversations).values({
      id: conversationId,
      listingId,
      buyerId: unverified.userId,
      sellerId: seller.userId,
      lastMessageAt: new Date(),
    })
    await db.insert(messages).values({
      id: newId(),
      conversationId,
      senderId: seller.userId,
      type: 'TEXT',
      content: '历史消息',
    })
    const publicConvId = encodePublicId(PUBLIC_ID_PREFIX.conversation, conversationId)

    // 1. 允许浏览商品、看留言、看历史会话与标已读
    expect(
      (await app.request(`/listings`, { headers: { cookie: unverified.cookie } })).status,
    ).toBe(200)
    expect(
      (
        await app.request(`/listings/${publicListingId}`, {
          headers: { cookie: unverified.cookie },
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await app.request(`/listings/${publicListingId}/comments`, {
          headers: { cookie: unverified.cookie },
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await app.request(`/conversations/${publicConvId}/messages`, {
          headers: { cookie: unverified.cookie },
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await app.request(`/conversations/${publicConvId}/read`, {
          method: 'POST',
          headers: { cookie: unverified.cookie },
        })
      ).status,
    ).toBe(200)

    // 2. 拦截交流、留言、举报、发布、收藏、关注、交易提案
    const blockedCalls = [
      app.request('/conversations', jsonPost({ listingId: publicListingId }, unverified.cookie)),
      app.request(
        `/conversations/${publicConvId}/messages`,
        jsonPost({ type: 'TEXT', content: '你好' }, unverified.cookie),
      ),
      app.request(
        `/conversations/${publicConvId}/media/presign`,
        jsonPost({ kind: 'IMAGE', contentType: 'image/png', sizeBytes: 100 }, unverified.cookie),
      ),
      app.request(
        `/listings/${publicListingId}/comments`,
        jsonPost({ content: '还在吗' }, unverified.cookie),
      ),
      app.request(`/listings/${publicListingId}/favorite`, {
        method: 'POST',
        headers: { cookie: unverified.cookie },
      }),
      app.request(`/users/${encodePublicId(PUBLIC_ID_PREFIX.user, seller.userId)}/follow`, {
        method: 'POST',
        headers: { cookie: unverified.cookie },
      }),
      app.request(
        '/reports',
        jsonPost(
          { targetType: 'LISTING', targetId: publicListingId, reason: 'SPAM' },
          unverified.cookie,
        ),
      ),
      app.request('/wishes', jsonPost({ keyword: '键盘', category: 'DIGITAL' }, unverified.cookie)),
      app.request(
        '/transactions/proposals',
        jsonPost({ conversationId: publicConvId, amountCents: 18000 }, unverified.cookie),
      ),
    ]

    for (const resPromise of blockedCalls) {
      const res = await resPromise
      expect(res.status).toBe(403)
      expect(await errorCode(res)).toBe('CAMPUS_VERIFICATION_REQUIRED')
    }
  })

  test('完成校园认证后同一会话立即解锁（含 authViewerCacheTtlMs > 0 缓存失效验证）', async () => {
    const seller = await createTestUser(db, { nickname: '已认证卖家2', authStatus: 'VERIFIED' })
    const buyer = await createTestUser(db, { nickname: '待认证买家', authStatus: 'UNVERIFIED' })

    const listingId = newId()
    const listingNo = await reserveTestListingNo(db, listingId)
    await db.insert(listings).values({
      id: listingId,
      listingNo,
      sellerId: seller.userId,
      title: '教材',
      description: '九成新',
      priceCents: 2000,
      category: 'BOOKS',
      condition: 'GOOD',
      status: 'ACTIVE',
    })
    const publicListingId = encodePublicId(PUBLIC_ID_PREFIX.listing, listingId)

    // 先触发一次 authViewerCache 缓存写入（未认证状态）
    const before = await app.request(`/listings/${publicListingId}/favorite`, {
      method: 'POST',
      headers: { cookie: buyer.cookie },
    })
    expect(before.status).toBe(403)
    expect(await errorCode(before)).toBe('CAMPUS_VERIFICATION_REQUIRED')

    // 完成校园邮箱认证
    const email = `verify-${Date.now()}@gzasc.edu.cn`
    const sendCode = await app.request('/auth/verification/code', jsonPost({ email }, buyer.cookie))
    expect(sendCode.status).toBe(200)

    const outboxText = await Bun.file(OUTBOX_PATH).text()
    const lines = outboxText.trim().split('\n')
    const lastEntry = JSON.parse(lines[lines.length - 1] ?? '{}') as {
      to?: string
      subject?: string
    }
    expect(lastEntry.to).toBe(email)
    const code = /(\d{6})/.exec(lastEntry.subject ?? '')?.[1]
    expect(code).toMatch(/^\d{6}$/)

    const verifyRes = await app.request(
      '/auth/verification/verify',
      jsonPost({ email, code }, buyer.cookie),
    )
    expect(verifyRes.status).toBe(200)

    // 同一会话、不等待 3s 缓存过期，立刻可收藏与发起会话
    const favAfter = await app.request(`/listings/${publicListingId}/favorite`, {
      method: 'POST',
      headers: { cookie: buyer.cookie },
    })
    expect(favAfter.status).toBe(200)

    const convAfter = await app.request(
      '/conversations',
      jsonPost({ listingId: publicListingId }, buyer.cookie),
    )
    expect(convAfter.status).toBe(201)
  })

  test('全路由自审计：除匿名路由、管理后台与白名单外，所有写路由均拦下未认证用户', async () => {
    const unverified = await createTestUser(db, {
      nickname: '审计未认证',
      authStatus: 'UNVERIFIED',
    })
    const routes = new Map<string, string>()
    for (const route of app.routes) {
      if (SAFE_METHODS.has(route.method) || route.method === 'ALL') continue
      if (route.path === '/admin' || route.path.startsWith('/admin/')) continue
      routes.set(`${route.method} ${route.path}`, route.path.replace(/:[^/]+/g, DUMMY_ID))
    }

    const notBlocked: string[] = []
    for (const [key, path] of routes) {
      if (ANONYMOUS_WRITE_ROUTES.has(key) || ALLOWED_UNVERIFIED_WRITE_ROUTES.has(key)) continue
      const response = await app.request(path, {
        method: key.slice(0, key.indexOf(' ')),
        headers: { cookie: unverified.cookie },
      })
      if (response.status !== 403) {
        notBlocked.push(`${key} → ${response.status}`)
        continue
      }
      const code = await errorCode(response)
      if (code !== 'CAMPUS_VERIFICATION_REQUIRED') {
        notBlocked.push(`${key} → 403 ${code}`)
      }
    }
    expect(notBlocked).toEqual([])
  })
})
