import type { CdnPurgeEnv } from '@fish/shared/env'
import { teo } from 'tencentcloud-sdk-nodejs-teo'

/**
 * 公开商品图删除后的 CDN 缓存刷新（#509）。
 *
 * 生产把 `s3.yuxiaoyingai.com` 接在腾讯云 EdgeOne 后面，节点按 **1 小时**缓存且忽略 URL 参数
 * （见 `docs/deployment.md` §3）。商品图对象删掉后，旧 URL 仍可能在节点上命中旧图，所以 worker
 * 在**对象删除成功之后**主动提交一次刷新；刷新失败时把键登记到刷新重试队列
 * （`listing_image_deletions.next_attempt_at`），到期后再试，不阻塞对象删除队列。
 *
 * 三条纪律：
 * 1. **只刷公开键**：私有前缀（`listing-media/` / `listing-review-media/` 等）从不匿名可读，
 *    也不该出现在 CDN 上；判定与 API 共用 `isPublicListingKey`。
 * 2. **合并成一次请求**：调用方把整批成功删除的键一次交进来，这里去重后只发一个 `CreatePurgeTask`。
 * 3. **失败不抛给删除路径**：调用方把失败键移入刷新重试队列（对象已删，缓存最多 1 小时后自然
 *    过期）。部分失败（`FailedList`）通过返回值表达，调用方只保留失败键的台账行，不制造"整批失败"的假象。
 */
const DEFAULT_TIMEOUT_MS = 8000
const EDGEONE_ENDPOINT = 'teo.tencentcloudapi.com'
const DEFAULT_PROTOCOL = 'https:'

export type CdnPurger = {
  /**
   * 刷新一批**已删除**公开对象键的缓存；键为空时什么都不做。
   * 返回**未能刷新**的对象键（空数组 = 全部成功）；整次请求失败（网络 / 鉴权 / 配额）会抛给调用方。
   * 部分失败（`FailedList`）也通过返回值表达，调用方据此保留对应台账行重试。
   */
  purgeKeys(objectKeys: readonly string[]): Promise<readonly string[]>
}

/** 只声明本层用到的字段：SDK 模型类型不泄漏给调用方（与内容审核 provider 同一口径）。 */
export type EdgeOnePurgeClient = {
  CreatePurgeTask(request: {
    ZoneId: string
    Type: string
    Targets: string[]
  }): Promise<{ FailedList?: ReadonlyArray<{ Reason: string; Targets: string[] }> }>
}

/** 读接口拼直链用的是同一个口径：`S3_PUBLIC_URL` 无尾斜杠，键无前导斜杠。 */
export function publicObjectUrl(publicBaseUrl: string, objectKey: string): string {
  return `${publicBaseUrl.replace(/\/+$/u, '')}/${objectKey.replace(/^\/+/u, '')}`
}

export function createEdgeOnePurger(input: {
  zoneId: string
  publicBaseUrl: string
  client: EdgeOnePurgeClient
}): CdnPurger {
  return {
    async purgeKeys(objectKeys) {
      const keys = [...new Set(objectKeys)]
      const targets = keys.map((key) => publicObjectUrl(input.publicBaseUrl, key))
      if (targets.length === 0) return []
      const response = await input.client.CreatePurgeTask({
        ZoneId: input.zoneId,
        Type: 'purge_url',
        Targets: targets,
      })
      const failed = response.FailedList ?? []
      if (failed.length === 0) return []

      const keyByTarget = new Map<string, string>()
      keys.forEach((key, index) => {
        const target = targets[index]
        if (target !== undefined) keyByTarget.set(target, key)
      })
      const failedKeys = new Set<string>()
      for (const item of failed) {
        for (const target of item.Targets) {
          const key = keyByTarget.get(target)
          if (key) failedKeys.add(key)
        }
      }
      const detail = failed.map((item) => `${item.Targets.join(',')}：${item.Reason}`).join('；')
      // FailedList 的 Targets 理论上回显请求 URL；若出现对不上的 target（编码/规范化差异），
      // 不能猜它是哪条键，保守地把整批都当作失败，宁可多刷一次也不能丢重试（#509）。
      const hasUnmatchedTarget = failed.some((item) =>
        item.Targets.some((target) => !keyByTarget.has(target)),
      )
      if (hasUnmatchedTarget) {
        console.error(`[worker] EdgeOne 缓存刷新部分失败且存在未匹配 target，整批重试：${detail}`)
        return keys
      }
      console.error(`[worker] EdgeOne 缓存刷新部分失败：${detail}`)
      return [...failedKeys]
    },
  }
}

export function createCdnPurger(
  env: CdnPurgeEnv,
  publicBaseUrl: string,
  client?: EdgeOnePurgeClient,
): CdnPurger | null {
  if (env.transport === 'none') return null
  return createEdgeOnePurger({
    zoneId: env.zoneId,
    publicBaseUrl,
    client: client ?? createEdgeOneClient(env),
  })
}

function createEdgeOneClient(
  env: Extract<CdnPurgeEnv, { transport: 'edgeone' }>,
): EdgeOnePurgeClient {
  return new teo.v20220901.Client({
    credential: { secretId: env.secretId, secretKey: env.secretKey },
    // EdgeOne 没有地域概念：SDK 在 region 为空时不发 `X-TC-Region`，也不把它放进签名串。
    region: '',
    profile: {
      httpProfile: {
        endpoint: EDGEONE_ENDPOINT,
        protocol: DEFAULT_PROTOCOL,
        reqMethod: 'POST',
        // 腾讯 SDK 只接受秒（与内容审核 provider 同口径）。
        reqTimeout: Math.max(1, Math.ceil(DEFAULT_TIMEOUT_MS / 1000)),
      },
    },
  })
}
