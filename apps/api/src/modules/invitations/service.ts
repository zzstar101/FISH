import type { AuthStatus } from '@fish/contracts/auth/user'
import {
  type InvitationErrorCode,
  type InviteAcceptInput,
  type InviteAcceptResponse,
  InviteCodeSchema,
  type InvitedBySummary,
  type InviteResolveResponse,
  type InviteUserSummary,
  type MyInviteRecordsQuery,
  type MyInviteRecordsResponse,
  type MyInviteSummaryResponse,
  normalizeInviteCode,
} from '@fish/contracts/invitations/schema'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { publicAvatarUrl } from '../uploads/avatar-url'
import { decodeInvitationCursor, encodeInvitationCursor } from './cursor'
import type { InvitationStore, InvitationUserRow, InvitedByRow } from './store'

export class InvitationServiceError extends Error {
  constructor(
    readonly status: 404 | 409 | 422 | 429,
    readonly code: InvitationErrorCode | 'VALIDATION_FAILED',
    message: string,
  ) {
    super(message)
    this.name = 'InvitationServiceError'
  }
}

export interface InvitationService {
  resolveCode(rawCode: string): Promise<InviteResolveResponse>
  getMySummary(userId: string, authStatus: AuthStatus): Promise<MyInviteSummaryResponse>
  accept(userId: string, input: InviteAcceptInput): Promise<InviteAcceptResponse>
  listMyRecords(userId: string, query: MyInviteRecordsQuery): Promise<MyInviteRecordsResponse>
}

function toUserSummary(row: InvitationUserRow): InviteUserSummary {
  return {
    id: encodePublicId(PUBLIC_ID_PREFIX.user, row.id),
    nickname: row.nickname,
    avatarUrl: publicAvatarUrl(row.avatarUrl),
    authStatus: row.authStatus,
  }
}

function toInvitedByDto(row: InvitedByRow): InvitedBySummary {
  return {
    id: encodePublicId(PUBLIC_ID_PREFIX.invitation, row.id),
    inviter: toUserSummary(row.inviter),
    channel: row.channel,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    qualifiedAt: row.qualifiedAt ? row.qualifiedAt.toISOString() : null,
  }
}

export function createInvitationService(deps: {
  store: InvitationStore
  webOrigin: string
}): InvitationService {
  const normalizedOrigin = deps.webOrigin.replace(/\/+$/, '')

  return {
    async resolveCode(rawCode) {
      const parsed = InviteCodeSchema.safeParse(rawCode)
      if (!parsed.success) {
        throw new InvitationServiceError(404, 'INVITE_CODE_INVALID', '邀请码无效或已失效')
      }
      const inviter = await deps.store.findInviterByCode(parsed.data)
      if (!inviter) {
        throw new InvitationServiceError(404, 'INVITE_CODE_INVALID', '邀请码无效或已失效')
      }
      return {
        code: parsed.data,
        inviter: toUserSummary(inviter),
      }
    },

    async getMySummary(userId, authStatus) {
      const canInvite = authStatus === 'VERIFIED'
      const [code, stats, invitedBy] = await Promise.all([
        canInvite ? deps.store.getOrCreateInviteCode(userId) : Promise.resolve(null),
        deps.store.getStats(userId),
        deps.store.findInvitedBy(userId),
      ])

      return {
        canInvite,
        code,
        sharePath: code ? `/pages/home/index?inv=${code}` : null,
        shareUrl: code ? `${normalizedOrigin}/pc/login?inv=${code}` : null,
        stats,
        invitedBy: invitedBy ? toInvitedByDto(invitedBy) : null,
      }
    },

    async accept(userId, input) {
      const code = normalizeInviteCode(input.code)
      const inviter = await deps.store.findInviterByCode(code)
      if (!inviter) {
        throw new InvitationServiceError(404, 'INVITE_CODE_INVALID', '邀请码无效或已失效')
      }
      if (inviter.id === userId) {
        throw new InvitationServiceError(422, 'INVITE_SELF_NOT_ALLOWED', '不能填写自己的邀请码')
      }

      const outcome = await deps.store.acceptInvitation({
        inviterId: inviter.id,
        inviteeId: userId,
        inviteCode: code,
        channel: input.channel,
      })

      if (outcome.kind === 'already-bound') {
        throw new InvitationServiceError(409, 'INVITE_ALREADY_BOUND', '当前账号已经绑定过邀请人')
      }
      if (outcome.kind === 'cycle') {
        throw new InvitationServiceError(
          409,
          'INVITE_CYCLE_NOT_ALLOWED',
          '不能与已邀请的好友互相邀请',
        )
      }

      return {
        created: outcome.created,
        invitation: toInvitedByDto(outcome.row),
      }
    },

    async listMyRecords(userId, query) {
      let decodedCursor = null
      if (query.cursor !== undefined) {
        decodedCursor = decodeInvitationCursor(query.cursor)
        if (!decodedCursor) {
          throw new InvitationServiceError(422, 'VALIDATION_FAILED', '分页游标不合法')
        }
      }

      const rows = await deps.store.listRecords(userId, {
        limit: query.limit,
        cursor: decodedCursor,
        status: query.status,
      })

      const hasMore = rows.length > query.limit
      const slice = hasMore ? rows.slice(0, query.limit) : rows
      const last = slice[slice.length - 1]

      return {
        items: slice.map((row) => ({
          id: encodePublicId(PUBLIC_ID_PREFIX.invitation, row.id),
          invitee: toUserSummary(row.invitee),
          channel: row.channel,
          status: row.status,
          createdAt: row.createdAt.toISOString(),
          qualifiedAt: row.qualifiedAt ? row.qualifiedAt.toISOString() : null,
        })),
        nextCursor:
          hasMore && last
            ? encodeInvitationCursor({ createdAt: last.createdAt, id: last.id })
            : null,
      }
    },
  }
}
