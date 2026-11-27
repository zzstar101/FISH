import { isPublicId, PUBLIC_ID_PREFIX } from './public-id'

/**
 * 公开商品图对象键：`listings/{usr_…}/{med_…}.{jpg|png|webp}`。
 *
 * 判定放在 shared 而不是 API：API 用它决定"哪些键进待删台账 / 读接口能否直链"（#476），worker 用它
 * 决定"对象删除后要不要刷 CDN 缓存"（#509）。两处必须是同一把尺子，而 worker 刻意不 import API
 * 模块（见 `apps/worker/src/media-storage.ts` 头注释）。
 */
export function isPublicListingKey(key: string): boolean {
  const match = /^listings\/([^/]+)\/([^/.]+)\.(?:jpg|png|webp)$/.exec(key)
  return Boolean(
    match &&
      isPublicId(PUBLIC_ID_PREFIX.user, match[1]) &&
      isPublicId(PUBLIC_ID_PREFIX.media, match[2]),
  )
}
