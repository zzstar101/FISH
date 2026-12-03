import { expect, test } from 'bun:test'
import type { MessageDto } from '@fish/contracts/chat/schema'
import { TX_ACCEPTED_UNRESOLVED_TEXT } from '@fish/contracts/transactions/schema'
import {
  lastTxMessageSignalOf,
  txMessageEventOfContent,
} from '../src/features/transaction/tx-signal'

function systemMessage(content: string, createdAt: string): MessageDto {
  return {
    id: 'msg_01m88yqpr0efv9a0dqednsxr63',
    conversationId: 'cnv_01m88yqpr0efv9a0dqednsxr63',
    type: 'SYSTEM',
    senderId: null,
    sender: null,
    content,
    visibility: 'DELIVERED',
    recalledAt: null,
    createdAt,
  } as MessageDto
}

test('服务端投影出的固定文案仍被识别为 accepted', () => {
  expect(txMessageEventOfContent(TX_ACCEPTED_UNRESOLVED_TEXT)).toEqual({ type: 'tx.accepted' })
})

test('lastTxMessageSignalOf 取最后一个事件并保留该消息的时间', () => {
  const signal = lastTxMessageSignalOf([
    systemMessage(
      JSON.stringify({ type: 'tx.proposal', amountCents: 850000 }),
      '2026-11-21T18:40:00.000Z',
    ),
    systemMessage(TX_ACCEPTED_UNRESOLVED_TEXT, '2026-11-22T10:10:00.000Z'),
  ])

  expect(signal).toEqual({
    event: { type: 'tx.accepted' },
    createdAt: '2026-11-22T10:10:00.000Z',
  })
})
