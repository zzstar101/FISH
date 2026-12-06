import { ASSISTANT_PERSONA, PLATFORM_GUIDE } from './guide'
import type { AssistantChatMessage } from './provider'

/**
 * 系统提示词组装：人设与边界 + 平台规则 + 本轮注入的实时数据上下文。
 *
 * 数据上下文由 service 用真实数据组装（在售候选、我的匹配），模型只能引用这里
 * 出现过的数据；卡片本身由 service 另行组装下发，与这里给模型的清单是同一份，
 * 保证「嘴上说的」和「卡片给的」一致。
 */
export function buildSystemPrompt(dataContext: string | null): string {
  const parts = [ASSISTANT_PERSONA, `《平台规则》\n${PLATFORM_GUIDE}`]
  if (dataContext) parts.push(`《本轮查到的数据》\n${dataContext}`)
  return parts.join('\n\n')
}

export function buildMessages(options: {
  system: string
  history: { role: 'user' | 'assistant'; content: string }[]
  userContent: string
}): AssistantChatMessage[] {
  return [
    { role: 'system', content: options.system },
    ...options.history.map(
      (item): AssistantChatMessage => ({ role: item.role, content: item.content }),
    ),
    { role: 'user', content: options.userContent },
  ]
}
