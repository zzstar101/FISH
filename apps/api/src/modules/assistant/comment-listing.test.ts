import { describe, expect, test } from 'bun:test'
import type { AssistantProvider } from './provider'
import { AssistantServiceError, createAssistantService } from './service'
import type { AssistantStore, CommentListing } from './store'

const listing: CommentListing = {
  id: 'l1',
  title: '罗技 K380 机械键盘',
  description: '九成新，带收纳袋',
  priceCents: 16000,
  condition: 'LIKE_NEW',
  listingType: 'SALE',
}

function makeStore(row: CommentListing | null): AssistantStore {
  return { getListingForComment: async () => row } as unknown as AssistantStore
}

function makeProvider(content: string): AssistantProvider {
  return {
    name: 'stub',
    complete: async () => ({ content, usage: {} }),
  }
}

describe('commentListing（商品详情页伴随导购）', () => {
  test('按行解析出 2~4 句点评', async () => {
    const service = createAssistantService({
      store: makeStore(listing),
      provider: makeProvider('亮点一。\n注意二。\n建议三。'),
    })
    await expect(service.commentListing('l1')).resolves.toEqual([
      '亮点一。',
      '注意二。',
      '建议三。',
    ])
  })

  test('模型给成一整段时按句号切开', async () => {
    const service = createAssistantService({
      store: makeStore(listing),
      provider: makeProvider('成色不错。价格可再谈。'),
    })
    await expect(service.commentListing('l1')).resolves.toEqual(['成色不错', '价格可再谈'])
  })

  test('保留正文开头的数字（0元/42码），只去掉列表序号', async () => {
    const service = createAssistantService({
      store: makeStore(listing),
      provider: makeProvider('0元白送，42码正合适。\n- 记得当面验货。\n1. 先看鞋底。'),
    })
    await expect(service.commentListing('l1')).resolves.toEqual([
      '0元白送，42码正合适。',
      '记得当面验货。',
      '先看鞋底。',
    ])
  })

  test('商品不存在或已下架 → 404', async () => {
    const service = createAssistantService({
      store: makeStore(null),
      provider: makeProvider('x'),
    })
    await expect(service.commentListing('l1')).rejects.toBeInstanceOf(AssistantServiceError)
  })

  test('未配置上游 → 503', async () => {
    const service = createAssistantService({ store: makeStore(listing), provider: null })
    await expect(service.commentListing('l1')).rejects.toBeInstanceOf(AssistantServiceError)
  })
})
