import {
  INVITE_CODE_ALPHABET,
  INVITE_CODE_LENGTH,
  type InvitationChannel,
  type InvitationStatus,
  type InvitationStatusFilter,
} from '@fish/contracts/invitations/schema'
import type { Db } from '@fish/db/client'
import { userInvitations, userInviteCodes } from '@fish/db/schema/invitations'
import { users } from '@fish/db/schema/users'
import { and, desc, eq, lt, or, sql } from 'drizzle-orm'
import { isUniqueViolation } from '../auth/unique'
import type { InvitationCursor } from './cursor'

export type InvitationUserRow = {
  id: string
  nickname: string
  avatarUrl: string | null
  authStatus: 'UNVERIFIED' | 'VERIFIED'
}

export type InvitedByRow = {
  id: string
  inviteCode: string
  channel: InvitationChannel
  status: InvitationStatus
  createdAt: Date
  qualifiedAt: Date | null
  inviter: InvitationUserRow
}

export type InviteRecordRow = {
  id: string
  channel: InvitationChannel
  status: InvitationStatus
  createdAt: Date
  qualifiedAt: Date | null
  invitee: InvitationUserRow
}

export type AcceptInvitationOutcome =
  | { kind: 'accepted'; created: boolean; row: InvitedByRow }
  | { kind: 'already-bound' }
  | { kind: 'cycle' }

export interface InvitationStore {
  getOrCreateInviteCode(userId: string): Promise<string>
  findInviterByCode(code: string): Promise<InvitationUserRow | null>
  getStats(inviterId: string): Promise<{ totalCount: number; qualifiedCount: number }>
  findInvitedBy(inviteeId: string): Promise<InvitedByRow | null>
  acceptInvitation(input: {
    inviterId: string
    inviteeId: string
    inviteCode: string
    channel: InvitationChannel
  }): Promise<AcceptInvitationOutcome>
  listRecords(
    inviterId: string,
    input: { limit: number; cursor: InvitationCursor | null; status: InvitationStatusFilter },
  ): Promise<InviteRecordRow[]>
}

const MAX_CODE_GENERATE_ATTEMPTS = 8

/** 使用密码学随机数生成 8 位无歧义邀请码。 */
export function generateInviteCode(): string {
  const bytes = new Uint8Array(INVITE_CODE_LENGTH)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < INVITE_CODE_LENGTH; i += 1) {
    out += INVITE_CODE_ALPHABET.charAt((bytes[i] ?? 0) % INVITE_CODE_ALPHABET.length)
  }
  return out
}

type DbExecutor = Db | Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * 在校园邮箱验证成功事务内调用：若该用户存在 `BOUND` 状态的受邀记录，
 * 幂等推进为 `QUALIFIED` 并记录达标时间。
 */
export async function qualifyInvitationOnCampusVerified(
  executor: DbExecutor,
  inviteeId: string,
  now: Date = new Date(),
): Promise<void> {
  await executor
    .update(userInvitations)
    .set({ status: 'QUALIFIED', qualifiedAt: now })
    .where(and(eq(userInvitations.inviteeId, inviteeId), eq(userInvitations.status, 'BOUND')))
}

async function selectInvitedBy(
  executor: DbExecutor,
  inviteeId: string,
): Promise<InvitedByRow | null> {
  const rows = await executor
    .select({
      id: userInvitations.id,
      inviteCode: userInvitations.inviteCode,
      channel: userInvitations.channel,
      status: userInvitations.status,
      createdAt: userInvitations.createdAt,
      qualifiedAt: userInvitations.qualifiedAt,
      inviterId: users.id,
      inviterNickname: users.nickname,
      inviterAvatarUrl: users.avatarUrl,
      inviterAuthStatus: users.authStatus,
    })
    .from(userInvitations)
    .innerJoin(users, eq(userInvitations.inviterId, users.id))
    .where(eq(userInvitations.inviteeId, inviteeId))
    .limit(1)

  const row = rows[0]
  if (!row) return null
  return {
    id: row.id,
    inviteCode: row.inviteCode,
    channel: row.channel,
    status: row.status,
    createdAt: row.createdAt,
    qualifiedAt: row.qualifiedAt,
    inviter: {
      id: row.inviterId,
      nickname: row.inviterNickname,
      avatarUrl: row.inviterAvatarUrl,
      authStatus: row.inviterAuthStatus,
    },
  }
}

export function createSqlInvitationStore(
  db: Db,
  codeGenerator: () => string = generateInviteCode,
): InvitationStore {
  return {
    async getOrCreateInviteCode(userId) {
      const existing = await db
        .select({ code: userInviteCodes.code })
        .from(userInviteCodes)
        .where(eq(userInviteCodes.userId, userId))
        .limit(1)
      if (existing[0]) return existing[0].code

      for (let attempt = 0; attempt < MAX_CODE_GENERATE_ATTEMPTS; attempt += 1) {
        const candidate = codeGenerator()
        try {
          const inserted = await db
            .insert(userInviteCodes)
            .values({ userId, code: candidate })
            .onConflictDoNothing({ target: userInviteCodes.userId })
            .returning({ code: userInviteCodes.code })
          if (inserted[0]) return inserted[0].code

          // 并发下本用户已有另一请求抢先写入
          const raced = await db
            .select({ code: userInviteCodes.code })
            .from(userInviteCodes)
            .where(eq(userInviteCodes.userId, userId))
            .limit(1)
          if (raced[0]) return raced[0].code
        } catch (error) {
          if (isUniqueViolation(error)) continue
          throw error
        }
      }
      throw new Error('生成唯一邀请码失败：超过最大重试次数')
    },

    async findInviterByCode(code) {
      const rows = await db
        .select({
          id: users.id,
          nickname: users.nickname,
          avatarUrl: users.avatarUrl,
          authStatus: users.authStatus,
        })
        .from(userInviteCodes)
        .innerJoin(users, eq(userInviteCodes.userId, users.id))
        .where(
          and(
            eq(userInviteCodes.code, code),
            eq(users.accountStatus, 'ACTIVE'),
            eq(users.authStatus, 'VERIFIED'),
          ),
        )
        .limit(1)
      return rows[0] ?? null
    },

    async getStats(inviterId) {
      const rows = await db
        .select({
          totalCount: sql<number>`count(*)::int`,
          qualifiedCount: sql<number>`count(*) filter (where ${userInvitations.status} = 'QUALIFIED')::int`,
        })
        .from(userInvitations)
        .where(eq(userInvitations.inviterId, inviterId))
      const row = rows[0]
      return {
        totalCount: row?.totalCount ?? 0,
        qualifiedCount: row?.qualifiedCount ?? 0,
      }
    },

    findInvitedBy(inviteeId) {
      return selectInvitedBy(db, inviteeId)
    },

    async acceptInvitation(input) {
      return db.transaction(async (tx) => {
        // 0. 对排序后的用户对加事务级咨询锁，串行化 A↔B 并发互邀竞态（无死锁）
        const [firstId, secondId] =
          input.inviterId < input.inviteeId
            ? [input.inviterId, input.inviteeId]
            : [input.inviteeId, input.inviterId]
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`invite_pair:${firstId}:${secondId}`}))`,
        )

        // 1. 已有绑定检查（同码幂等，异码冲突）
        const existing = await selectInvitedBy(tx, input.inviteeId)
        if (existing) {
          if (existing.inviter.id === input.inviterId && existing.inviteCode === input.inviteCode) {
            return { kind: 'accepted', created: false, row: existing }
          }
          return { kind: 'already-bound' }
        }

        // 2. 禁止互邀：若当前被邀请人此前已经邀请过目标邀请人，拒绝形成双向循环
        const reverse = await tx
          .select({ id: userInvitations.id })
          .from(userInvitations)
          .where(
            and(
              eq(userInvitations.inviterId, input.inviteeId),
              eq(userInvitations.inviteeId, input.inviterId),
            ),
          )
          .limit(1)
        if (reverse.length > 0) return { kind: 'cycle' }

        // 3. 加 FOR SHARE 锁读取被邀请人当前认证态，与校园认证事务（UPDATE users + qualifyInvitation）线性化：
        // 若对方正在完成认证则等待其提交后看到 VERIFIED；若此处先拿到锁则认证事务等待此处提交后再把 BOUND 推进为 QUALIFIED。
        const inviteeRows = await tx
          .select({ authStatus: users.authStatus })
          .from(users)
          .where(eq(users.id, input.inviteeId))
          .for('share')
          .limit(1)
        const alreadyVerified = inviteeRows[0]?.authStatus === 'VERIFIED'
        const now = new Date()

        // 4. 使用 onConflictDoNothing 避免唯一冲突中止当前 Postgres 事务
        const inserted = await tx
          .insert(userInvitations)
          .values({
            inviterId: input.inviterId,
            inviteeId: input.inviteeId,
            inviteCode: input.inviteCode,
            channel: input.channel,
            status: alreadyVerified ? 'QUALIFIED' : 'BOUND',
            qualifiedAt: alreadyVerified ? now : null,
            createdAt: now,
          })
          .onConflictDoNothing({ target: userInvitations.inviteeId })
          .returning({ id: userInvitations.id })

        if (inserted.length === 0) {
          // 并发竞争唯一索引：回读确认是同码幂等还是异码冲突
          const raced = await selectInvitedBy(tx, input.inviteeId)
          if (
            raced &&
            raced.inviter.id === input.inviterId &&
            raced.inviteCode === input.inviteCode
          ) {
            return { kind: 'accepted', created: false, row: raced }
          }
          return { kind: 'already-bound' }
        }

        const created = await selectInvitedBy(tx, input.inviteeId)
        if (!created) throw new Error('acceptInvitation: inserted row not found')
        return { kind: 'accepted', created: true, row: created }
      })
    },

    async listRecords(inviterId, { limit, cursor, status }) {
      const conditions = [eq(userInvitations.inviterId, inviterId)]
      if (status !== 'ALL') {
        conditions.push(eq(userInvitations.status, status))
      }
      if (cursor) {
        const cursorCond = or(
          lt(userInvitations.createdAt, cursor.createdAt),
          and(eq(userInvitations.createdAt, cursor.createdAt), lt(userInvitations.id, cursor.id)),
        )
        if (cursorCond) conditions.push(cursorCond)
      }

      const rows = await db
        .select({
          id: userInvitations.id,
          channel: userInvitations.channel,
          status: userInvitations.status,
          createdAt: userInvitations.createdAt,
          qualifiedAt: userInvitations.qualifiedAt,
          inviteeId: users.id,
          inviteeNickname: users.nickname,
          inviteeAvatarUrl: users.avatarUrl,
          inviteeAuthStatus: users.authStatus,
        })
        .from(userInvitations)
        .innerJoin(users, eq(userInvitations.inviteeId, users.id))
        .where(and(...conditions))
        .orderBy(desc(userInvitations.createdAt), desc(userInvitations.id))
        .limit(limit + 1)

      return rows.map((row) => ({
        id: row.id,
        channel: row.channel,
        status: row.status,
        createdAt: row.createdAt,
        qualifiedAt: row.qualifiedAt,
        invitee: {
          id: row.inviteeId,
          nickname: row.inviteeNickname,
          avatarUrl: row.inviteeAvatarUrl,
          authStatus: row.inviteeAuthStatus,
        },
      }))
    },
  }
}
