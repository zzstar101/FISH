import { describe, expect, test } from 'bun:test'
import { INVITATION_ROUTES } from '@fish/contracts/invitations/routes'
import {
  type InvitationChannel,
  type InvitationStatus,
  InviteAcceptResponseSchema,
  InviteResolveResponseSchema,
  MyInviteRecordsResponseSchema,
  MyInviteSummaryResponseSchema,
} from '@fish/contracts/invitations/schema'
import { newId } from '@fish/db/ids'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import type { MiddlewareHandler } from 'hono'
import type { AuthVariables } from '../auth/middleware'
import type { RestrictionGuard } from '../governance/guard'
import { createInvitationsRouter } from './router'
import { createInvitationService, InvitationServiceError } from './service'
import type { InvitationStore, InvitationUserRow, InvitedByRow } from './store'

type FakeUser = InvitationUserRow & { accountStatus: 'ACTIVE' | 'DELETED' }

type FakeInvitation = {
  id: string
  inviterId: string
  inviteeId: string
  inviteCode: string
  channel: InvitationChannel
  status: InvitationStatus
  createdAt: Date
  qualifiedAt: Date | null
}

function createFakeStore(initialUsers: FakeUser[]): {
  store: InvitationStore
  verifyUser(userId: string): void
  deleteUser(userId: string): void
} {
  const users = new Map(initialUsers.map((u) => [u.id, { ...u }]))
  const codesByUser = new Map<string, string>()
  const userByCode = new Map<string, string>()
  const invitations: FakeInvitation[] = []
  let seq = 2

  const toUserRow = (userId: string): InvitationUserRow => {
    const user = users.get(userId)
    if (!user) throw new Error(`missing user ${userId}`)
    return {
      id: user.id,
      nickname: user.nickname,
      avatarUrl: user.avatarUrl,
      authStatus: user.authStatus,
    }
  }

  const toInvitedByRow = (inv: FakeInvitation): InvitedByRow => ({
    id: inv.id,
    inviteCode: inv.inviteCode,
    channel: inv.channel,
    status: inv.status,
    createdAt: inv.createdAt,
    qualifiedAt: inv.qualifiedAt,
    inviter: toUserRow(inv.inviterId),
  })

  const store: InvitationStore = {
    async getOrCreateInviteCode(userId) {
      const existing = codesByUser.get(userId)
      if (existing) return existing
      const code = `ABCD234${seq}`.slice(0, 8)
      seq += 1
      codesByUser.set(userId, code)
      userByCode.set(code, userId)
      return code
    },

    async findInviterByCode(code) {
      const userId = userByCode.get(code)
      if (!userId) return null
      const user = users.get(userId)
      if (user?.accountStatus !== 'ACTIVE' || user.authStatus !== 'VERIFIED') return null
      return toUserRow(userId)
    },

    async getStats(inviterId) {
      const own = invitations.filter((inv) => inv.inviterId === inviterId)
      return {
        totalCount: own.length,
        qualifiedCount: own.filter((inv) => inv.status === 'QUALIFIED').length,
      }
    },

    async findInvitedBy(inviteeId) {
      const found = invitations.find((inv) => inv.inviteeId === inviteeId)
      return found ? toInvitedByRow(found) : null
    },

    async acceptInvitation(input) {
      const existing = invitations.find((inv) => inv.inviteeId === input.inviteeId)
      if (existing) {
        if (existing.inviterId === input.inviterId && existing.inviteCode === input.inviteCode) {
          return { kind: 'accepted', created: false, row: toInvitedByRow(existing) }
        }
        return { kind: 'already-bound' }
      }
      const reverse = invitations.find(
        (inv) => inv.inviterId === input.inviteeId && inv.inviteeId === input.inviterId,
      )
      if (reverse) return { kind: 'cycle' }

      const invitee = users.get(input.inviteeId)
      const verified = invitee?.authStatus === 'VERIFIED'
      const now = new Date(Date.now() + invitations.length * 1000)
      const created: FakeInvitation = {
        id: newId(),
        inviterId: input.inviterId,
        inviteeId: input.inviteeId,
        inviteCode: input.inviteCode,
        channel: input.channel,
        status: verified ? 'QUALIFIED' : 'BOUND',
        createdAt: now,
        qualifiedAt: verified ? now : null,
      }
      invitations.push(created)
      return { kind: 'accepted', created: true, row: toInvitedByRow(created) }
    },

    async listRecords(inviterId, { limit, cursor, status }) {
      const filtered = invitations
        .filter((inv) => inv.inviterId === inviterId)
        .filter((inv) => status === 'ALL' || inv.status === status)
        .sort((a, b) => {
          const dt = b.createdAt.getTime() - a.createdAt.getTime()
          return dt !== 0 ? dt : b.id.localeCompare(a.id)
        })
        .filter((inv) => {
          if (!cursor) return true
          const t = inv.createdAt.getTime()
          const ct = cursor.createdAt.getTime()
          return t < ct || (t === ct && inv.id < cursor.id)
        })
        .slice(0, limit + 1)

      return filtered.map((inv) => ({
        id: inv.id,
        channel: inv.channel,
        status: inv.status,
        createdAt: inv.createdAt,
        qualifiedAt: inv.qualifiedAt,
        invitee: toUserRow(inv.inviteeId),
      }))
    },
  }

  return {
    store,
    verifyUser(userId) {
      const user = users.get(userId)
      if (user) user.authStatus = 'VERIFIED'
      const inv = invitations.find((item) => item.inviteeId === userId && item.status === 'BOUND')
      if (inv) {
        inv.status = 'QUALIFIED'
        inv.qualifiedAt = new Date()
      }
    },
    deleteUser(userId) {
      const user = users.get(userId)
      if (user) user.accountStatus = 'DELETED'
    },
  }
}

describe('invitations service & router unit tests', () => {
  test('未认证用户无法生成邀请码，已认证用户可生成并通过 CODE/LINK 邀请且达标统计正确', async () => {
    const inviterId = newId()
    const unverifiedInviteeId = newId()
    const verifiedInviteeId = newId()
    const { store, verifyUser } = createFakeStore([
      {
        id: inviterId,
        nickname: '邀请人',
        avatarUrl: null,
        authStatus: 'VERIFIED',
        accountStatus: 'ACTIVE',
      },
      {
        id: unverifiedInviteeId,
        nickname: '新同学',
        avatarUrl: null,
        authStatus: 'UNVERIFIED',
        accountStatus: 'ACTIVE',
      },
      {
        id: verifiedInviteeId,
        nickname: '已认证同学',
        avatarUrl: null,
        authStatus: 'VERIFIED',
        accountStatus: 'ACTIVE',
      },
    ])

    const service = createInvitationService({ store, webOrigin: 'https://fish.campus.test/' })

    // 未认证用户 GET /me/invite
    const unverifiedSummary = await service.getMySummary(unverifiedInviteeId, 'UNVERIFIED')
    expect(unverifiedSummary.canInvite).toBe(false)
    expect(unverifiedSummary.code).toBeNull()
    expect(unverifiedSummary.sharePath).toBeNull()
    expect(unverifiedSummary.shareUrl).toBeNull()

    // 已认证用户 GET /me/invite
    const inviterSummary = await service.getMySummary(inviterId, 'VERIFIED')
    expect(inviterSummary.canInvite).toBe(true)
    expect(inviterSummary.code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/)
    const code = inviterSummary.code ?? ''
    expect(inviterSummary.sharePath).toBe(`/pages/home/index?inv=${code}`)
    expect(inviterSummary.shareUrl).toBe(`https://fish.campus.test/pc/login?inv=${code}`)

    // 匿名解析（支持小写与前后空格）
    const resolved = await service.resolveCode(`  ${code.toLowerCase()} `)
    expect(resolved.code).toBe(code)
    expect(resolved.inviter.nickname).toBe('邀请人')

    // 未认证新用户通过 CODE 绑定 → BOUND
    const accepted1 = await service.accept(unverifiedInviteeId, { code, channel: 'CODE' })
    expect(accepted1.created).toBe(true)
    expect(accepted1.invitation.status).toBe('BOUND')

    // 同码重试幂等
    const retry = await service.accept(unverifiedInviteeId, { code, channel: 'LINK' })
    expect(retry.created).toBe(false)
    expect(retry.invitation.id).toBe(accepted1.invitation.id)

    // 已认证老用户通过 LINK 绑定 → 直接 QUALIFIED
    const accepted2 = await service.accept(verifiedInviteeId, { code, channel: 'LINK' })
    expect(accepted2.created).toBe(true)
    expect(accepted2.invitation.status).toBe('QUALIFIED')

    const midStats = (await service.getMySummary(inviterId, 'VERIFIED')).stats
    expect(midStats).toEqual({ totalCount: 2, qualifiedCount: 1 })

    // 新同学完成校园认证后 → 自动推进为 QUALIFIED
    verifyUser(unverifiedInviteeId)
    const finalStats = (await service.getMySummary(inviterId, 'VERIFIED')).stats
    expect(finalStats).toEqual({ totalCount: 2, qualifiedCount: 2 })

    // 分页查询
    const page1 = await service.listMyRecords(inviterId, { limit: 1, status: 'ALL' })
    expect(page1.items).toHaveLength(1)
    expect(page1.nextCursor).not.toBeNull()
    const page2 = await service.listMyRecords(inviterId, {
      limit: 1,
      status: 'ALL',
      cursor: page1.nextCursor ?? undefined,
    })
    expect(page2.items).toHaveLength(1)
    expect(page2.nextCursor).toBeNull()
  })

  test('路由层状态码与防作弊边界：自邀 422 / 异码重绑 409 / 互邀 409 / 注销邀请人 404', async () => {
    const userA = newId()
    const userB = newId()
    const userC = newId()
    const deletedInviter = newId()
    const usersById = new Map<string, { authStatus: 'VERIFIED' | 'UNVERIFIED' }>([
      [userA, { authStatus: 'VERIFIED' }],
      [userB, { authStatus: 'VERIFIED' }],
      [userC, { authStatus: 'VERIFIED' }],
      [deletedInviter, { authStatus: 'VERIFIED' }],
    ])

    const { store, deleteUser } = createFakeStore([
      {
        id: userA,
        nickname: 'A',
        avatarUrl: null,
        authStatus: 'VERIFIED',
        accountStatus: 'ACTIVE',
      },
      {
        id: userB,
        nickname: 'B',
        avatarUrl: null,
        authStatus: 'VERIFIED',
        accountStatus: 'ACTIVE',
      },
      {
        id: userC,
        nickname: 'C',
        avatarUrl: null,
        authStatus: 'VERIFIED',
        accountStatus: 'ACTIVE',
      },
      {
        id: deletedInviter,
        nickname: 'Deleted',
        avatarUrl: null,
        authStatus: 'VERIFIED',
        accountStatus: 'ACTIVE',
      },
    ])

    const service = createInvitationService({ store, webOrigin: 'https://fish.campus.test' })
    const requireAuth: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
      const uid = c.req.header('x-test-user')
      if (!uid) return c.json({ error: { code: 'UNAUTHORIZED', message: '未登录' } }, 401)
      const meta = usersById.get(uid)
      if (!meta) return c.json({ error: { code: 'UNAUTHORIZED', message: '未登录' } }, 401)
      c.set('userId', uid)
      c.set('me', {
        id: encodePublicId(PUBLIC_ID_PREFIX.user, uid),
        uid: '1000000001',
        nickname: 'test',
        avatarUrl: null,
        authStatus: meta.authStatus,
        verifiedAt: null,
        phoneBound: false,
        maskedPhone: null,
        signature: null,
      })
      await next()
    }
    const passthrough: MiddlewareHandler = async (_c, next) => {
      await next()
    }
    const guard: RestrictionGuard = {
      write: passthrough,
      publish: passthrough,
    }

    const router = createInvitationsRouter({ service, requireAuth, guard })

    const getCode = async (uid: string): Promise<string> => {
      const res = await router.request(INVITATION_ROUTES.mySummary, {
        headers: { 'x-test-user': uid },
      })
      expect(res.status).toBe(200)
      const data = MyInviteSummaryResponseSchema.parse(await res.json())
      if (!data.code) throw new Error('expected code')
      return data.code
    }

    const codeA = await getCode(userA)
    const codeB = await getCode(userB)
    const codeC = await getCode(userC)
    const codeDeleted = await getCode(deletedInviter)

    // 匿名解析通过 schema
    const resolveRes = await router.request(INVITATION_ROUTES.resolve(codeA))
    expect(resolveRes.status).toBe(200)
    expect(InviteResolveResponseSchema.parse(await resolveRes.json()).code).toBe(codeA)

    // 自邀 422
    const selfRes = await router.request(INVITATION_ROUTES.accept, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user': userA },
      body: JSON.stringify({ code: codeA, channel: 'CODE' }),
    })
    expect(selfRes.status).toBe(422)
    expect(((await selfRes.json()) as { error: { code: string } }).error.code).toBe(
      'INVITE_SELF_NOT_ALLOWED',
    )

    // B 绑定 A → 201，再次同码 → 200
    const bAcceptA = await router.request(INVITATION_ROUTES.accept, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user': userB },
      body: JSON.stringify({ code: codeA, channel: 'LINK' }),
    })
    expect(bAcceptA.status).toBe(201)
    expect(InviteAcceptResponseSchema.parse(await bAcceptA.json()).created).toBe(true)

    const bRetryA = await router.request(INVITATION_ROUTES.accept, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user': userB },
      body: JSON.stringify({ code: codeA, channel: 'CODE' }),
    })
    expect(bRetryA.status).toBe(200)
    expect(InviteAcceptResponseSchema.parse(await bRetryA.json()).created).toBe(false)

    // B 再绑 C → 409 INVITE_ALREADY_BOUND
    const bAcceptC = await router.request(INVITATION_ROUTES.accept, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user': userB },
      body: JSON.stringify({ code: codeC, channel: 'CODE' }),
    })
    expect(bAcceptC.status).toBe(409)
    expect(((await bAcceptC.json()) as { error: { code: string } }).error.code).toBe(
      'INVITE_ALREADY_BOUND',
    )

    // A 反绑 B → 409 INVITE_CYCLE_NOT_ALLOWED
    const aAcceptB = await router.request(INVITATION_ROUTES.accept, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user': userA },
      body: JSON.stringify({ code: codeB, channel: 'CODE' }),
    })
    expect(aAcceptB.status).toBe(409)
    expect(((await aAcceptB.json()) as { error: { code: string } }).error.code).toBe(
      'INVITE_CYCLE_NOT_ALLOWED',
    )

    // 邀请人注销后 → resolve 404 & accept 404
    deleteUser(deletedInviter)
    expect((await router.request(INVITATION_ROUTES.resolve(codeDeleted))).status).toBe(404)
    const cAcceptDeleted = await router.request(INVITATION_ROUTES.accept, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user': userC },
      body: JSON.stringify({ code: codeDeleted, channel: 'CODE' }),
    })
    expect(cAcceptDeleted.status).toBe(404)

    // 记录列表接口校验 + 非法游标 422
    const listRes = await router.request(`${INVITATION_ROUTES.myRecords}?status=QUALIFIED`, {
      headers: { 'x-test-user': userA },
    })
    expect(listRes.status).toBe(200)
    expect(MyInviteRecordsResponseSchema.parse(await listRes.json()).items).toHaveLength(1)

    const badCursorRes = await router.request(
      `${INVITATION_ROUTES.myRecords}?cursor=not-a-cursor`,
      {
        headers: { 'x-test-user': userA },
      },
    )
    expect(badCursorRes.status).toBe(422)

    // 非法格式码 resolve 抛 InvitationServiceError(404)
    await expect(service.resolveCode('0O1IL!!!')).rejects.toBeInstanceOf(InvitationServiceError)
  })
})
