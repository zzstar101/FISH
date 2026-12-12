import { z } from 'zod'

/**
 * AI 助手域 Contract（平台小助手，带虚拟形象）。
 *
 * 定位是**平台助手**，不是通用聊天机器人：回答依据平台规则（服务端注入提示词）
 * 与平台实时数据（在售商品、我的匹配），回复附带可点击的业务卡片。
 * 全部问题走模型，不做本地关键词直答；卡片一律由服务端用真实数据组装，
 * 模型文本不产生任何 id / 链接，堵住「模型编造商品」的口子。
 */

/** 上游真伪：`stub` 时客户端必须显示「演示」角标（同 AI 润色口径）。 */
export const AssistantProviderSchema = z.enum(['stub', 'live'])
export type AssistantProvider = z.infer<typeof AssistantProviderSchema>

/** 单条消息长度上限：够说清需求，又不给提示词注入留整页粘贴的空间。 */
export const ASSISTANT_MESSAGE_MAX = 1000
/** 一次回复最多附带的卡片数。 */
export const ASSISTANT_CARD_MAX = 4
/** 会话标题最大长度（取首条用户消息截断生成）。 */
export const ASSISTANT_TITLE_MAX = 30

export const AssistantSendMessageRequestSchema = z.strictObject({
  content: z.string().trim().min(1).max(ASSISTANT_MESSAGE_MAX),
})
export type AssistantSendMessageRequest = z.infer<typeof AssistantSendMessageRequestSchema>

/**
 * 业务卡片：`route` 是小程序内页面路径，由服务端按真实 id 组装，
 * 客户端只负责渲染与跳转，不解析回复文本。
 */
export const AssistantCardSchema = z.object({
  type: z.enum(['listing', 'rental', 'wish', 'match']),
  id: z.string(),
  title: z.string(),
  subtitle: z.string().nullable(),
  priceCents: z.number().int().nonnegative().nullable(),
  coverUrl: z.url().nullable(),
  route: z.string(),
})
export type AssistantCard = z.infer<typeof AssistantCardSchema>

export const AssistantMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  cards: z.array(AssistantCardSchema).max(ASSISTANT_CARD_MAX),
  createdAt: z.string(),
})
export type AssistantMessage = z.infer<typeof AssistantMessageSchema>

export const AssistantSessionSchema = z.object({
  id: z.string(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type AssistantSession = z.infer<typeof AssistantSessionSchema>

export const AssistantSessionListResponseSchema = z.object({
  sessions: z.array(AssistantSessionSchema),
})
export type AssistantSessionListResponse = z.infer<typeof AssistantSessionListResponseSchema>

export const AssistantMessageListResponseSchema = z.object({
  messages: z.array(AssistantMessageSchema),
})
export type AssistantMessageListResponse = z.infer<typeof AssistantMessageListResponseSchema>

/**
 * 动作协议：助手不能替用户写数据，只能提议一个动作，前端渲染确认卡，
 * 用户点了确认才执行（取消什么都不发生）。当前只有「没货时发布许愿」一种：
 * 许愿的分类与预算必须由用户在发布页补全，助手不替他编。
 */
export const AssistantActionSchema = z.object({
  type: z.literal('create_wish'),
  /** 预填到许愿发布页的关键词（即用户刚才找的东西）。 */
  title: z.string(),
})
export type AssistantAction = z.infer<typeof AssistantActionSchema>

export const AssistantSendMessageResponseSchema = z.object({
  provider: AssistantProviderSchema,
  message: AssistantMessageSchema,
  action: AssistantActionSchema.nullable(),
})
export type AssistantSendMessageResponse = z.infer<typeof AssistantSendMessageResponseSchema>

/**
 * 本模块的失败码。401 的 `UNAUTHENTICATED` 与 422 的 `VALIDATION_FAILED`、404 的
 * `NOT_FOUND` 复用全仓既有码，不在这里重复定义。
 */
export const AssistantErrorCodeSchema = z.enum([
  /** 429：触发限频（最小间隔或滚动 24h 额度）。 */
  'ASSISTANT_QUOTA_EXCEEDED',
  /** 503：进程未配置助手上游（AI_ASSISTANT_* 未注入）。 */
  'ASSISTANT_NOT_CONFIGURED',
  /** 502/504：上游调用失败或超时，形象切回 idle 并给重试。 */
  'ASSISTANT_UPSTREAM_ERROR',
])
export type AssistantErrorCode = z.infer<typeof AssistantErrorCodeSchema>

/** 商品详情页「伴随式导购」：读当前商品给出 2~4 句点评。 */
export const ASSISTANT_LISTING_COMMENTS_MAX = 4
export const AssistantListingCommentsResponseSchema = z.object({
  comments: z.array(z.string().trim().min(1)).max(ASSISTANT_LISTING_COMMENTS_MAX),
})
export type AssistantListingCommentsResponse = z.infer<
  typeof AssistantListingCommentsResponseSchema
>
