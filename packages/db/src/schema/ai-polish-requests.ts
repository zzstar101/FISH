import { index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { createdAt, primaryKey } from './common'
import { users } from './users'

/**
 * 出口值域跨 Owner 增长，用 text + TS 收窄，避免每加一类出口都要改 migration
 * （同 `jobs.type` 的口径，见 ./jobs.ts）。
 */
export type AiPolishOutcome =
  | 'OK'
  | 'EMPTY'
  | 'QUOTA'
  | 'UPSTREAM_ERROR'
  | 'TIMEOUT'
  | 'NOT_CONFIGURED'
  | 'TOKEN_LOST'

/** 同一张表承载润色（#141）与图片识别草稿（#735），配额按 user_id 天然共用。 */
export type AiPolishKind = 'POLISH' | 'DRAFT'

/**
 * #141 商品描述 AI 润色的配额与质量指标。
 *
 * 不存任何用户文本、脱敏映射与上游响应体。`outcome` 可空：配额检查通过后先落
 * 占位行（"上游失败也扣配额"由这一步保证），调用结束后才回写出口。因此**正常日桶**必须用
 * `IS DISTINCT FROM 'EMPTY'` 而不是 `<> 'EMPTY'`——后者会把尚未回写的 NULL 行排除在计数外。
 * 三桶口径见 #173：间隔检查不区分 outcome，`EMPTY` 另有单列的 60/日桶。
 */
export const aiPolishRequests = pgTable(
  'ai_polish_requests',
  {
    ...primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    /** `POLISH`（默认）或 `DRAFT`；草稿只落元数据，不落图片与模型原文。 */
    kind: text('kind').$type<AiPolishKind>().notNull().default('POLISH'),
    outcome: text('outcome').$type<AiPolishOutcome>(),
    /** 草稿实际送上游的图片张数（当前恒为 1）；润色为 NULL。 */
    imageCount: integer('image_count'),
    candidateCount: integer('candidate_count'),
    filteredCount: integer('filtered_count'),
    latencyMs: integer('latency_ms'),
    model: text('model'),
    promptVersion: text('prompt_version'),
    inputChars: integer('input_chars'),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
  },
  (table) => [index('ai_polish_requests_user_id_created_at_idx').on(table.userId, table.createdAt)],
)
