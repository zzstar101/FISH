import { errorBody, validationDetails } from '@fish/contracts/system/error'
import {
  type TrendingWishesResponse,
  trendingWishesQuerySchema,
  wishCategorySchema,
} from '@fish/contracts/wishes/schema'
import type { Db } from '@fish/db/client'
import { sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { moderateContentFields, normalizeModerationText } from '../moderation/rules'

const TRENDING_TTL_MS = 10 * 60 * 1000
const SPELLED_PHONE_NUMBER =
  /(?:电话|手机|联系方式)(?:号码?)?(?:是|为)?[\p{Nd}〇零一二三四五六七八九幺两壹贰貳叁參肆伍陆陸柒捌玖兩]{7}/u

export function createTrendingWishes(db: Db) {
  async function aggregate(): Promise<TrendingWishesResponse> {
    const rows = await db.execute<{ keyword: string; wisherCount: number; category: string }>(sql`
      WITH recent AS (
        SELECT trim(regexp_replace(lower(normalize(w.keyword, NFKC)), '[[:space:]]+', ' ', 'g')) AS keyword,
          w.user_id, coalesce(w.category, 'OTHER') AS category
        FROM wishes w
        JOIN users u ON u.id = w.user_id AND u.account_status = 'ACTIVE'
        WHERE w.status = 'ACTIVE' AND w.moderation_status = 'APPROVED'
          AND w.created_at >= statement_timestamp() - interval '14 days'
          AND w.created_at <= statement_timestamp()
      ),
      eligible AS (
        SELECT keyword, count(DISTINCT user_id)::int AS wisher_count FROM recent
        WHERE char_length(keyword) BETWEEN 2 AND 30
        GROUP BY keyword HAVING count(DISTINCT user_id) >= 3
      ),
      categories AS (
        SELECT DISTINCT ON (r.keyword) r.keyword, r.category
        FROM recent r JOIN eligible e USING (keyword)
        GROUP BY r.keyword, r.category
        ORDER BY r.keyword, count(DISTINCT r.user_id) DESC, r.category
      )
      SELECT e.keyword, e.wisher_count AS "wisherCount", c.category
      FROM eligible e JOIN categories c USING (keyword)
      ORDER BY e.wisher_count DESC, e.keyword
    `)
    const items: TrendingWishesResponse['items'] = []
    for (const { keyword, wisherCount, category } of rows) {
      // The existing text policy rejects prohibited words and public contact promotion.
      if (moderateContentFields({ title: keyword }).decision !== 'ALLOW') continue
      const compact = normalizeModerationText(keyword)
      if (
        !compact ||
        /[\p{Cf}\p{Cc}]/u.test(keyword) ||
        /@|https?:/i.test(keyword) ||
        /\p{Nd}{7}/u.test(compact) ||
        SPELLED_PHONE_NUMBER.test(compact)
      )
        continue
      const parsed = wishCategorySchema.safeParse(category)
      if (parsed.success) items.push({ keyword, wisherCount, category: parsed.data })
      if (items.length === 50) break
    }
    return { items, updatedAt: new Date().toISOString() }
  }

  let cached: { expiresAt: number; response: TrendingWishesResponse } | undefined
  let inFlight: Promise<TrendingWishesResponse> | undefined
  let revision = 0
  async function read(): Promise<TrendingWishesResponse> {
    while (!cached || cached.expiresAt <= Date.now()) {
      const currentRevision = revision
      inFlight ??= aggregate()
        .then((response) => {
          if (currentRevision === revision)
            cached = { expiresAt: Date.now() + TRENDING_TTL_MS, response }
          return response
        })
        .finally(() => {
          if (currentRevision === revision) inFlight = undefined
        })
      // A concurrent mutation clears the cache; retry before returning an older privacy snapshot.
      await inFlight
    }
    return cached.response
  }
  return {
    invalidate() {
      revision++
      cached = undefined
      inFlight = undefined
    },
    async handle(c: Context) {
      const query = trendingWishesQuerySchema.safeParse(c.req.query())
      if (!query.success) {
        return c.json(
          errorBody(
            'VALIDATION_FAILED',
            '热门求购参数不合法',
            validationDetails(query.error.issues),
          ),
          422,
        )
      }
      const result = await read()
      return c.json({ ...result, items: result.items.slice(0, query.data.limit) })
    },
  }
}
