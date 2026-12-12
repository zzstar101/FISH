import { describe, expect, test } from 'bun:test'
import type { AssistantCard } from '@fish/contracts/assistant/schema'
import type { AssistantProvider } from './provider'
import {
  AssistantServiceError,
  createAssistantService,
  extractSearchTerm,
  wantsMatchLookup,
} from './service'
import type { AssistantStore } from './store'

/**
 * 助手 service 单测：内存假 store + 假 provider，不连真库、不调真上游。
 * 守的是四条行为：①全部问题走模型且系统提示词带平台规则；②卡片只来自 store 的
 * 真实数据，与模型文本无关；③限频在调模型之前拦住；④未配置/无权限的失败口径。
 */

type StoredMessage = {
  id: string
  sessionId: string
  role: 'user' | 'assistant'
  content: string
  cards: AssistantCard[]
  createdAt: Date
}

function createFakeStore() {
  const sessions = new Map<
    string,
    { id: string; userId: string; title: string; createdAt: Date; updatedAt: Date }
  >()
  const messages: StoredMessage[] = []
  let seq = 0
  const store: AssistantStore & { sessions: typeof sessions; messages: typeof messages } = {
    sessions,
    messages,
    async createSession(userId, title) {
      const row = { id: `s${++seq}`, userId, title, createdAt: new Date(), updatedAt: new Date() }
      sessions.set(row.id, row)
      return row
    },
    async listSessions(userId) {
      return [...sessions.values()].filter((row) => row.userId === userId)
    },
    async getOwnedSession(userId, sessionId) {
      const row = sessions.get(sessionId)
      return row && row.userId === userId ? row : null
    },
    async deleteSession(userId, sessionId) {
      const row = sessions.get(sessionId)
      if (!row || row.userId !== userId) return false
      sessions.delete(sessionId)
      return true
    },
    async updateSessionTitle(sessionId, title) {
      const row = sessions.get(sessionId)
      if (row) row.title = title
    },
    async getListingForComment() {
      return null
    },
    async listMessages(sessionId, limit) {
      return messages.filter((row) => row.sessionId === sessionId).slice(-limit)
    },
    async addMessage(input) {
      const row = { id: `m${++seq}`, createdAt: new Date(), ...input }
      messages.push(row)
      return row
    },
    async countUserMessagesSince(userId, since) {
      return messages.filter(
        (row) =>
          row.role === 'user' &&
          row.createdAt >= since &&
          sessions.get(row.sessionId)?.userId === userId,
      ).length
    },
    async lastUserMessageAt(userId) {
      const mine = messages.filter(
        (row) => row.role === 'user' && sessions.get(row.sessionId)?.userId === userId,
      )
      return mine.length > 0 ? (mine.at(-1)?.createdAt ?? null) : null
    },
    async fetchListingCandidates(terms, type) {
      if (type === 'RENTAL') {
        if (terms.some((term) => term.includes('自行车'))) {
          return [
            {
              id: 'r1',
              title: '捷安特自行车出租',
              description: '按天租',
              priceCents: 1000,
              condition: 'GOOD',
              createdAt: new Date(),
            },
          ]
        }
        return terms.some((term) => term.includes('相机'))
          ? [
              {
                id: 'r2',
                title: '相机按天出租',
                description: '校内面交',
                priceCents: 3000,
                condition: 'LIKE_NEW',
                createdAt: new Date(),
              },
            ]
          : []
      }
      if (terms.some((term) => term.includes('高等数学'))) {
        return [
          {
            id: 'l2',
            title: '同济大学高等数学第七版上册',
            description: '九成新，无笔记',
            priceCents: 1800,
            condition: 'LIKE_NEW',
            createdAt: new Date(),
          },
        ]
      }
      if (terms.some((term) => term.includes('台灯'))) {
        return [1, 2, 3, 4].map((n) => ({
          id: `lamp${n}`,
          title: `护眼台灯 ${n} 号`,
          description: '宿舍用',
          priceCents: 4000,
          condition: 'GOOD',
          createdAt: new Date(),
        }))
      }
      if (terms.some((term) => term.includes('相机'))) {
        return [
          {
            id: 'l3',
            title: '佳能相机',
            description: '带镜头',
            priceCents: 120000,
            condition: 'GOOD',
            createdAt: new Date(),
          },
        ]
      }
      return terms.some((term) => term.includes('键盘'))
        ? [
            {
              id: 'l1',
              title: '机械键盘 87 键',
              description: '青轴',
              priceCents: 8500,
              condition: 'GOOD',
              createdAt: new Date(),
            },
          ]
        : []
    },
    async fetchWishCandidates(terms) {
      if (terms.some((term) => term.includes('教材'))) {
        return [
          {
            id: 'w2',
            keyword: '教材',
            description: '',
            category: 'BOOKS',
            budgetMinCents: null,
            budgetMaxCents: 3000,
            createdAt: new Date(),
          },
        ]
      }
      return terms.some((term) => term.includes('键盘'))
        ? [
            {
              id: 'w1',
              keyword: '机械键盘',
              description: '宿舍码字用',
              category: 'DIGITAL',
              budgetMinCents: null,
              budgetMaxCents: 10000,
              createdAt: new Date(),
            },
          ]
        : []
    },
    async listUserMatches() {
      return [{ id: 'mt1', listingId: 'l9', title: '高等数学第七版', priceCents: 1500, score: 88 }]
    },
  }
  return store
}

function createFakeProvider(reply = '好的，我来帮你看看。') {
  const calls: { role: string; content: string }[][] = []
  const provider: AssistantProvider = {
    name: 'stub',
    async complete(messages) {
      calls.push(messages)
      return { content: reply, usage: {} }
    },
  }
  return { provider, calls }
}

describe('createAssistantService.sendMessage', () => {
  test('规则类问题也走模型，系统提示词带平台规则', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider('面交是这样走的……')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '怎么面交',
    })

    expect(result.provider).toBe('stub')
    expect(result.message.content).toContain('面交')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.[0]?.content).toContain('平台规则')
    expect(calls[0]?.[0]?.content).toContain('面交')
    // 规则问题不触发商品搜索，也就不该给卡片
    expect(result.message.cards).toEqual([])
  })

  test('找商品时卡片来自 store 真实数据，路由指向详情页', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('给你找了几件在售的')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '帮我找一下机械键盘',
    })

    expect(result.message.cards).toHaveLength(1)
    expect(result.message.cards[0]).toMatchObject({
      type: 'listing',
      id: 'l1',
      title: '机械键盘 87 键',
      priceCents: 8500,
      route: '/pkg-browse/pages/listing-detail/index?id=l1',
    })
    // 成色只给文案不给枚举码：GOOD → 八成新
    expect(result.message.cards[0]?.subtitle).toBe('八成新')
  })

  test('简称展开：说高数能召回高等数学标题的教材', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('找到一本高数教材')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '帮我找高数教材',
    })

    expect(result.message.cards).toHaveLength(1)
    expect(result.message.cards[0]).toMatchObject({ type: 'listing', id: 'l2' })
    expect(result.action).toBeNull()
  })

  test('没货时返回发布许愿的动作提议，不产生卡片', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('暂时没找到')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '帮我找投影仪',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toEqual({ type: 'create_wish', title: '投影仪' })
  })

  test('租赁意图走租赁检索并返回租赁卡片', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider('有可以租的自行车')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我想租一辆自行车',
    })

    expect(result.message.cards).toHaveLength(1)
    expect(result.message.cards[0]).toMatchObject({ type: 'rental', id: 'r1' })
    expect(result.action).toBeNull()
    // 租赁价格是日租金：注入模型的上下文必须带「/天」，不许说成总价
    expect(calls[0]?.[0]?.content).toContain('元/天')
  })

  test('出售意图返回别人在求购的许愿卡片', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有人在求购键盘')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我想卖键盘，有人要吗',
    })

    const wish = result.message.cards.find((card) => card.type === 'wish')
    expect(wish).toMatchObject({ id: 'w1', route: '/pages/wish/index' })
    // 卖家视角：只给买家卡，不推在售竞品，也不对卖家提议「发布许愿」
    expect(result.message.cards.some((card) => card.type === 'listing')).toBe(false)
    expect(result.action).toBeNull()
    // 预算只有上限时副标题写「预算最高」，不许掉回枚举码
    expect(wish?.subtitle).toBe('预算最高 100 元')
  })

  test('问求购流程是规则问答：不检索、不产生动作', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('求购流程是这样的')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '求购流程是什么',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('口语租赁问法「哪里租」也能召回租赁卡片', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有可以租的自行车')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '哪里租自行车',
    })

    expect(result.message.cards).toHaveLength(1)
    expect(result.message.cards[0]).toMatchObject({ type: 'rental', id: 'r1' })
  })

  test('「求购X」不许把核心词剥残：求购二手相机能召回在售相机', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有一台在售的相机')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '求购二手相机',
    })

    expect(result.message.cards).toHaveLength(1)
    expect(result.message.cards[0]).toMatchObject({ type: 'listing', id: 'l3' })
    expect(result.action).toBeNull()
  })

  test('问「怎么发布许愿」是规则问答：匹配链路也不许污染', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('发布许愿是这样走的')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '怎么发布许愿',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('问价格不触发动作：租赁押金是多少', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('押金看商品页标注')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '租赁押金是多少',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('供给侧「出租自行车」只给发布引导，不检索不弹卡', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('发布出租是这样走的')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '出租自行车',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('「有人出租相机」是需求侧：走租赁检索', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有相机可以租')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '有没有人出租相机',
    })

    expect(result.message.cards).toHaveLength(1)
    expect(result.message.cards[0]).toMatchObject({ type: 'rental', id: 'r2' })
  })

  test('「我想出闲置键盘」是出售意图：给许愿卡不给竞品卡', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有人在求购键盘')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我想出闲置键盘',
    })

    expect(result.message.cards.some((card) => card.type === 'wish')).toBe(true)
    expect(result.message.cards.some((card) => card.type === 'listing')).toBe(false)
    expect(result.action).toBeNull()
  })

  test('「谁需要旧教材」核心词拆分后能命中关键词为「教材」的许愿', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有人在求购教材')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '谁需要旧教材',
    })

    const wish = result.message.cards.find((card) => card.type === 'wish')
    expect(wish).toMatchObject({ id: 'w2' })
  })

  test('买卖冲突仲裁：「我想买相机，有人出售吗」是买家，不许被劫持到卖家分支', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有一台在售的相机')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我想买相机，有人出售吗',
    })

    expect(result.message.cards.some((card) => card.type === 'listing' && card.id === 'l3')).toBe(
      true,
    )
    expect(result.message.cards.some((card) => card.type === 'wish')).toBe(false)
  })

  test('状态查询不进检索不弹卡：订单状态', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('订单状态可以在订单页看')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '订单状态',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('混合句「找货+问匹配」两条链路都走，卡片混排', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('键盘找到了，匹配也有一条')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '帮我找机械键盘，顺便看看我的愿望有没有匹配',
    })

    expect(result.message.cards.some((card) => card.type === 'listing' && card.id === 'l1')).toBe(
      true,
    )
    expect(result.message.cards.some((card) => card.type === 'match' && card.id === 'mt1')).toBe(
      true,
    )
    expect(result.action).toBeNull()
  })

  test('混合句「想租+怎么租」不被规则门整句拦掉，仍给租赁卡', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有可以租的自行车')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我想租一辆自行车，怎么租',
    })

    expect(result.message.cards).toHaveLength(1)
    expect(result.message.cards[0]).toMatchObject({ type: 'rental', id: 'r1' })
  })

  test('「有没有退款」是状态问法：不许被「有没有」击穿状态门弹许愿卡', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('退款要看订单状态')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '有没有退款',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('卖家口语「有没有人要旧教材」走许愿分支，不许被劫持成买家', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有人在求购教材')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '有没有人要旧教材',
    })

    const wish = result.message.cards.find((card) => card.type === 'wish')
    expect(wish).toMatchObject({ id: 'w2' })
    expect(result.action).toBeNull()
  })

  test('「有人出售二手相机吗」是买家问供给：查在售不查许愿', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有一台在售的相机')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '有人出售二手相机吗',
    })

    expect(result.message.cards.some((card) => card.type === 'listing' && card.id === 'l3')).toBe(
      true,
    )
    expect(result.message.cards.some((card) => card.type === 'wish')).toBe(false)
  })

  test('「我的订单有匹配吗」是状态查询：匹配链路也不许污染', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('订单进展在订单页看')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我的订单有匹配吗',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('动作预填词必须干净：「帮我找绝版手办，顺便看看」的标题不带残词', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('暂时没找到')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '帮我找绝版手办，顺便看看',
    })

    expect(result.action).toEqual({ type: 'create_wish', title: '绝版手办' })
  })

  test('卡片名额被找货占满时，匹配不附卡但上下文如实说明', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider('台灯有四件，匹配在匹配页看')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '帮我找台灯，顺便看看有没有匹配',
    })

    expect(result.message.cards).toHaveLength(4)
    expect(result.message.cards.some((card) => card.type === 'match')).toBe(false)
    expect(calls[0]?.[0]?.content).toContain('没有附上匹配卡')
  })

  test('「有没有什么注意事项」是规则问法：不许被「有没有」击穿规则门弹许愿卡', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('注意事项是这些')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '有没有什么注意事项',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('混合句「找货+问订单」：找货照常，动作不许拿状态问句当预填词', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('键盘找到了，订单在订单页看')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '帮我找键盘，我的订单到哪了',
    })

    expect(result.message.cards.some((card) => card.type === 'listing' && card.id === 'l1')).toBe(
      true,
    )
    expect(result.action).toBeNull()
  })

  test('「求租自行车」「有没有相机出租」都是租赁需求侧，走租赁检索', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有可以租的')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const bySeek = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '求租自行车',
    })
    expect(bySeek.message.cards[0]).toMatchObject({ type: 'rental', id: 'r1' })

    const store2 = createFakeStore()
    const service2 = createAssistantService({ store: store2, provider })
    const session2 = await service2.createSession('u1')
    const byAsk = await service2.sendMessage({
      userId: 'u1',
      sessionId: session2.id,
      content: '有没有相机出租',
    })
    expect(byAsk.message.cards[0]).toMatchObject({ type: 'rental', id: 'r2' })
  })

  test('「发布许愿要花钱吗」是费用规则问法：不挂匹配卡不弹动作', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('发布许愿不收费')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '发布许愿要花钱吗',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('「我要买键盘」不许把核心词剥成「我要」：有货必须召回', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有一把在售的键盘')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我要买键盘',
    })

    expect(result.message.cards.some((card) => card.type === 'listing' && card.id === 'l1')).toBe(
      true,
    )
    expect(result.action).toBeNull()
  })

  test('混合句「找键盘，我的订单到哪了」没有买方措辞时找货也不许被状态分句吞掉', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('键盘找到了')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '找键盘，我的订单到哪了',
    })

    expect(result.message.cards.some((card) => card.type === 'listing' && card.id === 'l1')).toBe(
      true,
    )
    expect(result.action).toBeNull()
  })

  test('「我想把键盘卖掉」是出售意图且核心词干净，走许愿分支', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider('有人在求购键盘')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我想把键盘卖掉',
    })

    expect(result.message.cards.some((card) => card.type === 'wish')).toBe(true)
    expect(result.message.cards.some((card) => card.type === 'listing')).toBe(false)
    expect(result.action).toBeNull()
    expect(calls[0]?.[0]?.content).not.toContain('掉键盘')
  })

  test('「投影仪有卖的吗」无货时动作预填词不带残词', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('暂时没找到')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '投影仪有卖的吗',
    })

    expect(result.action).toEqual({ type: 'create_wish', title: '投影仪' })
  })

  test('无标点混合句「帮我找键盘顺便看看我的订单」：状态残词不许劫持核心词', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('键盘找到了')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '帮我找键盘顺便看看我的订单',
    })

    expect(result.message.cards.some((card) => card.type === 'listing' && card.id === 'l1')).toBe(
      true,
    )
    expect(result.action).toBeNull()
  })

  test('「我想把相机租出去」是租赁供给侧：给发布引导，不检索不弹动作', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider('从租赁入口发布出租就可以')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我想把相机租出去',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
    expect(calls[0]?.[0]?.content).toContain('想把东西租出去')
  })

  test('「我的键盘卖了吗」是状态问法：不许误判出售意图给许愿卡', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('在你的发布里看状态')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我的键盘卖了吗',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('「有相机出租吗」核心词干净，走租赁检索', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider('有一台可以租的相机')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '有相机出租吗',
    })

    expect(result.message.cards[0]).toMatchObject({ type: 'rental', id: 'r2' })
    expect(calls[0]?.[0]?.content).toContain('按「相机」查到')
  })

  test('寒暄分句不许劫持核心词：「你好，帮我找键盘」照常找货', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有一把在售的键盘')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '你好，帮我找键盘',
    })

    expect(result.message.cards.some((card) => card.type === 'listing' && card.id === 'l1')).toBe(
      true,
    )
    expect(result.action).toBeNull()
  })

  test('尾字「有」与单字品类：「T恤有吗」预填干净、「卖伞」单字也检索', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('暂时没找到')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const shirt = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '100%纯棉T恤有吗',
    })
    expect(shirt.action).toEqual({ type: 'create_wish', title: '100%纯棉T恤' })

    const store2 = createFakeStore()
    const service2 = createAssistantService({ store: store2, provider })
    const session2 = await service2.createSession('u1')
    const umbrella = await service2.sendMessage({
      userId: 'u1',
      sessionId: session2.id,
      content: '哪里有卖伞',
    })
    expect(umbrella.action).toEqual({ type: 'create_wish', title: '伞' })
  })

  test('「卖出去了没」「相机卖掉了吗」都是状态问法：不进检索不给许愿卡', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('在你的发布里看状态')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const sold = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '卖出去了没',
    })
    expect(sold.message.cards).toEqual([])
    expect(sold.action).toBeNull()

    const store2 = createFakeStore()
    const service2 = createAssistantService({ store: store2, provider })
    const session2 = await service2.createSession('u1')
    const camera = await service2.sendMessage({
      userId: 'u1',
      sessionId: session2.id,
      content: '相机卖掉了吗',
    })
    expect(camera.message.cards).toEqual([])
    expect(camera.action).toBeNull()
  })

  test('卖家说法「想出掉」「谁要」核心词干净且走许愿分支', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider('暂时没人求，可以先上架')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const drop = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '想出掉我的台灯',
    })
    expect(drop.message.cards.some((card) => card.type === 'listing')).toBe(false)
    expect(drop.action).toBeNull()
    expect(calls[0]?.[0]?.content).toContain('「台灯」')

    const store2 = createFakeStore()
    const { provider: provider2, calls: calls2 } = createFakeProvider('暂时没人求')
    const service2 = createAssistantService({ store: store2, provider: provider2 })
    const session2 = await service2.createSession('u1')
    const who = await service2.sendMessage({
      userId: 'u1',
      sessionId: session2.id,
      content: '谁要旧衣服',
    })
    expect(who.message.cards.some((card) => card.type === 'listing')).toBe(false)
    expect(calls2[0]?.[0]?.content).toContain('「旧衣服」')
  })

  test('「想买有线耳机」的「有」是品类的一部分，不许被剥掉', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('暂时没找到')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '想买有线耳机',
    })

    expect(result.action).toEqual({ type: 'create_wish', title: '有线耳机' })
  })

  test('「许愿池在哪里」是问位置，不许被匹配链路污染', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('许愿池在许愿页')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '许愿池在哪里',
    })

    expect(result.message.cards).toEqual([])
    expect(result.action).toBeNull()
  })

  test('混合句「卖键盘+帮我找鼠标」：仲裁按核心词所在分句判，不许推竞品卡', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有人在求购键盘')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我想卖键盘，顺便帮我找鼠标',
    })

    expect(result.message.cards.some((card) => card.type === 'wish')).toBe(true)
    expect(result.message.cards.some((card) => card.type === 'listing')).toBe(false)
    expect(result.action).toBeNull()
  })

  test('陈述句「我有投影仪」没有找货信号：不许误弹许愿动作卡', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider('暂时没找到')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我有投影仪',
    })

    expect(result.action).toBeNull()
    expect(calls[0]?.[0]?.content).toContain('按「投影仪」没有查到')
    expect(calls[0]?.[0]?.content).not.toContain('确认卡')
  })

  test('闲聊「谢谢」不许误弹许愿动作卡；「求转租」核心词是转租本身', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider('不客气')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const thanks = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '谢谢',
    })
    expect(thanks.message.cards).toEqual([])
    expect(thanks.action).toBeNull()

    const store2 = createFakeStore()
    const { provider: provider2, calls: calls2 } = createFakeProvider('暂时没有可转租的')
    const service2 = createAssistantService({ store: store2, provider: provider2 })
    const session2 = await service2.createSession('u1')
    const sublet = await service2.sendMessage({
      userId: 'u1',
      sessionId: session2.id,
      content: '求转租',
    })
    expect(sublet.action).toBeNull()
    expect(calls2[0]?.[0]?.content).toContain('按「转租」没有查到可租的')
    expect(calls).toHaveLength(1)
  })

  test('库存问法「台灯还有货吗」核心词干净，有货必须召回', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('台灯还有货')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '台灯还有货吗',
    })

    expect(result.message.cards.some((card) => card.type === 'listing')).toBe(true)
    expect(result.action).toBeNull()
  })

  test('裸「租X」与「借个X」都是租赁需求侧，走租赁检索', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有可以租的')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const rent = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '租自行车',
    })
    expect(rent.message.cards[0]).toMatchObject({ type: 'rental', id: 'r1' })
    expect(rent.action).toBeNull()

    const store2 = createFakeStore()
    const service2 = createAssistantService({ store: store2, provider })
    const session2 = await service2.createSession('u1')
    const borrow = await service2.sendMessage({
      userId: 'u1',
      sessionId: session2.id,
      content: '借个相机能用一天吗',
    })
    expect(borrow.message.cards[0]).toMatchObject({ type: 'rental', id: 'r2' })
  })

  test('「我要」家族与「我想」对称：「我要买伞」不许把核心词剥成「我要」', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('暂时没找到')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我要买伞',
    })

    expect(result.action).toEqual({ type: 'create_wish', title: '伞' })
  })

  test('「我要卖键盘」与句首裸「卖键盘」都是出售意图，走许愿分支', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有人在求购键盘')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const want = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我要卖键盘',
    })
    expect(want.message.cards.some((card) => card.type === 'wish')).toBe(true)
    expect(want.message.cards.some((card) => card.type === 'listing')).toBe(false)
    expect(want.action).toBeNull()

    const store2 = createFakeStore()
    const service2 = createAssistantService({ store: store2, provider })
    const session2 = await service2.createSession('u1')
    const bare = await service2.sendMessage({
      userId: 'u1',
      sessionId: session2.id,
      content: '卖键盘',
    })
    expect(bare.message.cards.some((card) => card.type === 'wish')).toBe(true)
    expect(bare.action).toBeNull()
  })

  test('「我想要卖掉键盘」是卖家：意愿词不许劫持同分句的处置动词', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('有人在求购键盘')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我想要卖掉键盘',
    })

    expect(result.message.cards.some((card) => card.type === 'wish')).toBe(true)
    expect(result.message.cards.some((card) => card.type === 'listing')).toBe(false)
    expect(result.action).toBeNull()
  })

  test('「我需要一把椅子」核心词干净；「在哪里买键盘」是找货不是问位置', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('暂时没找到')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const chair = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我需要一把椅子',
    })
    expect(chair.action).toEqual({ type: 'create_wish', title: '椅子' })

    const store2 = createFakeStore()
    const service2 = createAssistantService({ store: store2, provider })
    const session2 = await service2.createSession('u1')
    const where = await service2.sendMessage({
      userId: 'u1',
      sessionId: session2.id,
      content: '在哪里买键盘',
    })
    expect(where.message.cards.some((card) => card.type === 'listing' && card.id === 'l1')).toBe(
      true,
    )
  })

  test('「我想买个人电脑」的「个」是品类固有字；「我想转租相机」是租赁供给侧', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider('暂时没找到')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const pc = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我想买个人电脑',
    })
    expect(pc.action).toEqual({ type: 'create_wish', title: '个人电脑' })

    const store2 = createFakeStore()
    const { provider: provider2, calls: calls2 } = createFakeProvider('从租赁入口发布就可以')
    const service2 = createAssistantService({ store: store2, provider: provider2 })
    const session2 = await service2.createSession('u1')
    const sublet = await service2.sendMessage({
      userId: 'u1',
      sessionId: session2.id,
      content: '我想转租相机',
    })
    expect(sublet.message.cards).toEqual([])
    expect(sublet.action).toBeNull()
    expect(calls2[0]?.[0]?.content).toContain('想把东西租出去')
    expect(calls).toHaveLength(1)
  })

  test('问匹配时返回本人匹配卡片', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider('你有一条新的匹配')
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    const result = await service.sendMessage({
      userId: 'u1',
      sessionId: session.id,
      content: '我的愿望有匹配吗',
    })

    expect(result.message.cards[0]).toMatchObject({
      type: 'match',
      id: 'mt1',
      subtitle: '匹配度 88',
    })
    // 状态查询不是找商品：不许因为查不到商品就弹「发布许愿」确认卡
    expect(result.action).toBeNull()
  })

  test('未配置上游时 503，且不落消息', async () => {
    const store = createFakeStore()
    const service = createAssistantService({ store, provider: null })
    const session = await service.createSession('u1')

    await expect(
      service.sendMessage({ userId: 'u1', sessionId: session.id, content: '怎么面交' }),
    ).rejects.toMatchObject({ code: 'ASSISTANT_NOT_CONFIGURED', status: 503 })
    expect(store.messages).toHaveLength(0)
  })

  test('别人的会话返回 404', async () => {
    const store = createFakeStore()
    const { provider } = createFakeProvider()
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    await expect(
      service.sendMessage({ userId: 'u2', sessionId: session.id, content: '你好' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })

  test('最小间隔内连发被 429 拦住，且不调模型', async () => {
    const store = createFakeStore()
    const { provider, calls } = createFakeProvider()
    const service = createAssistantService({ store, provider })
    const session = await service.createSession('u1')

    await service.sendMessage({ userId: 'u1', sessionId: session.id, content: '怎么面交' })
    const error = await service
      .sendMessage({ userId: 'u1', sessionId: session.id, content: '怎么面交' })
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AssistantServiceError)
    expect(error).toMatchObject({ code: 'ASSISTANT_QUOTA_EXCEEDED', status: 429 })
    expect(calls).toHaveLength(1)
  })
})

describe('extractSearchTerm / wantsMatchLookup', () => {
  test('剥填充词得到核心词', () => {
    expect(extractSearchTerm('帮我找一下机械键盘')).toBe('机械键盘')
    expect(extractSearchTerm('有没有二手自行车')).toBe('二手自行车')
  })

  test('规则类问法不触发搜索', () => {
    expect(extractSearchTerm('怎么面交')).toBeNull()
    expect(extractSearchTerm('许愿和出物有什么区别')).toBeNull()
  })

  test('匹配意图识别', () => {
    expect(wantsMatchLookup('我的愿望有匹配吗')).toBe(true)
    expect(wantsMatchLookup('怎么面交')).toBe(false)
  })
})
