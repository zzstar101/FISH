import { isPublicListingKey } from '@fish/shared/media-keys'
import { z } from 'zod'
import { NativeAdSlotIdSchema, UserIdSchema } from '../system/public-id'

export const AdPlacementSchema = z.enum(['feed_card', 'hero_slide', 'intent_strip', 'pc_sidebar'])
export const AdStatusSchema = z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED'])
export type AdPlacement = z.infer<typeof AdPlacementSchema>
export type AdStatus = z.infer<typeof AdStatusSchema>
const sponsorLabel = z.enum(['校内合作 · 推广', '品牌合作', '合作商家', '推广'])

export const AdSlotsQuerySchema = z.strictObject({
  placements: z
    .string()
    .transform((value) => value.split(','))
    .pipe(z.array(AdPlacementSchema).min(1).max(4)),
})

export const NativeAdSlotSchema = z.object({
  id: NativeAdSlotIdSchema,
  placement: AdPlacementSchema,
  imageUrl: z.string(),
  title: z.string(),
  subtitle: z.string(),
  benefitText: z.string(),
  sponsorLabel,
  targetUrl: z.string(),
  dismissible: z.boolean(),
})
export type NativeAdSlot = z.infer<typeof NativeAdSlotSchema>

export const AdSlotsResponseSchema = z.object({
  /** hero_slide 仅含广告素材；客户端首帧固定保留本校内容。 */
  slots: z.partialRecord(AdPlacementSchema, z.array(NativeAdSlotSchema)),
})

const copyText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((value) => !value.includes(String.fromCharCode(0)), '文案包含无效字符')
    .refine((value) => [...value].length <= max, `最多 ${max} 个字符`)

export const ApprovedAdImageKeySchema = z.string().refine(isPublicListingKey)
export const AdminAdImagePreviewSchema = z.object({ imageUrl: z.string() })

export const NativeAdTargetSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((target) => {
    if (target.includes(String.fromCharCode(0))) return false
    if (/^\/(?:pages|pkg-[a-z0-9-]+)\/(?:[a-z0-9-]+\/)+index(?:\?[^\s#]+)?$/.test(target)) {
      return true
    }
    if (!/^https:\/\/[^\s\\]+$/i.test(target)) return false
    try {
      const url = new URL(target)
      return !url.username && !url.password
    } catch {
      return false
    }
  }, '请填写小程序页面路径或 HTTPS 链接')

export const CreateNativeAdSchema = z.strictObject({
  placement: AdPlacementSchema,
  imageObjectKey: z.string().trim().min(1).max(240),
  title: copyText(14),
  subtitle: copyText(18),
  benefitText: copyText(12),
  sponsorLabel,
  targetUrl: z.string().trim().min(1).max(2048),
  dismissible: z.boolean().optional(),
  priority: z.int32().optional(),
  startsAt: z.iso.datetime({ offset: true }).nullable().optional(),
  endsAt: z.iso.datetime({ offset: true }).nullable().optional(),
})
export const UpdateNativeAdSchema = CreateNativeAdSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  '至少提供一项修改',
)
export type CreateNativeAd = z.infer<typeof CreateNativeAdSchema>
export type UpdateNativeAd = z.infer<typeof UpdateNativeAdSchema>

export const SetNativeAdStatusSchema = z.strictObject({
  status: AdStatusSchema,
})

export const AdminNativeAdSchema = NativeAdSlotSchema.extend({
  imageObjectKey: z.string(),
  status: AdStatusSchema,
  priority: z.int32(),
  startsAt: z.iso.datetime().nullable(),
  endsAt: z.iso.datetime().nullable(),
  createdBy: UserIdSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export const AdminNativeAdsResponseSchema = z.object({ items: z.array(AdminNativeAdSchema) })
