/**
 * 租赁争议「选聊天证据」的候选过滤。
 *
 * 只允许已投递（DELIVERED）的文本/系统消息：发送者本人还能看到 PENDING_REVIEW /
 * REJECTED 的消息，但服务端升格证据时要求 DELIVERED，本地不先过滤会让用户选中后才报错。
 */
import type { MessageDto } from '@fish/contracts/chat/schema'
import type { RentalDisputeEvidence } from '@fish/contracts/rentals/disputes'

export function rentalDisputeEvidenceCandidates(
  messages: readonly MessageDto[],
  evidence: readonly RentalDisputeEvidence[],
): MessageDto[] {
  const evidenceIds = new Set(evidence.map((item) => item.message.id))
  return messages
    .filter(
      (item) =>
        (item.type === 'TEXT' || item.type === 'SYSTEM') &&
        item.visibility === 'DELIVERED' &&
        item.recalledAt === null &&
        !evidenceIds.has(item.id),
    )
    .reverse()
}

export function rentalDisputeCandidateSenderName(message: MessageDto): string {
  return message.type === 'SYSTEM' ? '系统' : (message.sender?.nickname ?? '对方')
}
