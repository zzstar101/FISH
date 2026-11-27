/**
 * 发布页「自动识别」的纯判定（#735；无 Taro、无 mock 依赖：`tests/sell-draft.test.ts` 直接 import）。
 *
 * 与 `./form` / `./polish` 同一取舍：这里只放**回填什么**与**按钮什么状态**的判定，不放网络调用。
 * 关键约束：价格永远不写回 —— 契约 `AiListingDraftFields` 根本没有价格字段，这里的入参也只有
 * 标题 / 描述 / 分类 / 成色四项。
 */
import type { AiListingDraftFields } from '@fish/contracts/ai/schema'
import type { ListingCategory } from '@fish/contracts/listings/schema'
import { POLISH_QUOTA_COARSE_SECONDS, type PolishCooldown } from './polish'
import type { DraftFieldKey, SellCondition } from './view'

/** 自动识别会覆盖的表单字段；`price` / `free` 刻意不在其中。 */
export type DraftFormState = {
  title: string
  description: string
  category: ListingCategory | null
  condition: SellCondition
}

export type DraftApplied = {
  state: DraftFormState
  /** 本次真正写回的字段（未出现在响应里的字段不算） */
  aiFields: DraftFieldKey[]
}

/**
 * 把识别结果**直接覆盖**到表单（Owner 口径：不弹确认）。
 *
 * 只覆盖响应里出现的字段：模型没给出分类时不能把用户已选的分类清空。
 * `aiFields` 用于「AI 生成」角标；用户随后手动编辑某一项时页面负责把对应 key 移出。
 */
export function applyDraft(state: DraftFormState, fields: AiListingDraftFields): DraftApplied {
  const next: DraftFormState = { ...state }
  const aiFields: DraftFieldKey[] = []

  if (fields.title !== undefined) {
    next.title = fields.title
    aiFields.push('title')
  }
  if (fields.description !== undefined) {
    next.description = fields.description
    aiFields.push('description')
  }
  if (fields.category !== undefined) {
    next.category = fields.category
    aiFields.push('category')
  }
  if (fields.condition !== undefined) {
    next.condition = fields.condition
    aiFields.push('condition')
  }

  return { state: next, aiFields }
}

/**
 * 标题行「自动识别」按钮的状态与文案。
 *
 * 禁用条件（#735 验收）：
 * - 识别中：文案「识别中…」；
 * - 没有一张上传完成（`status === 'done'`）的图；
 * - 还有图片在上传 / 正在提交；
 * - 与 AI 润色共享的 429 冷却中（文案复用 `PolishCooldown` 骨架）。
 */
/**
 * 第二次识别只返回部分字段时，上一轮 AI 写入且仍保留的字段要保留角标；
 * 用户手动改过的字段已经在 `clearAiField` 里移除，不在这里重新加回来。
 */
export function mergeAiFields(
  previous: readonly DraftFieldKey[],
  next: readonly DraftFieldKey[],
): DraftFieldKey[] {
  return [...new Set([...previous, ...next])]
}

export function draftButtonState(input: {
  donePhotoCount: number
  pendingPhoto: boolean
  submitting: boolean
  loading: boolean
  cooldown: PolishCooldown | null
}): { disabled: boolean; text: string } {
  if (input.loading) return { disabled: true, text: '识别中…' }
  if (input.donePhotoCount === 0) return { disabled: true, text: '自动识别' }
  if (input.pendingPhoto || input.submitting) return { disabled: true, text: '自动识别' }
  if (input.cooldown !== null) {
    if (input.cooldown.kind === 'short') {
      return { disabled: true, text: `${input.cooldown.secondsLeft}s` }
    }
    if (input.cooldown.kind === 'coarse') return { disabled: true, text: '今日次数已用完' }
    return { disabled: true, text: '请稍后再试' }
  }
  return { disabled: false, text: '自动识别' }
}

/**
 * 识别失败的文案（#735）。复用润色的**冷却骨架**，但不能把「润色」两个字原样搬过来：
 * 用户点的是识别，看到「润色超时」只会以为点错了按钮。
 */
export function draftFailureMessage(code: string, retryAfterSeconds?: number): string {
  if (code === 'AI_POLISH_QUOTA') {
    if (retryAfterSeconds === undefined) return '操作太频繁，稍后再试'
    if (retryAfterSeconds > POLISH_QUOTA_COARSE_SECONDS) return '今天的识别次数用完了，明天再来'
    return `识别太频繁，${retryAfterSeconds} 秒后再试`
  }
  if (code === 'AI_TIMEOUT') return '识别超时了，重试一下'
  if (code === 'AI_UPSTREAM_ERROR') return '识别服务暂时不可用，稍后再试'
  if (code === 'AI_RESULT_EMPTY') return '这次没有识别出可用信息，请换一张更清晰的图片再试'
  if (code === 'AI_NOT_CONFIGURED') return '识别功能暂未开放'
  return '识别失败，请稍后再试'
}
