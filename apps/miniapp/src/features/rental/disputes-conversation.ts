/**
 * 租赁争议的「本单会话」定位（#749）。
 *
 * 租赁争议 DTO 只投影单条聊天证据，不带 conversationId；订单摘要也只有 listingId 与双方，
 * 所以引用聊天记录前只能在 RENTAL 会话列表里按 `listingId + counterpart.id` 找到这单会话。
 *
 * 已知边界：租赁会话按 `(listingId, renterId)` 唯一，同一承租人重复租同一商品会复用同一条
 * 会话；当前契约没有订单级会话标识，消息本身也无法区分属于哪一单。这里与服务端
 * `findEvidenceCandidate` 的校验口径保持一致，不额外按 orderId 过滤。
 */
import type { RentalDisputeOrderSummary } from '@fish/contracts/rentals/disputes'
import { fetchConversationPage } from '@/features/chat/api'
import { reportFailure } from '@/features/load-failure'

export type RentalDisputeConversationLookup = {
  conversationId: string | null
  /** 会话列表读取失败；与「确实没有本单会话」区分，页面文案不同 */
  failed: boolean
}

export async function findRentalConversation(
  listingId: string,
  counterpartId: string,
  isCurrent = () => true,
): Promise<string | null> {
  const seenCursors = new Set<string>()
  let cursor: string | undefined
  while (isCurrent()) {
    const page = await fetchConversationPage(cursor, 'RENTAL')
    if (!isCurrent()) return null
    const matched = page.items.find(
      (conversation) =>
        conversation.listingId === listingId && conversation.counterpart.id === counterpartId,
    )
    if (matched) return matched.id
    const next = page.nextCursor
    if (next === null || seenCursors.has(next)) break
    seenCursors.add(next)
    cursor = next
  }
  return null
}

/** 找到 viewer 与订单对方围绕该商品的那条 RENTAL 会话。 */
export async function findRentalDisputeConversation(
  order: RentalDisputeOrderSummary,
  viewerId: string,
): Promise<RentalDisputeConversationLookup> {
  const counterpartId = viewerId === order.owner.id ? order.renter.id : order.owner.id
  try {
    const conversationId = await findRentalConversation(order.listingId, counterpartId)
    return { conversationId, failed: false }
  } catch (error) {
    reportFailure('租赁争议关联会话读取', error, false)
    return { conversationId: null, failed: true }
  }
}
