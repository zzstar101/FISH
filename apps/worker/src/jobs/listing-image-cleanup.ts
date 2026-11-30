import { LISTING_IMAGE_RETAIN_MS } from '@fish/contracts/listings/schema'
import type { Db } from '@fish/db/client'
import {
  deferListingImagePurgeRetry,
  deleteListingImageDeletionRow,
  isListingImageKeyReferenced,
  listDueListingImagePurgeRetries,
  listReclaimableListingImageDeletions,
} from '@fish/db/listing-image-deletions'
import { isPublicListingKey, listingThumbnailKeyOf } from '@fish/shared/media-keys'
import type { CdnPurger } from '../cdn-purge'
import type { WorkerMediaStorage } from '../media-storage'

/**
 * 被替换掉的公开商品图对象的回收（#476）。
 *
 * 图片写路径是全量替换，换图时旧 `listings/…` 对象从 `listing_images` 摘除、并登记进
 * `listing_image_deletions`（见 `apps/api/src/modules/listings/image-cleanup.ts`）。本任务按
 * **保留期**（`LISTING_IMAGE_RETAIN_MS`，从 `removed_at` 即最后一次被引用时刻起算）取到期的
 * **可回收**行（查询里已排除仍被 `listing_images` 引用的键），逐行删对象、删行。
 *
 * 三处刻意的取舍：
 *
 * - **先删对象、刷新成功后再删行**（`visual-embedding/cleanup.ts` 的到期图清理也是先删对象再删行）：
 *   反过来的话，删对象失败就再也查不到该删哪个键了。删对象失败**按行处理**（记日志、不删行、继续处理本批
 *   其余行）：若让异常冒出去中止本轮，这个"最早摘除"的行会永远排在 `ORDER BY removed_at` 的批次头部，把它
 *   后面所有可回收的对象一起挡住；按行吞掉后，失败行下一轮仍会被重试，其余行照常回收。
 * - **CDN 刷新失败的行不留在对象删除队列**（#509）：这类键的对象已经删了，只剩刷新缓存没成功；如果继续把
 *   它放在 `removed_at` 队列里等下一轮，同样会占住批次头部。`next_attempt_at` 把它移到独立的刷新重试队列，
 *   到期后只重试刷新，对象删除队列始终向前推进。
 * - **误删防线分两层**：候选集查询（`listReclaimableListingImageDeletions` 的相关 `NOT EXISTS`）先
 *   排除"查询那一刻仍被引用"的键；删对象前再对单行复核一次（`isListingImageKeyReferenced`）。同一把键
 *   被同一卖家的多条商品共享时，一条商品摘除它、另一条仍引用它，它就不会被删。把过滤放进 SQL 而不是
 *   只"取回来再跳过"还有一个原因：被引用的键可能长期留在台账里，只跳过会让它们永久占住
 *   `ORDER BY removed_at` 的批次头部，累计到批次上限后回收静默停摆；放进 SQL 后批次头部始终是可回收的行。
 *
 * **缩略图随原图一起回收（#620）**：列表封面指向服务端派生的 `listings/{usr}/{med}-thumb.webp`，
 * 它不是独立引用，也不单独进台账 —— 台账行到期时原图一定已无人引用，由同一个原图键派生的缩略图
 * 自然也没有任何商品在用。所以这里在删原图之前先删缩略图：缩略图删失败就整行留到下一轮重试，
 * 不会出现「原图没了、缩略图永远留在桶里」。
 *
 * 已知残留窗口（接受，且与既有清理同形）：单行复核通过后、`deleteObject` 之前，若有并发写请求把该键
 * **重新引用**回某条商品，对象仍会被删。该键必须已被摘除且超过保留期，正常前端拿不到它
 * （编辑态只下发当前图片组里的键），只有构造请求才可能触发；把它彻底关掉需要写路径在事务内对对象
 * 存储发请求，违反 #286 的"锁内不发网络请求"约定，代价大于收益。
 */
export const LISTING_IMAGE_CLEANUP_BATCH_SIZE = 100

/** CDN 刷新失败后多久重试（#509）。与对象删除队列解耦，不占批次头部。 */
export const CDN_PURGE_RETRY_DELAY_MS = 15 * 60 * 1000

/** 每轮最多补刷多少个已到期的刷新重试键（#509）。 */
export const CDN_PURGE_RETRY_BATCH_SIZE = 20

/**
 * `failed` 只统计对象删除 / 引用复核 / 台账维护失败；CDN 刷新失败不进 `failed`，
 * 失败键通过 `next_attempt_at` 进入独立重试队列（#509，不算对象删除失败）。
 */
export type ListingImageCleanupResult = { scanned: number; deleted: number; failed: number }

export async function cleanupRemovedListingImages(input: {
  db: Db
  storage: WorkerMediaStorage
  now: Date
  /** #509：删除成功后刷新 CDN；null / 缺省 = 不刷新（`CDN_PURGE_TRANSPORT=none` 的默认部署）。 */
  purge?: CdnPurger | null
  retainMs?: number
  limit?: number
}): Promise<ListingImageCleanupResult> {
  const retainMs = input.retainMs ?? LISTING_IMAGE_RETAIN_MS
  const cutoff = new Date(input.now.getTime() - retainMs)
  const rows = await listReclaimableListingImageDeletions(input.db, {
    cutoff,
    limit: input.limit ?? LISTING_IMAGE_CLEANUP_BATCH_SIZE,
  })

  let deleted = 0
  let failed = 0
  const deletedPublicKeys: string[] = []
  const rowsToRemove: string[] = []
  // #509 × #620：刷新失败要按"原图行"回退重试，而一个原图行对应原图与缩略图两个待刷新 URL，
  // 所以记下每个待刷新键属于哪一行。
  const rowKeyOfPurgeKey = new Map<string, string>()
  let purgeResult: { failedKeys: ReadonlySet<string> } = { failedKeys: new Set() }
  try {
    for (const row of rows) {
      // 候选集已排除"查询那一刻仍被引用"的键；删对象前再复核一次，把窗口从整批缩到单行。
      // 复核失败的行不会被下一轮重取（它此刻被引用，会被候选集过滤掉），所以不会占住批次头部。
      try {
        if (await isListingImageKeyReferenced(input.db, row.objectKey)) continue
      } catch (error) {
        // 单行复核失败不拖住整批：记日志后继续，行不删（下一轮同一行重试）。
        failed += 1
        console.error(`[worker] 商品图引用复核失败（${row.objectKey}）：${describeError(error)}`)
        continue
      }
      // #620：先删缩略图（派生对象）：失败时原图与台账行都还在，下一轮整行重试。
      const thumbnailKey = listingThumbnailKeyOf(row.objectKey)
      if (thumbnailKey) {
        try {
          await input.storage.deleteObject(thumbnailKey)
        } catch (error) {
          failed += 1
          console.error(
            `[worker] 商品图缩略图对象删除失败（${thumbnailKey}）：${describeError(error)}`,
          )
          continue
        }
      }
      try {
        await input.storage.deleteObject(row.objectKey)
      } catch (error) {
        // 一行删不掉不该拖住整批：记日志后继续，行不删（下一轮同一行重试）。
        failed += 1
        console.error(`[worker] 商品图对象删除失败（${row.objectKey}）：${describeError(error)}`)
        continue
      }
      deleted += 1
      // 对象已经删除，先把键登记下来：即使后面台账删除失败/循环中途抛错，finally 也会刷新（#509 审查）。
      rowsToRemove.push(row.objectKey)
      // 台账登记时已按 `isPublicListingKey` 过滤（见 API 的 `listings/image-cleanup.ts`）；这里再判
      // 一次是防线：将来登记口径若放宽，私有前缀也不会被刷到 CDN 上（#509）。
      if (isPublicListingKey(row.objectKey)) {
        deletedPublicKeys.push(row.objectKey)
        rowKeyOfPurgeKey.set(row.objectKey, row.objectKey)
        // #620：缩略图同样是 CDN 上的公开 URL，原图删掉后它也要刷。
        if (thumbnailKey) {
          deletedPublicKeys.push(thumbnailKey)
          rowKeyOfPurgeKey.set(thumbnailKey, row.objectKey)
        }
      }
    }
  } finally {
    // 循环中途抛错（如引用复核抛错）也要刷新已经删掉对象的公开键：对象已删除，不刷新就没有补偿机会。
    purgeResult = await purgeDeletedPublicKeys(input.purge, deletedPublicKeys)
  }

  const nextPurgeRetryAt = new Date(input.now.getTime() + CDN_PURGE_RETRY_DELAY_MS)
  // 刷新失败（整次异常或 FailedList 部分失败）的原图行从对象删除队列移到独立的刷新重试队列；
  // 其余行照常删台账（#509 可重试，且不阻塞后续对象删除）。
  const failedRowKeys = new Set<string>()
  for (const purgeKey of purgeResult.failedKeys) {
    const rowKey = rowKeyOfPurgeKey.get(purgeKey)
    if (rowKey) failedRowKeys.add(rowKey)
  }
  for (const objectKey of rowsToRemove) {
    if (failedRowKeys.has(objectKey)) continue
    try {
      await deleteListingImageDeletionRow(input.db, objectKey)
    } catch (error) {
      // 单行台账删不掉不阻断其它行：下一轮会重新处理（对象删除是幂等的）。
      failed += 1
      console.error(`[worker] 商品图台账行删除失败（${objectKey}）：${describeError(error)}`)
    }
  }
  await deferFailedPurgeKeys(input.db, failedRowKeys, nextPurgeRetryAt, () => {
    failed += 1
  })

  if (input.purge) {
    const dueKeys = await listDueListingImagePurgeRetries(input.db, {
      now: input.now,
      limit: CDN_PURGE_RETRY_BATCH_SIZE,
    })
    if (dueKeys.length > 0) {
      // #620：重试刷新时把每个原图键派生的缩略图 URL 一并刷新。
      const retryRowKeyOfPurgeKey = new Map<string, string>()
      for (const objectKey of dueKeys) {
        retryRowKeyOfPurgeKey.set(objectKey, objectKey)
        const thumbnailKey = listingThumbnailKeyOf(objectKey)
        if (thumbnailKey) retryRowKeyOfPurgeKey.set(thumbnailKey, objectKey)
      }
      const retryResult = await purgeDeletedPublicKeys(input.purge, [
        ...retryRowKeyOfPurgeKey.keys(),
      ])
      const failedRetryRows = new Set<string>()
      for (const purgeKey of retryResult.failedKeys) {
        const rowKey = retryRowKeyOfPurgeKey.get(purgeKey)
        if (rowKey) failedRetryRows.add(rowKey)
      }
      for (const objectKey of dueKeys) {
        if (failedRetryRows.has(objectKey)) continue
        try {
          await deleteListingImageDeletionRow(input.db, objectKey)
        } catch (error) {
          failed += 1
          console.error(
            `[worker] 商品图刷新重试台账行删除失败（${objectKey}）：${describeError(error)}`,
          )
        }
      }
      await deferFailedPurgeKeys(input.db, failedRetryRows, nextPurgeRetryAt, () => {
        failed += 1
      })
    }
  }

  return { scanned: rows.length, deleted, failed }
}

/**
 * 把 CDN 刷新失败的键推迟到 `nextAttemptAt` 再试；登记失败只记日志。
 * 即使登记失败也不能回滚对象删除或阻断本批其它行（#509）。
 */
async function deferFailedPurgeKeys(
  db: Db,
  objectKeys: ReadonlySet<string>,
  nextAttemptAt: Date,
  onError: () => void,
): Promise<void> {
  if (objectKeys.size === 0) return
  try {
    await deferListingImagePurgeRetry(db, [...objectKeys], nextAttemptAt)
  } catch (error) {
    onError()
    console.error(
      `[worker] 商品图 CDN 刷新失败重试登记失败（${objectKeys.size} 个键）：${describeError(error)}`,
    )
  }
}

/**
 * 整批只发一次刷新请求（#509）；顺序按 `removed_at` 升序，与上面的删除顺序一致。
 *
 * 刷新失败不回滚对象删除：返回失败的键，调用方把它们移到刷新重试队列（`next_attempt_at`），
 * 到期后只重试刷新；节点缓存最多 1 小时后自然过期。因为本函数在 `finally` 里调用，这里必须吞掉异常，
 * 否则会盖掉循环里的原始错误。
 */
async function purgeDeletedPublicKeys(
  purge: CdnPurger | null | undefined,
  objectKeys: readonly string[],
): Promise<{ failedKeys: ReadonlySet<string> }> {
  if (!purge || objectKeys.length === 0) return { failedKeys: new Set() }
  try {
    const failedKeys = await purge.purgeKeys(objectKeys)
    if (failedKeys.length > 0) {
      console.error(
        `[worker] 商品图 CDN 缓存刷新部分失败（${failedKeys.length}/${objectKeys.length} 个键），移到刷新重试队列`,
      )
    }
    return { failedKeys: new Set(failedKeys) }
  } catch (error) {
    console.error(
      `[worker] 商品图 CDN 缓存刷新失败（${objectKeys.length} 个键）：${describeError(error)}`,
    )
    return { failedKeys: new Set(objectKeys) }
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
