import { expect, test } from 'bun:test'
import type { MessageDto } from '@fish/contracts/chat/schema'
import type { RentalDisputeEvidence } from '@fish/contracts/rentals/disputes'
import {
  rentalDisputeCandidateSenderName,
  rentalDisputeEvidenceCandidates,
} from '../src/features/rental/disputes-evidence'

function message(overrides: Partial<MessageDto> & Pick<MessageDto, 'id' | 'type'>): MessageDto {
  return {
    conversationId: 'cnv_01m88yqpr0efv9a0dqednsxr63',
    senderId: 'usr_01m88yqpr0efv9a0dqednsxr63',
    sender: { id: 'usr_01m88yqpr0efv9a0dqednsxr63', nickname: '陈屿' },
    content: '消息',
    visibility: 'DELIVERED',
    recalledAt: null,
    createdAt: '2026-11-21T18:40:00.000Z',
    ...overrides,
  } as MessageDto
}

function evidence(messageId: string): RentalDisputeEvidence {
  return {
    message: {
      id: messageId,
      type: 'TEXT',
      senderId: null,
      senderNickname: null,
      content: '已固定',
      recalledAt: null,
      createdAt: '2026-11-21T18:40:00.000Z',
    },
    addedBy: {
      id: 'usr_01m88yqpr0efv9a0dqednsxr63',
      nickname: '陈屿',
    },
    createdAt: '2026-11-21T18:40:00.000Z',
  }
}

test('候选只保留已投递、未撤回、尚未成为证据的文本/系统消息，并按时间倒序', () => {
  const messages = [
    message({ id: 'msg_01m88yqpr0efv9a0dqednsxr61', type: 'TEXT' }),
    message({ id: 'msg_01m88yqpr0efv9a0dqednsxr62', type: 'TEXT', visibility: 'PENDING_REVIEW' }),
    message({
      id: 'msg_01m88yqpr0efv9a0dqednsxr63',
      type: 'TEXT',
      recalledAt: '2026-11-21T18:41:00.000Z',
    }),
    message({ id: 'msg_01m88yqpr0efv9a0dqednsxr64', type: 'LISTING' }),
    message({ id: 'msg_01m88yqpr0efv9a0dqednsxr65', type: 'SYSTEM', content: '租赁订单有更新' }),
    message({ id: 'msg_01m88yqpr0efv9a0dqednsxr66', type: 'TEXT' }),
  ]

  expect(
    rentalDisputeEvidenceCandidates(messages, [evidence('msg_01m88yqpr0efv9a0dqednsxr61')]).map(
      (item) => item.id,
    ),
  ).toEqual(['msg_01m88yqpr0efv9a0dqednsxr66', 'msg_01m88yqpr0efv9a0dqednsxr65'])
})

test('系统消息显示「系统」，普通消息缺昵称时显示「对方」', () => {
  expect(
    rentalDisputeCandidateSenderName(
      message({ id: 'msg_01m88yqpr0efv9a0dqednsxr67', type: 'SYSTEM' }),
    ),
  ).toBe('系统')
  expect(
    rentalDisputeCandidateSenderName(
      message({ id: 'msg_01m88yqpr0efv9a0dqednsxr68', type: 'TEXT', sender: null }),
    ),
  ).toBe('对方')
})
