import { INVITATION_ROUTES } from '@fish/contracts/invitations/routes'
import {
  type InvitationChannel,
  type InvitationStatusFilter,
  InviteAcceptResponseSchema,
  InviteResolveResponseSchema,
  MyInviteRecordsResponseSchema,
  MyInviteSummaryResponseSchema,
} from '@fish/contracts/invitations/schema'
import { DEMO_AUTH_ENABLED } from '@/features/auth/demo'
import {
  demoAcceptInvite,
  demoInviteRecords,
  demoResolveInvite,
  getDemoInviteSummary,
} from './invite-demo'
import { apiRequest } from './request'

/** 匿名预览邀请码对应的邀请人（分享链接落地弹层） */
export async function resolveInvite(code: string) {
  if (DEMO_AUTH_ENABLED) return InviteResolveResponseSchema.parse(demoResolveInvite(code))
  const data = await apiRequest(INVITATION_ROUTES.resolve(encodeURIComponent(code)))
  return InviteResolveResponseSchema.parse(data)
}

/** 我的邀请码 / 分享链接 / 统计 / 谁邀请了我 */
export async function fetchMyInvite() {
  if (DEMO_AUTH_ENABLED) return MyInviteSummaryResponseSchema.parse(getDemoInviteSummary())
  const data = await apiRequest(INVITATION_ROUTES.mySummary)
  return MyInviteSummaryResponseSchema.parse(data)
}

/** 我邀请的好友列表（游标分页；`status` 默认 ALL） */
export async function fetchMyInviteRecords(
  options: { cursor?: string; status?: InvitationStatusFilter; limit?: number } = {},
) {
  if (DEMO_AUTH_ENABLED) return MyInviteRecordsResponseSchema.parse(demoInviteRecords())
  const data = await apiRequest(INVITATION_ROUTES.myRecords, {
    query: {
      limit: options.limit ?? 20,
      status: options.status ?? 'ALL',
      ...(options.cursor ? { cursor: options.cursor } : {}),
    },
  })
  return MyInviteRecordsResponseSchema.parse(data)
}

/** 接受邀请；`channel` 区分手填邀请码与分享链接 */
export async function acceptInvite(code: string, channel: InvitationChannel = 'CODE') {
  if (DEMO_AUTH_ENABLED) return InviteAcceptResponseSchema.parse(demoAcceptInvite(channel))
  const data = await apiRequest(INVITATION_ROUTES.accept, {
    method: 'POST',
    body: { code, channel },
  })
  return InviteAcceptResponseSchema.parse(data)
}
