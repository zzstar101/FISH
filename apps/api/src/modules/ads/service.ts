import type {
  AdPlacement,
  AdStatus,
  CreateNativeAd,
  NativeAdSlot,
  UpdateNativeAd,
} from '@fish/contracts/ads/schema'
import { ALLOWED_IMAGE_MIME, MAX_IMAGE_BYTES } from '@fish/contracts/listings/schema'
import type { Db } from '@fish/db/client'
import { adminAuditLogs } from '@fish/db/schema/admin'
import { nativeAdSlots, userAdDismissals } from '@fish/db/schema/ads'
import { listingImageDeletions } from '@fish/db/schema/listing-image-deletions'
import { listingMediaObjects } from '@fish/db/schema/listing-media'
import { users } from '@fish/db/schema/users'
import { isPublicListingKey } from '@fish/shared/media-keys'
import {
  decodePublicId,
  encodePublicId,
  PUBLIC_ID_PREFIX,
  type PublicId,
} from '@fish/shared/public-id'
import { and, desc, eq, inArray, notExists, sql } from 'drizzle-orm'
import { moderateListingContent } from '../moderation/rules'
import type { MediaStorage } from '../uploads/storage'

type Row = typeof nativeAdSlots.$inferSelect
type AdId = PublicId<typeof PUBLIC_ID_PREFIX.nativeAdSlot>
type Placement = AdPlacement
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
const decodeAd = (id: AdId) => decodePublicId(PUBLIC_ID_PREFIX.nativeAdSlot, id)

export class AdError extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 422,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

function validateCopy(
  input: Pick<Row, 'title' | 'subtitle' | 'benefitText' | 'targetUrl' | 'startsAt' | 'endsAt'>,
) {
  for (const date of [input.startsAt, input.endsAt]) {
    if (date && !(date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999))
      throw new AdError(422, 'AD_TIME_RANGE_INVALID', '广告时间不合法')
  }
  if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt)
    throw new AdError(422, 'AD_TIME_RANGE_INVALID', '结束时间须晚于开始时间')
  const result = moderateListingContent({
    title: input.title,
    description: `${input.subtitle} ${input.benefitText}`,
  })
  if (result.decision !== 'ALLOW')
    throw new AdError(422, 'AD_COPY_INVALID', '广告文案未通过内容检查')

  const target = input.targetUrl
  if (target.includes(String.fromCharCode(0)))
    throw new AdError(422, 'AD_TARGET_INVALID', '请填写小程序页面路径或 HTTPS 链接')
  const internal = /^\/(?:pages|pkg-[a-z0-9-]+)\/(?:[a-z0-9-]+\/)+index(?:\?[^\s#]+)?$/.test(target)
  const external = /^https:\/\/[^\s\\]+$/i.test(target) ? URL.parse(target) : null
  if (!internal && (!external || external.username || external.password))
    throw new AdError(422, 'AD_TARGET_INVALID', '请填写小程序页面路径或 HTTPS 链接')
}

function writableValues(input: UpdateNativeAd) {
  const { startsAt, endsAt, ...fields } = input
  return {
    ...fields,
    ...(startsAt !== undefined ? { startsAt: startsAt === null ? null : new Date(startsAt) } : {}),
    ...(endsAt !== undefined ? { endsAt: endsAt === null ? null : new Date(endsAt) } : {}),
  }
}

export function createAdsService(db: Db, storage: Pick<MediaStorage, 'publicUrl' | 'stat'>) {
  // Reuse the immutable, reviewed listing-media namespace and its authoritative approval/deletion ledger.
  const approved = (executor: Db | Tx, key: typeof nativeAdSlots.imageObjectKey | string) =>
    executor
      .select({ id: listingMediaObjects.id })
      .from(listingMediaObjects)
      .where(
        and(
          eq(listingMediaObjects.finalKey, key),
          sql`coalesce(${listingMediaObjects.settledDecision}, ${listingMediaObjects.moderationDecision}) = 'ALLOW'`,
          notExists(
            executor
              .select({ key: listingImageDeletions.objectKey })
              .from(listingImageDeletions)
              .where(eq(listingImageDeletions.objectKey, listingMediaObjects.finalKey)),
          ),
        ),
      )
  async function hasAvailableImage(objectKey: string) {
    if (!isPublicListingKey(objectKey)) return false
    const meta = await storage.stat(objectKey)
    return (
      !!meta &&
      meta.size > 0 &&
      meta.size <= MAX_IMAGE_BYTES &&
      (ALLOWED_IMAGE_MIME as readonly string[]).includes(meta.contentType)
    )
  }
  async function requireApprovedImage(objectKey: string, executor: Db | Tx = db) {
    if (
      (await approved(executor, objectKey).limit(1)).length &&
      (await hasAvailableImage(objectKey))
    )
      return
    throw new AdError(422, 'AD_IMAGE_NOT_APPROVED', '请使用已通过审核的公开图片')
  }

  function publicSlot(row: Row): NativeAdSlot {
    const {
      id,
      imageObjectKey,
      placement,
      title,
      subtitle,
      benefitText,
      sponsorLabel,
      targetUrl,
      dismissible,
    } = row
    return {
      id: encodePublicId(PUBLIC_ID_PREFIX.nativeAdSlot, id),
      placement,
      imageUrl: storage.publicUrl(imageObjectKey),
      title,
      subtitle,
      benefitText,
      sponsorLabel,
      targetUrl,
      dismissible,
    }
  }
  function adminSlot(row: Row) {
    const { status, imageObjectKey, priority, startsAt, endsAt, createdBy, createdAt, updatedAt } =
      row
    return {
      ...publicSlot(row),
      status,
      imageObjectKey,
      priority,
      startsAt: startsAt?.toISOString() ?? null,
      endsAt: endsAt?.toISOString() ?? null,
      createdBy: encodePublicId(PUBLIC_ID_PREFIX.user, createdBy),
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    }
  }
  async function lockAd(tx: Tx, id: string) {
    const [ad] = await tx.select().from(nativeAdSlots).where(eq(nativeAdSlots.id, id)).for('update')
    if (!ad) throw new AdError(404, 'AD_NOT_FOUND', '广告位不存在')
    return ad
  }
  return {
    async slots(placements: Placement[], viewerId: string | null) {
      const slots: Partial<Record<Placement, NativeAdSlot[]>> = {}
      for (const placement of placements) slots[placement] = []
      const now = sql`statement_timestamp()`
      const ads = await db
        .select()
        .from(nativeAdSlots)
        .where(
          and(
            inArray(nativeAdSlots.placement, placements),
            eq(nativeAdSlots.status, 'ACTIVE'),
            sql`(${nativeAdSlots.startsAt} IS NULL OR ${nativeAdSlots.startsAt} <= ${now})`,
            sql`(${nativeAdSlots.endsAt} IS NULL OR ${nativeAdSlots.endsAt} >= ${now})`,
            sql`exists (${approved(db, nativeAdSlots.imageObjectKey)})`,
            viewerId === null
              ? undefined
              : notExists(
                  db
                    .select({ id: userAdDismissals.adId })
                    .from(userAdDismissals)
                    .where(
                      and(
                        eq(userAdDismissals.userId, viewerId),
                        eq(userAdDismissals.adId, nativeAdSlots.id),
                      ),
                    ),
                ),
          ),
        )
        .orderBy(
          desc(nativeAdSlots.priority),
          desc(nativeAdSlots.updatedAt),
          desc(nativeAdSlots.id),
        )
      // 图片清理完成后待删行会移除，审核台账仍保留。每个公开键只确认一次对象仍可用。
      const imageKeys = [...new Set(ads.map((ad) => ad.imageObjectKey))]
      const availability = new Map(
        await Promise.all(
          imageKeys.map(async (key) => [key, await hasAvailableImage(key)] as const),
        ),
      )
      for (const ad of ads)
        if (availability.get(ad.imageObjectKey)) slots[ad.placement]?.push(publicSlot(ad))
      return { slots }
    },
    async dismiss(id: AdId, userId: string) {
      await db.transaction(async (tx) => {
        const [viewer] = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, userId), eq(users.accountStatus, 'ACTIVE')))
          .for('share')
        if (!viewer) throw new AdError(403, 'ACCOUNT_DELETION_PENDING', '当前账号无法关闭广告')
        const ad = await lockAd(tx, decodeAd(id))
        if (!ad.dismissible) throw new AdError(409, 'AD_NOT_DISMISSIBLE', '此广告不可关闭')
        await tx.insert(userAdDismissals).values({ userId, adId: ad.id }).onConflictDoNothing()
      })
    },
    async listAdmin() {
      const rows = await db
        .select()
        .from(nativeAdSlots)
        .orderBy(desc(nativeAdSlots.updatedAt), desc(nativeAdSlots.id))
      return { items: rows.map(adminSlot) }
    },
    async create(input: CreateNativeAd, actorId: string) {
      const fields = {
        ...input,
        ...writableValues(input),
        startsAt: input.startsAt ? new Date(input.startsAt) : null,
        endsAt: input.endsAt ? new Date(input.endsAt) : null,
      }
      validateCopy(fields)
      await requireApprovedImage(fields.imageObjectKey)
      const [ad] = await db
        .insert(nativeAdSlots)
        .values({ ...fields, createdBy: actorId })
        .returning()
      if (!ad) throw new Error('广告创建未返回记录')
      return adminSlot(ad)
    },
    async update(id: AdId, input: UpdateNativeAd) {
      return db.transaction(async (tx) => {
        const before = await lockAd(tx, decodeAd(id))
        const fields = writableValues(input)
        validateCopy({ ...before, ...fields })
        if (input.imageObjectKey !== undefined) await requireApprovedImage(input.imageObjectKey, tx)
        const [ad] = await tx
          .update(nativeAdSlots)
          .set(fields)
          .where(eq(nativeAdSlots.id, before.id))
          .returning()
        if (!ad) throw new Error('广告修改未返回记录')
        return adminSlot(ad)
      })
    },
    async changeStatus(id: AdId, status: AdStatus, actorId: string) {
      return db.transaction(async (tx) => {
        const before = await lockAd(tx, decodeAd(id))
        if (before.status === status) return adminSlot(before)
        if (status === 'ACTIVE') await requireApprovedImage(before.imageObjectKey, tx)
        const [ad] = await tx
          .update(nativeAdSlots)
          .set({ status })
          .where(eq(nativeAdSlots.id, before.id))
          .returning()
        if (!ad) throw new Error('广告状态修改未返回记录')
        await tx.insert(adminAuditLogs).values({
          actorUserId: actorId,
          targetId: ad.id,
          targetType: 'NATIVE_AD_SLOT',
          action: 'AD_STATUS_CHANGED',
          before: { status: before.status },
          after: { status },
        })
        return adminSlot(ad)
      })
    },
  }
}
