import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createDb } from '@fish/db/client'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import type { ProfileModerationRecordInput } from './moderation-store'
import { decodeProfileChange } from './moderation-store'
import { createSqlProfileStore } from './store'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  throw new Error('集成测试需要 DATABASE_URL：先 bun run db:up && bun run db:migrate')
}

const migrationsFolder = Bun.fileURLToPath(
  new URL('../../../../../packages/db/src/migrations', import.meta.url),
)

/** 与 wishes store.test.ts 相同的 scratch 库模式：互不污染开发库。 */
const scratchDatabase = `fish_profile_store_test_${process.pid}`
const scratchUrl = (() => {
  const url = new URL(databaseUrl)
  url.pathname = `/${scratchDatabase}`
  return url.toString()
})()

const admin = createDb(databaseUrl)
const db = createDb(scratchUrl)
const store = createSqlProfileStore(db)

/** 机审 REVIEW 时的待审记录 fixture（provider/suggestion 取值受 DB CHECK 约束）。 */
const moderationRecord = (
  overrides: Partial<ProfileModerationRecordInput> = {},
): ProfileModerationRecordInput => ({
  machineDecision: 'REVIEW',
  decision: 'REVIEW',
  provider: 'LOCAL',
  providerRequestId: null,
  policyVersion: 'local-v1',
  suggestion: 'Review',
  label: null,
  subLabel: 'PUBLIC_EXTERNAL_CONTACT',
  score: null,
  matchedRules: ['PUBLIC_EXTERNAL_CONTACT'],
  matchedTermsMasked: [],
  ...overrides,
})

const me = '01990000-0000-7000-8000-0000000000a1'
const other = '01990000-0000-7000-8000-0000000000a2'
const listingA = '01990000-0000-7000-8000-0000000000b1'
const listingB = '01990000-0000-7000-8000-0000000000b2'
const wishA = '01990000-0000-7000-8000-0000000000d1'
const txA = '01990000-0000-7000-8000-0000000000e1' // 我是买家
const txB = '01990000-0000-7000-8000-0000000000e2' // 我是卖家

beforeAll(async () => {
  await admin.$client.unsafe(`create database "${scratchDatabase}"`)
  await migrate(db, { migrationsFolder })
  for (const uid of [me, other]) {
    await db.execute(sql`
      INSERT INTO users (id, nickname)
      VALUES (${uid}, '个人中心测试')
    `)
  }
  for (const [listingId, status] of [
    [listingA, 'ACTIVE'],
    [listingB, 'OFFLINE'], // 本人可见，但不算在售统计
  ] as const) {
    const listingNo = await reserveTestListingNo(db, listingId)
    await db.execute(sql`
      INSERT INTO listings (id, listing_no, seller_id, title, description, price_cents, category, condition, status)
      VALUES (${listingId}, ${listingNo}, ${me}, '商品', '描述', 16000, 'DIGITAL', 'GOOD', ${status})
    `)
  }
  await db.execute(sql`
    INSERT INTO wishes (id, user_id, keyword, category, budget_min_cents, budget_max_cents, status)
    VALUES (${wishA}, ${me}, '机械键盘', 'DIGITAL', 10000, 20000, 'ACTIVE')
  `)
  // 封面只认 sort_order = 0（#6 契约 §1）：listingA 有 0 号图（并额外给一张 9 号图，
  // 证明取的是 0 而不是"序号最大的"），listingB 只有 2 号图 → 只能判 null，不能顶替。
  await db.execute(sql`
    INSERT INTO listing_images (id, listing_id, object_key, sort_order) VALUES
      ('01990000-0000-7000-8000-0000000000c1', ${listingA}, 'listings/a/0.jpg', 0),
      ('01990000-0000-7000-8000-0000000000c2', ${listingA}, 'listings/a/9.jpg', 9),
      ('01990000-0000-7000-8000-0000000000c3', ${listingB}, 'listings/b/2.jpg', 2)
  `)
  // other 的商品，供"我的交易"用：txA 我买，txB 我卖
  const otherListingId = '01990000-0000-7000-8000-0000000000b3'
  const otherListingNo = await reserveTestListingNo(db, otherListingId)
  await db.execute(sql`
    INSERT INTO listings (id, listing_no, seller_id, title, description, price_cents, category, condition, status)
    VALUES (${otherListingId}, ${otherListingNo}, ${other}, '对方商品', '描述', 10000, 'DAILY', 'GOOD', 'SOLD')
  `)
  await db.execute(sql`
    INSERT INTO transactions (id, listing_id, buyer_id, seller_id, amount_cents, status, completed_at)
    VALUES
      (${txA}, '01990000-0000-7000-8000-0000000000b3', ${me}, ${other}, 10000, 'COMPLETED', now()),
      (${txB}, ${listingA}, ${other}, ${me}, 16000, 'PENDING_MEETUP', NULL)
  `)
  // #188：followingCount 只数「我关注的人」这个方向；other 关注我不进这个数。
  await db.execute(sql`
    INSERT INTO follows (id, follower_id, following_id) VALUES
      ('01990000-0000-7000-8000-0000000000f1', ${me}, ${other}),
      ('01990000-0000-7000-8000-0000000000f2', ${other}, ${me})
  `)
  /*
   * 想要数（= 该商品已建会话的买家数）：`ownListings` 是**裸 SQL** 查询，`wants` 由
   * `${listingWantsCount(sql.raw('l.id'))}` 算出来 —— 漏写或写错别名不会被类型检查发现
   * （`rowsOf` 返回 `Record<string, unknown>`），症状是卡片映射失败、商品从个人中心**静默消失**。
   * 所以这里真的插一条会话：listingA 期望 1，listingB 期望 0（两者都断言，才能区分
   * 「计数生效」与「恒返回某个常数」）。
   */
  await db.execute(sql`
    INSERT INTO conversations (id, listing_id, buyer_id, seller_id, last_message_at)
    VALUES ('01990000-0000-7000-8000-000000000071', ${listingA}, ${other}, ${me}, now())
  `)
  /*
   * 浏览量（= 最近 30 天浏览过该商品的去重人数）：同一个 `ownListings` 裸 SQL 里的
   * `${listingViewsCount(sql.raw('l.id'))}`，风险与 `wants` 一模一样（别名写错只会静默出 0）。
   * listingA 插两条**不同用户**的 DETAIL_VIEW → 期望 2；listingB 一条都没有 → 期望 0。
   */
  await db.execute(sql`
    INSERT INTO recommendation_events (id, event_id, listing_id, user_id, event_type, occurred_at)
    VALUES
      ('01990000-0000-7000-8000-000000000081', '01990000-0000-7000-8000-000000000091', ${listingA}, ${me}, 'DETAIL_VIEW', now()),
      ('01990000-0000-7000-8000-000000000082', '01990000-0000-7000-8000-000000000092', ${listingA}, ${other}, 'DETAIL_VIEW', now())
  `)
})

afterAll(async () => {
  await db.$client.close()
  await admin.$client.unsafe(`drop database if exists "${scratchDatabase}" with (force)`)
  await admin.$client.close()
})

describe('profile store (integration)', () => {
  test('stats counts only ACTIVE listings/wishes and COMPLETED transactions (两角色合并)', async () => {
    const stats = await store.stats(me)
    expect(stats).toEqual({
      activeListings: 1, // listingA ACTIVE；listingB OFFLINE 不计
      activeWishes: 1,
      completedTransactions: 1, // txA COMPLETED；txB PENDING 不计
      followingCount: 1, // 我关注 other；反向那条（other 关注我）不计
    })
  })

  test('ownListings returns own listings in any status, newest first, with cover', async () => {
    const rows = await store.ownListings(me, 100)
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => /^[1-9][0-9]{11}$/.test(row.listingNo.toString()))).toBe(true)
    expect(rows[0]?.status).toBe('OFFLINE') // listingB 后插 → 时间倒序在前
    // listingB 只有 2 号图 → 封面判 null；listingA 有 0 号图 → 取 0 号（不是序号最大的那张）
    expect(rows[0]?.coverObjectKey).toBeNull()
    expect(rows[1]?.coverObjectKey).toBe('listings/a/0.jpg')
    // #191：卡片卖家公开子集随 JOIN users 带出——本人视角的卖家就是查看者自己。
    expect(rows[0]?.seller).toEqual({
      id: me,
      nickname: '个人中心测试',
      avatarUrl: null,
      authStatus: 'UNVERIFIED',
      pass: { tier: 1, avatarFrame: 'frame_lv1', featuredSeller: false },
    })
    // 想要数（已建会话的买家数）：listingA 有 1 条会话、listingB 没有 → 0。
    // 两个值都要断言：只断 listingA 的话，「恒等于某个常数」的实现也能过。
    expect(rows[0]?.wants).toBe(0) // rows[0] 是 listingB（时间倒序在前）
    expect(rows[1]?.wants).toBe(1)
    // 浏览量（近 30 天去重浏览人数）：listingA 两个不同用户各看过一次 → 2，listingB 没人看过 → 0。
    // 同样两个值都断，理由同上。
    expect(rows[0]?.views).toBe(0)
    expect(rows[1]?.views).toBe(2)
  })

  test('ownListings does not include other users listings (只返回本人可见数据)', async () => {
    const rows = await store.ownListings(other, 100)
    expect(rows.map((row) => row.id)).toEqual(['01990000-0000-7000-8000-0000000000b3'])
  })

  test('ownWishes returns own wishes with matchCount', async () => {
    const rows = await store.ownWishes(me, 100)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.match_count).toBe(0)
  })

  test('预算为 NULL 的愿望（seed 形状）仍然可见，预算按 #7 同口径归一为 0', async () => {
    // 与 seed 的 wishKeyboard 完全同形：category 有值、budget_min_cents 为 NULL、budget_max 有值。
    // 该 shape 在 DB 层合法（#2 为 #8 预留「不限预算」），#7 的 /wishes 也看得见它
    // （wishes/store.ts 用 Number(null) → 0 归一），所以 profile 不能把它藏起来：
    // 否则同一个用户的「我的愿望」在两个接口里给出相反的条数。
    await db.execute(sql`
      INSERT INTO wishes (id, user_id, keyword, category, budget_min_cents, budget_max_cents, status)
      VALUES ('01990000-0000-7000-8000-0000000000d2', ${me}, '键盘', 'DIGITAL', NULL, 20000, 'ACTIVE')
    `)
    const rows = await store.ownWishes(me, 100)
    expect(rows.map((row) => row.id)).toEqual(['01990000-0000-7000-8000-0000000000d2', wishA])
    const seedShape = rows.find((row) => row.id === '01990000-0000-7000-8000-0000000000d2')
    expect(seedShape?.budget_min_cents).toBe(0) // Number(null) → 0，与 #7 读模型逐字一致
    expect(seedShape?.budget_max_cents).toBe(20000)
  })

  test('stats().activeWishes 与可见愿望列表口径一致（含预算为 NULL 的愿望）', async () => {
    // 上一条用例插入了 seed 形状的 ACTIVE 愿望：它既然在列表里，就必须也进统计，
    // 否则个人中心会显示「愿望 N」而列表条数对不上。断言的是不变量本身。
    const stats = await store.stats(me)
    const rows = await store.ownWishes(me, 100)
    expect(rows.filter((row) => row.status === 'ACTIVE')).toHaveLength(stats.activeWishes)
    expect(stats.activeWishes).toBe(2)
  })

  test('ownTransactions merges buying and selling; buyer_id distinguishes the role', async () => {
    const rows = await store.ownTransactions(me, 100)
    expect(rows).toHaveLength(2)
    const byId = new Map(rows.map((row) => [row.id, row]))
    expect(byId.get(txA)?.buyerId).toBe(me) // 我买
    expect(byId.get(txB)?.buyerId).toBe(other) // 我卖
    // 内嵌摘要：商品 join 必中（FK）；counterpart 按查看者视角解析
    const txARow = byId.get(txA)
    expect(txARow?.listing).toMatchObject({ title: expect.any(String) })
    expect(txARow?.counterpart?.id).toBe(other) // 我买 → 对方是卖家 other
    expect(byId.get(txB)?.counterpart?.id).toBe(other) // 我卖 → 对方是买家 other
  })

  test('limit caps each list', async () => {
    expect(await store.ownListings(me, 1)).toHaveLength(1)
    expect(await store.ownTransactions(me, 1)).toHaveLength(1)
  })

  test('交易摘要的封面只认 sort_order = 0，缺 0 号图时返回 null 而不顶替', async () => {
    // 脏数据形状：商品只有 sort_order = 1 的图片、没有 0 号（#6 契约 §1：0 才是封面）。
    // 放在最后一个用例：它的插入不干扰前面那些列表/统计条数的断言。
    const noCoverId = '01990000-0000-7000-8000-0000000000b4'
    const noCoverNo = await reserveTestListingNo(db, noCoverId)
    await db.execute(sql`
      INSERT INTO listings (id, listing_no, seller_id, title, description, price_cents, category, condition, status)
      VALUES (${noCoverId}, ${noCoverNo}, ${other}, '无封面商品', '描述', 10000, 'DAILY', 'GOOD', 'SOLD')
    `)
    await db.execute(sql`
      INSERT INTO listing_images (id, listing_id, object_key, sort_order)
      VALUES ('01990000-0000-7000-8000-0000000000f1', '01990000-0000-7000-8000-0000000000b4', 'listings/b4/1.jpg', 1)
    `)
    await db.execute(sql`
      INSERT INTO transactions (id, listing_id, buyer_id, seller_id, amount_cents, status, completed_at)
      VALUES ('01990000-0000-7000-8000-0000000000e3', '01990000-0000-7000-8000-0000000000b4', ${me}, ${other}, 10000, 'COMPLETED', now())
    `)

    const rows = await store.ownTransactions(me, 100)
    const row = rows.find((item) => item.id === '01990000-0000-7000-8000-0000000000e3')
    expect(row?.listing?.coverObjectKey).toBeNull()
  })

  test('applyProfileChange 只改传入的列并真的落库（#86 B）', async () => {
    // 本域唯一的公开值写操作，service.test.ts 用的是 fake store —— 真库 SQL 只有这里会执行。
    const renamed = await store.applyProfileChange(
      me,
      { nickname: '改过的昵称' },
      {
        supersedePending: false,
      },
    )
    expect(renamed?.nickname).toBe('改过的昵称')
    expect(renamed?.avatarUrl).toBeNull() // 没传的列不动

    const objectKey = `listings/${me}/01990000-0000-7000-8000-0000000000f2.jpg`
    const avatarUrl = `http://localhost:9000/fish/${objectKey}`
    const withAvatar = await store.applyProfileChange(
      me,
      { avatarUrl },
      { supersedePending: false },
    )
    expect(withAvatar?.avatarUrl).toBe(avatarUrl)
    expect(withAvatar?.nickname).toBe('改过的昵称') // 上一次的改动保留（partial patch）

    // 回读：确认是 UPDATE 落库，而不是只改了内存里的行
    const readBack = await db.execute<{ nickname: string; avatar_url: string | null }>(
      sql`SELECT nickname, avatar_url FROM users WHERE id = ${me}`,
    )
    expect(readBack[0]?.nickname).toBe('改过的昵称')
    expect(readBack[0]?.avatar_url).toBe(avatarUrl)

    // 行不存在（认证与写入之间账号被删）→ null，由 service 决定怎么报
    expect(
      await store.applyProfileChange(
        '01990000-0000-7000-8000-0000000000ff',
        { nickname: '无此人' },
        { supersedePending: false },
      ),
    ).toBeNull()
  })
})

/*
 * #694 M5：待审资料的库层语义。公开值只落 users，待审快照落
 * profile_moderation_records —— 这两条断言合起来才证明「REVIEW 期间新值不可见」
 * 不是靠各处读路径过滤，而是结构上就没写进公开列。
 */
describe('profile store: 待审资料与公开值切换（#694 M5）', () => {
  test('queuePendingProfileChange 不动 users；重复提交整体替换旧待审', async () => {
    const uid = '01990000-0000-7000-8000-0000000000a3'
    await db.execute(sql`
      INSERT INTO users (id, nickname, signature) VALUES (${uid}, '原昵称', '原签名')
    `)

    const queued = await store.queuePendingProfileChange(
      uid,
      { nickname: '待审昵称', signature: null },
      moderationRecord(),
    )
    expect(decodeProfileChange(queued?.payload)).toEqual({ nickname: '待审昵称', signature: null })
    // 裸 SQL 的时间戳回来是 string，直接在对外视图里调 toISOString 会炸；这里钉住归一化。
    expect(queued?.submittedAt).toBeInstanceOf(Date)
    expect(decodeProfileChange((await store.findPendingProfileChange(uid))?.payload)).toEqual({
      nickname: '待审昵称',
      signature: null,
    })

    // 旧公开值原样保留：待审值没有进 users，任何公开投射都不可能看到它。
    const users = await db.execute<{ nickname: string; signature: string | null }>(
      sql`SELECT nickname, signature FROM users WHERE id = ${uid}`,
    )
    expect(users[0]?.nickname).toBe('原昵称')
    expect(users[0]?.signature).toBe('原签名')

    // 同一用户再提交：整体替换旧待审（部分唯一索引 + 先删后插），不会出现两份待审。
    await store.queuePendingProfileChange(uid, { signature: '新的待审签名' }, moderationRecord())
    expect(decodeProfileChange((await store.findPendingProfileChange(uid))?.payload)).toEqual({
      signature: '新的待审签名',
    })
    const pendingCount = await db.execute<{ count: number }>(sql`
      SELECT count(*)::int AS count FROM profile_moderation_records
      WHERE user_id = ${uid} AND status = 'PENDING'
    `)
    expect(pendingCount[0]?.count).toBe(1)

    // 行不存在 → null（认证与写入之间账号被删）
    expect(
      await store.queuePendingProfileChange(
        '01990000-0000-7000-8000-0000000000ff',
        { nickname: '无此人' },
        moderationRecord(),
      ),
    ).toBeNull()
  })

  test('applyProfileChange 的 supersedePending 控制是否取代更早的待审', async () => {
    const uid = '01990000-0000-7000-8000-0000000000a4'
    await db.execute(sql`INSERT INTO users (id, nickname) VALUES (${uid}, '原昵称')`)
    await store.queuePendingProfileChange(uid, { nickname: '待审昵称' }, moderationRecord())

    // 只改头像：不构成「文本已过审」，不能顺手撤掉用户的待审昵称。
    await store.applyProfileChange(
      uid,
      { avatarUrl: 'https://cdn.test/a.jpg' },
      {
        supersedePending: false,
      },
    )
    expect(decodeProfileChange((await store.findPendingProfileChange(uid))?.payload)).toEqual({
      nickname: '待审昵称',
    })

    // 文本过审直接生效：更早的待审被本次提交取代（否则队列里留一条永远不生效的旧值）。
    const applied = await store.applyProfileChange(
      uid,
      { nickname: '新昵称' },
      {
        supersedePending: true,
      },
    )
    expect(applied?.nickname).toBe('新昵称')
    expect(await store.findPendingProfileChange(uid)).toBeNull()
  })
})
