import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createDb } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { listings } from '@fish/db/schema/listings'
import { notifications } from '@fish/db/schema/notifications'
import {
  rentalOrderEvents,
  rentalOrderReminders,
  rentalOrders,
} from '@fish/db/schema/rental-orders'
import { users } from '@fish/db/schema/users'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { and, eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import { expireStaleRentalRequests, sendDueRentalReminders } from './rental-expiry'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  throw new Error('集成测试需要 DATABASE_URL：先 bun run db:up && bun run db:migrate')
}

/**
 * 独立 scratch 库（与 `view-history/cleanup.test.ts` 等同批测试同手法）。
 *
 * 不共用开发库：过期扫描与提醒都是**跨全表**的扫描（候选集按状态与时间取，不按测试种子过滤），
 * 共用库时开发数据会混进断言。scratch 库每轮从零迁移，也让「本单的新迁移能否应用」顺带被验证。
 */
const scratchName = `fish_rental_expiry_test_${process.pid}`
const scratchUrl = new URL(databaseUrl)
scratchUrl.pathname = `/${scratchName}`
const admin = createDb(databaseUrl)
const db = createDb(scratchUrl.toString())
const migrationsFolder = Bun.fileURLToPath(
  new URL('../../../../packages/db/src/migrations', import.meta.url),
)

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

beforeAll(async () => {
  await admin.$client.unsafe(`drop database if exists "${scratchName}" with (force)`)
  await admin.$client.unsafe(`create database "${scratchName}"`)
  await migrate(db, { migrationsFolder })
})

afterAll(async () => {
  await db.$client.close()
  await admin.$client.unsafe(`drop database if exists "${scratchName}" with (force)`)
  await admin.$client.close()
})

async function seedUser(nickname: string, accountStatus: 'ACTIVE' | 'DELETED' = 'ACTIVE') {
  const id = newId()
  await db.insert(users).values({ id, nickname, accountStatus })
  return id
}

/** 上海自然日的 `YYYY-MM-DD`，与实现同口径（UTC+8 无夏令时）。 */
function shanghaiToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * HOUR_MS).toISOString().slice(0, 10)
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10)
}

/**
 * 建一张订单。`days` 是租期天数，`startOffsetDays` 相对「今天」的偏移（负 = 已经开始）。
 *
 * `rentCents` 必须满足 DB 的 `rental_orders_amounts`：日租价 × (end - start)。
 */
async function seedOrder(input: {
  status: 'REQUESTED' | 'ACCEPTED' | 'IN_USE' | 'COMPLETED' | 'EXPIRED'
  startOffsetDays?: number
  days?: number
  expiresInMs?: number
  pickedUp?: boolean
  returned?: boolean
}): Promise<{ orderId: string; ownerId: string; renterId: string }> {
  const ownerId = await seedUser('到期提醒出租人')
  const renterId = await seedUser('到期提醒承租人')
  const listingId = newId()
  await db.insert(listings).values({
    id: listingId,
    listingNo: await reserveTestListingNo(db, listingId),
    sellerId: ownerId,
    title: '到期提醒测试出租',
    description: '提醒任务测试夹具',
    priceCents: 1000,
    category: 'DIGITAL',
    condition: 'GOOD',
    status: 'ACTIVE',
    moderationStatus: 'APPROVED',
    listingType: 'RENTAL',
  })

  const days = input.days ?? 3
  const startDate = addDays(shanghaiToday(), input.startOffsetDays ?? 0)
  const endDateExclusive = addDays(startDate, days)
  const now = new Date()
  const expiresAt = new Date(now.getTime() + (input.expiresInMs ?? HOUR_MS))
  /*
   * `rental_orders_expiry` 要求 `expires_at > created_at`。夹具里要让 expiresAt 落在**过去**
   * （模拟已过期的申请），所以 createdAt 也必须跟着往前挪，否则构造出的行本身就违反约束。
   */
  const createdAt = new Date(Math.min(now.getTime(), expiresAt.getTime()) - HOUR_MS)
  const orderId = newId()
  await db.insert(rentalOrders).values({
    id: orderId,
    listingId,
    ownerId,
    renterId,
    clientRequestId: newId(),
    requestedTermsVersion: 1,
    status: input.status,
    startDate,
    endDateExclusive,
    titleSnapshot: '到期提醒',
    termsVersion: 1,
    dailyPriceCents: 1000,
    rentCents: 1000 * days,
    depositCents: 0,
    rules: null,
    minDays: 1,
    maxDays: 90,
    createdAt,
    expiresAt,
    // 提醒只看「已取物、未归还」，两个事实由 helper 一起给，避免调用方漏一个。
    firstPickupConfirmedAt: input.pickedUp ? new Date(now.getTime() - DAY_MS) : null,
    // `rental_orders_handover_chronology` 要求 returnStartedAt >= firstPickupConfirmedAt
    // 且 returnedAt 必须在 returnStartedAt 之后 —— 已归还的单要把中间那个时刻一起给。
    returnStartedAt: input.returned ? new Date(now.getTime() - HOUR_MS) : null,
    returnedAt: input.returned ? now : null,
    acceptedAt: input.status === 'REQUESTED' ? null : now,
  })
  return { orderId, ownerId, renterId }
}

async function orderStatus(orderId: string): Promise<string> {
  const [row] = await db
    .select({ status: rentalOrders.status })
    .from(rentalOrders)
    .where(eq(rentalOrders.id, orderId))
  if (!row) throw new Error('订单不存在')
  return row.status
}

async function eventsOf(orderId: string): Promise<string[]> {
  const rows = await db
    .select({ type: rentalOrderEvents.type })
    .from(rentalOrderEvents)
    .where(eq(rentalOrderEvents.orderId, orderId))
  return rows.map((row) => row.type)
}

async function remindersOf(orderId: string) {
  return db
    .select()
    .from(rentalOrderReminders)
    .where(eq(rentalOrderReminders.orderId, orderId))
    .orderBy(rentalOrderReminders.recipientId)
}

async function notificationCountOf(userId: string): Promise<number> {
  return db.$count(notifications, eq(notifications.userId, userId))
}

describe('过期申请补扫（#711）', () => {
  test('已过期的 REQUESTED 单落 EXPIRED 并写一条事件', async () => {
    const { orderId } = await seedOrder({ status: 'REQUESTED', expiresInMs: -HOUR_MS })

    const result = await expireStaleRentalRequests({ db, limit: 1_000 })

    expect(await orderStatus(orderId)).toBe('EXPIRED')
    expect(await eventsOf(orderId)).toEqual(['EXPIRED'])
    expect(result.expired).toBeGreaterThanOrEqual(1)
  })

  test('未到期的 REQUESTED 单不动', async () => {
    const { orderId } = await seedOrder({ status: 'REQUESTED', expiresInMs: DAY_MS })

    await expireStaleRentalRequests({ db, limit: 1_000 })

    expect(await orderStatus(orderId)).toBe('REQUESTED')
    expect(await eventsOf(orderId)).toEqual([])
  })

  test('已接单 / 已取物 / 已完成 / 已过期的单都不会被 Worker 改动', async () => {
    const accepted = await seedOrder({ status: 'ACCEPTED', expiresInMs: -HOUR_MS })
    const inUse = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: -1,
      expiresInMs: -HOUR_MS,
      pickedUp: true,
    })
    const completed = await seedOrder({
      status: 'COMPLETED',
      startOffsetDays: -5,
      expiresInMs: -HOUR_MS,
      pickedUp: true,
      returned: true,
    })

    await expireStaleRentalRequests({ db, limit: 1_000 })

    // 票面「已交付单不会被 Worker 自动取消」：无论 expires_at 多旧，非 REQUESTED 一律不动。
    expect(await orderStatus(accepted.orderId)).toBe('ACCEPTED')
    expect(await orderStatus(inUse.orderId)).toBe('IN_USE')
    expect(await orderStatus(completed.orderId)).toBe('COMPLETED')
    expect(await eventsOf(accepted.orderId)).toEqual([])
    expect(await eventsOf(inUse.orderId)).toEqual([])
    expect(await eventsOf(completed.orderId)).toEqual([])
  })

  test('重复扫描不重复写事件（第二轮候选集已不含该行，事件仍只有一条）', async () => {
    const { orderId } = await seedOrder({ status: 'REQUESTED', expiresInMs: -HOUR_MS })

    await expireStaleRentalRequests({ db, limit: 1_000 })
    await expireStaleRentalRequests({ db, limit: 1_000 })

    expect(await orderStatus(orderId)).toBe('EXPIRED')
    expect(await eventsOf(orderId)).toEqual(['EXPIRED'])
  })

  test('并发两轮同时扫同一单：状态只迁移一次，事件只一条', async () => {
    const { orderId } = await seedOrder({ status: 'REQUESTED', expiresInMs: -HOUR_MS })

    await Promise.all([
      expireStaleRentalRequests({ db, limit: 1_000 }),
      expireStaleRentalRequests({ db, limit: 1_000 }),
    ])

    expect(await orderStatus(orderId)).toBe('EXPIRED')
    // 两条 EXPIRED 事件会让用户收到两次「已过期」。
    expect(await eventsOf(orderId)).toEqual(['EXPIRED'])
  })
})

describe('到期 / 逾期提醒（#711）', () => {
  test('最后租用日当天发 RETURN_DUE，双方各一条', async () => {
    // 租期今天开始、共 1 天 → 最后租用日就是今天。
    const { orderId, ownerId, renterId } = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: 0,
      days: 1,
      pickedUp: true,
    })

    const result = await sendDueRentalReminders({ db, limit: 1_000 })

    const rows = await remindersOf(orderId)
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map((row) => row.recipientId))).toEqual(new Set([ownerId, renterId]))
    expect(rows.every((row) => row.kind === 'RETURN_DUE')).toBe(true)
    expect(rows.every((row) => row.reminderDate === shanghaiToday())).toBe(true)
    expect(await notificationCountOf(ownerId)).toBe(1)
    expect(await notificationCountOf(renterId)).toBe(1)
    expect(result.reminded).toBeGreaterThanOrEqual(2)
  })

  test('重跑同一自然日不重复提醒（台账已存在 → skipped，通知不增）', async () => {
    const { orderId, ownerId, renterId } = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: 0,
      days: 1,
      pickedUp: true,
    })

    await sendDueRentalReminders({ db, limit: 1_000 })
    const second = await sendDueRentalReminders({ db, limit: 1_000 })

    expect(await remindersOf(orderId)).toHaveLength(2)
    expect(await notificationCountOf(ownerId)).toBe(1)
    expect(await notificationCountOf(renterId)).toBe(1)
    expect(second.skipped).toBeGreaterThanOrEqual(2)
  })

  test('已过最后租用日发 RETURN_OVERDUE（与 RETURN_DUE 分属不同 kind）', async () => {
    // 三天前开始、租 2 天 → 最后租用日是前天，今天已是逾期。
    const { orderId } = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: -3,
      days: 2,
      pickedUp: true,
    })

    await sendDueRentalReminders({ db, limit: 1_000 })

    const rows = await remindersOf(orderId)
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.kind === 'RETURN_OVERDUE')).toBe(true)
  })

  test('未取物的 ACCEPTED 单不发提醒（东西还在出租人手上）', async () => {
    const { orderId } = await seedOrder({
      status: 'ACCEPTED',
      startOffsetDays: -3,
      days: 1,
      pickedUp: false,
    })

    await sendDueRentalReminders({ db, limit: 1_000 })

    expect(await remindersOf(orderId)).toHaveLength(0)
  })

  test('已归还的单不发提醒', async () => {
    const { orderId } = await seedOrder({
      status: 'COMPLETED',
      startOffsetDays: -5,
      days: 2,
      pickedUp: true,
      returned: true,
    })

    await sendDueRentalReminders({ db, limit: 1_000 })

    expect(await remindersOf(orderId)).toHaveLength(0)
  })

  test('未到期的单不发提醒', async () => {
    const { orderId } = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: 0,
      days: 30,
      pickedUp: true,
    })

    await sendDueRentalReminders({ db, limit: 1_000 })

    expect(await remindersOf(orderId)).toHaveLength(0)
  })

  test('已注销账号不再是收件人（另一方仍收到）', async () => {
    const { orderId, ownerId, renterId } = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: 0,
      days: 1,
      pickedUp: true,
    })
    await db.update(users).set({ accountStatus: 'DELETED' }).where(eq(users.id, renterId))

    await sendDueRentalReminders({ db, limit: 1_000 })

    const rows = await remindersOf(orderId)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.recipientId).toBe(ownerId)
    expect(await notificationCountOf(renterId)).toBe(0)
  })

  test('并发两轮同时提醒：台账唯一约束保证每方只一条通知', async () => {
    const { orderId, ownerId, renterId } = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: 0,
      days: 1,
      pickedUp: true,
    })

    await Promise.all([
      sendDueRentalReminders({ db, limit: 1_000 }),
      sendDueRentalReminders({ db, limit: 1_000 }),
    ])

    // 台账先行、通知同事务：并发下第二个事务的 INSERT 命中唯一约束，整笔事务不写通知。
    expect(await remindersOf(orderId)).toHaveLength(2)
    expect(await notificationCountOf(ownerId)).toBe(1)
    expect(await notificationCountOf(renterId)).toBe(1)
  })

  test('提醒通知的 payload 是裸 UUID + rentalReminder，且不带 rentalEvent', async () => {
    const { orderId, ownerId } = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: 0,
      days: 1,
      pickedUp: true,
    })

    await sendDueRentalReminders({ db, limit: 1_000 })

    const [row] = await db
      .select({ payload: notifications.payload })
      .from(notifications)
      .where(and(eq(notifications.userId, ownerId), eq(notifications.type, 'RENTAL')))
    expect(row?.payload).toEqual(
      expect.objectContaining({ rentalOrderId: orderId, rentalReminder: 'RETURN_DUE' }),
    )
    // 端上按这两个字段区分「里程碑卡」与「提醒」，混在一行会让提醒被渲染成系统卡。
    expect(row?.payload && 'rentalEvent' in row.payload).toBe(false)
  })
})

describe('提醒台账的结构约束（#711）', () => {
  test('同一单 + 类型 + 日期 + 收件人插两次，第二条被唯一约束吞掉', async () => {
    const { orderId, ownerId } = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: 0,
      days: 1,
      pickedUp: true,
    })
    const values = {
      orderId,
      kind: 'RETURN_DUE' as const,
      reminderDate: shanghaiToday(),
      recipientId: ownerId,
    }
    const first = await db
      .insert(rentalOrderReminders)
      .values({ id: newId(), ...values })
      .onConflictDoNothing()
      .returning({ id: rentalOrderReminders.id })
    const second = await db
      .insert(rentalOrderReminders)
      .values({ id: newId(), ...values })
      .onConflictDoNothing()
      .returning({ id: rentalOrderReminders.id })

    expect(first).toHaveLength(1)
    expect(second).toHaveLength(0)
  })

  test('房东与租客各占一行（同一单同一天同类型可以有两行）', async () => {
    const { orderId, ownerId, renterId } = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: 0,
      days: 1,
      pickedUp: true,
    })
    for (const recipientId of [ownerId, renterId]) {
      await db.insert(rentalOrderReminders).values({
        id: newId(),
        orderId,
        kind: 'RETURN_DUE',
        reminderDate: shanghaiToday(),
        recipientId,
      })
    }
    expect(await remindersOf(orderId)).toHaveLength(2)
  })

  test('删除订单时台账级联清理（不留孤儿行卡住外键）', async () => {
    const { orderId, ownerId } = await seedOrder({
      status: 'IN_USE',
      startOffsetDays: 0,
      days: 1,
      pickedUp: true,
    })
    await db.insert(rentalOrderReminders).values({
      id: newId(),
      orderId,
      kind: 'RETURN_DUE',
      reminderDate: shanghaiToday(),
      recipientId: ownerId,
    })

    await db.execute(sql`DELETE FROM rental_orders WHERE id = ${orderId}`)

    expect(await db.$count(rentalOrderReminders, eq(rentalOrderReminders.orderId, orderId))).toBe(0)
  })
})
