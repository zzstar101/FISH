import {
  AI_LISTING_DRAFT_PRICE_MAX_CENTS,
  type AiListingDraftFields,
  type AiListingDraftResponse,
  type AiPolishErrorCode,
} from '@fish/contracts/ai/schema'
import {
  ListingCategorySchema,
  ListingConditionSchema,
  ListingDescriptionSchema,
  ListingTitleSchema,
  MAX_IMAGE_BYTES,
} from '@fish/contracts/listings/schema'
import type { AiPolishEnv } from '@fish/shared/env'
import { sniffImageMime } from '@fish/shared/image-mime'
import { createModerationService, type ModerationService } from '../moderation/service'
import { type ConfirmedImageLookup, effectiveModerationDecision } from '../uploads/media-objects'
import type { MediaStorage } from '../uploads/storage'
import { buildDraftPrompt, DRAFT_PROMPT_VERSION } from './draft-prompt'
import type { DraftCompletion, DraftProvider } from './draft-provider'
import { AiUpstreamError } from './provider'
import { hasFieldNamePrefix, isConfigured, modelFor } from './service'
import type { AiPolishStore } from './store'

/**
 * 图片识别草稿（#735）。
 *
 * 只识别 `objectKeys[0]`（Owner 口径 2026-11-27）：契约保留 1~3 的数组形状以兼容批量上传，
 * 但第二张起不读字节、不计费。价格由**模型估价**（Owner 2026-12-05）：输出
 * `suggestedPriceCents`（整数分）+ 一句 `suggestedPriceReason`；有原价时不超过原价。
 *
 * 配额与润色共用三桶（同一张 `ai_polish_requests` 表，按 `user_id` 计数）。所有本地可判定的
 * 失败（键无效 / 缺配置 / 图片超限 / 格式不符）都在**占位行之前**返回，不消耗用户额度；
 * 只有真正要调上游时才 reserve。
 */
export type AiListingDraftServiceDeps = {
  store: AiPolishStore
  provider: DraftProvider
  env: AiPolishEnv
  /** #286 的图片确认记录：校验 objectKey 归属与审核结论。 */
  images: ConfirmedImageLookup
  storage: MediaStorage
  /** 默认用 #74 的真实规则；测试注入假实现以构造 BLOCK/REVIEW 分支。 */
  moderation?: ModerationService
}

export type AiListingDraftService = {
  draft(input: {
    userId: string
    objectKeys: string[]
    /** 用户填的原价（分），选填；仅作模型估价上限参考。 */
    originalPriceCents?: number
  }): Promise<AiListingDraftResponse>
}

/** 草稿自己的错误类型：422 的字段级校验在这里发生（润色的 422 在 router 层）。 */
export class AiListingDraftServiceError extends Error {
  constructor(
    readonly status: 422 | 429 | 502 | 503 | 504,
    readonly code: AiPolishErrorCode | 'VALIDATION_FAILED',
    message: string,
    readonly retryAfterSeconds?: number,
    readonly field?: string,
  ) {
    super(message)
  }
}

/** 只认对象；数组 / null / 标量都算上游违约。 */
function readDraftObject(content: string): Record<string, unknown> | null {
  const trimmed = content.trim()
  const unfenced = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '')
    : trimmed
  try {
    const payload: unknown = JSON.parse(unfenced)
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null
    return payload as Record<string, unknown>
  } catch {
    return null
  }
}

/** 标题在发布页的输入上限是 30：契约上限 40 只用于“服务端不接收 40 字以上”，草稿再收一道。 */
function readTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const parsed = ListingTitleSchema.safeParse(value)
  if (!parsed.success || parsed.data.length > 30) return null
  return parsed.data
}

function readDescription(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const parsed = ListingDescriptionSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/** 模型可能输出小写枚举；大小写不敏感地归一化，非法值仍然丢弃。 */
function readCategory(value: unknown): AiListingDraftFields['category'] | null {
  if (typeof value !== 'string') return null
  const parsed = ListingCategorySchema.safeParse(value.trim().toUpperCase())
  return parsed.success ? parsed.data : null
}

function readCondition(value: unknown): AiListingDraftFields['condition'] | null {
  if (typeof value !== 'string') return null
  const parsed = ListingConditionSchema.safeParse(value.trim().toUpperCase())
  return parsed.success ? parsed.data : null
}

/**
 * 模型估价（分）：整数、>0、≤ 契约上限；**有原价时不得超过原价**（超出按原价夹住）。
 * 非法值返回 null（该字段丢弃）。
 */
function readSuggestedPriceCents(value: unknown, originalPriceCents?: number): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value <= 0 ||
    value > AI_LISTING_DRAFT_PRICE_MAX_CENTS
  ) {
    return null
  }
  if (originalPriceCents !== undefined && value > originalPriceCents) return originalPriceCents
  return value
}

/** 折价理由：1~60 字，且不含价格文本 / 联系方式 / 交易承诺 / 字段名泄露。 */
function readSuggestedPriceReason(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text.length === 0 || text.length > 60) return null
  if (hasDraftForbiddenContent(text) || hasDraftFieldNamePrefix(text)) return null
  return text
}

/** 模型把 JSON 键名写进值里（如「成色：九成新」「【价格】500」）也要丢弃。 */
const DRAFT_FIELD_NAME_PREFIX =
  /^[\s\u3000>]*?(?:[-•*·]|\d{1,2}[.、)])?[\s\u3000*_~`#【「『[（(]*?(?:标题|描述|分类|成色|价格|condition|title|description|category|price)[\s\u3000*_~`#】」』\]）)]*?[:：]/i
const DRAFT_BRACKETED_FIELD_NAME =
  /^[\s\u3000]*[【[（(]\s*(?:标题|描述|分类|成色|价格|condition|title|description|category|price)\s*[】\]）)]/i

function hasDraftFieldNamePrefix(value: string): boolean {
  // 描述是多行文本：`【物品】…\n成色：九成新` 的第二行同样是键名泄露。
  return value
    .split(/\r?\n/)
    .some((line) => DRAFT_FIELD_NAME_PREFIX.test(line) || DRAFT_BRACKETED_FIELD_NAME.test(line))
}

/**
 * prompt 之外再兜一层：价格/交易承诺/联系方式是「字段本身就不该出现」的内容。
 * 命中即丢弃整个字段（其余字段照填），避免模型偶尔把图上的价签或卖家话术抄进草稿。
 */
const DRAFT_FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /(?:原价|价格|售价|特价|优惠价)\s*[:：]?\s*(?:面议|私聊|详谈|\d)/i,
  /[¥￥]\s*\d/,
  /\d+(?:\.\d+)?\s*(?:元|块钱?|人民币|rmb|出(?:了)?|带走)/i,
  /包邮|正品|假一赔十|假一罚十|可退换|七天无理由|7\s*天无理由|售后|保修/i,
  /(?:电话|手机号?|微信|qq)\s*号?\s*[:：]?\s*[0-9a-z]{5,}/i,
  /\b1[3-9]\d{9}\b/,
  /https?:\/\/|www\./i,
  /(?:收货)?地址\s*[:：]/,
]

function hasDraftForbiddenContent(value: string): boolean {
  return DRAFT_FORBIDDEN_PATTERNS.some((pattern) => pattern.test(value))
}

export function createAiListingDraftService(
  deps: AiListingDraftServiceDeps,
): AiListingDraftService {
  const moderation = deps.moderation ?? createModerationService()

  const finish = (
    requestId: string,
    outcome: 'OK' | 'EMPTY' | 'UPSTREAM_ERROR' | 'TIMEOUT',
    candidateCount: number,
    filteredCount: number,
    latencyMs: number,
  ) => deps.store.finish({ requestId, outcome, candidateCount, filteredCount, latencyMs })

  return {
    async draft(input) {
      // 1 只校验第一张：后面的 key 不读、不校验——它们不参与识别，校验反而会把
      // “客户端顺手带上的旧图”变成一次 422。
      const objectKey = input.objectKeys[0]
      if (!objectKey) {
        throw new AiListingDraftServiceError(
          422,
          'VALIDATION_FAILED',
          '至少上传 1 张图片',
          undefined,
          'objectKeys',
        )
      }

      const stored = await deps.images.findByFinalKey(objectKey)
      // 不区分“不存在”与“不属于自己”：两种情况都回同一个 422，避免泄露他人键是否存在。
      if (
        !stored ||
        stored.userId !== input.userId ||
        effectiveModerationDecision(stored) === 'BLOCK'
      ) {
        throw new AiListingDraftServiceError(
          422,
          'VALIDATION_FAILED',
          '图片不存在或无权使用，请重新上传',
          undefined,
          'objectKeys',
        )
      }

      // 2 配置兜底：正常路径在装配层启动时就失败了，这里只是不把“配置缺失”误报成上游故障。
      if (!deps.storage.readMediaBytes || !isConfigured(deps.env)) {
        throw new AiListingDraftServiceError(
          503,
          'AI_NOT_CONFIGURED',
          '识别功能暂未配置，请联系管理员',
        )
      }

      // 3 读原图：不转码（上传链路已保证 ≤5MB），多读一字节用于判定超限。
      const bytes = await deps.storage.readMediaBytes(objectKey, MAX_IMAGE_BYTES + 1)
      if (!bytes) {
        throw new AiListingDraftServiceError(
          422,
          'VALIDATION_FAILED',
          '图片已失效，请重新上传',
          undefined,
          'objectKeys',
        )
      }
      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        throw new AiListingDraftServiceError(
          422,
          'VALIDATION_FAILED',
          '图片超过 5MB，请重新上传',
          undefined,
          'objectKeys',
        )
      }
      const mime = sniffImageMime(bytes)
      if (!mime) {
        throw new AiListingDraftServiceError(
          422,
          'VALIDATION_FAILED',
          '图片格式不支持，请重新上传',
          undefined,
          'objectKeys',
        )
      }

      // 4 配额占位：真正要调上游时才扣额度。
      const reserved = await deps.store.reserve({
        userId: input.userId,
        kind: 'DRAFT',
        imageCount: 1,
        inputChars: 0,
        model: modelFor(deps.env),
        promptVersion: DRAFT_PROMPT_VERSION,
      })
      if (!reserved.allowed) {
        throw new AiListingDraftServiceError(
          429,
          'AI_POLISH_QUOTA',
          `识别太频繁，请 ${reserved.retryAfterSeconds} 秒后再试`,
          reserved.retryAfterSeconds,
        )
      }
      const { requestId } = reserved

      // 5 调上游（15s、无重试）。
      const startedAt = performance.now()
      let completion: DraftCompletion
      try {
        completion = await deps.provider.complete({
          ...buildDraftPrompt({ originalPriceCents: input.originalPriceCents }),
          image: { mime, bytes },
        })
      } catch (error) {
        const latencyMs = Math.round(performance.now() - startedAt)
        if (error instanceof AiUpstreamError && error.reason === 'timeout') {
          await finish(requestId, 'TIMEOUT', 0, 0, latencyMs)
          throw new AiListingDraftServiceError(504, 'AI_TIMEOUT', '识别超时，请稍后再试')
        }
        if (error instanceof AiUpstreamError) {
          await finish(requestId, 'UPSTREAM_ERROR', 0, 0, latencyMs)
          throw new AiListingDraftServiceError(
            502,
            'AI_UPSTREAM_ERROR',
            '识别服务暂时不可用，请稍后再试',
          )
        }
        throw error
      }

      // 6 解析：非 JSON / 非对象都按上游违约处理，不把模型原文写进错误或日志。
      const raw = readDraftObject(completion.content)
      if (!raw) {
        await finish(requestId, 'UPSTREAM_ERROR', 0, 0, Math.round(performance.now() - startedAt))
        throw new AiListingDraftServiceError(
          502,
          'AI_UPSTREAM_ERROR',
          '识别服务返回异常，请稍后再试',
        )
      }

      // 7 逐字段过滤：超长/字段名泄露/违规文本/非法枚举各自丢弃，其余照填。
      let filteredCount = 0
      const fields: AiListingDraftFields = {}

      const title = readTitle(raw.title)
      if (
        title !== null &&
        !hasFieldNamePrefix(title) &&
        !hasDraftFieldNamePrefix(title) &&
        !hasDraftForbiddenContent(title)
      ) {
        // 只检查实际传入的字段：`moderateContentFields` 只遍历入参里的键，不会因为没传描述而误判。
        if (moderation.moderate({ title, description: '' }).decision === 'ALLOW') {
          fields.title = title
        } else {
          filteredCount += 1
        }
      } else if (raw.title !== undefined) {
        filteredCount += 1
      }

      const description = readDescription(raw.description)
      if (
        description !== null &&
        !hasFieldNamePrefix(description) &&
        !hasDraftFieldNamePrefix(description) &&
        !hasDraftForbiddenContent(description)
      ) {
        if (moderation.moderate({ title: '', description }).decision === 'ALLOW') {
          fields.description = description
        } else {
          filteredCount += 1
        }
      } else if (raw.description !== undefined) {
        filteredCount += 1
      }

      const category = readCategory(raw.category)
      if (category !== null) {
        fields.category = category
      } else if (raw.category !== undefined) {
        filteredCount += 1
      }

      const condition = readCondition(raw.condition)
      if (condition !== null) {
        fields.condition = condition
      } else if (raw.condition !== undefined) {
        filteredCount += 1
      }

      // 模型估价 + 一句折价理由：理由只在价格有效时保留；无价格则理由无意义、丢弃。
      const suggestedPriceCents = readSuggestedPriceCents(
        raw.suggestedPriceCents,
        input.originalPriceCents,
      )
      if (suggestedPriceCents !== null) {
        fields.suggestedPriceCents = suggestedPriceCents
        const reason = readSuggestedPriceReason(raw.suggestedPriceReason)
        if (
          reason !== null &&
          moderation.moderate({ title: '', description: reason }).decision === 'ALLOW'
        ) {
          fields.suggestedPriceReason = reason
        } else if (raw.suggestedPriceReason !== undefined) {
          filteredCount += 1
        }
      } else if (raw.suggestedPriceCents !== undefined) {
        filteredCount += 1
      }

      // 9 落库：成功/空结果的 latency 含解析与逐字段过滤，不只是上游调用。
      const latencyMs = Math.round(performance.now() - startedAt)
      const keptCount = Object.keys(fields).length
      if (keptCount === 0) {
        await finish(requestId, 'EMPTY', 0, filteredCount, latencyMs)
        throw new AiListingDraftServiceError(
          502,
          'AI_RESULT_EMPTY',
          '这次没有识别出可用信息，请换一张更清晰的图片再试',
        )
      }

      await deps.store.finish({
        requestId,
        outcome: 'OK',
        candidateCount: keptCount,
        filteredCount,
        latencyMs,
        ...(completion.usage.promptTokens === undefined
          ? {}
          : { promptTokens: completion.usage.promptTokens }),
        ...(completion.usage.completionTokens === undefined
          ? {}
          : { completionTokens: completion.usage.completionTokens }),
      })

      return { provider: deps.provider.name, fields }
    },
  }
}
