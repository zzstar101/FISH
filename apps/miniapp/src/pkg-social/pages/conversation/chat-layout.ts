import type { ConversationDto } from '@fish/contracts/chat/schema'
import { localDayIndex } from '@/lib/time'
import type { ChatEntry, TxBarAction, TxStageView } from './view'

type TimelineRow = ChatEntry | { kind: 'time'; keyId: string; createdAt: string }

const GROUP_GAP_MS = 15 * 60_000
const GROUP_LIMIT_MS = 30 * 60_000

export function timelineRows(entries: readonly ChatEntry[], viewerId: string | undefined) {
  const rows: TimelineRow[] = []
  let lastTime: number | null = null
  let groupStart = 0
  for (const entry of entries) {
    if (entry.kind === 'pending' || entry.kind === 'pending-media') {
      rows.push(entry)
      continue
    }
    const item = entry.kind === 'message' ? entry.message : entry.media
    const moderated = entry.kind === 'media' || entry.message.type === 'TEXT'
    if (moderated && item.senderId !== viewerId && item.visibility !== 'DELIVERED') continue
    const time = Date.parse(item.createdAt)
    if (Number.isFinite(time)) {
      if (
        lastTime === null ||
        localDayIndex(time) !== localDayIndex(lastTime) ||
        time - lastTime >= GROUP_GAP_MS ||
        time - groupStart >= GROUP_LIMIT_MS
      ) {
        groupStart = time
        rows.push({ kind: 'time', keyId: `time-${entry.keyId}`, createdAt: item.createdAt })
      }
      lastTime = time
    }
    rows.push(entry)
  }
  return rows
}

export function showHeaderAction(action: TxBarAction['kind'], stage: TxStageView | null) {
  if (action === 'listing' || action === 'wait') return false
  return !stage?.bubble?.actions.some((item) => item.action.kind === action)
}

export function quickReplies(
  conversation: Pick<ConversationDto, 'role' | 'listingType' | 'listing'>,
  action: TxBarAction['kind'],
  hasTradeHistory = false,
): string[] {
  if (action === 'scan' || action === 'code') return ['几点见？', '在哪里见？', '我到了']
  if (action === 'wait' || action === 'confirm') return ['几点方便？', '在哪面交？', '好的，谢谢']
  if (action !== 'listing' || conversation.listing.status !== 'ACTIVE' || hasTradeHistory) return []
  if (conversation.listingType === 'RENTAL') {
    return conversation.role === 'buyer'
      ? ['还有档期吗？', '怎么取还？', '好的，谢谢']
      : ['想租几天？', '何时来取？', '好的，没问题']
  }
  return conversation.role === 'buyer'
    ? ['还在吗？', '可以小刀吗？', '在哪面交？']
    : ['还在的', '几点方便？', '在哪面交？']
}
