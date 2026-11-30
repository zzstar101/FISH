import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { createDb } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { listingImageDeletions } from '@fish/db/schema/listing-image-deletions'
import { listingImages, listings } from '@fish/db/schema/listings'
import { users } from '@fish/db/schema/users'
import { reserveTestListingNo } from '@fish/db/testing/listing-no'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, eq, inArray, isNull, like } from 'drizzle-orm'
import type { WorkerMediaStorage } from '../media-storage'
import { CDN_PURGE_RETRY_DELAY_MS, cleanupRemovedListingImages } from './listing-image-cleanup'

// 与 #322 文本侧同一约定：没有 DATABASE_URL 就明确失败，而不是静默跳过。
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  throw new Error('集成测试需要 DATABASE_URL：先 bun run db:up && bun run db:migrate')
}

const db = createDb(databaseUrl)

/**
 * 用"过去的 now"把本文件的行与真实时间线隔开：回收取的是**全表**里 `removed_at <= cutoff` 的行，
 * 而本文件造的键用独一无二的前缀、其它行的 `removed_at` 都在当下之后，所以只有本文件的行会到期，
 * `scanned` / `deleted` 才能断言成精确值。
 */
const NOW = new Date('2020-01-01T00:00:00.000Z')

/** 一小时 = 默认保留期（24h）的一部分，用来构造"已到期 / 未到期"。 */
const HOUR_MS = 60 * 60 * 1000

function removedAt(hoursAgo: number): Date {
  return new Date(NOW.getTime() - hoursAgo * HOUR_MS)
}

const KEY_PREFIX = 'listings/cleanup-test-'
let seq = 0

function makeKey(label: string): string {
  return `${KEY_PREFIX}${label}-${seq++}/img.jpg`
}

/**
 * 公开键必须满足 `isPublicListingKey`：`listings/{usr_…}/{med_…}.jpg`，两段都是规范 UUIDv7。
 * 与 `makeKey`（非公开形状）分开，才能验证"只刷公开前缀"（#509）。
 */
const createdPublicKeys: string[] = []

function makePublicKey(): string {
  const key = `listings/${encodePublicId(PUBLIC_ID_PREFIX.user, newId())}/${encodePublicId(
    PUBLIC_ID_PREFIX.media,
    newId(),
  )}.jpg`
  createdPublicKeys.push(key)
  return key
}

/** 公开图被回收时派生缩略图也一起刷新（#620 × #509）。 */
function thumbOf(key: string): string {
  return key.replace(/\.jpg$/, '-thumb.webp')
}

/** 临时收走 `console.error`：既断言"失败只记日志"，也不把预期内的错误刷进测试输出。 */
async function captureConsoleError<T>(
  run: () => Promise<T>,
): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => {
    lines.push(args.join(' '))
  }
  try {
    return { result: await run(), lines }
  } finally {
    console.error = originalError
  }
}

const createdUserIds: string[] = []

async function createUser(): Promise<string> {
  const rows = await db
    .insert(users)
    .values({
      nickname: '集成测试',
    })
    .returning({ id: users.id })
  const row = rows[0]
  if (!row) throw new Error('insert users 未返回行')
  createdUserIds.push(row.id)
  return row.id
}

async function createListing(sellerId: string): Promise<string> {
  const id = newId()
  await db.insert(listings).values({
    id,
    listingNo: await reserveTestListingNo(db, id),
    sellerId,
    title: '图片清理集成测试商品',
    description: '集成测试',
    priceCents: 100,
    category: 'OTHER',
    condition: 'GOOD',
  })
  return id
}

/** 直接把键挂到某条商品上（回收的引用判据只看 `listing_images.object_key`）。 */
async function referenceKey(listingId: string, objectKey: string, sortOrder = 0): Promise<void> {
  await db.insert(listingImages).values({ listingId, objectKey, sortOrder })
}

/** 直接登记一条待删行，`removed_at` 由用例控制（写路径的登记用的是 DB now()，测试要造过期行）。 */
async function registerDeletion(objectKey: string, at: Date): Promise<void> {
  await db.insert(listingImageDeletions).values({ objectKey, removedAt: at })
}

function deletionRowCount(objectKey: string): Promise<number> {
  return db.$count(listingImageDeletions, eq(listingImageDeletions.objectKey, objectKey))
}

/**
 * 记录 `deleteObject` 的调用，并在**调用那一刻**回查台账，作为"对象先于行删除"的证据：
 * 实现若先把行删了，这里会记录到 `rowPresent=false`。
 */
function recordingStorage(log: string[]): WorkerMediaStorage {
  return {
    async readBytes() {
      return null
    },
    async deleteObject(key) {
      const present = await db.$count(
        listingImageDeletions,
        eq(listingImageDeletions.objectKey, key),
      )
      log.push(`deleteObject:${key}:rowPresent=${present > 0}`)
    },
  }
}

afterEach(async () => {
  // 只清本文件命名空间的对象与用户；键前缀独一无二，不会碰别人的数据。
  await db
    .delete(listingImageDeletions)
    .where(like(listingImageDeletions.objectKey, `${KEY_PREFIX}%`))
  if (createdPublicKeys.length > 0) {
    await db
      .delete(listingImageDeletions)
      .where(inArray(listingImageDeletions.objectKey, createdPublicKeys))
    createdPublicKeys.length = 0
  }
  if (createdUserIds.length > 0) {
    const owned = await db
      .select({ id: listings.id })
      .from(listings)
      .where(inArray(listings.sellerId, createdUserIds))
    if (owned.length > 0) {
      // listing_images 随 listings 级联（见 deleteListingAtomic 的口径）。
      await db.delete(listings).where(
        inArray(
          listings.id,
          owned.map((row) => row.id),
        ),
      )
    }
    await db.delete(users).where(inArray(users.id, createdUserIds))
    createdUserIds.length = 0
  }
})

afterAll(async () => {
  await db
    .delete(listingImageDeletions)
    .where(like(listingImageDeletions.objectKey, `${KEY_PREFIX}%`))
  await db.$client.close()
})

describe('cleanupRemovedListingImages', () => {
  test('到期行：先删对象再删台账行', async () => {
    const key = makeKey('due')
    await registerDeletion(key, removedAt(30))

    const log: string[] = []
    const result = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage(log),
      now: NOW,
    })

    expect(result).toEqual({ scanned: 1, deleted: 1, failed: 0 })
    // rowPresent=true 只在"先删对象"的实现下成立：顺序一旦反了，这里会是 false。
    expect(log).toEqual([`deleteObject:${key}:rowPresent=true`])
    expect(await deletionRowCount(key)).toBe(0)
  })

  test('到期行连同派生的缩略图对象一起回收（#620）', async () => {
    const sellerId = await createUser()
    const key = `listings/${encodePublicId(PUBLIC_ID_PREFIX.user, sellerId)}/${encodePublicId(
      PUBLIC_ID_PREFIX.media,
      newId(),
    )}.jpg`
    await registerDeletion(key, removedAt(30))

    const log: string[] = []
    const result = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage(log),
      now: NOW,
    })

    expect(result).toEqual({ scanned: 1, deleted: 1, failed: 0 })
    // 缩略图不在台账里（它是原图键的派生对象），先删缩略图、再删原图与台账行。
    expect(log).toEqual([
      `deleteObject:${key.slice(0, -4)}-thumb.webp:rowPresent=false`,
      `deleteObject:${key}:rowPresent=true`,
    ])
  })

  test('未到期的待删行原样保留', async () => {
    const key = makeKey('not-due')
    // 保留期默认 24h，2 小时前摘除的键还没到期。
    await registerDeletion(key, removedAt(2))

    const log: string[] = []
    const result = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage(log),
      now: NOW,
    })

    expect(result).toEqual({ scanned: 0, deleted: 0, failed: 0 })
    expect(log).toEqual([])
    expect(await deletionRowCount(key)).toBe(1)
  })

  test('同一键仍被多条商品引用时不进入候选集，台账行保留', async () => {
    const sellerId = await createUser()
    const first = await createListing(sellerId)
    const second = await createListing(sellerId)
    const key = makeKey('shared')
    // 两条商品都还引用着这把键 —— 一条商品摘除了它并不能说明它没人在用。
    await referenceKey(first, key)
    await referenceKey(second, key)
    await registerDeletion(key, removedAt(30))

    const log: string[] = []
    const result = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage(log),
      now: NOW,
    })

    // 仍被引用的键被查询的相关 NOT EXISTS 排除在候选集之外：既不删对象，也不占住批次头部
    // （若取回后再跳过，它会永久排在 `removed_at` 最前，累计到批次上限后真正可回收的行就扫不到了）。
    expect(result).toEqual({ scanned: 0, deleted: 0, failed: 0 })
    expect(log).toEqual([])
    // 台账行保留：该键今后真的被摘除时，写路径会刷新 removed_at 重新起算保留期。
    expect(await deletionRowCount(key)).toBe(1)
  })

  test('仍被引用的旧行不占住批次头部：可回收的行照样被处理（limit=1）', async () => {
    const sellerId = await createUser()
    const listingId = await createListing(sellerId)
    // `blocked` 仍被引用且 removed_at 最早（本该排在批次第一位）；`reclaimable` 次之、可回收。
    const blocked = makeKey('blocking')
    const reclaimable = makeKey('reclaimable')
    await referenceKey(listingId, blocked)
    await registerDeletion(blocked, removedAt(50))
    await registerDeletion(reclaimable, removedAt(40))

    const log: string[] = []
    const result = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage(log),
      now: NOW,
      limit: 1,
    })

    // limit=1 时是否排除被引用的行是决定性的：若 blocked 占住批次头部，这里 scanned 会是 0、
    // reclaimable 永远轮不到（回收静默停摆）。
    expect(result).toEqual({ scanned: 1, deleted: 1, failed: 0 })
    expect(log).toEqual([`deleteObject:${reclaimable}:rowPresent=true`])
    expect(await deletionRowCount(blocked)).toBe(1)
    expect(await deletionRowCount(reclaimable)).toBe(0)
  })

  test('删对象失败：行不删、计入 failed、下一轮重试同一行', async () => {
    const key = makeKey('throwing')
    await registerDeletion(key, removedAt(30))

    const failing: WorkerMediaStorage = {
      async readBytes() {
        return null
      },
      async deleteObject() {
        throw new Error('对象删除失败')
      },
    }

    const first = await cleanupRemovedListingImages({ db, storage: failing, now: NOW })
    expect(first).toEqual({ scanned: 1, deleted: 0, failed: 1 })

    // 对象删失败时绝不能删行：行一删，这个键就永远没人记得删了。
    expect(await deletionRowCount(key)).toBe(1)

    // 下一轮重新捡起同一行（对象恢复可删）。
    const log: string[] = []
    const result = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage(log),
      now: NOW,
    })
    expect(result).toEqual({ scanned: 1, deleted: 1, failed: 0 })
    expect(log).toEqual([`deleteObject:${key}:rowPresent=true`])
    expect(await deletionRowCount(key)).toBe(0)
  })

  test('一行删不掉不拖住整批：其后的可回收行照常删掉', async () => {
    const broken = makeKey('broken-oldest')
    const healthy = makeKey('healthy-later')
    // broken 摘除更早（排在批次头部），删它会失败；healthy 在其后，必须仍被处理。
    await registerDeletion(broken, removedAt(50))
    await registerDeletion(healthy, removedAt(40))

    const log: string[] = []
    const storage: WorkerMediaStorage = {
      async readBytes() {
        return null
      },
      async deleteObject(key) {
        if (key === broken) throw new Error('对象删除失败')
        const present = await db.$count(
          listingImageDeletions,
          eq(listingImageDeletions.objectKey, key),
        )
        log.push(`deleteObject:${key}:rowPresent=${present > 0}`)
      },
    }

    const result = await cleanupRemovedListingImages({ db, storage, now: NOW })

    expect(result).toEqual({ scanned: 2, deleted: 1, failed: 1 })
    expect(log).toEqual([`deleteObject:${healthy}:rowPresent=true`])
    expect(await deletionRowCount(broken)).toBe(1)
    expect(await deletionRowCount(healthy)).toBe(0)
  })

  test('limit 生效：3 条到期行 + limit 2 → 只删最早摘除的 2 条', async () => {
    const oldest = makeKey('limit-oldest')
    const middle = makeKey('limit-middle')
    const newest = makeKey('limit-newest')
    // 三小时刻都必须**超过 24h 保留期**才算到期；用 30/40/50 小时前摘除区分先后。
    await registerDeletion(newest, removedAt(30))
    await registerDeletion(oldest, removedAt(50))
    await registerDeletion(middle, removedAt(40))

    const log: string[] = []
    const result = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage(log),
      now: NOW,
      limit: 2,
    })

    expect(result).toEqual({ scanned: 2, deleted: 2, failed: 0 })
    // 先摘除的先删：对象删除顺序必须与 removed_at 升序一致。
    expect(log).toEqual([
      `deleteObject:${oldest}:rowPresent=true`,
      `deleteObject:${middle}:rowPresent=true`,
    ])
    expect(await deletionRowCount(oldest)).toBe(0)
    expect(await deletionRowCount(middle)).toBe(0)
    expect(await deletionRowCount(newest)).toBe(1)
  })

  test('公开键删除后把整批键合并成一次 CDN 刷新（#509）', async () => {
    const older = makePublicKey()
    const newer = makePublicKey()
    await registerDeletion(older, removedAt(50))
    await registerDeletion(newer, removedAt(40))

    const purges: string[][] = []
    const result = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage([]),
      now: NOW,
      purge: {
        async purgeKeys(keys) {
          purges.push([...keys])
          return []
        },
      },
    })

    expect(result).toEqual({ scanned: 2, deleted: 2, failed: 0 })
    // 一次请求、按 removed_at 升序；URL 拼接由 `cdn-purge.test.ts` 覆盖。
    expect(purges).toEqual([[older, thumbOf(older), newer, thumbOf(newer)]])
  })

  test('非公开键删除后不刷 CDN（只刷公开前缀，#509）', async () => {
    const key = makeKey('not-public')
    await registerDeletion(key, removedAt(30))

    const purges: string[][] = []
    const result = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage([]),
      now: NOW,
      purge: {
        async purgeKeys(keys) {
          purges.push([...keys])
          return []
        },
      },
    })

    expect(result).toEqual({ scanned: 1, deleted: 1, failed: 0 })
    expect(purges).toEqual([])
  })

  test('同一批公开键与私有键混排：只把公开键交给刷新（#509）', async () => {
    const publicKey = makePublicKey()
    const privateKey = makeKey('mixed-private')
    await registerDeletion(publicKey, removedAt(50))
    await registerDeletion(privateKey, removedAt(40))

    const purges: string[][] = []
    const result = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage([]),
      now: NOW,
      purge: {
        async purgeKeys(keys) {
          purges.push([...keys])
          return []
        },
      },
    })

    expect(result).toEqual({ scanned: 2, deleted: 2, failed: 0 })
    expect(purges).toEqual([[publicKey, thumbOf(publicKey)]])
  })

  test('台账行删除中途失败时，已删对象的公开键仍会刷新（#509）', async () => {
    const firstKey = makePublicKey()
    const secondKey = makePublicKey()
    // 按 removed_at 升序处理：firstKey(31 小时前) 先、secondKey(30 小时前) 后；两行对象都删掉、
    // 整批刷新完成后再逐行删台账，删 secondKey 的台账行时失败。
    await registerDeletion(firstKey, removedAt(31))
    await registerDeletion(secondKey, removedAt(30))

    const purges: string[][] = []
    let deleteCalls = 0
    const failingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'delete') {
          return (...args: unknown[]) => {
            deleteCalls += 1
            if (deleteCalls === 2) throw new Error('注入的台账删除失败')
            const deleteFn = Reflect.get(target, 'delete') as (...a: unknown[]) => unknown
            return deleteFn.apply(target, args)
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    })

    const { result, lines } = await captureConsoleError(() =>
      cleanupRemovedListingImages({
        db: failingDb,
        storage: recordingStorage([]),
        now: NOW,
        purge: {
          async purgeKeys(keys) {
            purges.push([...keys])
            return []
          },
        },
      }),
    )

    // 两个对象都已删除，都必须刷新；firstKey 的台账删掉，secondKey 的台账保留（下一轮重试）。
    expect(result).toEqual({ scanned: 2, deleted: 2, failed: 1 })
    expect(await deletionRowCount(firstKey)).toBe(0)
    expect(await deletionRowCount(secondKey)).toBe(1)
    expect(purges).toEqual([[firstKey, thumbOf(firstKey), secondKey, thumbOf(secondKey)]])
    expect(lines.some((line) => line.includes('商品图台账行删除失败'))).toBe(true)
  })

  test('CDN 刷新失败只记日志：对象照常删除，移到刷新重试队列（#509）', async () => {
    const key = makePublicKey()
    await registerDeletion(key, removedAt(30))

    const { result, lines } = await captureConsoleError(() =>
      cleanupRemovedListingImages({
        db,
        storage: recordingStorage([]),
        now: NOW,
        purge: {
          async purgeKeys() {
            throw new Error('EdgeOne 不可用')
          },
        },
      }),
    )

    expect(result).toEqual({ scanned: 1, deleted: 1, failed: 0 })
    expect(await deletionRowCount(key)).toBe(1)
    expect(lines.some((line) => line.includes('CDN 缓存刷新失败'))).toBe(true)

    // 下一轮 EdgeOne 恢复后，到期重试只补刷新、不再走对象删除队列。
    const purges: string[][] = []
    const retried = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage([]),
      now: new Date(NOW.getTime() + CDN_PURGE_RETRY_DELAY_MS),
      purge: {
        async purgeKeys(keys) {
          purges.push([...keys])
          return []
        },
      },
    })

    expect(retried).toEqual({ scanned: 0, deleted: 0, failed: 0 })
    expect(purges).toEqual([[key, thumbOf(key)]])
    expect(await deletionRowCount(key)).toBe(0)
  })

  test('CDN 部分失败（FailedList）：只保留失败键的台账行并重试（#509）', async () => {
    const okKey = makePublicKey()
    const failedKey = makePublicKey()
    await registerDeletion(okKey, removedAt(31))
    await registerDeletion(failedKey, removedAt(30))

    const purges: string[][] = []
    const first = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage([]),
      now: NOW,
      purge: {
        async purgeKeys(keys) {
          purges.push([...keys])
          return [failedKey]
        },
      },
    })

    expect(first).toEqual({ scanned: 2, deleted: 2, failed: 0 })
    expect(await deletionRowCount(okKey)).toBe(0)
    expect(await deletionRowCount(failedKey)).toBe(1)
    expect(purges).toEqual([[okKey, thumbOf(okKey), failedKey, thumbOf(failedKey)]])

    const retriedPurges: string[][] = []
    const retried = await cleanupRemovedListingImages({
      db,
      storage: recordingStorage([]),
      now: new Date(NOW.getTime() + CDN_PURGE_RETRY_DELAY_MS),
      purge: {
        async purgeKeys(keys) {
          retriedPurges.push([...keys])
          return []
        },
      },
    })

    expect(retried).toEqual({ scanned: 0, deleted: 0, failed: 0 })
    expect(retriedPurges).toEqual([[failedKey, thumbOf(failedKey)]])
    expect(await deletionRowCount(failedKey)).toBe(0)
  })

  test('超过批次上限的刷新失败行不阻塞后续对象删除（#509 批次饥饿）', async () => {
    const keys = Array.from({ length: 101 }, () => makePublicKey())
    await db
      .insert(listingImageDeletions)
      .values(keys.map((objectKey) => ({ objectKey, removedAt: removedAt(30) })))

    const failingPurge = {
      async purgeKeys(): Promise<readonly string[]> {
        throw new Error('EdgeOne 持续不可用')
      },
    }
    const { result } = await captureConsoleError(() =>
      cleanupRemovedListingImages({
        db,
        storage: recordingStorage([]),
        now: NOW,
        purge: failingPurge,
        limit: 100,
      }),
    )

    // 首轮删前 100 个对象；100 条刷新失败的台账行全部移到 next_attempt_at，不会占住下一批头部。
    expect(result).toEqual({ scanned: 100, deleted: 100, failed: 0 })
    expect(
      await db.$count(listingImageDeletions, inArray(listingImageDeletions.objectKey, keys)),
    ).toBe(101)

    const second = await captureConsoleError(() =>
      cleanupRemovedListingImages({
        db,
        storage: recordingStorage([]),
        now: new Date(NOW.getTime() + CDN_PURGE_RETRY_DELAY_MS),
        purge: failingPurge,
        limit: 100,
      }),
    )

    // 第二轮对象删除队列只看到第 101 条，证明失败行没有把队列卡死（刷新重试在另一个批次里继续失败）。
    expect(second.result).toEqual({ scanned: 1, deleted: 1, failed: 0 })
    // 101 个对象都已删除；101 条台账行都带着 next_attempt_at 留在刷新重试队列，没有一条回到对象删除队列。
    expect(
      await db.$count(listingImageDeletions, inArray(listingImageDeletions.objectKey, keys)),
    ).toBe(101)
    expect(
      await db.$count(
        listingImageDeletions,
        and(
          inArray(listingImageDeletions.objectKey, keys),
          isNull(listingImageDeletions.nextAttemptAt),
        ),
      ),
    ).toBe(0)
  })
})
