import { index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { createdAt, primaryKey, updatedAt } from './common'
import { users } from './users'

/**
 * 卡片快照的结构类型：契约真源在 `@fish/contracts/assistant/schema` 的 `AssistantCard`，
 * 本包不依赖 contracts（既有约定），在此镜像结构；改契约时两处同步。
 */
export type AssistantCardSnapshot = {
  type: 'listing' | 'rental' | 'wish' | 'match'
  id: string
  title: string
  subtitle: string | null
  priceCents: number | null
  coverUrl: string | null
  route: string
}

/**
 * AI 助手会话与消息。
 *
 * 与 `ai_polish_requests` 的「不存用户文本」口径**刻意不同**：助手是多轮对话产品，
 * 历史消息就是产品数据本身（用户要在会话列表里回看），因此落库保存。
 * 保存边界：只存用户与助手的对话文本和服务端组装的卡片快照，不存系统提示词、
 * 不存注入的数据上下文、不存上游原始响应体。
 */

export const assistantSessions = pgTable(
  'assistant_sessions',
  {
    ...primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    /** 取首条用户消息截断生成（契约 `ASSISTANT_TITLE_MAX`），用户不可改。 */
    title: text('title').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('assistant_sessions_user_id_updated_at_idx').on(table.userId, table.updatedAt)],
)

export type AssistantMessageRole = 'user' | 'assistant'

export const assistantMessages = pgTable(
  'assistant_messages',
  {
    ...primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => assistantSessions.id, { onDelete: 'cascade' }),
    role: text('role').$type<AssistantMessageRole>().notNull(),
    content: text('content').notNull(),
    /** 服务端组装的业务卡片快照；用户消息恒为空数组。写入走 `jsonParam`（见 ../json.ts）。 */
    cards: jsonb('cards').$type<AssistantCardSnapshot[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (table) => [
    index('assistant_messages_session_id_created_at_idx').on(table.sessionId, table.createdAt),
  ],
)
