import { describe, expect, test } from 'bun:test'
import { decodePublicId, encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import type { ChatModerationResult, ChatTextModerationPolicy } from '../moderation/chat'
import { ContentModerationError } from '../moderation/providers/types'
import type { ChatRateLimiter } from '../rate-limit/service'
import type { MediaStorage } from '../uploads/storage'
import { messageSendKey, textRequestHash } from './idempotency'
import {
  MEMORY_BUYER_ID as buyer,
  MEMORY_CONVERSATION_ID as conversationA,
  MemoryMessageStore,
  MEMORY_OUTSIDER_ID as outsider,
  pendingReviewModeration,
  MEMORY_SELLER_ID as seller,
} from './memory-store.fixture'
import { createMessageService, MessageServiceError } from './service'

const storage: MediaStorage = {
  presignPut: () => ({ url: '', headers: {}, expiresAt: '' }),
  stat: async () => null,
  publicUrl: (key) => `https://cdn.test/${key}`,
}

/** LISTING 消息引用的商品：公开 id ↔ 内部 uuid 用同一对常量，测试里保持可读。 */
const LISTING_ID = '01930000-0000-7000-8000-0000000000b1'
const LISTING_PUBLIC_ID = encodePublicId(PUBLIC_ID_PREFIX.listing, LISTING_ID)
const OTHER_LISTING_ID = '01930000-0000-7000-8000-0000000000b2'
const OTHER_LISTING_PUBLIC_ID = encodePublicId(PUBLIC_ID_PREFIX.listing, OTHER_LISTING_ID)

function listingBrief(
  overrides: Partial<{
    status: string
    moderationStatus: string | null
    listingType: 'SALE' | 'RENTAL'
    coverObjectKey: string | null
  }> = {},
) {
  return {
    id: LISTING_ID,
    title: 'K380 键盘',
    priceCents: 16000,
    status: 'ACTIVE',
    moderationStatus: 'APPROVED',
    listingType: 'SALE' as const,
    coverObjectKey: 'listings/covers/k380.webp',
    ...overrides,
  }
}

/** SQL store 的插入路径由 store 负责；service 测试只关心「注入了哪个商店 + storage」。 */
const neverBlocked = { existsBlockBetween: async () => false }
/**
 * 默认放行的聊天审核：既有用例都在验证发送/幂等/推送语义，不该被词表命中干扰。
 * 审核分支由本文件末尾的专门用例注入自定义 policy 覆盖。
 */
const allowAllRateLimit: ChatRateLimiter = {
  takeTextSend: async () => ({ allowed: true }),
  takeMediaPresign: async () => ({ allowed: true }),
  takeMediaCreate: async () => ({ allowed: true }),
  takeNewSellerContact: async () => ({ allowed: true }),
}

const allowAllChatModeration: ChatTextModerationPolicy = {
  moderateText: async () => ({
    decision: 'ALLOW',
    provider: 'LOCAL',
    transport: 'local',
    providerRequestId: null,
    policyVersion: 'test',
    suggestion: 'Pass',
    label: null,
    subLabel: null,
    score: null,
    matchedRules: [],
    matchedTermsMasked: [],
  }),
}
const serviceOf = (store: MemoryMessageStore, blocks = neverBlocked) =>
  createMessageService({
    rateLimit: allowAllRateLimit,
    store,
    storage,
    blocks,
    chatModeration: allowAllChatModeration,
  })

describe('message service: listMessages', () => {
  test('returns ascending messages with sender info', async () => {
    const store = new MemoryMessageStore()
    const first = await store.insertText(conversationA, buyer, '在吗')
    const second = await store.insertText(conversationA, seller, '在的')
    const service = serviceOf(store)
    const result = await service.listMessages(buyer, conversationA, { limit: 30 })
    expect(result.items.map((item) => item.id)).toEqual([
      encodePublicId(PUBLIC_ID_PREFIX.message, first.id),
      encodePublicId(PUBLIC_ID_PREFIX.message, second.id),
    ])
    expect(result.items[0]?.sender?.nickname).toBe('买家')
    expect(result.nextCursor).toBeNull()
  })

  test('404 CONVERSATION_NOT_FOUND for a non-participant (不泄漏存在性)', async () => {
    const service = serviceOf(new MemoryMessageStore())
    expect(service.listMessages(outsider, conversationA, { limit: 30 })).rejects.toMatchObject({
      status: 404,
      code: 'CONVERSATION_NOT_FOUND',
    })
  })

  test('422 on a cursor that does not belong to the conversation', async () => {
    const store = new MemoryMessageStore()
    await store.insertText(conversationA, buyer, '在吗')
    const service = serviceOf(store)
    expect(
      service.listMessages(buyer, conversationA, {
        limit: 30,
        before: '00000000-0000-4000-8000-0000000000ff',
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_FAILED' })
  })

  test('cursor pagination walks backwards through history', async () => {
    const store = new MemoryMessageStore()
    const ids: string[] = []
    for (let i = 0; i < 3; i++) ids.push((await store.insertText(conversationA, buyer, `m${i}`)).id)
    const service = serviceOf(store)
    const [first, second, third] = ids
    if (!first || !second || !third) throw new Error('unreachable')

    const page1 = await service.listMessages(buyer, conversationA, { limit: 2 })
    expect(page1.items.map((item) => item.id)).toEqual([
      encodePublicId(PUBLIC_ID_PREFIX.message, second),
      encodePublicId(PUBLIC_ID_PREFIX.message, third),
    ])
    expect(page1.nextCursor).toBe(encodePublicId(PUBLIC_ID_PREFIX.message, second))

    const page2 = await service.listMessages(buyer, conversationA, { limit: 2, before: second })
    expect(page2.items.map((item) => item.id)).toEqual([
      encodePublicId(PUBLIC_ID_PREFIX.message, first),
    ])
    expect(page2.nextCursor).toBeNull()
  })
})

describe('message service: sendTextMessage', () => {
  test('persists a TEXT message from the sender', async () => {
    const service = serviceOf(new MemoryMessageStore())
    const dto = await service.sendTextMessage(buyer, conversationA, { content: '  还在吗  ' })
    expect(dto.type).toBe('TEXT')
    expect(dto.content).toBe('还在吗')
    expect(dto.sender?.id).toBe(encodePublicId(PUBLIC_ID_PREFIX.user, buyer))
  })

  test('404 for a non-participant sender', async () => {
    const service = serviceOf(new MemoryMessageStore())
    expect(
      service.sendTextMessage(outsider, conversationA, { content: 'hello' }),
    ).rejects.toBeInstanceOf(MessageServiceError)
  })

  /*
   * #466 拉黑守卫：会话双方之间任一方向存在拉黑边，发送即被拦。中性码
   * CONVERSATION_UNAVAILABLE 对双方同码同文案——报错不区分「谁拉黑了谁」。
   */
  test('拉黑守卫：对方拉黑了我（反向边）→ 403 CONVERSATION_UNAVAILABLE', async () => {
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store: new MemoryMessageStore(),
      storage,
      chatModeration: allowAllChatModeration,
      blocks: {
        existsBlockBetween: async (a, b) =>
          (a === seller && b === buyer) || (a === buyer && b === seller),
      },
    })
    await expect(
      service.sendTextMessage(buyer, conversationA, { content: 'hello' }),
    ).rejects.toMatchObject({ status: 403, code: 'CONVERSATION_UNAVAILABLE' })
  })

  test('拉黑守卫：我拉黑了对方（正向边）同样被拦（双向拦截）', async () => {
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store: new MemoryMessageStore(),
      storage,
      chatModeration: allowAllChatModeration,
      blocks: {
        existsBlockBetween: async (a, b) =>
          (a === buyer && b === seller) || (a === seller && b === buyer),
      },
    })
    await expect(
      service.sendTextMessage(seller, conversationA, { content: 'hello' }),
    ).rejects.toMatchObject({ status: 403, code: 'CONVERSATION_UNAVAILABLE' })
  })

  test('守卫不误伤：无拉黑边时发送照常（neverBlocked 回归）', async () => {
    const dto = await serviceOf(new MemoryMessageStore()).sendTextMessage(buyer, conversationA, {
      content: 'hello',
    })
    expect(dto.type).toBe('TEXT')
  })

  /*
   * 会话随商品物理删除（#74 的删除路径连带清 `conversations` 与其消息），所以
   * 「读会话 → 写消息」之间会话消失是可达的：`messages.conversation_id` 的外键会拒绝。
   * 语义与「会话不存在」一致 —— 必须是 404，不能让 23503 走 `app.onError` 变 500。
   */
  test('会话在写入瞬间被删（外键冲突）→ 404 CONVERSATION_NOT_FOUND，而不是 500', async () => {
    const store = new MemoryMessageStore()
    store.insertText = async () => {
      throw Object.assign(new Error('Failed query: insert into messages …'), {
        query: 'insert into messages …',
        params: [],
        cause: Object.assign(new Error('violates foreign key constraint'), { errno: '23503' }),
      })
    }
    const service = serviceOf(store)

    expect(
      service.sendTextMessage(buyer, conversationA, { content: '还在吗' }),
    ).rejects.toMatchObject({ status: 404, code: 'CONVERSATION_NOT_FOUND' })
  })

  test('replays the stored message for a retried clientRequestId（同键同内容）', async () => {
    const store = new MemoryMessageStore()
    const service = serviceOf(store)
    const clientRequestId = '01990000-0000-7000-8000-0000000000f1'
    const first = await service.sendTextMessage(buyer, conversationA, {
      content: '还在吗',
      clientRequestId,
    })
    const retry = await service.sendTextMessage(buyer, conversationA, {
      content: '还在吗',
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(store.messages).toHaveLength(1)
  })

  test('重试内容仅差首尾空白：判为同一请求并重放（而不是 409）', async () => {
    // 指纹与落库都用 trim 后的正文，所以 'A ' 与 'A' 是**同一个**请求。若指纹改成对
    // 未 trim 的内容取哈希，这里会撞成 409 —— 这条用例专门把两种情况区分开。
    const store = new MemoryMessageStore()
    const service = serviceOf(store)
    const clientRequestId = '01990000-0000-7000-8000-0000000000f3'
    const first = await service.sendTextMessage(buyer, conversationA, {
      content: 'A ',
      clientRequestId,
    })
    const retry = await service.sendTextMessage(buyer, conversationA, {
      content: 'A',
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(retry.content).toBe('A')
    expect(store.messages).toHaveLength(1)
  })

  test('同一 clientRequestId 携带不同内容 → 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const store = new MemoryMessageStore()
    const service = serviceOf(store)
    const clientRequestId = '01990000-0000-7000-8000-0000000000f2'
    await service.sendTextMessage(buyer, conversationA, { content: 'A', clientRequestId })
    expect(
      service.sendTextMessage(buyer, conversationA, { content: 'B', clientRequestId }),
    ).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' })
    expect(store.messages).toHaveLength(1)
  })
})

describe('message service: sendListingMessage（#359 商品卡）', () => {
  test('落库 LISTING 消息：content 是商品公开 id，响应带富化后的 listing 投射', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(LISTING_ID, listingBrief())
    const dto = await serviceOf(store).sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
    })

    expect(dto.type).toBe('LISTING')
    expect(dto.content).toBe(LISTING_PUBLIC_ID)
    expect(dto.senderId).toBe(encodePublicId(PUBLIC_ID_PREFIX.user, buyer))
    expect(dto.listing).toEqual({
      id: LISTING_PUBLIC_ID,
      title: 'K380 键盘',
      priceCents: 16000,
      status: 'ACTIVE',
      coverUrl: 'https://cdn.test/listings/covers/k380.webp',
    })
    expect(store.messages).toHaveLength(1)
    expect(store.messages[0]?.type).toBe('LISTING')
  })

  /*
   * 审核私有键（`listing-review-media/`）不出直读 URL：与 conversations 的会话封面同口径
   * （#286 复审 blocker 1）。商品卡比会话头更容易被转发，这条不能只靠会话头那条用例兜。
   */
  test('审核中的封面（listing-review-media 键）不下发 coverUrl', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(
      LISTING_ID,
      listingBrief({
        coverObjectKey: `listing-review-media/${encodePublicId(
          PUBLIC_ID_PREFIX.user,
          seller,
        )}/${encodePublicId(PUBLIC_ID_PREFIX.media, '01930000-0000-7000-8000-0000000000d1')}.jpg`,
      }),
    )
    const dto = await serviceOf(store).sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
    })
    expect(dto.listing?.coverUrl).toBeNull()
  })

  test('非参与者 → 404 CONVERSATION_NOT_FOUND', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(LISTING_ID, listingBrief())
    expect(
      serviceOf(store).sendListingMessage(outsider, conversationA, {
        type: 'LISTING',
        listingId: LISTING_PUBLIC_ID,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'CONVERSATION_NOT_FOUND' })
  })

  test('商品不存在 / 非在售 / 未过审 → 统一 404 LISTING_NOT_FOUND', async () => {
    const missing = new MemoryMessageStore()
    expect(
      serviceOf(missing).sendListingMessage(buyer, conversationA, {
        type: 'LISTING',
        listingId: LISTING_PUBLIC_ID,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'LISTING_NOT_FOUND' })

    // #705：出租商品同样不能作为售价卡片分享（`listingType` 是卡片语义的一部分）。
    for (const overrides of [
      { status: 'SOLD' },
      { moderationStatus: 'BLOCKED' },
      { listingType: 'RENTAL' as const },
    ]) {
      const store = new MemoryMessageStore()
      store.listings.set(LISTING_ID, listingBrief(overrides))
      expect(
        serviceOf(store).sendListingMessage(buyer, conversationA, {
          type: 'LISTING',
          listingId: LISTING_PUBLIC_ID,
        }),
      ).rejects.toMatchObject({ status: 404, code: 'LISTING_NOT_FOUND' })
      expect(store.messages).toHaveLength(0)
    }
  })

  test('幂等重试（同键同商品）返回同一条消息且只落一行', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(LISTING_ID, listingBrief())
    const clientRequestId = '01990000-0000-7000-8000-0000000000e1'
    const service = serviceOf(store)
    const first = await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    const retry = await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(store.messages).toHaveLength(1)
  })

  /*
   * 重放要**再推一次** message.new：首次推送可能在网络上丢了，而客户端是拿同一个幂等键重试的；
   * 重试若静默重放，对方只能靠重新拉历史才知道这条消息（与 sendTextMessage 的既有语义分叉）。
   */
  test('幂等重放也会推一次 message.new（与 TEXT 重放同语义）', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(LISTING_ID, listingBrief())
    const pushed: string[] = []
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      blocks: neverBlocked,
      chatModeration: allowAllChatModeration,
      store,
      storage,
      onMessageCreated: (_participants, message) => pushed.push(message.id),
    })
    const clientRequestId = '01990000-0000-7000-8000-0000000000e6'
    const first = await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    const retry = await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(pushed).toEqual([first.id, first.id])
  })

  test('同一 clientRequestId 换一个商品 → 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(LISTING_ID, listingBrief())
    store.listings.set(OTHER_LISTING_ID, { ...listingBrief(), id: OTHER_LISTING_ID })
    const clientRequestId = '01990000-0000-7000-8000-0000000000e2'
    const service = serviceOf(store)
    await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    expect(
      service.sendListingMessage(buyer, conversationA, {
        type: 'LISTING',
        listingId: OTHER_LISTING_PUBLIC_ID,
        clientRequestId,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' })
    expect(store.messages).toHaveLength(1)
  })

  /*
   * 幂等先于可见性：商品在「首发成功 → 重试」之间下架时，重试必须重放既有消息，
   * 不能因为商品此刻不可见就报 404 —— 那条消息其实已经落库了。
   */
  test('重试时商品已下架 → 仍重放既有消息（listing 反映此刻状态）', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(LISTING_ID, listingBrief())
    const clientRequestId = '01990000-0000-7000-8000-0000000000e3'
    const service = serviceOf(store)
    const first = await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    store.listings.set(LISTING_ID, listingBrief({ status: 'SOLD' }))

    const retry = await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(retry.listing?.status).toBe('SOLD')
    expect(store.messages).toHaveLength(1)
  })

  test('商品被物理删除后的重试：仍重放，listing 退化为 null', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(LISTING_ID, listingBrief())
    const clientRequestId = '01990000-0000-7000-8000-0000000000e4'
    const service = serviceOf(store)
    const first = await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    store.listings.delete(LISTING_ID)

    const retry = await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(retry.listing).toBeNull()
  })

  // 同键换商品即使在「新商品不可见」时也必须是 409：幂等判定先于商品校验。
  test('同键换一个不可见的商品 → 409 而不是 404', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(LISTING_ID, listingBrief())
    const clientRequestId = '01990000-0000-7000-8000-0000000000e5'
    const service = serviceOf(store)
    await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    expect(
      service.sendListingMessage(buyer, conversationA, {
        type: 'LISTING',
        listingId: OTHER_LISTING_PUBLIC_ID,
        clientRequestId,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' })
  })

  test('历史页富化 LISTING 行；TEXT 行 listing 为 null；商品被删后退回 null', async () => {
    const store = new MemoryMessageStore()
    const deletedListingId = '01930000-0000-7000-8000-0000000000b3'
    const deletedPublicId = encodePublicId(PUBLIC_ID_PREFIX.listing, deletedListingId)
    store.listings.set(LISTING_ID, listingBrief())
    await store.insertText(conversationA, buyer, '在吗')
    await store.insertListing(conversationA, seller, LISTING_PUBLIC_ID)
    // 分享后商品被物理删除（#74 的删除路径连带清 listings）：历史消息仍在，投射为 null。
    await store.insertListing(conversationA, seller, deletedPublicId)

    const page = await serviceOf(store).listMessages(buyer, conversationA, { limit: 30 })
    expect(page.items.map((item) => item.type)).toEqual(['TEXT', 'LISTING', 'LISTING'])
    expect(page.items[0]?.listing).toBeNull()
    expect(page.items[1]?.listing).toMatchObject({
      id: LISTING_PUBLIC_ID,
      title: 'K380 键盘',
      priceCents: 16000,
      status: 'ACTIVE',
    })
    expect(page.items[2]?.listing).toBeNull()
  })

  test('content 不是合法商品公开 id（脏数据）时该条 listing 为 null，不炸整页', async () => {
    const store = new MemoryMessageStore()
    await store.insertListing(conversationA, seller, 'lst_not-a-real-id')
    const page = await serviceOf(store).listMessages(buyer, conversationA, { limit: 30 })
    expect(page.items[0]?.listing).toBeNull()
  })
})

describe('message service: 引用（#359 3c）', () => {
  test('引用一条 TEXT：新消息带 replyTo 投射（id / senderId / 摘要）', async () => {
    const store = new MemoryMessageStore()
    const target = await store.insertText(conversationA, seller, '还在的，随时可看')
    const service = serviceOf(store)
    const dto = await service.sendTextMessage(buyer, conversationA, {
      content: '那我晚点来',
      replyToId: encodePublicId(PUBLIC_ID_PREFIX.message, target.id),
    })
    expect(dto.replyTo).toEqual({
      id: encodePublicId(PUBLIC_ID_PREFIX.message, target.id),
      senderId: encodePublicId(PUBLIC_ID_PREFIX.user, seller),
      excerpt: '还在的，随时可看',
    })
  })

  test('摘要超长截断到 120 字并带省略号（契约 excerpt 上限）', async () => {
    const store = new MemoryMessageStore()
    const long = 'a'.repeat(200)
    const target = await store.insertText(conversationA, buyer, long)
    const service = serviceOf(store)
    const dto = await service.sendTextMessage(seller, conversationA, {
      content: '收到',
      replyToId: encodePublicId(PUBLIC_ID_PREFIX.message, target.id),
    })
    expect(dto.replyTo?.excerpt).toBe(`${'a'.repeat(119)}…`)
  })

  test('引用媒体消息：摘要用方括号占位（不泄漏正文）', async () => {
    const store = new MemoryMessageStore()
    // 媒体行另有 media_objects 关联（不在 messages.content 里），fixture 直接塞一行同型数据。
    const mediaId = '01930000-0000-7000-8000-0000000000c9'
    store.messages.push({
      id: mediaId,
      conversation_id: conversationA,
      sender_id: seller,
      type: 'MEDIA',
      content: '',
      created_at: new Date('2026-09-12T10:00:00.500000Z'),
      sender_nickname: '卖家',
      sender_avatar_url: null,
      visibility: 'DELIVERED',
    })
    const service = serviceOf(store)
    const dto = await service.sendTextMessage(buyer, conversationA, {
      content: '这张图还在吗',
      replyToId: encodePublicId(PUBLIC_ID_PREFIX.message, mediaId),
    })
    expect(dto.replyTo?.excerpt).toBe('[媒体]')
  })

  test('历史消息批量带引用投射；无引用的行 replyTo 为 null', async () => {
    const store = new MemoryMessageStore()
    const target = await store.insertText(conversationA, seller, '在的')
    const service = serviceOf(store)
    await service.sendTextMessage(buyer, conversationA, {
      content: '好',
      replyToId: encodePublicId(PUBLIC_ID_PREFIX.message, target.id),
    })
    const page = await service.listMessages(buyer, conversationA, { limit: 30 })
    expect(page.items[0]?.replyTo).toBeNull()
    expect(page.items[1]?.replyTo?.excerpt).toBe('在的')
  })

  test('不可引用的目标统一 422 MESSAGE_REPLY_INVALID：不存在 / SYSTEM / 已撤回', async () => {
    const store = new MemoryMessageStore()
    const system = await store.insertSystem(conversationA, '{"type":"tx.proposal"}')
    const recalled = await store.insertText(conversationA, buyer, '口误')
    recalled.recalled_at = new Date('2026-09-12T10:00:09.000000Z')
    const service = serviceOf(store)
    const missing = encodePublicId(PUBLIC_ID_PREFIX.message, '01930000-0000-7000-8000-0000000000ee')
    for (const id of [
      missing,
      encodePublicId(PUBLIC_ID_PREFIX.message, system.id),
      encodePublicId(PUBLIC_ID_PREFIX.message, recalled.id),
    ]) {
      expect(
        service.sendTextMessage(buyer, conversationA, {
          content: 'x',
          replyToId: id,
        }),
      ).rejects.toMatchObject({ status: 422, code: 'MESSAGE_REPLY_INVALID' })
    }
    expect(store.messages).toHaveLength(2)
  })

  test('不能引用自己的待审消息：摘录会把未过审正文广播给接收者', async () => {
    const store = new MemoryMessageStore()
    const pending = await store.insertText(conversationA, buyer, '加微信 138xxxx', {
      visibility: 'PENDING_REVIEW',
      moderation: pendingReviewModeration(),
    })
    const service = serviceOf(store)
    expect(
      service.sendTextMessage(buyer, conversationA, {
        content: '你看这个',
        replyToId: encodePublicId(PUBLIC_ID_PREFIX.message, pending.id),
      }),
    ).rejects.toMatchObject({ status: 422, code: 'MESSAGE_REPLY_INVALID' })
    // BLOCK 之外唯一会写库的路径也没写：接收者不会收到任何带摘录的 DELIVERED 行。
    expect(store.messages.filter((row) => row.visibility === 'DELIVERED')).toHaveLength(0)
  })

  test('历史里已存在的待审引用也不会被投影（纵深防御）', async () => {
    const store = new MemoryMessageStore()
    const pending = await store.insertText(conversationA, buyer, '内部待审正文', {
      visibility: 'PENDING_REVIEW',
      moderation: pendingReviewModeration(),
    })
    // 模拟修复前落库的行：DELIVERED 消息引用了自己尚未投递的待审消息。
    await store.insertText(conversationA, buyer, '引用它', { replyToId: pending.id })
    const service = serviceOf(store)
    const page = await service.listMessages(seller, conversationA, { limit: 30 })
    expect(page.items).toHaveLength(1)
    expect(page.items[0]?.replyTo).toBeNull()
  })
})

describe('message service: 撤回（#359 3c）', () => {
  /** `recallMessage` 的入参是内部 uuid（router 负责从公开 id 解出，与 listMessages 同口径）。 */
  const internalIdOf = (publicId: string): string =>
    decodePublicId(PUBLIC_ID_PREFIX.message, publicId)

  test('发送者本人在窗口内撤回：recalledAt 落库、正文清空、历史不再下发原文', async () => {
    const store = new MemoryMessageStore()
    const service = serviceOf(store)
    const sent = await service.sendTextMessage(buyer, conversationA, {
      content: '发错了',
    })
    expect(sent.recalledAt).toBeNull()
    await service.recallMessage(buyer, conversationA, internalIdOf(sent.id))
    const page = await service.listMessages(buyer, conversationA, { limit: 30 })
    const row = page.items.find((item) => item.id === sent.id)
    expect(row?.recalledAt).not.toBeNull()
    expect(row?.content).toBe('')
  })

  test('重复撤回幂等（撤回时刻不被刷新）', async () => {
    const store = new MemoryMessageStore()
    const service = serviceOf(store)
    const sent = await service.sendTextMessage(buyer, conversationA, { content: 'x' })
    await service.recallMessage(buyer, conversationA, internalIdOf(sent.id))
    const first = store.messages[0]?.recalled_at
    store.recallNow = new Date('2026-09-12T10:00:20.000000Z')
    await service.recallMessage(buyer, conversationA, internalIdOf(sent.id))
    expect(store.messages[0]?.recalled_at).toEqual(first)
  })

  test('非发送者撤回 → 403 MESSAGE_RECALL_FORBIDDEN', async () => {
    const store = new MemoryMessageStore()
    const service = serviceOf(store)
    const sent = await service.sendTextMessage(buyer, conversationA, { content: 'x' })
    expect(
      service.recallMessage(seller, conversationA, internalIdOf(sent.id)),
    ).rejects.toMatchObject({
      status: 403,
      code: 'MESSAGE_RECALL_FORBIDDEN',
    })
  })

  test('超出窗口 → 409 MESSAGE_RECALL_WINDOW_EXCEEDED', async () => {
    const store = new MemoryMessageStore()
    const service = serviceOf(store)
    const sent = await service.sendTextMessage(buyer, conversationA, { content: 'x' })
    // fixture 的 created_at 是「第 seq 秒」，把「现在」推到 120s 窗口之外。
    store.recallNow = new Date('2026-09-12T10:05:00.000000Z')
    expect(
      service.recallMessage(buyer, conversationA, internalIdOf(sent.id)),
    ).rejects.toMatchObject({
      status: 409,
      code: 'MESSAGE_RECALL_WINDOW_EXCEEDED',
    })
  })

  test('跨会话 / 不存在的消息 → 404 MESSAGE_NOT_FOUND（不泄漏存在性）', async () => {
    const store = new MemoryMessageStore()
    const service = serviceOf(store)
    await service.sendTextMessage(buyer, conversationA, { content: 'x' })
    const missing = '01930000-0000-7000-8000-0000000000ef'
    expect(service.recallMessage(buyer, conversationA, missing)).rejects.toMatchObject({
      status: 404,
      code: 'MESSAGE_NOT_FOUND',
    })
  })

  test('撤回成功后回调 onMessageRecalled（推送契约字段）', async () => {
    const store = new MemoryMessageStore()
    const events: Array<Record<string, string>> = []
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      blocks: neverBlocked,
      chatModeration: allowAllChatModeration,
      store,
      storage,
      onMessageRecalled: (_participants, event) =>
        events.push(event as unknown as Record<string, string>),
    })
    const sent = await service.sendTextMessage(buyer, conversationA, { content: 'x' })
    await service.recallMessage(buyer, conversationA, internalIdOf(sent.id))
    expect(events).toHaveLength(1)
    expect(events[0]?.messageId).toBe(sent.id)
    expect(events[0]?.recalledBy).toBe(encodePublicId(PUBLIC_ID_PREFIX.user, buyer))
  })

  test('撤回待审消息只回推发送者，接收者收不到存在性信号', async () => {
    const store = new MemoryMessageStore()
    const recipients: Array<{ buyerId: string; sellerId: string }> = []
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      blocks: neverBlocked,
      chatModeration: allowAllChatModeration,
      store,
      storage,
      onMessageRecalled: (participants) => recipients.push(participants),
    })
    const pending = await store.insertText(conversationA, buyer, '待审内容', {
      visibility: 'PENDING_REVIEW',
      moderation: pendingReviewModeration(),
    })
    await service.recallMessage(buyer, conversationA, pending.id)
    expect(recipients).toEqual([{ buyerId: buyer, sellerId: buyer }])
  })
})

describe('message service: 幂等重放先于引用校验（#365 审查）', () => {
  const internalIdOf = (publicId: string): string =>
    decodePublicId(PUBLIC_ID_PREFIX.message, publicId)

  test('重试时被引用那条已撤回：重放既有消息，而不是 422', async () => {
    const store = new MemoryMessageStore()
    const target = await store.insertText(conversationA, seller, '在的')
    const service = serviceOf(store)
    const clientRequestId = '01990000-0000-7000-8000-0000000000fa'
    const first = await service.sendTextMessage(buyer, conversationA, {
      content: '收到',
      replyToId: encodePublicId(PUBLIC_ID_PREFIX.message, target.id),
      clientRequestId,
    })
    // 重试之前被引用那条被撤回了：消息其实早就发出去了，重试必须重放它。
    target.recalled_at = new Date('2026-09-12T10:00:09.000000Z')
    const retry = await service.sendTextMessage(buyer, conversationA, {
      content: '收到',
      replyToId: encodePublicId(PUBLIC_ID_PREFIX.message, target.id),
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(store.messages).toHaveLength(2)
    // 摘引取自那条既有行的 reply_to_id，此刻已被撤回 → 与历史同口径
    expect(retry.replyTo?.excerpt).toBe('[消息已撤回]')
  })

  test('重放仍守 409：同键不同内容不会被快速路径放行', async () => {
    const store = new MemoryMessageStore()
    const service = serviceOf(store)
    const clientRequestId = '01990000-0000-7000-8000-0000000000fb'
    await service.sendTextMessage(buyer, conversationA, { content: 'A', clientRequestId })
    expect(
      service.sendTextMessage(buyer, conversationA, { content: 'B', clientRequestId }),
    ).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' })
  })

  test('重放不带引用：既有行没有引用就不给投射（不按本次请求凭空补一条）', async () => {
    const store = new MemoryMessageStore()
    const service = serviceOf(store)
    const target = await store.insertText(conversationA, seller, '在的')
    const clientRequestId = '01990000-0000-7000-8000-0000000000fc'
    const first = await service.sendTextMessage(buyer, conversationA, {
      content: '收到',
      clientRequestId,
    })
    // 用同一个键 + 同一正文，但改成带引用重试 —— 指纹不含引用，判为同一次请求
    const retry = await service.sendTextMessage(buyer, conversationA, {
      content: '收到',
      replyToId: encodePublicId(PUBLIC_ID_PREFIX.message, target.id),
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(retry.replyTo).toBeNull()
    expect(internalIdOf(retry.id)).toBe(internalIdOf(first.id))
  })
})

describe('message service: 幂等重放先于拉黑守卫（#466 审查）', () => {
  /*
   * 守卫若抢在重放之前，会把「首发已落库、响应丢了」的重试判成 403：客户端以为没发出去，
   * 而消息其实早已送达（与上面「重放先于引用校验」同一顺序口径）。守卫只拦新发送。
   */
  test('TEXT：已落库的重试不被 403 抢走，新消息仍被拦', async () => {
    const store = new MemoryMessageStore()
    let blocked = false
    const service = serviceOf(store, { existsBlockBetween: async () => blocked })
    const clientRequestId = '01990000-0000-7000-8000-0000000000fd'
    const first = await service.sendTextMessage(buyer, conversationA, {
      content: '收到',
      clientRequestId,
    })
    blocked = true
    const retry = await service.sendTextMessage(buyer, conversationA, {
      content: '收到',
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(store.messages).toHaveLength(1)
    await expect(
      service.sendTextMessage(buyer, conversationA, { content: '再来一条' }),
    ).rejects.toMatchObject({ status: 403, code: 'CONVERSATION_UNAVAILABLE' })
  })

  test('LISTING：已落库的重试不被 403 抢走，新卡片仍被拦', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(LISTING_ID, listingBrief())
    let blocked = false
    const service = serviceOf(store, { existsBlockBetween: async () => blocked })
    const clientRequestId = '01990000-0000-7000-8000-0000000000fe'
    const first = await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    blocked = true
    const retry = await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(store.messages).toHaveLength(1)
    await expect(
      service.sendListingMessage(buyer, conversationA, {
        type: 'LISTING',
        listingId: LISTING_PUBLIC_ID,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'CONVERSATION_UNAVAILABLE' })
  })
})

/*
 * #694 M1 文字审核：机器结论决定消息可见性，只有 ALLOW 才投递与推送。
 * 三条分支的断言都落在「消息行 / 审核记录 / 推送」三处，避免只测返回值。
 */
const chatVerdict = (overrides: Partial<ChatModerationResult>): ChatModerationResult => ({
  decision: 'ALLOW',
  provider: 'LOCAL',
  transport: 'local',
  providerRequestId: null,
  policyVersion: 'test',
  suggestion: 'Pass',
  label: null,
  subLabel: null,
  score: null,
  matchedRules: [],
  matchedTermsMasked: [],
  ...overrides,
})

function policyReturning(
  result: ChatModerationResult,
  calls = { count: 0 },
): ChatTextModerationPolicy {
  return {
    moderateText: async () => {
      calls.count += 1
      return result
    },
  }
}

describe('message service: 聊天文字审核（#694 M1）', () => {
  test('ALLOW：落 DELIVERED、记录 SETTLED、推 message.new', async () => {
    const store = new MemoryMessageStore()
    const calls = { count: 0 }
    const pushed: string[] = []
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store,
      storage,
      blocks: neverBlocked,
      chatModeration: policyReturning(chatVerdict({}), calls),
      onMessageCreated: (_participants, message) => pushed.push(message.id),
    })
    const dto = await service.sendTextMessage(buyer, conversationA, { content: '在吗' })
    expect(dto.visibility).toBe('DELIVERED')
    expect(calls.count).toBe(1)
    expect(pushed).toEqual([dto.id])
    expect(store.moderationRecords).toHaveLength(1)
    expect(store.moderationRecords[0]?.record).toMatchObject({
      kind: 'TEXT',
      decision: 'ALLOW',
      machineDecision: 'ALLOW',
      status: 'SETTLED',
    })
  })

  test('REVIEW：照常投递、记录 PENDING、双方可见（不再先审后发）', async () => {
    const store = new MemoryMessageStore()
    const pushed: string[] = []
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store,
      storage,
      blocks: neverBlocked,
      chatModeration: policyReturning(
        chatVerdict({ decision: 'REVIEW', suggestion: 'Review', subLabel: 'EXTERNAL_CONTACT' }),
      ),
      onMessageCreated: (_participants, message) => pushed.push(message.id),
    })
    const dto = await service.sendTextMessage(buyer, conversationA, { content: '加微信聊' })
    expect(dto.visibility).toBe('DELIVERED')
    expect(pushed).toHaveLength(1)
    expect(store.moderationRecords[0]?.record).toMatchObject({
      decision: 'REVIEW',
      machineDecision: 'REVIEW',
      status: 'PENDING',
    })

    const receiverView = await service.listMessages(seller, conversationA, { limit: 30 })
    expect(receiverView.items.map((item) => item.content)).toEqual(['加微信聊'])
    const senderView = await service.listMessages(buyer, conversationA, { limit: 30 })
    expect(senderView.items.map((item) => item.visibility)).toEqual(['DELIVERED'])
  })

  test('BLOCK：422 MESSAGE_CONTENT_BLOCKED，不落消息行、不推送', async () => {
    const store = new MemoryMessageStore()
    const pushed: string[] = []
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store,
      storage,
      blocks: neverBlocked,
      chatModeration: policyReturning(chatVerdict({ decision: 'BLOCK', suggestion: 'Block' })),
      onMessageCreated: (_participants, message) => pushed.push(message.id),
    })
    await expect(
      service.sendTextMessage(buyer, conversationA, { content: '违禁品' }),
    ).rejects.toMatchObject({ status: 422, code: 'MESSAGE_CONTENT_BLOCKED' })
    expect(store.messages).toHaveLength(0)
    expect(store.moderationRecords).toHaveLength(0)
    expect(pushed).toHaveLength(0)
  })

  test('上游故障：照常投递；能归因 provider 时补一条 PENDING 记录', async () => {
    const store = new MemoryMessageStore()
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store,
      storage,
      blocks: neverBlocked,
      chatModeration: {
        moderateText: async () => {
          throw new ContentModerationError({ reason: 'timeout', provider: 'TENCENT_TMS' })
        },
      },
    })
    const dto = await service.sendTextMessage(buyer, conversationA, { content: '在吗' })
    expect(dto.visibility).toBe('DELIVERED')
    expect(store.messages).toHaveLength(1)
    expect(store.moderationRecords[0]?.record).toMatchObject({
      decision: 'REVIEW',
      status: 'PENDING',
      policyVersion: 'moderation-unavailable',
      provider: 'TENCENT_TMS',
    })
  })

  test('上游故障且无法归因：照常投递，不写审核记录', async () => {
    const store = new MemoryMessageStore()
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store,
      storage,
      blocks: neverBlocked,
      chatModeration: {
        moderateText: async () => {
          throw new Error('boom')
        },
      },
    })
    const dto = await service.sendTextMessage(buyer, conversationA, { content: '在吗' })
    expect(dto.visibility).toBe('DELIVERED')
    expect(store.messages).toHaveLength(1)
    expect(store.moderationRecords).toHaveLength(0)
  })

  test('REVIEW 幂等重放：同 clientRequestId 返回同一条，不重复审核/记录/推送', async () => {
    const store = new MemoryMessageStore()
    const calls = { count: 0 }
    const pushed: string[] = []
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store,
      storage,
      blocks: neverBlocked,
      chatModeration: policyReturning(
        chatVerdict({ decision: 'REVIEW', suggestion: 'Review' }),
        calls,
      ),
      onMessageCreated: (_participants, message) => pushed.push(message.id),
    })
    const clientRequestId = '01990000-0000-7000-8000-0000000000f1'
    const first = await service.sendTextMessage(buyer, conversationA, {
      content: '加微信聊',
      clientRequestId,
    })
    const retry = await service.sendTextMessage(buyer, conversationA, {
      content: '加微信聊',
      clientRequestId,
    })
    expect(retry.id).toBe(first.id)
    expect(retry.visibility).toBe('DELIVERED')
    expect(calls.count).toBe(1)
    expect(store.messages).toHaveLength(1)
    expect(store.moderationRecords).toHaveLength(1)
    // 重放也会补推一次（契约「推送不保证不重不漏」，客户端按 id 去重）。
    expect(new Set(pushed)).toEqual(new Set([first.id]))
  })

  test('审核在途时对方拉黑：插入前复判，403 且不落行（review #716-2）', async () => {
    const store = new MemoryMessageStore()
    let checks = 0
    const blocks = {
      existsBlockBetween: async () => {
        checks += 1
        // 第一次（送审前）无拉黑，第二次（审核返回、落库前）已拉黑。
        return checks > 1
      },
    }
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store,
      storage,
      blocks,
      chatModeration: policyReturning(chatVerdict({})),
    })
    await expect(
      service.sendTextMessage(buyer, conversationA, { content: '在吗' }),
    ).rejects.toMatchObject({ status: 403, code: 'CONVERSATION_UNAVAILABLE' })
    expect(checks).toBe(2)
    expect(store.messages).toHaveLength(0)
  })

  test('并发同键：本次拿到 BLOCK，但同键请求已提交时重放既有消息而不是 422', async () => {
    const store = new MemoryMessageStore()
    const clientRequestId = '01990000-0000-7000-8000-0000000000f2'
    const content = '违禁品'
    const key = messageSendKey(clientRequestId, textRequestHash(content))
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store,
      storage,
      blocks: neverBlocked,
      chatModeration: {
        moderateText: async () => {
          // 模拟同键的另一请求在本次审核期间已提交。
          await store.insertText(conversationA, buyer, content, { key })
          return chatVerdict({ decision: 'BLOCK', suggestion: 'Block' })
        },
      },
    })
    const dto = await service.sendTextMessage(buyer, conversationA, { content, clientRequestId })
    expect(dto.visibility).toBe('DELIVERED')
    expect(store.messages).toHaveLength(1)
  })

  test('未包装的审核异常不再漏成 500：消息照常投递（review #716-11）', async () => {
    const store = new MemoryMessageStore()
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store,
      storage,
      blocks: neverBlocked,
      chatModeration: {
        moderateText: async () => {
          throw new Error('boom')
        },
      },
    })
    const dto = await service.sendTextMessage(buyer, conversationA, { content: '在吗' })
    expect(dto.visibility).toBe('DELIVERED')
    expect(store.messages).toHaveLength(1)
    expect(store.moderationRecords).toHaveLength(0)
  })

  test('LISTING 消息不进入文字审核', async () => {
    const store = new MemoryMessageStore()
    store.listings.set(LISTING_ID, listingBrief())
    const calls = { count: 0 }
    const service = createMessageService({
      rateLimit: allowAllRateLimit,
      store,
      storage,
      blocks: neverBlocked,
      chatModeration: policyReturning(chatVerdict({}), calls),
    })
    await service.sendListingMessage(buyer, conversationA, {
      type: 'LISTING',
      listingId: LISTING_PUBLIC_ID,
    })
    expect(calls.count).toBe(0)
  })
})

describe('message service: 发送限流（#694 M3）', () => {
  test('限流拒绝：429 MESSAGE_RATE_LIMITED，不送审、不落库、不推送', async () => {
    const store = new MemoryMessageStore()
    let moderated = 0
    const pushed: string[] = []
    const service = createMessageService({
      store,
      storage,
      blocks: neverBlocked,
      rateLimit: {
        ...allowAllRateLimit,
        takeTextSend: async () => ({
          allowed: false,
          retryAfterSeconds: 7,
          bucket: 'chat:send:account',
        }),
      },
      chatModeration: {
        moderateText: async () => {
          moderated += 1
          return chatVerdict({})
        },
      },
      onMessageCreated: (_participants, message) => pushed.push(message.id),
    })
    await expect(
      service.sendTextMessage(buyer, conversationA, { content: '在吗' }),
    ).rejects.toMatchObject({
      status: 429,
      code: 'MESSAGE_RATE_LIMITED',
      retryAfterSeconds: 7,
    })
    expect(moderated).toBe(0)
    expect(store.messages).toHaveLength(0)
    expect(pushed).toHaveLength(0)
  })
})
