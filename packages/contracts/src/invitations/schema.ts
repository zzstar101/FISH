import { z } from 'zod'
import { AuthStatusSchema } from '../auth/user'
import { InvitationIdSchema, UserIdSchema } from '../system/public-id'

/** 8 位无歧义邀请码字符集（剔除 0 / O / 1 / I / L）。 */
export const INVITE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
export const INVITE_CODE_LENGTH = 8
export const INVITE_CODE_REGEX = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/

/** 规范化邀请码：去首尾空白并转大写，便于手填大小写容错。 */
export function normalizeInviteCode(raw: string): string {
  return raw.trim().toUpperCase()
}

export const InviteCodeSchema = z
  .string()
  .transform(normalizeInviteCode)
  .pipe(z.string().regex(INVITE_CODE_REGEX, '邀请码格式不正确（应为 8 位字母或数字）'))

/** 邀请来源渠道：手填邀请码 或 分享链接。 */
export const InvitationChannelSchema = z.enum(['CODE', 'LINK'])
export type InvitationChannel = z.infer<typeof InvitationChannelSchema>

/** 邀请达标状态：BOUND = 已绑定，QUALIFIED = 对方已完成校园认证。 */
export const InvitationStatusSchema = z.enum(['BOUND', 'QUALIFIED'])
export type InvitationStatus = z.infer<typeof InvitationStatusSchema>

export const InvitationStatusFilterSchema = z.enum(['ALL', 'BOUND', 'QUALIFIED'])
export type InvitationStatusFilter = z.infer<typeof InvitationStatusFilterSchema>

/** 邀请域错误码。 */
export const InvitationErrorCodeSchema = z.enum([
  'INVITE_CODE_INVALID',
  'INVITE_SELF_NOT_ALLOWED',
  'INVITE_ALREADY_BOUND',
  'INVITE_CYCLE_NOT_ALLOWED',
  'RATE_LIMITED',
])
export type InvitationErrorCode = z.infer<typeof InvitationErrorCodeSchema>

/** 邀请相关用户公开摘要（出宽：普通 z.object）。 */
export const InviteUserSummarySchema = z.object({
  id: UserIdSchema,
  nickname: z.string(),
  avatarUrl: z.url().nullable(),
  authStatus: AuthStatusSchema,
})
export type InviteUserSummary = z.infer<typeof InviteUserSummarySchema>

/** `GET /invites/resolve/:code` 响应体。 */
export const InviteResolveResponseSchema = z.object({
  code: z.string().regex(INVITE_CODE_REGEX),
  inviter: InviteUserSummarySchema,
})
export type InviteResolveResponse = z.infer<typeof InviteResolveResponseSchema>

/** `POST /invites/accept` 请求体（入严：strictObject）。 */
export const InviteAcceptInputSchema = z.strictObject({
  code: InviteCodeSchema,
  channel: InvitationChannelSchema.default('CODE'),
})
export type InviteAcceptInput = z.infer<typeof InviteAcceptInputSchema>

/** 「谁邀请了我」记录摘要。 */
export const InvitedBySummarySchema = z.object({
  id: InvitationIdSchema,
  inviter: InviteUserSummarySchema,
  channel: InvitationChannelSchema,
  status: InvitationStatusSchema,
  createdAt: z.iso.datetime(),
  qualifiedAt: z.iso.datetime().nullable(),
})
export type InvitedBySummary = z.infer<typeof InvitedBySummarySchema>

/** `POST /invites/accept` 响应体。 */
export const InviteAcceptResponseSchema = z.object({
  created: z.boolean(),
  invitation: InvitedBySummarySchema,
})
export type InviteAcceptResponse = z.infer<typeof InviteAcceptResponseSchema>

/** 邀请人数双口径统计。 */
export const InviteStatsSchema = z.object({
  /** 绑定邀请关系的总人数（BOUND + QUALIFIED）。 */
  totalCount: z.number().int().nonnegative(),
  /** 已完成校园认证的有效邀请人数（QUALIFIED）。 */
  qualifiedCount: z.number().int().nonnegative(),
})
export type InviteStats = z.infer<typeof InviteStatsSchema>

/**
 * `GET /me/invite` 响应体：
 * - 仅已完成校园认证的用户可生成 `code` / `sharePath` / `shareUrl`（`canInvite = true`）；
 * - 未认证用户仍可查看 `invitedBy`（自己是否已绑定邀请人）与 `stats`。
 */
export const MyInviteSummaryResponseSchema = z.object({
  canInvite: z.boolean(),
  code: z.string().regex(INVITE_CODE_REGEX).nullable(),
  sharePath: z.string().nullable(),
  shareUrl: z.url().nullable(),
  stats: InviteStatsSchema,
  invitedBy: InvitedBySummarySchema.nullable(),
})
export type MyInviteSummaryResponse = z.infer<typeof MyInviteSummaryResponseSchema>

/** `GET /me/invite/records` 查询参数（入严：strictObject）。 */
export const MyInviteRecordsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).optional(),
  status: InvitationStatusFilterSchema.default('ALL'),
})
export type MyInviteRecordsQuery = z.infer<typeof MyInviteRecordsQuerySchema>

/** 我邀请的单个好友记录。 */
export const InviteRecordItemSchema = z.object({
  id: InvitationIdSchema,
  invitee: InviteUserSummarySchema,
  channel: InvitationChannelSchema,
  status: InvitationStatusSchema,
  createdAt: z.iso.datetime(),
  qualifiedAt: z.iso.datetime().nullable(),
})
export type InviteRecordItem = z.infer<typeof InviteRecordItemSchema>

/** `GET /me/invite/records` 响应体。 */
export const MyInviteRecordsResponseSchema = z.object({
  items: z.array(InviteRecordItemSchema),
  nextCursor: z.string().nullable(),
})
export type MyInviteRecordsResponse = z.infer<typeof MyInviteRecordsResponseSchema>
