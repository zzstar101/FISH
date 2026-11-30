import { beforeEach, expect, mock, test } from 'bun:test'

type ConversationPage = {
  items: Array<{ id: string; listingId: string; counterpart: { id: string } }>
  nextCursor: string | null
}

let pages: ConversationPage[] = []
let calls: Array<{ cursor?: string; listingType?: string }> = []
let failAt = -1
const reported: string[] = []

mock.module('@/features/chat/api', () => ({
  fetchConversationPage: async (cursor?: string, listingType?: string) => {
    calls.push({ cursor, listingType })
    if (calls.length === failAt) throw new Error('network')
    return pages[calls.length - 1] ?? { items: [], nextCursor: null }
  },
}))

mock.module('@/features/load-failure', () => ({
  reportFailure: (what: string) => {
    reported.push(what)
  },
}))

const { findRentalDisputeConversation } = await import('@/features/rental/disputes-conversation')

const order = {
  listingId: 'lst_1',
  owner: { id: 'usr_owner' },
  renter: { id: 'usr_renter' },
} as unknown as Parameters<typeof findRentalDisputeConversation>[0]

beforeEach(() => {
  pages = []
  calls = []
  failAt = -1
  reported.length = 0
})

test('按 listingId + 对方 id 跨页找到本单 RENTAL 会话', async () => {
  pages = [
    {
      items: [
        { id: 'conv_other', listingId: 'lst_2', counterpart: { id: 'usr_renter' } },
        { id: 'conv_same_listing_other_user', listingId: 'lst_1', counterpart: { id: 'usr_x' } },
      ],
      nextCursor: 'page-2',
    },
    {
      items: [{ id: 'conv_target', listingId: 'lst_1', counterpart: { id: 'usr_renter' } }],
      nextCursor: null,
    },
  ]

  const result = await findRentalDisputeConversation(order, 'usr_owner')

  expect(result).toEqual({ conversationId: 'conv_target', failed: false })
  expect(calls).toEqual([
    { cursor: undefined, listingType: 'RENTAL' },
    { cursor: 'page-2', listingType: 'RENTAL' },
  ])
})

test('被诉方视角用 owner 作为对方 id', async () => {
  pages = [
    {
      items: [{ id: 'conv_target', listingId: 'lst_1', counterpart: { id: 'usr_owner' } }],
      nextCursor: null,
    },
  ]

  const result = await findRentalDisputeConversation(order, 'usr_renter')

  expect(result).toEqual({ conversationId: 'conv_target', failed: false })
})

test('会话列表读取失败时区分「读取失败」与「没有本单会话」', async () => {
  failAt = 1

  const result = await findRentalDisputeConversation(order, 'usr_owner')

  expect(result).toEqual({ conversationId: null, failed: true })
  expect(reported).toEqual(['租赁争议关联会话读取'])
})

test('翻完所有分页仍没有本单会话：返回空而不是读取失败', async () => {
  pages = [
    {
      items: [{ id: 'conv_other', listingId: 'lst_2', counterpart: { id: 'usr_renter' } }],
      nextCursor: 'page-2',
    },
    {
      items: [
        { id: 'conv_same_listing_other_user', listingId: 'lst_1', counterpart: { id: 'usr_x' } },
      ],
      nextCursor: null,
    },
  ]

  const result = await findRentalDisputeConversation(order, 'usr_owner')

  expect(result).toEqual({ conversationId: null, failed: false })
  expect(calls).toHaveLength(2)
  expect(reported).toEqual([])
})

test('游标不前进时停止翻页，避免死循环', async () => {
  pages = [
    { items: [], nextCursor: 'same-cursor' },
    { items: [], nextCursor: 'same-cursor' },
  ]

  const result = await findRentalDisputeConversation(order, 'usr_owner')

  expect(result).toEqual({ conversationId: null, failed: false })
  expect(calls).toEqual([
    { cursor: undefined, listingType: 'RENTAL' },
    { cursor: 'same-cursor', listingType: 'RENTAL' },
  ])
})
