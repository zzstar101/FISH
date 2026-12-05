import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  GROWTH_NOTIFICATION_HEADER,
  NOTIFICATION_ROUTES,
  RENTAL_NOTIFICATION_HEADER,
} from '@fish/contracts/notifications/routes'
import {
  type NotificationDto,
  type NotificationListResponse,
  type NotificationUnreadCount,
  notificationListResponseSchema,
  notificationUnreadCountSchema,
} from '@fish/contracts/notifications/schema'
import { createDb, type Db } from '@fish/db/client'
import { jsonParam } from '@fish/db/json'
import { notifications } from '@fish/db/schema/notifications'
import { loadServerEnv } from '@fish/shared/env'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import { createApp } from './app'
import { createTestUser } from './modules/auth/testing'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  throw new Error('集成测试需要 DATABASE_URL：先 bun run db:up && bun run db:migrate')
}

// 必须用 Bun.fileURLToPath：URL.pathname 在 Windows 上是 /C:/... 形式，migrator 读不到。
const migrationsFolder = Bun.fileURLToPath(
  new URL('../../../packages/db/src/migrations', import.meta.url),
)

/** 与 app.wishes.test.ts 相同的 scratch 库模式：不污染开发库，也不受 seed 数据影响。 */
const scratchDatabase = `fish_notifications_app_test_${process.pid}`
const scratchUrl = (() => {
  const url = new URL(databaseUrl)
  url.pathname = `/${scratchDatabase}`
  return url.toString()
})()

const admin = createDb(databaseUrl)
let db: Db
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  await admin.$client.unsafe(`create database "${scratchDatabase}"`)
  db = createDb(scratchUrl)
  await migrate(db, { migrationsFolder })
  app = createApp({ ...loadServerEnv(), DATABASE_URL: scratchUrl })
})

afterAll(async () => {
  await db.$client.close()
  await admin.$client.unsafe(`drop database if exists "${scratchDatabase}" with (force)`)
  await admin.$client.close()
})

/** 直写 users + sessions 签发会话（#703：注册 / 密码登录路由已下线）。 */
async function registerUser(serial: string): Promise<{ cookie: string; userId: string }> {
  const { userId, cookie } = await createTestUser(db, { nickname: `通知用户${serial}` })
  return { cookie, userId }
}

/** 两条通知共用的时间戳：用来验「同一 created_at 时按 id DESC」。 */
const SAME_MOMENT = '2026-09-12T10:00:00Z'

/**
 * 每个用例一组独立的 fixture id（通知 id 是主键，跨用例复用会撞行）。
 * `tag` 是 4 位十六进制，塞进 uuid 的第一段，保持 id 是合法 uuid。
 */
function fixtureIds(tag: string) {
  return {
    /** 与 n2 同一 created_at，id 更小。 */
    n1: `0199${tag}-0000-7000-8000-0000000000b1`,
    /** 与 n1 同一 created_at，id 更大 → 排序时应排在 n1 前面。 */
    n2: `0199${tag}-0000-7000-8000-0000000000b2`,
    /** 更早，且已读。 */
    n3: `0199${tag}-0000-7000-8000-0000000000b3`,
    /** 他人的通知：created_at 最新，过滤失效时会立刻出现在我的列表首位。 */
    nOther: `0199${tag}-0000-7000-8000-0000000000b4`,
  }
}

/**
 * 直接插 fixture 行，#23 只消费已存在的通知，不依赖 worker（#8 的匹配引擎才是生产者）。
 * 三行都显式给 created_at：排序断言不能建立在「插入顺序 ≈ 时间顺序」的巧合上。
 *
 * `payload` 必须走 `jsonParam()`（与 worker / listings 同一个写法）：直接传
 * `${JSON.stringify(obj)}` 会被 drizzle + bun-sql **再 stringify 一次**，落库成
 * 「JSON 字符串套 JSON」（`jsonb_typeof = 'string'`，`payload->>'matchId'` 恒为 NULL），
 * 那是**另一种 shape**、不是真实生产者写出的行——详见 `packages/db/src/json.ts` 的实测说明。
 * 这里踩过一次：用错写法时 SQL 谓词（要求 jsonb object）会把 fixture 全部滤掉。
 */
async function seedNotifications(userId: string, ids: ReturnType<typeof fixtureIds>) {
  await db.execute(sql`
    INSERT INTO notifications (id, user_id, type, payload, read_at, created_at) VALUES
      (${ids.n1}, ${userId}, 'MATCH', ${jsonParam({ matchId: ids.n1 })},
       NULL, ${new Date(SAME_MOMENT)}),
      (${ids.n2}, ${userId}, 'MATCH',
       ${jsonParam({ matchId: ids.n2, listingId: ids.n3, wishId: ids.nOther })},
       NULL, ${new Date(SAME_MOMENT)}),
      (${ids.n3}, ${userId}, 'MATCH', ${jsonParam({})},
       ${new Date('2026-09-12T09:30:00Z')}, ${new Date('2026-09-12T09:00:00Z')})
  `)
}

const get = (path: string, cookie?: string) =>
  app.request(path, cookie ? { headers: { cookie } } : undefined)

const publicNotificationId = (id: string) => encodePublicId(PUBLIC_ID_PREFIX.notification, id)

const markRead = (id: string, cookie?: string) =>
  app.request(`/notifications/${id}/read`, {
    method: 'POST',
    ...(cookie ? { headers: { cookie } } : {}),
  })

const list = async (cookie: string, query = '') => {
  const response = await get(`/notifications${query}`, cookie)
  expect(response.status).toBe(200)
  return (await response.json()) as NotificationListResponse
}

const unreadCount = async (cookie: string) => {
  const response = await get('/notifications/unread-count', cookie)
  expect(response.status).toBe(200)
  return ((await response.json()) as NotificationUnreadCount).unreadCount
}

describe('notifications API wiring (#23)', () => {
  test('未登录：三个端点都是 401 UNAUTHENTICATED，伪造请求头也不被信任', async () => {
    for (const response of [
      await get('/notifications'),
      await get('/notifications/unread-count'),
      await markRead(publicNotificationId(fixtureIds('0001').n1)),
    ]) {
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({
        error: { code: 'UNAUTHENTICATED', message: '请先登录' },
      })
    }

    // 身份只认会话 cookie：伪造头不得被 getUserId 当成当前用户。
    const forged = await app.request('/notifications', {
      headers: { 'x-user-id': '00000000-0000-0000-0000-000000000000' },
    })
    expect(forged.status).toBe(401)
  })

  test('GET /notifications 只返回本人的通知，按 created_at DESC, id DESC', async () => {
    const ids = fixtureIds('0002')
    const me = await registerUser('01')
    const other = await registerUser('02')
    await seedNotifications(me.userId, ids)
    await db.execute(sql`
      INSERT INTO notifications (id, user_id, type, payload, created_at)
      VALUES (${ids.nOther}, ${other.userId}, 'MATCH', '{}'::jsonb,
              ${new Date('2026-09-12T23:00:00Z')})
    `)

    // 同一 created_at 的两条按 id DESC（n2 > n1），更早的 n3 在最后；他人的 nOther 虽然最新也不出现。
    const body = await list(me.cookie)
    expect(body.items.map((item) => item.id)).toEqual([
      publicNotificationId(ids.n2),
      publicNotificationId(ids.n1),
      publicNotificationId(ids.n3),
    ])

    // DTO 只有 id / type / payload / readAt / createdAt：文案由客户端按 type 渲染，服务端不返回，
    // 也不回 userId（列表与标记已读都只作用于本人）。
    const first = body.items[0] as NotificationDto
    expect(Object.keys(first).sort()).toEqual(['createdAt', 'id', 'payload', 'readAt', 'type'])
    expect(first.readAt).toBeNull()
    expect(new Date(first.createdAt).toISOString()).toBe('2026-09-12T10:00:00.000Z')
    expect(first.payload).toEqual({
      matchId: encodePublicId(PUBLIC_ID_PREFIX.match, ids.n2),
      listingId: encodePublicId(PUBLIC_ID_PREFIX.listing, ids.n3),
      wishId: encodePublicId(PUBLIC_ID_PREFIX.wish, ids.nOther),
    })
    const [stored] = await db
      .select({ payload: notifications.payload })
      .from(notifications)
      .where(eq(notifications.id, ids.n2))
    expect(stored?.payload).toEqual({ matchId: ids.n2, listingId: ids.n3, wishId: ids.nOther })

    // 未读的 readAt 是 null；已读的是首次已读时间（与库里 read_at 同口径）。
    expect(body.items.find((item) => item.id === publicNotificationId(ids.n3))?.readAt).toBe(
      '2026-09-12T09:30:00.000Z',
    )

    // 对方列表里只有自己那条，与我的三条互不混入。
    expect((await list(other.cookie)).items.map((item) => item.id)).toEqual([
      publicNotificationId(ids.nOther),
    ])
  })

  test('limit 越界 422 VALIDATION_FAILED；默认 20、上限 50', async () => {
    const ids = fixtureIds('0003')
    const me = await registerUser('03')
    await seedNotifications(me.userId, ids)

    for (const query of ['?limit=0', '?limit=51', '?limit=abc', '?limit=']) {
      const response = await get(`/notifications${query}`, me.cookie)
      expect(response.status).toBe(422)
      expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } })
    }

    // 上限内给多少就截多少（n2 最新）。
    expect((await list(me.cookie, '?limit=1')).items.map((item) => item.id)).toEqual([
      publicNotificationId(ids.n2),
    ])
    expect((await list(me.cookie, '?limit=50')).items).toHaveLength(3)

    // 21 条才能同时验出「默认 20」与「给满上限 50 时不截断」。用独立用户，不干扰上面的断言。
    const many = await registerUser('04')
    await db.execute(sql`
      INSERT INTO notifications (id, user_id, type, payload, created_at)
      SELECT uuidv7(), ${many.userId}, 'MATCH', '{}'::jsonb,
             ${new Date(SAME_MOMENT)}::timestamptz - (g || ' minutes')::interval
      FROM generate_series(1, 21) AS g
    `)
    expect((await list(many.cookie)).items).toHaveLength(20)
    expect((await list(many.cookie, '?limit=50')).items).toHaveLength(21)
  })

  test('unread-count 只算未读，随标记已读变化；标记已读幂等', async () => {
    const ids = fixtureIds('0004')
    const me = await registerUser('05')
    await seedNotifications(me.userId, ids)

    expect(await unreadCount(me.cookie)).toBe(2)

    const first = await markRead(publicNotificationId(ids.n1), me.cookie)
    expect(first.status).toBe(200)
    const dto = (await first.json()) as NotificationDto
    expect(dto.id).toBe(publicNotificationId(ids.n1))
    expect(dto.readAt).not.toBeNull()
    expect(await unreadCount(me.cookie)).toBe(1)

    // 幂等：已读再点仍是 200，且返回体（含**首次**已读时间）逐字不变。
    const again = await markRead(publicNotificationId(ids.n1), me.cookie)
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual(dto)
    expect(await unreadCount(me.cookie)).toBe(1)

    // 列表与角标同源：同一个未读数不能有第二种答案。
    const body = await list(me.cookie)
    expect(body.items.filter((item) => item.readAt === null)).toHaveLength(1)
  })

  test('他人的通知既不可见也不可标已读（404 NOTIFICATION_NOT_FOUND，且无副作用）', async () => {
    const ids = fixtureIds('0005')
    const me = await registerUser('06')
    const other = await registerUser('07')
    await db.execute(sql`
      INSERT INTO notifications (id, user_id, type, payload, created_at)
      VALUES (${ids.n1}, ${other.userId}, 'MATCH', '{}'::jsonb, ${new Date(SAME_MOMENT)})
    `)

    // 存在但不是我的：与「不存在」同一个 404（不泄漏存在性），不是 403。
    const response = await markRead(publicNotificationId(ids.n1), me.cookie)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({
      error: { code: 'NOTIFICATION_NOT_FOUND', message: '通知不存在' },
    })

    // 未登录与「不是我的」都不能改动那一行：对方的未读数与 read_at 都不变。
    expect(await unreadCount(other.cookie)).toBe(1)
    const [row] = await db
      .select({ readAt: notifications.readAt })
      .from(notifications)
      .where(eq(notifications.id, ids.n1))
    expect(row?.readAt).toBeNull()
  })

  test('契约外的 type 在列表/角标/标记已读三处口径一致（不占 LIMIT、404 零写入）', async () => {
    const ids = fixtureIds('0006')
    const me = await registerUser('09')
    // n1 正常；n2 的 type 不在契约枚举里（库里 `type` 是裸 text、无 CHECK）；n3 的 `read_at`
    // 是 `'infinity'::timestamptz`（PG 合法、JS 的 Date 表示不了）。给 n3 更早的 created_at，
    // 让它排在 LIMIT 之后，免得它掩盖 n2 那条「脏行不吃名额」的断言。
    await db.execute(sql`
      INSERT INTO notifications (id, user_id, type, payload, read_at, created_at) VALUES
        (${ids.n1}, ${me.userId}, 'MATCH', '{"matchId":"a"}'::jsonb, NULL, ${new Date(SAME_MOMENT)}),
        (${ids.n2}, ${me.userId}, 'PRICE_DROP', '{}'::jsonb, NULL, ${new Date(SAME_MOMENT)}),
        (${ids.n3}, ${me.userId}, 'MATCH', '{}'::jsonb,
         'infinity'::timestamptz, ${new Date('2026-09-12T09:00:00Z')})
    `)

    // 不可映射的行**不占 LIMIT 名额**（谓词在 SQL 层，`LIMIT` 只数可映射行）：
    // 一行脏 type + 一行正常时 `?limit=1` 必须给出那行正常的，而不是空页。
    expect((await list(me.cookie, '?limit=1')).items.map((item) => item.id)).toEqual([
      publicNotificationId(ids.n1),
    ])

    // 契约外/不可表示的行被跳过，且不让整页 500（时间戳那一行走的是 JS 侧的最后一道闸门）。
    expect((await list(me.cookie)).items.map((item) => item.id)).toEqual([
      publicNotificationId(ids.n1),
    ])
    expect((await list(me.cookie)).items[0]?.payload).toEqual({})

    // 角标与列表**同源**：共用 store 的同一个 type 谓词，所以同为 1
    // （n2 被谓词排除；n3 的 read_at 非空、本就不计未读）。
    expect(await unreadCount(me.cookie)).toBe(1)

    // 标记已读对契约外的行是 404 且**零副作用**：库里 read_at 仍为 NULL，角标也不动。
    expect((await markRead(publicNotificationId(ids.n2), me.cookie)).status).toBe(404)
    const [dirtyTypeRow] = await db
      .select({ readAt: notifications.readAt })
      .from(notifications)
      .where(eq(notifications.id, ids.n2))
    expect(dirtyTypeRow?.readAt).toBeNull()
    expect(await unreadCount(me.cookie)).toBe(1)
  })

  test('非对象 payload 或非有限时间戳不占 LIMIT；脏引用只省略字段且计入角标', async () => {
    const me = await registerUser('10')
    // 逐个写死 id（不走 fixtureIds）：这个用例要摆 8 种形状，逐行可读比模板重要。
    const v1 = '01990007-0000-7000-8000-0000000000b1' // 正常，未读
    const v2 = '01990007-0000-7000-8000-0000000000b2' // 正常（payload 为空对象），未读
    const dJsonbString = '01990007-0000-7000-8000-0000000000c1' // payload 是 jsonb 字符串
    const dNumber = '01990007-0000-7000-8000-0000000000c2' // matchId 是数字
    const dExplicitNull = '01990007-0000-7000-8000-0000000000c3' // matchId 显式 null
    const dReadInfinity = '01990007-0000-7000-8000-0000000000c4' // read_at 非有限
    const dCreatedInfinity = '01990007-0000-7000-8000-0000000000c5' // created_at 非有限
    const vExtraKeys = '01990007-0000-7000-8000-0000000000b3' // 合法但带未知键，未读

    // 非对象/非有限时间戳的行被 SQL 排除；对象中的脏引用仍保留整条通知。
    await db.execute(sql`
      INSERT INTO notifications (id, user_id, type, payload, read_at, created_at) VALUES
        (${v1}, ${me.userId}, 'MATCH', ${jsonParam({ matchId: 'a' })}, NULL,
         ${new Date('2026-09-12T12:00:00Z')}),
        (${v2}, ${me.userId}, 'MATCH', ${jsonParam({})}, NULL,
         ${new Date('2026-09-12T11:00:00Z')}),
        (${dJsonbString}, ${me.userId}, 'MATCH', ${jsonParam('jsonb-string')}, NULL,
         ${new Date('2026-09-12T10:05:00Z')}),
        (${dNumber}, ${me.userId}, 'MATCH', ${jsonParam({ matchId: 5, listingId: v2 })}, NULL,
         ${new Date('2026-09-12T10:04:00Z')}),
        (${dExplicitNull}, ${me.userId}, 'MATCH', ${jsonParam({ matchId: null, wishId: v1 })}, NULL,
         ${new Date('2026-09-12T10:03:00Z')}),
        (${dReadInfinity}, ${me.userId}, 'MATCH', ${jsonParam({ matchId: 'x' })},
         'infinity'::timestamptz, ${new Date('2026-09-12T10:02:00Z')}),
        (${dCreatedInfinity}, ${me.userId}, 'MATCH', ${jsonParam({ matchId: 'x' })},
         NULL, 'infinity'::timestamptz),
        (${vExtraKeys}, ${me.userId}, 'MATCH',
         ${jsonParam({ matchId: 'z', extra: true, nested: { a: 1 } })}, NULL,
         ${new Date('2026-09-12T13:00:00Z')})
    `)

    // SQL 限制不可展示的行不占 LIMIT，带未知键/脏引用的对象仍可投影。
    expect((await list(me.cookie, '?limit=1')).items.map((item) => item.id)).toEqual([
      publicNotificationId(vExtraKeys),
    ])
    expect((await list(me.cookie, '?limit=2')).items.map((item) => item.id)).toEqual([
      publicNotificationId(vExtraKeys),
      publicNotificationId(v1),
    ])

    // 角标 == 列表里 `readAt === null` 的条数（同一个谓词、同一套未读定义）。
    const items = (await list(me.cookie)).items
    expect(items.map((item) => item.id)).toEqual([
      publicNotificationId(vExtraKeys),
      publicNotificationId(v1),
      publicNotificationId(v2),
      publicNotificationId(dNumber),
      publicNotificationId(dExplicitNull),
    ])
    expect(items[0]?.payload).toEqual({}) // 脏的旧 matchId 被省略，未知键仍被 strip
    expect(items[3]?.payload).toEqual({ listingId: encodePublicId(PUBLIC_ID_PREFIX.listing, v2) })
    expect(items[4]?.payload).toEqual({ wishId: encodePublicId(PUBLIC_ID_PREFIX.wish, v1) })
    const [storedDirty] = await db
      .select({ payload: notifications.payload })
      .from(notifications)
      .where(eq(notifications.id, dNumber))
    expect(storedDirty?.payload as unknown).toEqual({ matchId: 5, listingId: v2 })
    expect(await unreadCount(me.cookie)).toBe(items.filter((item) => item.readAt === null).length)
    expect(await unreadCount(me.cookie)).toBe(5)

    // payload 形状不可表示的行：标记已读 404 且**零写入**。
    expect((await markRead(publicNotificationId(dJsonbString), me.cookie)).status).toBe(404)
    const [dirtyPayloadRow] = await db
      .select({ readAt: notifications.readAt })
      .from(notifications)
      .where(eq(notifications.id, dJsonbString))
    expect(dirtyPayloadRow?.readAt).toBeNull()
    expect(await unreadCount(me.cookie)).toBe(5)
    const read = await markRead(publicNotificationId(dNumber), me.cookie)
    expect(read.status).toBe(200)
    expect(((await read.json()) as NotificationDto).payload).toEqual({
      listingId: encodePublicId(PUBLIC_ID_PREFIX.listing, v2),
    })
    expect(await unreadCount(me.cookie)).toBe(4)
  })

  test('旧 v4 通知不进入列表或角标，也不能通过公开入口标记已读', async () => {
    const me = await registerUser('11')
    const legacyId = '01990000-0000-4000-8000-0000000000ff'
    await db.execute(sql`
      INSERT INTO notifications (id, user_id, type, payload, created_at)
      VALUES (${legacyId}, ${me.userId}, 'MATCH', '{}'::jsonb, ${new Date(SAME_MOMENT)})
    `)
    expect((await list(me.cookie)).items).toEqual([])
    expect(await unreadCount(me.cookie)).toBe(0)
    expect((await markRead(legacyId, me.cookie)).status).toBe(404)
    const [row] = await db
      .select({ readAt: notifications.readAt })
      .from(notifications)
      .where(eq(notifications.id, legacyId))
    expect(row?.readAt).toBeNull()
  })

  test('version=7 但 variant 非 RFC 的通知同样不进入列表或角标', async () => {
    const me = await registerUser('12')
    const invalidVariant = '01990000-0000-7000-0000-000000000001'
    await db.execute(sql`
      INSERT INTO notifications (id, user_id, type, payload, created_at)
      VALUES (${invalidVariant}, ${me.userId}, 'MATCH', '{}'::jsonb, ${new Date(SAME_MOMENT)})
    `)
    expect((await list(me.cookie)).items).toEqual([])
    expect(await unreadCount(me.cookie)).toBe(0)
    expect((await markRead(invalidVariant, me.cookie)).status).toBe(404)
    const [row] = await db
      .select({ readAt: notifications.readAt })
      .from(notifications)
      .where(eq(notifications.id, invalidVariant))
    expect(row?.readAt).toBeNull()
  })

  test('非法 TypeID、错误前缀、裸 UUID 与不存在的通知均返回 404', async () => {
    const me = await registerUser('08')

    const malformed = await markRead('not-a-uuid', me.cookie)
    expect(malformed.status).toBe(404)
    expect(await malformed.json()).toMatchObject({ error: { code: 'NOTIFICATION_NOT_FOUND' } })

    const rawId = '01990000-0000-7000-8000-0000000000ff'
    for (const invalid of [rawId, encodePublicId(PUBLIC_ID_PREFIX.listing, rawId)]) {
      const response = await markRead(invalid, me.cookie)
      expect(response.status).toBe(404)
    }
    const unknown = await markRead(publicNotificationId(rawId), me.cookie)
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ error: { code: 'NOTIFICATION_NOT_FOUND' } })
  })
})

test('同时间戳 51 条通知可继续翻页，旧未读租赁通知可标为已读', async () => {
  const user = await registerUser('paging')
  const other = await registerUser('paging-other')
  // Fixed UUIDv7 values create a tie on created_at and a unique order on each cursor boundary.
  const orderId = '01991234-0000-7000-8000-0000000000b1'
  const oldestId = '01991234-0000-7000-8000-0000000000b0'
  await db.execute(sql`
    INSERT INTO notifications (id, user_id, type, payload, created_at, read_at)
    SELECT ('01991234-0001-7000-8000-' || lpad(to_hex(n), 12, '0'))::uuid,
           ${user.userId}, 'ACCOUNT', '{}'::jsonb,
           ${SAME_MOMENT}::timestamptz, ${SAME_MOMENT}::timestamptz
    FROM generate_series(1, 50) AS n
  `)
  await db.insert(notifications).values({
    id: oldestId,
    userId: user.userId,
    type: 'RENTAL',
    payload: jsonParam({ rentalOrderId: orderId, rentalEvent: 'ACCEPTED' }),
    createdAt: new Date(SAME_MOMENT),
  })

  const headers = { cookie: user.cookie, [RENTAL_NOTIFICATION_HEADER]: '1' }
  const first = notificationListResponseSchema.parse(
    await (await app.request(`${NOTIFICATION_ROUTES.base}?limit=50`, { headers })).json(),
  )
  expect(first.items).toHaveLength(50)
  expect(first.items.at(-1)?.id).toBe(first.nextCursor)
  const path = `${NOTIFICATION_ROUTES.base}?limit=50&cursor=${first.nextCursor}`
  const page = notificationListResponseSchema.parse(
    await (await app.request(path, { headers })).json(),
  )
  expect(page.nextCursor).toBeUndefined()
  expect(page.items).toHaveLength(1)
  const [notice] = page.items
  expect(notice?.payload.rentalOrderId).toBe(encodePublicId(PUBLIC_ID_PREFIX.rentalOrder, orderId))
  expect(notice?.readAt).toBeNull()

  const denied = await app.request(path, {
    headers: { ...headers, cookie: other.cookie },
  })
  expect(notificationListResponseSchema.parse(await denied.json()).items).toEqual([])

  const unread = async () =>
    notificationUnreadCountSchema.parse(
      await (await app.request(NOTIFICATION_ROUTES.unreadCount, { headers })).json(),
    ).unreadCount
  expect(await unread()).toBe(1)
  const read = await app.request(
    NOTIFICATION_ROUTES.markRead(encodePublicId(PUBLIC_ID_PREFIX.notification, oldestId)),
    { headers, method: 'POST' },
  )
  expect(read.status).toBe(200)
  expect(await unread()).toBe(0)
})

test('成长通知仅对声明成长能力的客户端可见、可计数和可标已读', async () => {
  const user = await registerUser('growth-capability')
  const growthId = '01991234-0000-7000-8000-0000000000c0'
  const legacyHeaders = { cookie: user.cookie, [RENTAL_NOTIFICATION_HEADER]: '1' }
  const growthHeaders = { ...legacyHeaders, [GROWTH_NOTIFICATION_HEADER]: '1' }
  await db.insert(notifications).values([
    {
      id: '01991234-0000-7000-8000-0000000000c1',
      userId: user.userId,
      type: 'ACCOUNT',
      payload: jsonParam({}),
    },
    {
      id: '01991234-0000-7000-8000-0000000000c2',
      userId: user.userId,
      type: 'RENTAL',
      payload: jsonParam({}),
    },
    {
      id: growthId,
      userId: user.userId,
      type: 'GROWTH',
      payload: jsonParam({ growthEvent: 'TIER_UP', toTier: 3 }),
    },
  ])

  const listTypes = async (headers: Record<string, string>) => {
    const response = await app.request(NOTIFICATION_ROUTES.base, { headers })
    const vary = response.headers.get('vary')
    expect(vary).toContain(GROWTH_NOTIFICATION_HEADER)
    expect(vary).toContain(RENTAL_NOTIFICATION_HEADER)
    const payload = notificationListResponseSchema.parse(await response.json())
    return payload.items.map((item) => item.type).sort()
  }
  const count = async (headers: Record<string, string>) => {
    const response = await app.request(NOTIFICATION_ROUTES.unreadCount, { headers })
    return notificationUnreadCountSchema.parse(await response.json()).unreadCount
  }
  const read = (headers: Record<string, string>) =>
    app.request(NOTIFICATION_ROUTES.markRead(publicNotificationId(growthId)), {
      method: 'POST',
      headers,
    })

  expect(await listTypes(legacyHeaders)).toEqual(['ACCOUNT', 'RENTAL'])
  expect(await count(legacyHeaders)).toBe(2)
  expect((await read(legacyHeaders)).status).toBe(404)
  expect(await listTypes(growthHeaders)).toEqual(['ACCOUNT', 'GROWTH', 'RENTAL'])
  expect(await count(growthHeaders)).toBe(3)
  expect((await read(growthHeaders)).status).toBe(200)
  expect(await count(growthHeaders)).toBe(2)
})
