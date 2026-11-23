import { createCipheriv, createDecipheriv, createHash, createHmac } from 'node:crypto'
import type { ALLOWED_IMAGE_MIME } from '@fish/contracts/listings/schema'
import {
  decodePublicId,
  encodePublicId,
  isPublicId,
  PUBLIC_ID_PREFIX,
} from '@fish/shared/public-id'
import { MEDIA_TOKEN, tokensEqual } from './media-token'

/**
 * 租赁争议附件的私有前缀、键形状与短期读取令牌（#710 RNT-06）。
 *
 * ## 与交易争议附件（#465 的 `dispute-media.ts`）的关系
 *
 * 结构同构，但**前缀、派生串、URL 入口三者独立**：
 * - 前缀 `rental-dispute-media/`（不在匿名读白名单里，天然私有、不可列举）；
 * - 令牌派生串 `fish710:rental-dispute-media:v1:` —— 与 #465 的 `fish465:` 互不可重放，
 *   一个域签出的 URL 在另一个域的读代理上必然解密失败；
 * - 读入口 `GET /uploads/rental-dispute-media/:token`。
 *
 * 为什么不复用同一份实现：两域的键里编码的资源 id 不同（`rdp_` vs `dsp_`），而键形状校验
 * 是安全边界 —— 共用一个正则会让「租赁争议键」能在交易争议读代理上通过形状校验，只靠
 * 派生串不同的单点防护。刻意各写一份，让越界在形状层就失败。
 *
 * 键形状：`rental-dispute-media/{rdp_<disputeId>}/{usr_<uploaderId>}/{med_<attachmentId>}.{ext}`
 */

export const RENTAL_DISPUTE_MEDIA_PREFIX = 'rental-dispute-media/'

const RENTAL_DISPUTE_MEDIA_KEY =
  /^rental-dispute-media\/([^/]+)\/([^/]+)\/([^/.]+)\.(jpg|png|webp)$/

const EXTENSION_BY_MIME: Record<(typeof ALLOWED_IMAGE_MIME)[number], 'jpg' | 'png' | 'webp'> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

const MIME_BY_EXTENSION: Record<'jpg' | 'png' | 'webp', (typeof ALLOWED_IMAGE_MIME)[number]> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

export type RentalDisputeMediaParts = {
  disputeId: string
  uploaderId: string
  attachmentId: string
  mimeType: (typeof ALLOWED_IMAGE_MIME)[number]
}

/** 归属前缀：一个争议的某个上传者。配额与归属校验都按它数。 */
export function rentalDisputeMediaPrefix(disputeId: string, uploaderId: string): string {
  return `${RENTAL_DISPUTE_MEDIA_PREFIX}${encodePublicId(PUBLIC_ID_PREFIX.rentalDispute, disputeId)}/${encodePublicId(PUBLIC_ID_PREFIX.user, uploaderId)}/`
}

/** 生成附件对象键。`attachmentId` 是预分配 UUIDv7，确认时成为附件行主键。 */
export function rentalDisputeMediaObjectKey(
  disputeId: string,
  uploaderId: string,
  attachmentId: string,
  contentType: (typeof ALLOWED_IMAGE_MIME)[number],
): string {
  const id = encodePublicId(PUBLIC_ID_PREFIX.media, attachmentId)
  return `${rentalDisputeMediaPrefix(disputeId, uploaderId)}${id}.${EXTENSION_BY_MIME[contentType]}`
}

/** 解析键形状；非本前缀或任一段不是规范 TypeID 时返回 `null`。 */
export function parseRentalDisputeMediaKey(key: string): RentalDisputeMediaParts | null {
  const match = RENTAL_DISPUTE_MEDIA_KEY.exec(key)
  if (!match) return null
  const [, disputeId, uploaderId, attachmentId, extension] = match
  if (
    !isPublicId(PUBLIC_ID_PREFIX.rentalDispute, disputeId) ||
    !isPublicId(PUBLIC_ID_PREFIX.user, uploaderId) ||
    !isPublicId(PUBLIC_ID_PREFIX.media, attachmentId)
  ) {
    return null
  }
  try {
    return {
      disputeId: decodePublicId(PUBLIC_ID_PREFIX.rentalDispute, disputeId),
      uploaderId: decodePublicId(PUBLIC_ID_PREFIX.user, uploaderId),
      attachmentId: decodePublicId(PUBLIC_ID_PREFIX.media, attachmentId),
      mimeType: MIME_BY_EXTENSION[extension as 'jpg' | 'png' | 'webp'],
    }
  } catch {
    return null
  }
}

export function isRentalDisputeMediaKey(key: string): boolean {
  return parseRentalDisputeMediaKey(key) !== null
}

/** 读取地址有效期：15 分钟（与交易争议附件一致）。 */
export const RENTAL_DISPUTE_MEDIA_URL_TTL_SECONDS = 900

/** 摘要格式（小写 hex sha256）；行上的 CHECK 与令牌密文用同一形状。 */
export const SHA256_HEX = /^[0-9a-f]{64}$/

function keyFromSecret(secret: string): Buffer {
  return createHash('sha256').update('fish710:rental-dispute-media:v1:').update(secret).digest()
}

/**
 * 短期读取令牌。确定性 nonce（同一键 + 过期秒 + 摘要 → 同一令牌），同一秒内可命中缓存。
 *
 * `contentDigest` 进密文：读代理据此拒绝下发已被替换过的对象 —— 预签名 URL 在有效期内
 * 仍可对同一 key 二次 PUT。
 */
export function rentalDisputeMediaToken(
  key: string,
  secret: string,
  expiresAtSeconds: number,
  contentDigest: string,
): string {
  if (!isRentalDisputeMediaKey(key)) throw new Error('非租赁争议附件对象键')
  if (!Number.isInteger(expiresAtSeconds) || expiresAtSeconds <= 0)
    throw new Error('过期时刻不合法')
  if (!SHA256_HEX.test(contentDigest)) throw new Error('附件摘要不合法')
  const encryptionKey = keyFromSecret(secret)
  const payload = `${expiresAtSeconds}\n${contentDigest}\n${key}`
  const nonce = createHmac('sha256', encryptionKey).update(payload).digest().subarray(0, 12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, nonce)
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()])
  return Buffer.concat([nonce, encrypted, cipher.getAuthTag()]).toString('base64url')
}

export type RentalDisputeMediaTicket = { key: string; contentDigest: string }

/** 校验并解出对象键与摘要；过期、伪造、键形状不符一律 `null`（调用方 404）。 */
export function rentalDisputeMediaKey(
  token: string,
  secret: string,
  nowSeconds: number,
): RentalDisputeMediaTicket | null {
  if (!MEDIA_TOKEN.test(token)) return null
  try {
    const bytes = Buffer.from(token, 'base64url')
    if (bytes.toString('base64url') !== token || bytes.length < 30 || bytes.length > 400)
      return null
    const nonce = bytes.subarray(0, 12)
    const tag = bytes.subarray(bytes.length - 16)
    const decipher = createDecipheriv('aes-256-gcm', keyFromSecret(secret), nonce)
    decipher.setAuthTag(tag)
    const payload = Buffer.concat([
      decipher.update(bytes.subarray(12, bytes.length - 16)),
      decipher.final(),
    ]).toString('utf8')
    const separator = payload.indexOf('\n')
    if (separator <= 0) return null
    const digestSeparator = payload.indexOf('\n', separator + 1)
    if (digestSeparator <= 0) return null
    const expiresAtSeconds = Number(payload.slice(0, separator))
    const contentDigest = payload.slice(separator + 1, digestSeparator)
    const key = payload.slice(digestSeparator + 1)
    if (!Number.isInteger(expiresAtSeconds) || expiresAtSeconds <= nowSeconds) return null
    if (
      !isRentalDisputeMediaKey(key) ||
      !SHA256_HEX.test(contentDigest) ||
      !tokensEqual(rentalDisputeMediaToken(key, secret, expiresAtSeconds, contentDigest), token)
    ) {
      return null
    }
    return { key, contentDigest }
  } catch {
    return null
  }
}
