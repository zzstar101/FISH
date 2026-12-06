import { describe, expect, mock, test } from 'bun:test'
import {
  conversationUrlOf,
  DEMO_ORDER_HINT,
  meetupUrlById,
  meetupUrlOf,
} from '../src/features/transaction/order-links'

mock.module('@tarojs/taro', () => ({ default: {} }))
Object.assign(globalThis, { __DEMO_AUTH__: false, __ALLOW_MOCK_FALLBACK__: true })

let ordersFailure: unknown = new Error('用例没有设置失败')
mock.module('@/features/transaction/api', () => ({
  fetchAllTransactions: () => Promise.reject(ordersFailure),
}))

const { nextIdentityState } = await import('../src/features/transaction/useOrderList')

describe('nextIdentityState —— 订单列表身份结转规则', () => {
  test('冷启动首帧（还没有身份、手里也没有数据）：idle —— 不加载，也没有东西要清', () => {
    expect(nextIdentityState(null, null)).toBe('idle')
  })

  test('退出登录（手里还挂着上一个账号的数据）：reset —— 不能残留旧账号订单', () => {
    expect(nextIdentityState('u-1', null)).toBe('reset')
  })

  test('首次拿到身份：reset —— 把初始「空 + loading」当作待加载', () => {
    expect(nextIdentityState(null, 'u-1')).toBe('reset')
  })

  test('身份未变：keep —— 已属于当前账号的列表原样保留', () => {
    expect(nextIdentityState('u-1', 'u-1')).toBe('keep')
  })

  test('换账号：reset —— 旧账号订单不能挂在新账号视角下', () => {
    expect(nextIdentityState('u-1', 'u-2')).toBe('reset')
  })
})

describe('演示来源的卡 —— 只说明，不跳真实接口页（#304）', () => {
  test('演示来源没有面交页地址：真实订单才拼出真实 id（AC⑥）', () => {
    expect(DEMO_ORDER_HINT).toBe('演示数据，不接入真实交易')
    expect(meetupUrlOf({ id: 't-101', source: 'demo' })).toBeNull()
    expect(meetupUrlOf({ id: 'txn_01jc000000e00800000000002h', source: 'real' })).toBe(
      '/pkg-trade/pages/transaction-meetup/index?id=txn_01jc000000e00800000000002h',
    )
  })

  test('演示来源没有会话页地址；真实数据缺 conversationId 也不跳', () => {
    expect(conversationUrlOf({ conversationId: 'cnv-demo', source: 'demo' })).toBeNull()
    expect(conversationUrlOf({ conversationId: null, source: 'real' })).toBeNull()
    expect(
      conversationUrlOf({ conversationId: 'cnv_01jc000000e008000000000024', source: 'real' }),
    ).toBe('/pkg-social/pages/conversation/index?id=cnv_01jc000000e008000000000024')
  })
})

describe('会话页的交易码入口 —— 必须带交易 id（#521）', () => {
  test('meetupUrlById 拼出带 id 的面交页地址', () => {
    expect(meetupUrlById('txn_01jc000000e00800000000002h')).toBe(
      '/pkg-trade/pages/transaction-meetup/index?id=txn_01jc000000e00800000000002h',
    )
  })
})

describe('订单来源标记 —— 演示 fixture 与契约订单各自可辨（#304）', () => {
  test('演示兜底：后端不可用时退回 fixture，每张卡都自证 source=demo 的假 id', async () => {
    ordersFailure = new Error('request:fail network error')
    const { loadOrders } = await import('../src/features/fetchers')
    const result = await loadOrders('buyer')

    expect(result.failureKind).toBeNull()
    expect(result.items.length).toBeGreaterThan(0)
    for (const item of result.items) {
      expect(item.source).toBe('demo')
      expect(item.id.startsWith('t-')).toBe(true)
      expect(item.listingId.startsWith('l-')).toBe(true)
    }
  })

  test('契约订单：标 source=real，且 conversationId 原样带出（seed 台灯单的公开 id）', async () => {
    const { toOrderCard } = await import('../src/features/transaction/adapt')
    const { transactionDtoSchema } = await import('@fish/contracts/transactions/schema')
    const { encodePublicId } = await import('@fish/shared/public-id')

    const dto = transactionDtoSchema.parse({
      id: encodePublicId('txn', '01930000-0000-7000-8000-000000000051'),
      conversationId: encodePublicId('cnv', '01930000-0000-7000-8000-000000000044'),
      listingId: encodePublicId('lst', '01930000-0000-7000-8000-000000000014'),
      buyerId: encodePublicId('usr', '01930000-0000-7000-8000-00000000000a'),
      sellerId: encodePublicId('usr', '01930000-0000-7000-8000-00000000000b'),
      role: 'buyer',
      listing: {
        id: encodePublicId('lst', '01930000-0000-7000-8000-000000000014'),
        title: '宿舍护眼台灯',
        priceCents: 3000,
        status: 'RESERVED',
        coverUrl: null,
      },
      counterpart: {
        id: encodePublicId('usr', '01930000-0000-7000-8000-00000000000b'),
        nickname: '小北',
        avatarUrl: null,
      },
      amountCents: 2800,
      status: 'PENDING_MEETUP',
      buyerConfirmedAt: null,
      sellerConfirmedAt: null,
      completedAt: null,
      cancelledAt: null,
      createdAt: '2026-09-14T12:00:00.000Z',
      updatedAt: '2026-09-14T12:00:00.000Z',
    })

    const card = toOrderCard(dto)
    expect(card.source).toBe('real')
    expect(card.id).toBe('txn_01jc000000e00800000000002h')
    expect(card.conversationId).toBe('cnv_01jc000000e008000000000024')
    expect(card.conversationId).toBe(dto.conversationId)
  })
})
