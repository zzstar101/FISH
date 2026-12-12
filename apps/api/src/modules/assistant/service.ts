import {
  ASSISTANT_CARD_MAX,
  ASSISTANT_LISTING_COMMENTS_MAX,
  ASSISTANT_TITLE_MAX,
  type AssistantAction,
  type AssistantCard,
  type AssistantMessage,
  type AssistantSendMessageResponse,
  type AssistantSession,
} from '@fish/contracts/assistant/schema'
import { buildMessages, buildSystemPrompt } from './prompt'
import { type AssistantProvider, AssistantUpstreamError } from './provider'
import { expandTerms, rankCandidates } from './retrieval'
import type { AssistantStore, CommentListing, ListingHit, MatchHit, WishHit } from './store'

/**
 * 限频口径（常量不进 env，与润色配额同一纪律）：全部问题都走模型，每条用户消息
 * 都是一次真实上游调用，限频就是成本闸。最小间隔防连点/脚本连刷，滚动 24h 额度
 * 防单账号烧量；超限返回 429 + retryAfterSeconds，客户端不必解析文案。
 */
const MIN_INTERVAL_MS = 2_000
const DAILY_LIMIT = 50
/** 商品点评也会真实调用模型：同一用户短时间连刷/重复挂载都要挡住。 */
const COMMENT_MIN_INTERVAL_MS = 3_000
const COMMENT_CACHE_TTL_MS = 10 * 60 * 1000
const HISTORY_LIMIT = 10
const DEFAULT_TITLE = '新对话'

const commentLastAt = new Map<string, number>()
const commentCache = new Map<string, { at: number; comments: string[] }>()

export class AssistantServiceError extends Error {
  constructor(
    readonly code: string,
    readonly status: 404 | 429 | 502 | 503 | 504,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
  }
}

export type AssistantService = {
  createSession(userId: string): Promise<AssistantSession>
  listSessions(userId: string): Promise<AssistantSession[]>
  listMessages(userId: string, sessionId: string): Promise<AssistantMessage[]>
  deleteSession(userId: string, sessionId: string): Promise<void>
  sendMessage(
    input: {
      userId: string
      sessionId: string
      content: string
    },
    onDelta?: (delta: string) => void,
  ): Promise<AssistantSendMessageResponse>
  /** 商品详情页伴随导购：按商品 id 生成 2~4 句点评。 */
  commentListing(listingId: string, userId?: string): Promise<string[]>
}

/** 找商品意图的填充词：剥掉后剩下的核心词拿去搜在售商品（与自研平台助手的简称/填充词清洗同一思路）。 */
const SEARCH_FILLERS = [
  '你好',
  '您好',
  '请问',
  '哈喽',
  '我想租一辆',
  '我想租',
  '我想卖掉',
  '我想卖',
  '想出掉',
  '卖掉',
  '帮我找一下',
  '帮我找',
  '帮忙找',
  '我想买',
  '我想要',
  '我想',
  '我需要',
  '需要',
  '我要买',
  '我要租',
  '我要卖',
  '我要',
  '我的',
  '我有',
  '许愿',
  '愿望',
  '哪里租',
  '哪里有',
  '哪里',
  '可以租到',
  '可以租',
  '能租',
  '有人要',
  '有人收',
  '有人出租',
  '谁需要',
  '谁要',
  '谁有',
  '有没有',
  '有没',
  '还有货',
  '有货',
  '还有',
  '想买',
  '想要',
  '想租',
  '求购',
  '求租',
  '收购',
  '求一个',
  '求',
  '搜一下',
  '搜索',
  '找一下',
  '找',
  '买',
  '租一辆',
  '租一个',
  '租个',
  '人出租',
  '租出去',
  '出租',
  '租',
  '借个',
  '借一',
  '能用一天',
  '用一天',
  '一天',
  '想卖',
  '出闲置',
  '出掉',
  '出售',
  '闲置',
  '有人',
  '有卖的',
  '有卖',
  '卖的',
  '转让',
  '卖',
  '点',
  '顺便看看',
  '顺便',
  '看看',
  '看下',
  '把',
  '的',
  '一辆',
  '一台',
  '一本',
  '一套',
  '一副',
  '一双',
  '一件',
  '一条',
  '一箱',
  '一盒',
  '一瓶',
  '一包',
  '一把',
  '一个',
  '一下',
  '吗',
  '呢',
  '呀',
  '啊',
]

/** 规则类问法：这类问题答的是流程，不该触发商品搜索（除非同时带明确购买意图）。 */
const RULE_QUESTION = /怎么|如何|什么|为什么|流程|规则|区别|注意|多少|多久|花钱|收费|在哪/
/** 问的是「流程/规则」本身时，哪怕带了求购类字眼也是规则问答，不进检索。 */
const RULE_TOPIC = /流程|规则|须知/
/**
 * 明确买方信号：规则门、状态门、买卖仲裁三道门共用这一套口径。
 * 「有没有」「求购」这类歧义说法一律不算——「有没有什么注意事项」是规则问法、
 * 「有没有退款」是状态问法、「有没有人要」是卖家问法，拿它们当买方信号
 * 会把这三类句子全部击穿/劫持进商品检索（前几轮审查的三个高危发现都是这个根因）。
 */
const EXPLICIT_BUY_INTENT = /帮我找|我想买|我想要|我要买/

/** 规则问法判定：检索与匹配两条链路共用同一道门，免得一头拦一头放。 */
export function isRuleQuestion(content: string): boolean {
  // 「在哪里买/租/找」问的是购买渠道、实质在找货，不算规则问法；
  // 「许愿池在哪里」这种问位置的才算。
  if (/在哪(里)?(买|卖|租|找|有)/.test(content)) return false
  if (!RULE_QUESTION.test(content)) return false
  return RULE_TOPIC.test(content) || !EXPLICIT_BUY_INTENT.test(content)
}

/** 含状态词的词块：无标点混合句里它们是问句残词，不是商品名（见 extractSearchTerm）。 */
const STATUS_TOKEN = /订单|物流|进度|状态|退款|发货|收货/
/** 单字残词黑名单：剥完只剩这类字时不是品类名；单字品类（伞、书、笔）要放行。 */
const SINGLE_CHAR_STOPWORDS = new Set([
  '想',
  '要',
  '买',
  '卖',
  '租',
  '转',
  '找',
  '看',
  '的',
  '了',
  '吗',
  '个',
])

export function extractSearchTerm(content: string): string | null {
  if (isRuleQuestion(content)) return null
  let term = content.trim()
  for (const filler of SEARCH_FILLERS) term = term.split(filler).join(' ')
  term = term.replace(/[，。！？、,.!?~…\s]+/g, ' ').trim()
  // 裸「有」不能进填充词表（会吃掉「有线耳机」的首字），只按位置处理：
  // 句尾的「有」（「T恤有吗」剥完剩「T恤有」）、问出租时句首的「有」（「有相机出租吗」，
  // 但「有线耳机出租吗」的「有」是品类固有字，不剥）。
  term = term.replace(/\s*有$/, '')
  if (term.startsWith('有') && !term.startsWith('有线') && content.includes('出租'))
    term = term.slice(1)
  // 「哪里能租到相机」剥完会剩词首残字「到」，品类名不以「到」开头。
  if (term.startsWith('到') && term.length > 2) term = term.slice(1)
  // 「在哪里买键盘」剥完剩首/尾字「在」，同理处理。
  if (term.startsWith('在') && term.length > 2) term = term.slice(1)
  term = term.replace(/在$/, '')
  // 裸「个」不进填充词表（会切断「个人电脑」）：只剥词首的量词「个」。
  if (term.startsWith('个') && term[1] !== '人' && term.length > 2) term = term.slice(1)
  const tokens = term.split(' ').filter(Boolean)
  // 无标点的混合句（「帮我找键盘顺便看看我的订单」）剥完会剩「键盘 订单」：
  // 含状态词的词块是问句残词，只要还有别的词块就先剔除它，免得被当核心词
  // 拿去检索、或被预填进许愿动作；只剩状态词块时原样保留，交给状态门处理。
  const productTokens = tokens.filter((token) => !STATUS_TOKEN.test(token))
  const pool = productTokens.length > 0 ? productTokens : tokens
  // 词块里只取最长的那块当核心词（「绝版手办 顺便」），免得残词被预填进
  // 许愿关键词、或被展开成检索词污染召回；等长时取靠后的
  // （中文里品类名在后，残留的功能词多在前）。
  term = pool.reduce((longest, token) => (token.length >= longest.length ? token : longest), '')
  if (term.length === 0 || term.length > 20) return null
  if (term.length === 1 && SINGLE_CHAR_STOPWORDS.has(term)) return null
  return term
}

/**
 * 商品检索用的核心词，比 extractSearchTerm 多一层分句兜底：
 * 多分句的混合句逐句试，跳过其中的规则/状态分句，取第一个能用的核心词——
 * 「帮我找键盘，我的订单到哪了」「我想租一辆自行车，怎么租」这类句子，
 * 不该因为半句是问句就丢掉另一半的找货需求，也不该拿问句残词去检索。
 * 整句与每个分句都过不了时返回 null（纯规则问答、纯状态查询）。
 */
export function extractProductTerm(content: string): string | null {
  const clauses = content.split(/[，。；、,;]/).filter((clause) => clause.trim().length > 0)
  if (clauses.length > 1) {
    for (const clause of clauses) {
      if (isRuleQuestion(clause) || isStatusQuery(clause)) continue
      const term = extractSearchTerm(clause)
      if (term && !term.includes('匹配')) return term
    }
    return null
  }
  // 单句时状态门在这里判：状态问法不是找货。不能放到 sendMessage 用整句判——
  // 混合句的核心词来自非状态分句，整句一票否决会把找货需求一起吞掉。
  if (isStatusQuery(content)) return null
  const whole = extractSearchTerm(content)
  if (whole && !whole.includes('匹配')) return whole
  // 「求转租」会被填充词剥成单字残词，单独兜底：转租本身就是要找的东西。
  if (/转租/.test(content)) return '转租'
  return null
}

/** 状态类查询（订单/物流/进度/卖出去了没）：问的是进展，不是找货，不进检索也不弹动作卡。 */
const STATUS_QUERY =
  /订单|物流|进度|状态|到哪|发货|收货|退款|卖了吗|卖了没|卖出去了吗|卖出去了没|卖掉了吗|卖掉没有|卖掉没|卖完了吗|卖完没/
export function isStatusQuery(content: string): boolean {
  return STATUS_QUERY.test(content) && !EXPLICIT_BUY_INTENT.test(content)
}

/** 提及愿望/匹配时查本人匹配结果；问许愿池在哪、想发起许愿的不算。 */
export function wantsMatchLookup(content: string): boolean {
  if (/许愿池|想许愿|要许愿/.test(content)) return false
  return content.includes('匹配') || content.includes('愿望') || content.includes('许愿')
}

/** 租赁意图（需求侧）：想租东西，或问有没有人出租（区别于把东西租出去的供给侧）。 */
export function wantsRentalLookup(content: string): boolean {
  return (
    /想租|要租|求租|求转租|租一|租个|哪里租|能租|可以租|有人出租|谁出租|有.+出租|借个|借一|借用/.test(
      content,
    ) || /^租/.test(content.trim())
  )
}

/** 租赁供给侧：手里有东西想租出去，走发布引导，不进任何检索。 */
export function wantsRentalSupply(content: string): boolean {
  return (
    /^出租/.test(content.trim()) ||
    /我想出租|我要出租|出租我的|我有.+出租|租出去|我想转租|我要转租|转租我的/.test(content)
  )
}

/**
 * 出售意图：手里有东西想卖，查有没有人许愿在求。
 * 只认第一人称/处置类说法（想卖、出闲置、转让……）；「有人出售吗」是买家在问供给，
 * 不算出售意图——裸「出售」二字不能进这张表。
 */
export function wantsWishLookup(content: string): boolean {
  // 裸「卖了」不能算出售意图：「我的键盘卖了吗」是问自己东西的去向（状态问法，
  // 已由 STATUS_QUERY 拦下）；「把X卖了」这种带处置对象的才算。
  // 句首裸「卖X」（「卖键盘」）是祈使式的出售说法，同样算卖家；
  // 但「卖家」是名词（「卖家人很好」），不算。
  const trimmed = content.trim()
  return (
    /想卖|想出售|我要卖|要卖|出售闲置|出闲置|转让|卖掉|出掉|甩卖|有人要|有人收|谁需要|谁要|出给|把.+卖了|把.+出了/.test(
      content,
    ) ||
    (/^卖/.test(trimmed) && !/^卖家/.test(trimmed))
  )
}

/**
 * 买方找货的正向信号：动作卡（提议发布许愿）只许在用户确实在找东西时出现。
 * 没有这道正向门，闲聊与陈述句（「谢谢」「今天天气不错」「我有投影仪」）只要能
 * 剥出一个词就会落进 SALE 零命中分支，被误弹一张「发布许愿」确认卡。
 */
const BUY_SEEK_SIGNAL =
  /帮我找|帮忙找|我想买|我想要|我要买|我需要|想买|想要|求购|求一|求个|哪里有|哪里买|有没有|有没|有卖|有货|还有货|有吗|找一下|搜一下|谁有|有人卖|想找|我要找/
export function hasBuySeekSignal(content: string): boolean {
  return BUY_SEEK_SIGNAL.test(content)
}

const CANDIDATE_LIMIT = 60

/**
 * 枚举码 → 展示文案：与小程序 `apps/miniapp/src/lib/listing-labels.ts` 同口径。
 * 后端引不了小程序代码，只能各存一份；改枚举文案时两边一起改。
 * 卡片副标题与注入模型的上下文都只用文案，原始码（LIKE_NEW / DIGITAL）不外露。
 */
const CONDITION_LABELS: Record<string, string> = {
  NEW: '全新',
  LIKE_NEW: '九成新',
  GOOD: '八成新',
  FAIR: '七成新',
}
const CATEGORY_LABELS: Record<string, string> = {
  DIGITAL: '数码电子',
  BOOKS: '教材书籍',
  BEAUTY: '美妆洗护',
  DAILY: '宿舍好物',
  SPORTS: '运动户外',
  APPAREL: '服饰鞋包',
  TRANSPORT: '代步出行',
  OTHER: '其他闲置',
}

function conditionText(condition: string): string {
  // 兜底与小程序 conditionLabel 的 default 口径一致，不把原始码外露给用户/模型
  return CONDITION_LABELS[condition] ?? '七成新'
}

function wishSubtitle(hit: WishHit): string {
  const min = hit.budgetMinCents
  const max = hit.budgetMaxCents
  if (min !== null && max !== null)
    return `预算 ${(min / 100).toFixed(0)}–${(max / 100).toFixed(0)} 元`
  if (max !== null) return `预算最高 ${(max / 100).toFixed(0)} 元`
  if (min !== null) return `预算至少 ${(min / 100).toFixed(0)} 元`
  return (hit.category && CATEGORY_LABELS[hit.category]) ?? '有人在求购'
}

function listingCard(hit: ListingHit): AssistantCard {
  return {
    type: 'listing',
    id: hit.id,
    title: hit.title,
    subtitle: conditionText(hit.condition),
    priceCents: hit.priceCents,
    coverUrl: null,
    route: `/pkg-browse/pages/listing-detail/index?id=${hit.id}`,
  }
}

function rentalCard(hit: ListingHit): AssistantCard {
  return {
    type: 'rental',
    id: hit.id,
    title: hit.title,
    // 租赁的 priceCents 是日租金（与租赁详情页「¥X/天」同口径），副标题标明日租避免被当总价
    subtitle: `${conditionText(hit.condition)} · 日租价`,
    priceCents: hit.priceCents,
    coverUrl: null,
    route: `/pkg-rental/pages/rental-detail/index?id=${hit.id}`,
  }
}

function wishCard(hit: WishHit): AssistantCard {
  return {
    type: 'wish',
    id: hit.id,
    title: hit.keyword,
    subtitle: wishSubtitle(hit),
    priceCents: null,
    coverUrl: null,
    route: '/pages/wish/index',
  }
}

function matchCard(hit: MatchHit): AssistantCard {
  return {
    type: 'match',
    id: hit.id,
    title: hit.title,
    subtitle: `匹配度 ${hit.score}`,
    priceCents: hit.priceCents,
    coverUrl: null,
    route: '/pkg-browse/pages/match/index',
  }
}

function toSessionDto(row: {
  id: string
  title: string
  createdAt: Date
  updatedAt: Date
}): AssistantSession {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function toMessageDto(row: {
  id: string
  role: 'user' | 'assistant'
  content: string
  cards: AssistantCard[]
  createdAt: Date
}): AssistantMessage {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    cards: row.cards,
    createdAt: row.createdAt.toISOString(),
  }
}

/** 伴随式导购点评的系统提示（正式版，服务端生成；只谈本商品）。 */
const COMPANION_SYSTEM = `你是校园二手平台「鱼小应」的导购小助手「小应」。根据用户当前浏览的商品信息，用 2~4 句简短口语点评，像朋友在旁边提醒：亮点、性价比/适合谁、注意事项或砍价建议。每句占一行、每句不超过 18 个字符（含标点，数字/英文按 1 个字符算）；宁可多分一句，也不要把句子写长导致换行。只输出点评句子本身，不要开场白、不要编号、不要 Markdown。只谈这件商品与平台交易相关的事，不编造参数或价格。`

function cleanCommentLine(line: string): string {
  return (
    line
      .replace(/\*\*/g, '')
      // 只去掉 Markdown/列表序号前缀（如 "- "、"1. "、"1、"、"（1）"）；
      // 不能把正文开头数字一起删掉，否则 "0元白送…" / "42码…" 会变成 "元白送…" / "码…"。
      .replace(/^\s*(?:[-*•]\s+|\d{1,3}[.、)）]\s*|[（(]\d{1,3}[)）]\s*)/, '')
      .replace(/^["'「『]|["'」』]$/g, '')
      .trim()
  )
}

function buildListingCommentPrompt(listing: CommentListing): string {
  const price =
    listing.listingType === 'RENTAL'
      ? `${(listing.priceCents / 100).toFixed(2)} 元/天`
      : `¥${(listing.priceCents / 100).toFixed(2)}`
  return `商品标题：${listing.title}
价格：${price}
成色：${conditionText(listing.condition)}
描述：${listing.description || '（卖家未填写）'}

请给出 2~4 句简短点评。`
}

export function createAssistantService(options: {
  store: AssistantStore
  provider: AssistantProvider | null
}): AssistantService {
  const { store } = options

  async function requireOwnedSession(userId: string, sessionId: string) {
    const session = await store.getOwnedSession(userId, sessionId)
    if (!session) throw new AssistantServiceError('NOT_FOUND', 404, '会话不存在')
    return session
  }

  return {
    async createSession(userId) {
      const row = await store.createSession(userId, DEFAULT_TITLE)
      return toSessionDto(row)
    },

    async listSessions(userId) {
      const rows = await store.listSessions(userId)
      return rows.map(toSessionDto)
    },

    async listMessages(userId, sessionId) {
      await requireOwnedSession(userId, sessionId)
      const rows = await store.listMessages(sessionId, 100)
      return rows.map(toMessageDto)
    },

    async deleteSession(userId, sessionId) {
      const deleted = await store.deleteSession(userId, sessionId)
      if (!deleted) throw new AssistantServiceError('NOT_FOUND', 404, '会话不存在')
    },

    async sendMessage(input, onDelta) {
      if (!options.provider) {
        throw new AssistantServiceError('ASSISTANT_NOT_CONFIGURED', 503, '智能问答暂时不可用')
      }
      const session = await requireOwnedSession(input.userId, input.sessionId)

      // 限频在写库与调模型之前判定：超限不落消息、不烧上游。
      const now = Date.now()
      const lastAt = await store.lastUserMessageAt(input.userId)
      if (lastAt && now - lastAt.getTime() < MIN_INTERVAL_MS) {
        throw new AssistantServiceError(
          'ASSISTANT_QUOTA_EXCEEDED',
          429,
          '发得太快了，稍等一下再问',
          Math.ceil((MIN_INTERVAL_MS - (now - lastAt.getTime())) / 1000),
        )
      }
      const dayAgo = new Date(now - 24 * 60 * 60 * 1000)
      const todayCount = await store.countUserMessagesSince(input.userId, dayAgo)
      if (todayCount >= DAILY_LIMIT) {
        throw new AssistantServiceError(
          'ASSISTANT_QUOTA_EXCEEDED',
          429,
          '今天问得有点多啦，明天再来找我',
        )
      }

      const historyRows = await store.listMessages(input.sessionId, HISTORY_LIMIT)
      await store.addMessage({
        sessionId: input.sessionId,
        role: 'user',
        content: input.content,
        cards: [],
      })
      if (session.title === DEFAULT_TITLE) {
        await store.updateSessionTitle(input.sessionId, input.content.slice(0, ASSISTANT_TITLE_MAX))
      }

      // 数据贯穿：先用真实数据查候选，卡片与注入模型的上下文同源，模型编不出不存在的商品。
      // 检索先做简称/概念展开再粗召回、打分排序（见 retrieval.ts），避免「高数」「零食」
      // 这类口语词在真实标题上零命中。
      const cards: AssistantCard[] = []
      const contextLines: string[] = []
      let action: AssistantAction | null = null
      const core = extractProductTerm(input.content)
      // 匹配查询也要过规则门与状态门：问「怎么发布许愿」「我的订单有匹配吗」
      // 都是问流程/进展，不该被匹配结果污染。
      const matchIntent =
        wantsMatchLookup(input.content) &&
        !isRuleQuestion(input.content) &&
        !isStatusQuery(input.content)
      // 买卖冲突仲裁按「核心词所在分句」判，不用整句：「我想卖键盘，顺便帮我找鼠标」
      // 的核心词来自卖方分句，整句里的「帮我找」不许把仲裁劫持到买方——否则会给
      // 想卖键盘的人推在售竞品卡、甚至提议他许愿买键盘。句中「有人出售吗」只是问
      // 供给同理；仲裁只认明确买方信号，「有没有」不算（见其定义处）。
      const coreClause =
        core === null
          ? null
          : (input.content
              .split(/[，。；、,;]/)
              .find((clause) => extractSearchTerm(clause) === core) ?? null)
      const intentText = coreClause ?? input.content
      // 仲裁的买方信号要先把「想要卖/想卖/要卖」这类意愿+处置的组合摘掉再判：
      // 「我想要卖掉键盘」里的「我想要」是意愿助词，处置动词是同分句的「卖掉」，
      // 不许拿意愿词一票否决同分句的卖家意图。
      const buySignalText = intentText.replace(/想要卖|想卖|要卖/g, '')
      const sellIntent =
        core !== null && wantsWishLookup(intentText) && !EXPLICIT_BUY_INTENT.test(buySignalText)
      // 核心词由 extractProductTerm 保证不混「匹配」状态词；状态类查询整体不进检索。
      // 状态门已在 extractProductTerm 里按分句判过：混合句的核心词来自非状态分句，
      // 这里再用整句判一次会把找货需求一票否决。
      if (core) {
        const terms = expandTerms(core)
        if (sellIntent) {
          // 卖家要的是买家：只查许愿，不推在售竞品，也不对卖家提议「发布许愿」。
          const candidates = await store.fetchWishCandidates(terms, input.userId, CANDIDATE_LIMIT)
          const hits = rankCandidates(
            candidates.map((wish) => ({ ...wish, title: wish.keyword })),
            terms,
            core,
            ASSISTANT_CARD_MAX,
          )
          if (hits.length > 0) {
            cards.push(...hits.map(wishCard))
            contextLines.push(
              `有人在许愿求「${core}」相关的东西（回复下方会附同款卡片，下面是这次附上的 ${hits.length} 条）：`,
              ...hits.map((hit) => `- 求购：${hit.keyword}`),
            )
          } else {
            contextLines.push(
              `暂时没有人在许愿求「${core}」：明确告诉用户现在没有现成的求购，可以先上架，等买家来联系。`,
            )
          }
        } else if (wantsRentalSupply(input.content)) {
          // 供给侧租赁：平台没有代租撮合，只能引导发布，检索和动作都不参与。
          contextLines.push(
            '用户想把东西租出去：引导他从「租赁」入口发布出租、设置好租金与可租档期；不要替他找租客。',
          )
        } else if (wantsRentalLookup(input.content)) {
          const candidates = await store.fetchListingCandidates(terms, 'RENTAL', CANDIDATE_LIMIT)
          const hits = rankCandidates(candidates, terms, core, ASSISTANT_CARD_MAX)
          if (hits.length > 0) {
            cards.push(...hits.map(rentalCard))
            contextLines.push(
              `按「${core}」查到可租的（回复下方会附同款卡片，下面是这次附上的 ${hits.length} 件）：`,
              ...hits.map(
                (hit) =>
                  `- ${hit.title}，租金 ${(hit.priceCents / 100).toFixed(2)} 元/天，成色 ${conditionText(hit.condition)}`,
              ),
            )
          } else {
            contextLines.push(
              `按「${core}」没有查到可租的：明确告诉用户暂时没有，可以去租赁广场逛逛。`,
            )
          }
        } else {
          const candidates = await store.fetchListingCandidates(terms, 'SALE', CANDIDATE_LIMIT)
          const hits = rankCandidates(candidates, terms, core, ASSISTANT_CARD_MAX)
          if (hits.length > 0) {
            cards.push(...hits.map(listingCard))
            contextLines.push(
              `按「${core}」查到在售商品（回复下方会附同款卡片，下面是这次附上的 ${hits.length} 件）：`,
              ...hits.map(
                (hit) =>
                  `- ${hit.title}，${(hit.priceCents / 100).toFixed(2)} 元，成色 ${conditionText(hit.condition)}`,
              ),
            )
          } else if (matchIntent || !hasBuySeekSignal(input.content)) {
            // 同句还问了匹配、或根本没有找货信号（闲聊/陈述句）时不弹动作卡：
            // 上下文也不能宣称有卡。动作只许提议给确实在找东西的买家。
            contextLines.push(`按「${core}」没有查到在售商品：明确告诉用户暂时没有。`)
          } else {
            contextLines.push(
              `按「${core}」没有查到在售商品：明确告诉用户暂时没有；界面下方会有一张「发布许愿」的确认卡，` +
                '你可以顺带提一句许愿的事，但不要替用户决定。',
            )
            // 动作协议：助手只提议，用户在前端确认后才跳发布页，取消什么都不发生。
            action = { type: 'create_wish', title: core }
          }
        }
      }
      if (matchIntent) {
        // 卡片总量受契约上限约束：有名额才附卡；名额被找货占满时也查一次，
        // 上下文如实说「有匹配但这条没附卡」，不许让模型按人设否认匹配存在。
        const remaining = ASSISTANT_CARD_MAX - cards.length
        const hits = await store.listUserMatches(input.userId, Math.max(remaining, 1))
        if (hits.length > 0 && remaining > 0) {
          cards.push(...hits.map(matchCard))
          contextLines.push(
            `用户有愿望匹配结果（回复下方会附同款卡片，下面是这次附上的）：`,
            ...hits.map((hit) => `- ${hit.title}，匹配度 ${hit.score}`),
          )
        } else if (hits.length > 0) {
          contextLines.push(
            '用户有愿望匹配结果，但这条回复的卡片名额已经用完、没有附上匹配卡：' +
              '告诉他匹配结果可以在匹配页看，不要说没查到。',
          )
        } else {
          contextLines.push(
            '用户目前没有愿望匹配结果：告诉他还没有匹配上，新商品上架时系统会自动匹配并通知。',
          )
        }
      }

      const system = buildSystemPrompt(contextLines.length > 0 ? contextLines.join('\n') : null)
      const messages = buildMessages({
        system,
        history: historyRows.map((row) => ({ role: row.role, content: row.content })),
        userContent: input.content,
      })

      let reply: string
      try {
        const completion =
          onDelta && options.provider.completeStream
            ? await options.provider.completeStream(messages, onDelta)
            : await options.provider.complete(messages)
        reply = completion.content
      } catch (error) {
        if (error instanceof AssistantUpstreamError) {
          throw new AssistantServiceError(
            'ASSISTANT_UPSTREAM_ERROR',
            error.reason === 'timeout' ? 504 : 502,
            '智能问答暂时不可用，再试一次',
          )
        }
        throw error
      }

      const saved = await store.addMessage({
        sessionId: input.sessionId,
        role: 'assistant',
        content: reply,
        cards: cards.slice(0, ASSISTANT_CARD_MAX),
      })
      return { provider: options.provider.name, message: toMessageDto(saved), action }
    },

    async commentListing(listingId, userId) {
      if (!options.provider) {
        throw new AssistantServiceError('ASSISTANT_NOT_CONFIGURED', 503, '智能点评暂时不可用')
      }
      const cacheKey = userId ? `${userId}:${listingId}` : null
      if (cacheKey && userId) {
        const cached = commentCache.get(cacheKey)
        if (cached && Date.now() - cached.at < COMMENT_CACHE_TTL_MS) return cached.comments
        const lastAt = commentLastAt.get(userId)
        const now = Date.now()
        if (lastAt !== undefined && now - lastAt < COMMENT_MIN_INTERVAL_MS) {
          throw new AssistantServiceError(
            'ASSISTANT_QUOTA_EXCEEDED',
            429,
            '点评得有点频繁，稍等一下',
            Math.ceil((COMMENT_MIN_INTERVAL_MS - (now - lastAt)) / 1000),
          )
        }
        commentLastAt.set(userId, now)
      }
      const listing = await store.getListingForComment(listingId)
      if (!listing) throw new AssistantServiceError('NOT_FOUND', 404, '商品不存在或已下架')
      let content: string
      try {
        const completion = await options.provider.complete([
          { role: 'system', content: COMPANION_SYSTEM },
          { role: 'user', content: buildListingCommentPrompt(listing) },
        ])
        content = completion.content
      } catch (error) {
        if (error instanceof AssistantUpstreamError) {
          throw new AssistantServiceError(
            'ASSISTANT_UPSTREAM_ERROR',
            error.reason === 'timeout' ? 504 : 502,
            '智能点评暂时不可用，再试一次',
          )
        }
        throw error
      }
      let lines = content
        .split('\n')
        .map(cleanCommentLine)
        .filter((line) => line.length > 0)
      if (lines.length < 2) {
        lines = content
          .split(/[。！？!?]/)
          .map(cleanCommentLine)
          .filter((line) => line.length > 0)
      }
      const comments = lines.slice(0, ASSISTANT_LISTING_COMMENTS_MAX)
      if (cacheKey) commentCache.set(cacheKey, { at: Date.now(), comments })
      return comments
    },
  }
}
