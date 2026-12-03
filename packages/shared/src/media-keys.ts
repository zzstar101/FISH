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

/**
 * 列表缩略图键（#620）：公开商品图的派生对象，`listings/{usr}/{med}.{ext}` →
 * `listings/{usr}/{med}-thumb.webp`。
 *
 * 与 `isPublicListingKey` 同处一个模块：API 在写入与拼读地址时用它派生缩略图键，worker 在回收
 * 被替换掉的商品图时用它把同一个缩略图对象一并删掉。两边各写一份名字规则迟早会漂移。
 *
 * 派生只对规范公开键成立 —— legacy UUID 键、审核中的私有键、seed 演示键都没有缩略图。
 */
export const LISTING_THUMBNAIL_SUFFIX = '-thumb.webp'

const LISTING_THUMBNAIL_KEY = /^listings\/([^/]+)\/([^/.]+)-thumb\.webp$/

/** 缩略图键形状：`listings/{usr_…}/{med_…}-thumb.webp`（两段都必须是规范 TypeID）。 */
export function isListingThumbnailKey(key: string): boolean {
  const match = LISTING_THUMBNAIL_KEY.exec(key)
  return Boolean(
    match &&
      isPublicId(PUBLIC_ID_PREFIX.user, match[1]) &&
      isPublicId(PUBLIC_ID_PREFIX.media, match[2]),
  )
}

/** 公开固化键 → 缩略图键；不是规范公开键时返回 `null`（调用方必须保留原 URL）。 */
export function listingThumbnailKeyOf(publicKey: string): string | null {
  if (!isPublicListingKey(publicKey)) return null
  return `${publicKey.slice(0, publicKey.lastIndexOf('.'))}${LISTING_THUMBNAIL_SUFFIX}`
}
