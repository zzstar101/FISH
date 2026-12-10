import { sql } from 'drizzle-orm'
import { check, index, pgEnum, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { createdAt, primaryKey, timestamptz } from './common'
import { users } from './users'

/** 邀请来源渠道：手动填写邀请码 或 通过分享链接进入。 */
export const invitationChannelEnum = pgEnum('invitation_channel', ['CODE', 'LINK'])

/** 邀请达标状态：BOUND=已绑定，QUALIFIED=被邀请人已完成校园认证。 */
export const invitationStatusEnum = pgEnum('invitation_status', ['BOUND', 'QUALIFIED'])

/**
 * 用户专属邀请码表（一人一码，仅已完成校园认证的用户可生成）。
 * 8 位 Crockford 风格无歧义字符集（去掉 0/O/1/I/L）。
 */
export const userInviteCodes = pgTable(
  'user_invite_codes',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('user_invite_codes_code_uq').on(table.code),
    check(
      'user_invite_codes_code_format',
      sql`${table.code} ~ '^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$'`,
    ),
  ],
)

/**
 * 邀请关系与统计事实表：
 * - `invitee_id` 全局唯一：一个账号终身最多只能绑定一个邀请人；
 * - 禁止自邀；状态与 `qualified_at` 时间戳保持一致。
 */
export const userInvitations = pgTable(
  'user_invitations',
  {
    ...primaryKey(),
    inviterId: uuid('inviter_id')
      .notNull()
      .references(() => users.id),
    inviteeId: uuid('invitee_id')
      .notNull()
      .references(() => users.id),
    inviteCode: text('invite_code').notNull(),
    channel: invitationChannelEnum('channel').notNull(),
    status: invitationStatusEnum('status').notNull().default('BOUND'),
    qualifiedAt: timestamptz('qualified_at'),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('user_invitations_invitee_uq').on(table.inviteeId),
    index('user_invitations_inviter_created_idx').on(
      table.inviterId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check('user_invitations_no_self_invite', sql`${table.inviterId} <> ${table.inviteeId}`),
    check(
      'user_invitations_qualified_consistent',
      sql`(${table.status} = 'QUALIFIED') = (${table.qualifiedAt} IS NOT NULL)`,
    ),
  ],
)
