import { z } from 'zod'
import {
  ListingCategorySchema,
  ListingConditionSchema,
  ListingDescriptionSchema,
  ListingTitleSchema,
} from '../listings/schema'

/**
 * AI 域 Contract：润色（Issue #141）与图片识别草稿（Issue #735）。
 *
 * 润色不写回结构化事实；识别允许写标题/描述/分类/成色草稿，并给出**模型估价**
 * `suggestedPriceCents`（只作为发布页建议价，不直接入库）。
 */

/** 单次返回 1~3 条；"换一条"由客户端从已返回的候选里轮播，不重新请求上游。 */
export const AI_POLISH_CANDIDATE_MIN = 1
export const AI_POLISH_CANDIDATE_MAX = 3

/**
 * `title` / `description` 复用商品域契约（长度上限只在契约定义，DB 侧是裸 `text`）。
 * `category` 只收枚举值——中文标签由服务端解析，不接受客户端传标签文本，
 * 堵住"伪造上下文诱导模型"的口子。
 */
export const AiPolishCandidatesRequestSchema = z.strictObject({
  title: ListingTitleSchema,
  description: ListingDescriptionSchema,
  category: ListingCategorySchema,
})

export type AiPolishCandidatesRequest = z.infer<typeof AiPolishCandidatesRequestSchema>

/** `id` 只保证**每次响应内**稳定（客户端轮播与列表 key 用），不是数据库主键，不落库。 */
export const AiPolishCandidateSchema = z.object({ id: z.string(), text: z.string() })

export type AiPolishCandidate = z.infer<typeof AiPolishCandidateSchema>

/** 上游真伪：`stub` 时客户端必须显示"演示文案"角标。 */
export const AiPolishProviderSchema = z.enum(['stub', 'live'])

export type AiPolishProvider = z.infer<typeof AiPolishProviderSchema>

export const AiPolishCandidatesResponseSchema = z.object({
  provider: AiPolishProviderSchema,
  /** 送上游前是否命中过脱敏规则；说明口径用，与候选文本是否含标记无关。 */
  redacted: z.boolean(),
  candidates: z
    .array(AiPolishCandidateSchema)
    .min(AI_POLISH_CANDIDATE_MIN)
    .max(AI_POLISH_CANDIDATE_MAX),
})

export type AiPolishCandidatesResponse = z.infer<typeof AiPolishCandidatesResponseSchema>

/**
 * 本模块的失败码。401 的 `UNAUTHENTICATED` 与 422 的 `VALIDATION_FAILED` 复用全仓既有码，
 * 不在这里重复定义。
 */
export const AiPolishErrorCodeSchema = z.enum([
  /**
   * 429：触发三种配额之一——最小间隔（5s）、滚动 24h 正常额度（30 次）、滚动 24h `EMPTY`
   * 桶（60 次，#173）。带 `retryAfterSeconds`，不复用 `RATE_LIMITED`。
   * 命中 `EMPTY` 桶时 `retryAfterSeconds` 可达上万秒（要等窗口滚动）。
   */
  'AI_POLISH_QUOTA',
  /** 503：`transport=live` 但配置不全（运行期兜底，正常应在启动即失败）。 */
  'AI_NOT_CONFIGURED',
  /** 504：上游超过 8s。 */
  'AI_TIMEOUT',
  /** 502：上游违约——`content` 为空、分段 <1、或 `finish_reason=length` 且无正文。 */
  'AI_UPSTREAM_ERROR',
  /** 502：上游正常返回，但候选被过滤层全部丢弃（对用户无损，不计配额）。 */
  'AI_RESULT_EMPTY',
])

export type AiPolishErrorCode = z.infer<typeof AiPolishErrorCodeSchema>

/**
 * 图片识别草稿（Issue #735）。
 *
 * `objectKeys` 保持 1~3 的数组形状以兼容批量上传链路，但服务端**只识别第一个**（Owner 口径
 * 2026-11-27）：其余 key 不读字节、不计费。
 *
 * 价格：由**模型估价**（Owner 2026-12-05 口径）——模型参考图片品类/成色与常识给出
 * `suggestedPriceCents`（整数，单位分）；若客户端提供 `originalPriceCents`（用户填的原价），
 * 作为**上限参考**，估价不得超过它。价格仍是“建议”，只在发布页价格为空时填入。
 */
/**
 * 草稿估价上限必须与商品发布的价格上限同口径（`listings/schema` 的 `PriceCentsSchema`
 * `max(10_000_000)` = ¥100,000），否则模型估价可能填进价格后提交被拒。
 */
export const AI_LISTING_DRAFT_PRICE_MAX_CENTS = 10_000_000

export const AiListingDraftRequestSchema = z.strictObject({
  objectKeys: z.array(z.string().min(1)).min(1).max(3),
  /** 用户填的原价（分），选填；仅作为模型估价的上限参考，不落库。 */
  originalPriceCents: z.number().int().positive().max(AI_LISTING_DRAFT_PRICE_MAX_CENTS).optional(),
})

export type AiListingDraftRequest = z.infer<typeof AiListingDraftRequestSchema>

/**
 * 四个内容字段全部可选：上游只写画面可见的信息，看不清就不写。
 * `suggestedPriceCents` 是**模型估价**（整数分，选填）；有 `originalPriceCents` 时不得超过它。
 * `title` / `description` 复用商品域 schema（2~40 / 1~500）；发布页标题输入上限是 30，
 * 所以草稿服务对 `title` 再按 30 收口（超过即丢弃该字段，不截断）。
 */
export const AiListingDraftFieldsSchema = z
  .object({
    title: ListingTitleSchema.optional(),
    description: ListingDescriptionSchema.optional(),
    category: ListingCategorySchema.optional(),
    condition: ListingConditionSchema.optional(),
    suggestedPriceCents: z
      .number()
      .int()
      .positive()
      .max(AI_LISTING_DRAFT_PRICE_MAX_CENTS)
      .optional(),
    /** 一句折价理由（≤60 字），仅在有 `suggestedPriceCents` 时有意义。 */
    suggestedPriceReason: z.string().min(1).max(60).optional(),
  })
  .refine((fields) => Object.keys(fields).length > 0, { message: '至少返回一个字段' })
  .refine(
    (fields) =>
      fields.suggestedPriceReason === undefined || fields.suggestedPriceCents !== undefined,
    { message: '折价理由必须伴随估价' },
  )

export type AiListingDraftFields = z.infer<typeof AiListingDraftFieldsSchema>

export const AiListingDraftResponseSchema = z.object({
  provider: AiPolishProviderSchema,
  fields: AiListingDraftFieldsSchema,
})

export type AiListingDraftResponse = z.infer<typeof AiListingDraftResponseSchema>
