import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { INVITATION_ROUTES } from '@fish/contracts/invitations/routes'
import {
  InviteAcceptResponseSchema,
  InviteResolveResponseSchema,
  MyInviteRecordsResponseSchema,
  MyInviteSummaryResponseSchema,
} from '@fish/contracts/invitations/schema'
import { createDb, type Db } from '@fish/db/client'
import { users } from '@fish/db/schema/users'
import { loadServerEnv } from '@fish/shared/env'
import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/migrator'
import { createApp } from './app'
import { createTestUser } from './modules/auth/testing'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  throw new Error('集成测试需要 DATABASE_URL：先 bun run db:up && bun run db:migrate')
}

const migrationsFolder = Bun.fileURLToPath(
  new URL('../../../packages/db/src/migrations', import.meta.url),
)

const scratchDatabase = `fish_invitations_app_test_${process.pid}`
const scratchUrl = (() => {
  const url = new URL(databaseUrl)
  url.pathname = `/${scratchDatabase}`
  return url.toString()
})()

const OUTBOX_PATH = `${import.meta.dir}/.test-invitations-outbox-${process.pid}.jsonl`

const admin = createDb(databaseUrl)
let db: Db
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  process.env.MAIL_OUTBOX_PATH = OUTBOX_PATH
  await admin.$client.unsafe(`create database "${scratchDatabase}"`)
  db = createDb(scratchUrl)
  await migrate(db, { migrationsFolder })
  app = createApp(
    { ...loadServerEnv(), DATABASE_URL: scratchUrl },
    { transport: 'outbox' },
    undefined,
    undefined,
    { transport: 'stub' },
  )
})

afterAll(async () => {
  await db.$client.close()
  await admin.$client.unsafe(`drop database if exists "${scratchDatabase}" with (force)`)
  await admin.$client.close()
  await Bun.file(OUTBOX_PATH)
    .delete()
    .catch(() => undefined)
})

function jsonPost(body: unknown, cookie: string): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  }
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

describe('邀请好友后端主链', () => {
  test('仅已认证用户可生成邀请码与分享链接，未认证用户 canInvite=false 且 code=null', async () => {
    const unverified = await createTestUser(db, { nickname: '未认证甲', authStatus: 'UNVERIFIED' })
    const verified = await createTestUser(db, { nickname: '已认证乙', authStatus: 'VERIFIED' })

    const unverifiedRes = await app.request(INVITATION_ROUTES.mySummary, {
      headers: { cookie: unverified.cookie },
    })
    expect(unverifiedRes.status).toBe(200)
    const unverifiedBody = MyInviteSummaryResponseSchema.parse(await unverifiedRes.json())
    expect(unverifiedBody.canInvite).toBe(false)
    expect(unverifiedBody.code).toBeNull()
    expect(unverifiedBody.sharePath).toBeNull()
    expect(unverifiedBody.shareUrl).toBeNull()
    expect(unverifiedBody.stats).toEqual({ totalCount: 0, qualifiedCount: 0 })

    const verifiedRes1 = await app.request(INVITATION_ROUTES.mySummary, {
      headers: { cookie: verified.cookie },
    })
    expect(verifiedRes1.status).toBe(200)
    const verifiedBody1 = MyInviteSummaryResponseSchema.parse(await verifiedRes1.json())
    expect(verifiedBody1.canInvite).toBe(true)
    expect(verifiedBody1.code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/)
    expect(verifiedBody1.sharePath).toBe(`/pages/home/index?inv=${verifiedBody1.code}`)
    expect(verifiedBody1.shareUrl).toContain(`/pc/login?inv=${verifiedBody1.code}`)

    // 幂等：重复调用返回同一个邀请码
    const verifiedRes2 = await app.request(INVITATION_ROUTES.mySummary, {
      headers: { cookie: verified.cookie },
    })
    const verifiedBody2 = MyInviteSummaryResponseSchema.parse(await verifiedRes2.json())
    expect(verifiedBody2.code).toBe(verifiedBody1.code)
  })

  test('链接匿名预览 + 未认证新用户通过邀请码/链接绑定 + 校园认证后自动升级 QUALIFIED 双计数', async () => {
    const inviter = await createTestUser(db, { nickname: '学长阿岚', authStatus: 'VERIFIED' })
    const inviteeByCode = await createTestUser(db, {
      nickname: '新生小周',
      authStatus: 'UNVERIFIED',
    })
    const inviteeByLink = await createTestUser(db, {
      nickname: '老生已认证',
      authStatus: 'VERIFIED',
    })

    const summaryRes = await app.request(INVITATION_ROUTES.mySummary, {
      headers: { cookie: inviter.cookie },
    })
    const { code } = MyInviteSummaryResponseSchema.parse(await summaryRes.json())
    expect(code).not.toBeNull()
    if (!code) throw new Error('expected invite code')

    // 1. 匿名预览（小写 + 空白容错）
    const resolveRes = await app.request(INVITATION_ROUTES.resolve(code.toLowerCase()))
    expect(resolveRes.status).toBe(200)
    const resolved = InviteResolveResponseSchema.parse(await resolveRes.json())
    expect(resolved.code).toBe(code)
    expect(resolved.inviter.nickname).toBe('学长阿岚')

    // 2. 未认证新用户填写邀请码（不被 #797 拦截），初始状态 BOUND
    const acceptCodeRes = await app.request(
      INVITATION_ROUTES.accept,
      jsonPost({ code: `  ${code.toLowerCase()}  `, channel: 'CODE' }, inviteeByCode.cookie),
    )
    expect(acceptCodeRes.status).toBe(201)
    const acceptCodeBody = InviteAcceptResponseSchema.parse(await acceptCodeRes.json())
    expect(acceptCodeBody.created).toBe(true)
    expect(acceptCodeBody.invitation.channel).toBe('CODE')
    expect(acceptCodeBody.invitation.status).toBe('BOUND')
    expect(acceptCodeBody.invitation.qualifiedAt).toBeNull()

    // 同码重试幂等 200
    const retryRes = await app.request(
      INVITATION_ROUTES.accept,
      jsonPost({ code, channel: 'CODE' }, inviteeByCode.cookie),
    )
    expect(retryRes.status).toBe(200)
    expect(InviteAcceptResponseSchema.parse(await retryRes.json()).created).toBe(false)

    // 3. 已认证用户通过链接补绑（不限注册时间），直接为 QUALIFIED
    const acceptLinkRes = await app.request(
      INVITATION_ROUTES.accept,
      jsonPost({ code, channel: 'LINK' }, inviteeByLink.cookie),
    )
    expect(acceptLinkRes.status).toBe(201)
    const acceptLinkBody = InviteAcceptResponseSchema.parse(await acceptLinkRes.json())
    expect(acceptLinkBody.invitation.channel).toBe('LINK')
    expect(acceptLinkBody.invitation.status).toBe('QUALIFIED')
    expect(acceptLinkBody.invitation.qualifiedAt).not.toBeNull()

    // 4. 此时邀请人统计：totalCount=2, qualifiedCount=1
    const statsBeforeRes = await app.request(INVITATION_ROUTES.mySummary, {
      headers: { cookie: inviter.cookie },
    })
    const statsBefore = MyInviteSummaryResponseSchema.parse(await statsBeforeRes.json())
    expect(statsBefore.stats).toEqual({ totalCount: 2, qualifiedCount: 1 })

    // 5. 未认证被邀请人完成校园邮箱认证 → 同事务自动升级为 QUALIFIED
    const email = `invitee-${Date.now()}@gzasc.edu.cn`
    expect(
      (await app.request('/auth/verification/code', jsonPost({ email }, inviteeByCode.cookie)))
        .status,
    ).toBe(200)
    const outboxText = await Bun.file(OUTBOX_PATH).text()
    const lines = outboxText.trim().split('\n')
    const lastMail = JSON.parse(lines[lines.length - 1] ?? '{}') as { subject?: string }
    const verifyCode = /(\d{6})/.exec(lastMail.subject ?? '')?.[1]
    expect(verifyCode).toMatch(/^\d{6}$/)
    expect(
      (
        await app.request(
          '/auth/verification/verify',
          jsonPost({ email, code: verifyCode }, inviteeByCode.cookie),
        )
      ).status,
    ).toBe(200)

    // 6. 认证完成后邀请人统计：totalCount=2, qualifiedCount=2
    const statsAfterRes = await app.request(INVITATION_ROUTES.mySummary, {
      headers: { cookie: inviter.cookie },
    })
    const statsAfter = MyInviteSummaryResponseSchema.parse(await statsAfterRes.json())
    expect(statsAfter.stats).toEqual({ totalCount: 2, qualifiedCount: 2 })

    // 7. 分页与状态筛选验证
    const page1Res = await app.request(`${INVITATION_ROUTES.myRecords}?limit=1&status=QUALIFIED`, {
      headers: { cookie: inviter.cookie },
    })
    expect(page1Res.status).toBe(200)
    const page1 = MyInviteRecordsResponseSchema.parse(await page1Res.json())
    expect(page1.items).toHaveLength(1)
    expect(page1.nextCursor).not.toBeNull()

    const page2Res = await app.request(
      `${INVITATION_ROUTES.myRecords}?limit=1&status=QUALIFIED&cursor=${encodeURIComponent(page1.nextCursor ?? '')}`,
      { headers: { cookie: inviter.cookie } },
    )
    expect(page2Res.status).toBe(200)
    const page2 = MyInviteRecordsResponseSchema.parse(await page2Res.json())
    expect(page2.items).toHaveLength(1)
    expect(page2.items[0]?.id).not.toBe(page1.items[0]?.id)
    expect(page2.nextCursor).toBeNull()

    const boundOnlyRes = await app.request(`${INVITATION_ROUTES.myRecords}?status=BOUND`, {
      headers: { cookie: inviter.cookie },
    })
    expect(MyInviteRecordsResponseSchema.parse(await boundOnlyRes.json()).items).toHaveLength(0)
  })

  test('防刷与边界规则：自邀 422、互邀 409、重复绑异码 409、无效码/已注销邀请人 404', async () => {
    const userA = await createTestUser(db, { nickname: '用户A', authStatus: 'VERIFIED' })
    const userB = await createTestUser(db, { nickname: '用户B', authStatus: 'VERIFIED' })
    const userC = await createTestUser(db, { nickname: '用户C', authStatus: 'VERIFIED' })
    const deletedInviter = await createTestUser(db, {
      nickname: '将注销用户',
      authStatus: 'VERIFIED',
    })

    const getCode = async (cookie: string): Promise<string> => {
      const res = await app.request(INVITATION_ROUTES.mySummary, { headers: { cookie } })
      const summary = MyInviteSummaryResponseSchema.parse(await res.json())
      if (!summary.code) throw new Error('Expected verified user to have an invite code')
      return summary.code
    }

    const codeA = await getCode(userA.cookie)
    const codeB = await getCode(userB.cookie)
    const codeC = await getCode(userC.cookie)
    const codeDeleted = await getCode(deletedInviter.cookie)

    // 1. 自邀 422
    const selfRes = await app.request(
      INVITATION_ROUTES.accept,
      jsonPost({ code: codeA, channel: 'CODE' }, userA.cookie),
    )
    expect(selfRes.status).toBe(422)
    expect(await errorCode(selfRes)).toBe('INVITE_SELF_NOT_ALLOWED')

    // 2. A 邀请 B 成功
    expect(
      (
        await app.request(
          INVITATION_ROUTES.accept,
          jsonPost({ code: codeA, channel: 'CODE' }, userB.cookie),
        )
      ).status,
    ).toBe(201)

    // 3. B 试图再绑 C → 409 INVITE_ALREADY_BOUND
    const dupRes = await app.request(
      INVITATION_ROUTES.accept,
      jsonPost({ code: codeC, channel: 'CODE' }, userB.cookie),
    )
    expect(dupRes.status).toBe(409)
    expect(await errorCode(dupRes)).toBe('INVITE_ALREADY_BOUND')

    // 4. A 试图反过来填 B 的码（互邀）→ 409 INVITE_CYCLE_NOT_ALLOWED
    const cycleRes = await app.request(
      INVITATION_ROUTES.accept,
      jsonPost({ code: codeB, channel: 'CODE' }, userA.cookie),
    )
    expect(cycleRes.status).toBe(409)
    expect(await errorCode(cycleRes)).toBe('INVITE_CYCLE_NOT_ALLOWED')

    // 5. 不存在的码 → 404 INVITE_CODE_INVALID
    const invalidRes = await app.request(INVITATION_ROUTES.resolve('22222222'))
    expect(invalidRes.status).toBe(404)
    expect(await errorCode(invalidRes)).toBe('INVITE_CODE_INVALID')

    // 6. 邀请人已注销 → 预览与绑定都 404 INVITE_CODE_INVALID
    await db
      .update(users)
      .set({ accountStatus: 'DELETED' })
      .where(eq(users.id, deletedInviter.userId))
    const deletedResolve = await app.request(INVITATION_ROUTES.resolve(codeDeleted))
    expect(deletedResolve.status).toBe(404)
    expect(await errorCode(deletedResolve)).toBe('INVITE_CODE_INVALID')

    const deletedAccept = await app.request(
      INVITATION_ROUTES.accept,
      jsonPost({ code: codeDeleted, channel: 'LINK' }, userC.cookie),
    )
    expect(deletedAccept.status).toBe(404)
    expect(await errorCode(deletedAccept)).toBe('INVITE_CODE_INVALID')
  })
})
