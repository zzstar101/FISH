import { ListingIdSchema } from '@fish/contracts/listings/schema'
import type { Db } from '@fish/db/client'
import { assistantMessages, assistantSessions } from '@fish/db/schema/assistant'
import { listings } from '@fish/db/schema/listings'
import { matches } from '@fish/db/schema/matches'
import { wishes } from '@fish/db/schema/wishes'
import { decodePublicId, encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, desc, eq, gte, ilike, or, sql } from 'drizzle-orm'

/**
 * 助手 store：会话/消息的读写 + 三路**只读**数据投影（在售/租赁商品候选、许愿候选、我的匹配）。
 *
 * 只读投影刻意只取卡片要用的几列，不复用 listings / matching 的完整 store——
 * 那些 store 的写路径与状态机不该被助手依赖；这里查的是与公开 feed 相同的
 * 可见性口径（ACTIVE + 审核通过），口径变化时以 feed 为准同步这里。
 */

export type AssistantSessionRow = typeof assistantSessions.$inferSelect
export type AssistantMessageRow = typeof assistantMessages.$inferSelect

export type ListingHit = {
  id: string
  title: string
  description: string
  priceCents: number
  condition: string
  createdAt: Date
}
export type WishHit = {
  id: string
  keyword: string
  description: string
  category: string | null
  budgetMinCents: number | null
  budgetMaxCents: number | null
  createdAt: Date
}
export type MatchHit = {
  id: string
  listingId: string
  title: string
  priceCents: number
  score: number
}

/** 商品详情页点评所需的商品投影（只读，取公开可见字段）。 */
export type CommentListing = {
  id: string
  title: string
  description: string
  priceCents: number
  condition: string
  listingType: 'SALE' | 'RENTAL'
}

export type AssistantStore = {
  createSession(userId: string, title: string): Promise<AssistantSessionRow>
  listSessions(userId: string): Promise<AssistantSessionRow[]>
  getOwnedSession(userId: string, sessionId: string): Promise<AssistantSessionRow | null>
  deleteSession(userId: string, sessionId: string): Promise<boolean>
  updateSessionTitle(sessionId: string, title: string): Promise<void>
  listMessages(sessionId: string, limit: number): Promise<AssistantMessageRow[]>
  addMessage(input: {
    sessionId: string
    role: 'user' | 'assistant'
    content: string
    cards: AssistantMessageRow['cards']
  }): Promise<AssistantMessageRow>
  /** 限频口径：统计该用户在 since 之后发出的用户消息数（滚动窗口）。 */
  countUserMessagesSince(userId: string, since: Date): Promise<number>
  lastUserMessageAt(userId: string): Promise<Date | null>
  /**
   * 候选拉取：按展开词组 ILIKE 粗召回（标题或描述命中任一词），打分排序在 service
   * 的 retrieval 层做，store 只管可见性口径与类型过滤。limit 是粗召回上限，不是展示数。
   */
  fetchListingCandidates(
    terms: string[],
    type: 'SALE' | 'RENTAL',
    limit: number,
  ): Promise<ListingHit[]>
  /** 许愿候选：排除本人许愿（不能把自己的愿望推给自己当买家）。 */
  fetchWishCandidates(terms: string[], excludeUserId: string, limit: number): Promise<WishHit[]>
  listUserMatches(userId: string, limit: number): Promise<MatchHit[]>
  /** 商品详情页点评：取一条公开可见（ACTIVE + 审核通过）的商品；不存在/已下架返回 null。 */
  getListingForComment(listingId: string): Promise<CommentListing | null>
}

/** LIKE 模式转义：与 listings store 同口径，反斜杠是 PG 默认转义符，不另写 ESCAPE。 */
function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
}

/** listings.id 是 uuid；旧格式 id（如 `lst_…`）不能直接进 PG 查询，否则会抛 500。 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function createSqlAssistantStore(db: Db): AssistantStore {
  return {
    async createSession(userId, title) {
      const [row] = await db.insert(assistantSessions).values({ userId, title }).returning()
      if (!row) throw new Error('INSERT assistant_sessions 未返回行')
      return row
    },

    async listSessions(userId) {
      return db
        .select()
        .from(assistantSessions)
        .where(eq(assistantSessions.userId, userId))
        .orderBy(desc(assistantSessions.updatedAt))
        .limit(50)
    },

    async getOwnedSession(userId, sessionId) {
      const [row] = await db
        .select()
        .from(assistantSessions)
        .where(and(eq(assistantSessions.id, sessionId), eq(assistantSessions.userId, userId)))
        .limit(1)
      return row ?? null
    },

    async deleteSession(userId, sessionId) {
      const rows = await db
        .delete(assistantSessions)
        .where(and(eq(assistantSessions.id, sessionId), eq(assistantSessions.userId, userId)))
        .returning({ id: assistantSessions.id })
      return rows.length > 0
    },

    async updateSessionTitle(sessionId, title) {
      await db
        .update(assistantSessions)
        .set({ title, updatedAt: new Date() })
        .where(eq(assistantSessions.id, sessionId))
    },

    async listMessages(sessionId, limit) {
      const rows = await db
        .select()
        .from(assistantMessages)
        .where(eq(assistantMessages.sessionId, sessionId))
        .orderBy(desc(assistantMessages.createdAt))
        .limit(limit)
      return rows.reverse()
    },

    async addMessage(input) {
      const [row] = await db
        .insert(assistantMessages)
        .values({
          sessionId: input.sessionId,
          role: input.role,
          content: input.content,
          // jsonb 数组必须走 JSON.stringify 转型，裸数组会被 drizzle 展开成多参数（见 @fish/db/json）。
          cards: sql`${JSON.stringify(input.cards)}::text::jsonb`,
        })
        .returning()
      if (!row) throw new Error('INSERT assistant_messages 未返回行')
      await db
        .update(assistantSessions)
        .set({ updatedAt: new Date() })
        .where(eq(assistantSessions.id, input.sessionId))
      return row
    },

    async countUserMessagesSince(userId, since) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(assistantMessages)
        .innerJoin(assistantSessions, eq(assistantMessages.sessionId, assistantSessions.id))
        .where(
          and(
            eq(assistantSessions.userId, userId),
            eq(assistantMessages.role, 'user'),
            gte(assistantMessages.createdAt, since),
          ),
        )
      return row?.count ?? 0
    },

    async lastUserMessageAt(userId) {
      const [row] = await db
        .select({ createdAt: assistantMessages.createdAt })
        .from(assistantMessages)
        .innerJoin(assistantSessions, eq(assistantMessages.sessionId, assistantSessions.id))
        .where(and(eq(assistantSessions.userId, userId), eq(assistantMessages.role, 'user')))
        .orderBy(desc(assistantMessages.createdAt))
        .limit(1)
      return row?.createdAt ?? null
    },

    async getListingForComment(listingId) {
      let uuid: string
      if (UUID_PATTERN.test(listingId)) {
        uuid = listingId
      } else if (ListingIdSchema.safeParse(listingId).success) {
        try {
          uuid = decodePublicId(PUBLIC_ID_PREFIX.listing, listingId)
        } catch {
          return null
        }
      } else {
        return null
      }
      const [row] = await db
        .select({
          id: listings.id,
          title: listings.title,
          description: listings.description,
          priceCents: listings.priceCents,
          condition: listings.condition,
          listingType: listings.listingType,
        })
        .from(listings)
        .where(
          and(
            eq(listings.id, uuid),
            eq(listings.status, 'ACTIVE'),
            eq(listings.moderationStatus, 'APPROVED'),
          ),
        )
        .limit(1)
      return row ?? null
    },

    async fetchListingCandidates(terms, type, limit) {
      const patterns = terms.map((term) => likePattern(term))
      const rows = await db
        .select({
          id: listings.id,
          title: listings.title,
          description: listings.description,
          priceCents: listings.priceCents,
          condition: listings.condition,
          createdAt: listings.createdAt,
        })
        .from(listings)
        .where(
          and(
            eq(listings.status, 'ACTIVE'),
            eq(listings.moderationStatus, 'APPROVED'),
            eq(listings.listingType, type),
            or(
              ...patterns.flatMap((pattern) => [
                ilike(listings.title, pattern),
                ilike(listings.description, pattern),
              ]),
            ),
          ),
        )
        .orderBy(desc(listings.createdAt))
        .limit(limit)
      // 卡片 id / 跳转路由必须用**公开 id（lst_…）**，详情页只认它；裸 DB uuid 会 404。
      return rows.map((row) => ({
        ...row,
        id: encodePublicId(PUBLIC_ID_PREFIX.listing, row.id),
      }))
    },

    async fetchWishCandidates(terms, excludeUserId, limit) {
      const patterns = terms.map((term) => likePattern(term))
      const rows = await db
        .select({
          id: wishes.id,
          keyword: wishes.keyword,
          description: wishes.description,
          category: wishes.category,
          budgetMinCents: wishes.budgetMinCents,
          budgetMaxCents: wishes.budgetMaxCents,
          createdAt: wishes.createdAt,
        })
        .from(wishes)
        .where(
          and(
            eq(wishes.status, 'ACTIVE'),
            eq(wishes.moderationStatus, 'APPROVED'),
            sql`${wishes.userId} <> ${excludeUserId}`,
            or(
              ...patterns.flatMap((pattern) => [
                ilike(wishes.keyword, pattern),
                ilike(wishes.description, pattern),
              ]),
            ),
          ),
        )
        .orderBy(desc(wishes.createdAt))
        .limit(limit)
      return rows.map((row) => ({ ...row, description: row.description ?? '' }))
    },

    async listUserMatches(userId, limit) {
      return db
        .select({
          id: matches.id,
          listingId: listings.id,
          title: listings.title,
          priceCents: listings.priceCents,
          score: matches.score,
        })
        .from(matches)
        .innerJoin(wishes, eq(matches.wishId, wishes.id))
        .innerJoin(listings, eq(matches.listingId, listings.id))
        .where(and(eq(wishes.userId, userId), eq(wishes.status, 'ACTIVE')))
        .orderBy(desc(matches.score))
        .limit(limit)
    },
  }
}
