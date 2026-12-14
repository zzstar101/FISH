import type { MessageDto } from '@fish/contracts/chat/schema'
import {
  type MeetupTokenRedeemInput,
  type MeetupTokenResponse,
  type MeetupTokenStatusResponse,
  type MeetupTokenVerifyCodeInput,
  type MeetupVerificationResponse,
  meetupTokenResponseSchema,
  meetupTokenStatusResponseSchema,
  meetupVerificationResponseSchema,
  type TransactionAcceptInput,
  type TransactionDto,
  type TransactionListQuery,
  type TransactionListResponse,
  type TransactionProposalInput,
  type TransactionRejectInput,
  transactionDtoSchema,
  transactionListResponseSchema,
  transactionSystemEventSchema,
} from '@fish/contracts/transactions/schema'
import { isForeignKeyViolation } from '@fish/db/pg-errors'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import type { BlockRelationCheck } from '../blocks/store'
import { decodeCursor, encodeCursor } from '../conversations/cursor'
import { toMessageDto } from '../messages/service'
import type { MessageRow, MessageStore } from '../messages/store'
import { publicAvatarUrl } from '../uploads/avatar-url'
import { listingCoverUrl, type MediaStorage } from '../uploads/storage'
import { MeetupTokenCrypto } from './meetup-token'
import {
  MeetupConsumeRaceError,
  type ProposalWriteResult,
  type TransactionRow,
  type TransactionStore,
  type TxListingBrief,
  type TxUserBrief,
} from './store'

export class TransactionServiceError extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 422 | 429,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'TransactionServiceError'
  }
}

/**
 * #147：凭证随交易生命周期（PENDING_MEETUP 内长期有效，终态同事务销毁），
 * 不再有 TTL / 过期路径。
 * #175：**一单一码** —— 码由服务端密钥确定性派生，任何一次读取（重进页面 / 换账号
 * 重登 / 换端）都得到同一枚，直到交易进终态；不再有「重签」这个动作。
 */
/** 6 位码爆破防护：累计 5 次失败锁 10 分钟（QR token 高熵，计数共用同一防线）。 */
export const MEETUP_TOKEN_MAX_ATTEMPTS = 5
export const MEETUP_TOKEN_LOCK_SECONDS = 10 * 60

const notFound = () => new TransactionServiceError(404, 'TRANSACTION_NOT_FOUND', '交易不存在')
const conversationNotFound = () =>
  new TransactionServiceError(404, 'CONVERSATION_NOT_FOUND', '会话不存在')
/** #676：提案金额必须等于挂价 —— 前置快照与事务内重读后的冲突共用这一个对外错误。 */
const proposalAmountMismatch = () =>
  new TransactionServiceError(422, 'PROPOSAL_AMOUNT_MISMATCH', '交易金额必须与卖家设定的挂价一致')

/** 交易 id 的形状校验（DB 列是 uuid）：畸形 id 必须报 404 而不是让 PG 报 500。 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isTransactionId(id: string): boolean {
  return UUID_RE.test(id)
}

/** SYSTEM 消息 content 的唯一出口：先经契约 parse 保证形状，再序列化进 messages.content。 */
function systemEventContent(event: Parameters<typeof transactionSystemEventSchema.parse>[0]) {
  return JSON.stringify(transactionSystemEventSchema.parse(event))
}

function toTransactionDto(
  row: TransactionRow,
  viewerId: string,
  listing: TxListingBrief,
  counterpart: TxUserBrief,
  storage: MediaStorage,
): TransactionDto {
  return transactionDtoSchema.parse({
    id: encodePublicId(PUBLIC_ID_PREFIX.transaction, row.id),
    conversationId: encodePublicId(PUBLIC_ID_PREFIX.conversation, row.conversation_id),
    listingId: encodePublicId(PUBLIC_ID_PREFIX.listing, row.listing_id),
    buyerId: encodePublicId(PUBLIC_ID_PREFIX.user, row.buyer_id),
    sellerId: encodePublicId(PUBLIC_ID_PREFIX.user, row.seller_id),
    role: row.buyer_id === viewerId ? 'buyer' : 'seller',
    listing: {
      id: encodePublicId(PUBLIC_ID_PREFIX.listing, listing.id),
      title: listing.title,
      priceCents: listing.priceCents,
      status: listing.status,
      coverUrl: listingCoverUrl(storage, listing.coverObjectKey),
    },
    counterpart: {
      ...counterpart,
      id: encodePublicId(PUBLIC_ID_PREFIX.user, counterpart.id),
      avatarUrl: publicAvatarUrl(counterpart.avatarUrl),
    },
    amountCents: row.amount_cents,
    status: row.status,
    buyerConfirmedAt: toIso(row.buyer_confirmed_at),
    sellerConfirmedAt: toIso(row.seller_confirmed_at),
    completedAt: toIso(row.completed_at),
    cancelledAt: toIso(row.cancelled_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  })
}

/**
 * 批量组装：两次 IN 查询取全部 listing / 对方用户摘要（coverObjectKeys 先例），
 * 列表页不做逐行回查。会话严格双人，counterpart 由查看者角色二选一。
 * FK 保证行必然存在；摘要缺失的行按脏数据跳过（#6 决策 C 同口径），不 500。
 */
async function toDtos(
  store: TransactionStore,
  storage: MediaStorage,
  rows: TransactionRow[],
  viewerId: string,
): Promise<TransactionDto[]> {
  const counterpartOf = (row: TransactionRow) =>
    row.buyer_id === viewerId ? row.seller_id : row.buyer_id
  const [listings, users] = await Promise.all([
    store.listingBriefs([...new Set(rows.map((row) => row.listing_id))]),
    store.userBriefs([...new Set(rows.map(counterpartOf))]),
  ])
  const dtos: TransactionDto[] = []
  for (const row of rows) {
    const listing = listings.get(row.listing_id)
    const counterpart = users.get(counterpartOf(row))
    if (!listing || !counterpart) continue
    dtos.push(toTransactionDto(row, viewerId, listing, counterpart, storage))
  }
  return dtos
}

function toIso(value: Date | string | null): string | null {
  return value == null ? null : new Date(value).toISOString()
}

/**
 * 确认类动作下，**对方视角**能收到的交易事件；没有新东西可说时返回 null。
 *
 * - 交易已 `COMPLETED` → 对方看到的是「交易已完成」（谁是最后确认的一方都一样）；
 * - 仍在 `PENDING_MEETUP`：我方这一侧还没确认 → 对方没有任何新进展（null）；
 *   我方已确认 → 对方学到的是「对方已确认」（`CONFIRMED`）。
 *
 * `confirm` 用它比动作前后：相同就不发通知（no-op 重放不发），不同才发。
 *
 * 由「我方刚盖章」推出来的，因此只覆盖 `confirm` 这条路径：`CONFIRMED` 必然发给
 * 尚未确认的那一方，而卖家那一侧的确认另有来源（核销展示码，`consumeMeetup`），
 * 它的 `COMPLETED` 由那里直接发（见 `consumeMeetup` 的注释）—— 两边合起来才是
 * 完整的「谁在什么时候学到什么」，不要在别处假定 `CONFIRMED` 也会发给卖家。
 */
function eventKnownToCounterpart(
  status: string,
  myConfirmedAt: Date | string | null,
): 'CONFIRMED' | 'COMPLETED' | 'CANCELLED' | null {
  if (status === 'COMPLETED') return 'COMPLETED'
  if (status === 'CANCELLED') return 'CANCELLED'
  return myConfirmedAt === null ? null : 'CONFIRMED'
}

export type TxSideEffect = (
  participants: { buyerId: string; sellerId: string },
  message: MessageRow,
) => void

/**
 * 交易事件通知（任务一 #89：交易进展通知的产生点）。
 *
 * 服务在动作**成功后**调用，收件人是动作的对方（发起方不给自己发：PROPOSED 发卖家、
 * ACCEPTED / REJECTED 发买家、CONFIRMED / COMPLETED / CANCELLED 发对方）。
 * 实现方负责落 notifications 表并**自吞错误** —— 通知是旁路，失败不得影响交易响应，
 * 也不允许留下 unhandled rejection（见 app.ts 的注入实现）。
 */
export type TransactionNotifier = (input: {
  userId: string
  event: 'PROPOSED' | 'ACCEPTED' | 'REJECTED' | 'CONFIRMED' | 'COMPLETED' | 'CANCELLED'
  conversationId: string
  listingId: string
  /** PROPOSED 阶段提案不落表，没有交易 id；其余事件都有。 */
  transactionId?: string
}) => void

export interface TransactionService {
  /** 响应是写入的 SYSTEM 消息（契约 MessageDto，camelCase）。 */
  propose(
    userId: string,
    input: Omit<TransactionProposalInput, 'conversationId'> & { conversationId: string },
  ): Promise<MessageDto>
  reject(
    userId: string,
    input: Omit<TransactionRejectInput, 'conversationId'> & { conversationId: string },
  ): Promise<MessageDto>
  accept(
    userId: string,
    input: Omit<TransactionAcceptInput, 'conversationId'> & { conversationId: string },
  ): Promise<TransactionDto>
  listTransactions(userId: string, query: TransactionListQuery): Promise<TransactionListResponse>
  getTransaction(userId: string, id: string): Promise<TransactionDto>
  confirm(userId: string, id: string): Promise<TransactionDto>
  cancel(userId: string, id: string): Promise<TransactionDto>
  /**
   * 卖家取本单面交码（#175：幂等「确保并读取」）。明文只出现在本响应里；
   * 同一笔交易无论调用多少次都返回同一枚码。
   */
  issueMeetupToken(userId: string, id: string): Promise<MeetupTokenResponse>
  /** 当前面交凭证状态（无明文；非参与者 404 不泄漏存在性）。 */
  getMeetupTokenStatus(userId: string, id: string): Promise<MeetupTokenStatusResponse>
  /** 买家出示二维码核销（qrToken 是 payload `t` 参数的原始 token）。 */
  redeemMeetupToken(
    userId: string,
    id: string,
    input: MeetupTokenRedeemInput,
  ): Promise<MeetupVerificationResponse>
  /** 买家手动输入 6 位码核销。 */
  verifyMeetupCode(
    userId: string,
    id: string,
    input: MeetupTokenVerifyCodeInput,
  ): Promise<MeetupVerificationResponse>
}

/**
 * 面交核销共用的前置校验：参与者（404 不泄漏）→ 交易仍在 PENDING_MEETUP（409）。
 * 角色检查刻意放在这之后：终态交易对任何人都是「已结束」409，先于「能不能消费」403。
 */
async function loadPendingTxForMeetup(
  store: TransactionStore,
  userId: string,
  id: string,
): Promise<TransactionRow> {
  if (!isTransactionId(id)) throw notFound()
  const row = await store.findById(id)
  if (!row || (row.buyer_id !== userId && row.seller_id !== userId)) throw notFound()
  if (row.status !== 'PENDING_MEETUP') {
    throw new TransactionServiceError(
      409,
      'TRANSACTION_NOT_IN_PENDING',
      '交易已结束，面交码不再可用',
    )
  }
  return row
}

export function createTransactionService({
  store,
  messages,
  storage,
  /**
   * #466 拉黑守卫：**必填**。只拦「**新发起**提案」这一条用户主动路径——
   * 拉黑后任一方都不该再向被冻结的会话推进新的交易请求（它会落一张卡片 + 一条通知）。
   * 既有交易的接受/拒绝/面交/核销**不受影响**（票面：不偷偷取消交易、保留必要交易通知）。
   */
  blocks,
  /** 面交码 HMAC 密钥（#70，MEETUP_TOKEN_SECRET；明文不落库的前提）。 */
  meetupSecret,
  /** SYSTEM 消息写入后回调（实时推送）；推送失败不得影响响应。 */
  onSystemMessage,
  /** 交易事件通知（任务一）；实现自吞错误，见 `TransactionNotifier`。 */
  notify,
}: {
  store: TransactionStore
  messages: MessageStore
  storage: MediaStorage
  blocks: BlockRelationCheck
  meetupSecret: string
  onSystemMessage?: TxSideEffect
  notify?: TransactionNotifier
}): TransactionService {
  const meetupCrypto = new MeetupTokenCrypto(meetupSecret)
  async function writeSystem(
    participants: { buyerId: string; sellerId: string },
    conversationId: string,
    event: Parameters<typeof transactionSystemEventSchema.parse>[0],
  ) {
    let row: MessageRow
    try {
      row = await messages.insertSystem(conversationId, systemEventContent(event))
    } catch (error) {
      /*
       * 会话在「读会话 → 写 SYSTEM 消息」之间被删掉：`messages.conversation_id` 的外键拒绝。
       * 会话随商品物理删除（#74 的删除路径连带清 `conversations` 与其消息），窗口可达。
       * 语义与前面那次查不到一致（会话不存在），所以复用同一个 404；不接住会变 500。
       */
      if (isForeignKeyViolation(error)) throw conversationNotFound()
      throw error
    }
    onSystemMessage?.(participants, row)
    return row
  }

  /**
   * QR 核销与 6 位码核销共用：除出示的凭证串与比对列不同外，校验顺序与错误码一致。
   * 顺序 = 参与者(404) → 终态(409) → 非消费方(403) → 无凭证(404) → 锁定(429) →
   * 原子核销（ok / consumed / locked / invalid；#147 无 expired）。
   */
  async function consumeMeetup(
    userId: string,
    id: string,
    input: { kind: 'qr' | 'code'; presented: string },
  ): Promise<MeetupVerificationResponse> {
    const row = await loadPendingTxForMeetup(store, userId, id)
    if (row.seller_id === userId) {
      throw new TransactionServiceError(403, 'MEETUP_TOKEN_NOT_ALLOWED', '不能核销自己出示的面交码')
    }
    const tokenRow = await store.findMeetupToken(id)
    if (!tokenRow) {
      throw new TransactionServiceError(404, 'MEETUP_TOKEN_NOT_FOUND', '这笔交易还没有可用的面交码')
    }
    // 契约对 qrToken 只约束非空（#88 冻结）；服务端在此收紧形状——超长 / 非
    // base64url（与签发侧 token 字符集一致）的输入不进入 HMAC，直接按无效处理。
    // 6 位码已由契约正则约束，无需重复。
    if (
      input.kind === 'qr' &&
      (input.presented.length > 128 || !/^[A-Za-z0-9_-]+$/.test(input.presented))
    ) {
      throw new TransactionServiceError(422, 'MEETUP_TOKEN_INVALID', '面交码不正确')
    }
    if (tokenRow.locked_until != null && new Date(tokenRow.locked_until).getTime() > Date.now()) {
      throw new TransactionServiceError(429, 'MEETUP_TOKEN_LOCKED', '错误次数过多，请稍后再试')
    }
    let result: Awaited<ReturnType<TransactionStore['consumeMeetupToken']>>
    try {
      result = await store.consumeMeetupToken(id, userId, {
        kind: input.kind,
        hash: meetupCrypto.hash(input.presented),
      })
    } catch (error) {
      // 窗口期（前置检查之后）交易被取消/完成：核销已随事务回滚，按终态给 409
      if (error instanceof MeetupConsumeRaceError) {
        throw new TransactionServiceError(
          409,
          'TRANSACTION_NOT_IN_PENDING',
          '交易已结束，面交码不再可用',
        )
      }
      throw error
    }
    if (result.kind === 'ok') {
      /*
       * 核销盖的是**卖家自己**的面交确认（出示码就是他的同意），所以卖家不需要
       * 「对方已确认」这种通知。但买家先单侧确认过时，本次核销就是第二侧确认事件，
       * 交易在同一事务里直接 COMPLETED —— 这条 `COMPLETED` 只有这里能发：
       * 客户端随后的 `confirm` 在 COMPLETED 上是幂等重放，`eventKnownToCounterpart`
       * 前后相同、按设计不发（见 `confirm` 的注释），不发就等于卖家永远不知道成交了。
       *
       * 重读一次交易（非热路径）：`result.row` 是凭证行，不带交易状态。
       */
      const after = await store.findById(id)
      if (after?.status === 'COMPLETED') {
        notify?.({
          userId: row.seller_id,
          event: 'COMPLETED',
          conversationId: row.conversation_id,
          listingId: row.listing_id,
          transactionId: id,
        })
      }
      return meetupVerificationResponseSchema.parse({
        transactionId: encodePublicId(PUBLIC_ID_PREFIX.transaction, id),
        verified: true,
        verifiedBy: encodePublicId(PUBLIC_ID_PREFIX.user, userId),
        verifiedAt: toIso(result.row.consumed_at),
        nextAction: 'CONFIRM_DELIVERY',
      })
    }
    if (result.kind === 'invalid') {
      // 失败计数绑定「诊断不匹配时」读到的凭证代际：凭证哈希换代（历史行自愈）后，
      // 并发旧请求的失败被丢弃，不会累计到新一代凭证上（审查 P1）。
      const failure = await store.recordMeetupTokenFailure(
        id,
        { tokenHash: tokenRow.token_hash, codeHash: tokenRow.code_hash },
        MEETUP_TOKEN_MAX_ATTEMPTS,
        MEETUP_TOKEN_LOCK_SECONDS,
      )
      if (failure?.lockedUntil != null && new Date(failure.lockedUntil).getTime() > Date.now()) {
        throw new TransactionServiceError(429, 'MEETUP_TOKEN_LOCKED', '错误次数过多，请稍后再试')
      }
      throw new TransactionServiceError(422, 'MEETUP_TOKEN_INVALID', '面交码不正确')
    }
    if (result.kind === 'consumed') {
      throw new TransactionServiceError(
        409,
        'MEETUP_TOKEN_CONSUMED',
        '面交码已被使用，不能重复核销',
      )
    }
    if (result.kind === 'locked') {
      throw new TransactionServiceError(429, 'MEETUP_TOKEN_LOCKED', '错误次数过多，请稍后再试')
    }
    // not-found：前置检查后凭证被删（#147 终态销毁），防御性归 NOT_FOUND
    throw new TransactionServiceError(404, 'MEETUP_TOKEN_NOT_FOUND', '这笔交易还没有可用的面交码')
  }

  return {
    async propose(userId, input) {
      const lookup = await store.findConversation(input.conversationId, userId)
      if (lookup.kind === 'not-found') throw conversationNotFound()
      const { brief } = lookup
      if (brief.buyerId !== userId) {
        throw new TransactionServiceError(403, 'NOT_CONVERSATION_BUYER', '只有买家可以发起交易确认')
      }
      // #466 拉黑守卫（双向，与 chat 域同一谓词与中性码）：提案是用户主动发起的联系，
      // 拉黑后任一方都不能再推进；既有交易流程（accept/reject/面交）不走这里。
      if (await blocks.existsBlockBetween(brief.buyerId, brief.sellerId)) {
        throw new TransactionServiceError(403, 'CONVERSATION_UNAVAILABLE', '会话当前不可用')
      }
      if (brief.listingStatus !== 'ACTIVE') {
        throw new TransactionServiceError(409, 'LISTING_NOT_ACTIVE', '商品当前不可交易')
      }
      // #705：出租商品没有买卖提案语义。前置快照先挡一次（省一次事务往返），真正的判据在
      // `store.propose` 的锁内（见那里的 `listing-not-sale`）。
      if (brief.listingType !== 'SALE') {
        throw new TransactionServiceError(409, 'LISTING_NOT_ACTIVE', '商品当前不可交易')
      }
      /*
       * #676：改价权归卖家 —— 提案金额必须等于**该商品当前的挂价**，免费送即 0
       * （契约 §1 的 `free ⟹ priceCents === 0` 由 DB 约束 `listings_free_price_cents_zero`
       * 保证，因此这里一条相等判断同时覆盖「普通商品」与「免费送」两种口径）。
       * 端上已把金额做成只读展示，但请求体是客户端可控的，金额正确性不能靠前端。
       *
       * 这里比对的是 `findConversation` 带回的挂价：它只是**前置快照**，先把明显不合法的
       * 请求挡在写事务外省一次往返；真正的判据在 `store.propose` 的事务内（见下）。
       */
      if (input.amountCents !== brief.listingPriceCents) throw proposalAmountMismatch()
      /*
       * 事务内重读并锁住 listing 再比对（#676 审查）：卖家在「读会话 → 插提案」之间改价时，
       * 只信上面那份快照会落一条与当前挂价不符的提案。`store.propose` 用
       * `SELECT … FOR SHARE` 把校验与插入做成对同一行原子，冲突仍是同一个 422。
       */
      let written: ProposalWriteResult
      try {
        written = await store.propose(
          brief,
          input.amountCents,
          systemEventContent({ type: 'tx.proposal', amountCents: input.amountCents }),
        )
      } catch (error) {
        // 会话在「读会话 → 写 SYSTEM 消息」之间被删掉：与 `writeSystem` 同一口径（404）
        if (isForeignKeyViolation(error)) throw conversationNotFound()
        throw error
      }
      if (written.kind === 'price-mismatch') throw proposalAmountMismatch()
      // 商品在这两步之间被物理删除：已无挂价可校验，与「不在售」同一语义（409，不新增码）
      if (written.kind === 'listing-gone') {
        throw new TransactionServiceError(409, 'LISTING_NOT_ACTIVE', '商品当前不可交易')
      }
      // #705：锁内重读发现类型不是 `SALE` —— 与「不在售」同一语义、同一码（不新增错误码，
      // 老客户端已能翻译这个码）。一条 SYSTEM 消息都没写。
      if (written.kind === 'listing-not-sale') {
        throw new TransactionServiceError(409, 'LISTING_NOT_ACTIVE', '商品当前不可交易')
      }
      onSystemMessage?.({ buyerId: brief.buyerId, sellerId: brief.sellerId }, written.message)
      // 提案不落表，收件人卖家拿不到「可跳的交易」——通知只带会话/商品。
      notify?.({
        userId: brief.sellerId,
        event: 'PROPOSED',
        conversationId: brief.id,
        listingId: brief.listingId,
      })
      return toMessageDto(written.message)
    },

    async reject(userId, input) {
      const lookup = await store.findConversation(input.conversationId, userId)
      if (lookup.kind === 'not-found') throw conversationNotFound()
      const { brief } = lookup
      if (brief.sellerId !== userId) {
        throw new TransactionServiceError(
          403,
          'NOT_CONVERSATION_SELLER',
          '只有卖家可以拒绝交易确认',
        )
      }
      const message = await writeSystem(
        { buyerId: brief.buyerId, sellerId: brief.sellerId },
        brief.id,
        {
          type: 'tx.rejected',
        },
      )
      notify?.({
        userId: brief.buyerId,
        event: 'REJECTED',
        conversationId: brief.id,
        listingId: brief.listingId,
      })
      return toMessageDto(message)
    },

    async accept(userId, input) {
      const lookup = await store.findConversation(input.conversationId, userId)
      if (lookup.kind === 'not-found') throw conversationNotFound()
      const { brief } = lookup
      if (brief.sellerId !== userId) {
        throw new TransactionServiceError(
          403,
          'NOT_CONVERSATION_SELLER',
          '只有卖家可以接受交易确认',
        )
      }
      // #705：前置快照挡一次（省一次事务往返）。真正的闸在 `store.accept` 的条件更新里
      // （`AND listing_type = 'SALE'`）—— 那里对同一行原子，无法被绕过。
      if (brief.listingType !== 'SALE') {
        throw new TransactionServiceError(409, 'LISTING_NOT_ACTIVE', '商品当前不可交易')
      }

      // content 由本层序列化（契约的唯一出口 systemEventContent），但 transactionId 只有
      // 插入后才存在，因此以回调交给 store，在**同一个事务**里连同交易行一起写入（#40-3）。
      const result = await store.accept(
        brief,
        input.amountCents,
        (transactionId) =>
          systemEventContent({
            type: 'tx.accepted',
            transactionId: encodePublicId(PUBLIC_ID_PREFIX.transaction, transactionId),
            amountCents: input.amountCents,
          }),
        // #813：同一商品其余待确认会话的收尾消息。买家 A 与买家 B 先后申请时，卖家同意 B
        // 的这一刻 A 就得到确定答复 —— 不必等卖家再跑一趟拒绝，也不会看到一笔自己赢不了的单。
        systemEventContent({ type: 'tx.closed' }),
      )
      if (result.kind === 'listing-not-active') {
        // 契约冻结语义：并发输给另一买家 / 商品已非 ACTIVE。重试恢复口径见 routes 注释。
        throw new TransactionServiceError(409, 'LISTING_NOT_ACTIVE', '商品当前不可交易')
      }
      if (result.kind === 'buyer-account-inactive') {
        // #464：买家在冷静期内或已注销。提案是冷静期之前提的，但**接受**才是创建交易的动作，
        // 所以拒绝发生在这里而不是提案端点（提案本身不产生交易，不违背「冷静期内不新增交易」）。
        throw new TransactionServiceError(
          409,
          'COUNTERPARTY_ACCOUNT_INACTIVE',
          '对方账号正在注销或已注销，暂时无法创建交易',
        )
      }

      // 消息已随交易落库，这里只负责推给在线端（落库失败则根本走不到这一步）。
      onSystemMessage?.({ buyerId: brief.buyerId, sellerId: brief.sellerId }, result.message)
      // 输掉的买家也在线：各自会话里的 `tx.closed` 同样实时推送，聊天气泡当场变灰。
      for (const closed of result.closedProposals) {
        onSystemMessage?.({ buyerId: closed.buyerId, sellerId: brief.sellerId }, closed.message)
      }
      notify?.({
        userId: brief.buyerId,
        event: 'ACCEPTED',
        conversationId: brief.id,
        listingId: brief.listingId,
        transactionId: result.row.id,
      })
      // 刚建的行 FK 必然齐备；拿不到摘要属于不可达防御分支。此刻交易已创建且
      // listing 已锁定、SYSTEM 消息已推送——不能复用 409 业务码（会诱导客户端把
      // "实际已成功"当失败重试），交给 onError 统一成 500 INTERNAL_ERROR。
      const [dto] = await toDtos(store, storage, [result.row], userId)
      if (!dto) {
        throw new Error(`accept 后组装 DTO 失败：transaction=${result.row.id} 摘要缺失（不可达）`)
      }
      return dto
    },

    async listTransactions(userId, query) {
      const cursor = query.cursor ? decodeCursor(query.cursor, PUBLIC_ID_PREFIX.transaction) : null
      if (query.cursor && !cursor) {
        throw new TransactionServiceError(422, 'VALIDATION_FAILED', '游标不合法')
      }

      const rows = await store.listForUser(userId, {
        role: query.role,
        status: query.status,
        limit: query.limit,
        cursor,
      })
      const hasMore = rows.length > query.limit
      const page = hasMore ? rows.slice(0, query.limit) : rows
      const last = page.at(-1) as (TransactionRow & { created_at_cursor?: string }) | undefined
      return transactionListResponseSchema.parse({
        items: await toDtos(store, storage, page, userId),
        nextCursor:
          hasMore && last?.created_at_cursor
            ? encodeCursor(
                { sortKey: last.created_at_cursor, id: last.id },
                PUBLIC_ID_PREFIX.transaction,
              )
            : null,
      })
    },

    async getTransaction(userId, id) {
      if (!isTransactionId(id)) throw notFound() // 畸形 id：404 而不是 PG 的 500
      const row = await store.findById(id)
      if (!row || (row.buyer_id !== userId && row.seller_id !== userId)) throw notFound()
      const [dto] = await toDtos(store, storage, [row], userId)
      if (!dto) throw notFound()
      return dto
    },

    async confirm(userId, id) {
      if (!isTransactionId(id)) throw notFound()
      const existing = await store.findById(id)
      if (!existing || (existing.buyer_id !== userId && existing.seller_id !== userId)) {
        throw notFound()
      }
      const role = existing.buyer_id === userId ? 'buyer' : 'seller'
      /*
       * 动作**前**对方已经知道什么，必须在 `store.confirm` 之前读出来：store 的
       * 内存实现会原地改 `rows` 里的行对象，`existing` 与返回值可能别名同一个对象，
       * 动作后再读会拿到新状态（真 SQL 实现回的是新行，但这里不能依赖实现差异）。
       */
      const recipient = existing.buyer_id === userId ? existing.seller_id : existing.buyer_id
      const myPriorConfirmedAt =
        role === 'buyer' ? existing.buyer_confirmed_at : existing.seller_confirmed_at
      const before = eventKnownToCounterpart(existing.status, myPriorConfirmedAt)

      const result = await store.confirm(id, userId, role)
      if (result.kind === 'cancelled') {
        throw new TransactionServiceError(409, 'TRANSACTION_NOT_IN_PENDING', '交易已取消，无法确认')
      }
      const [dto] = await toDtos(store, storage, [result.row], userId)
      if (!dto) throw notFound()

      /*
       * 只在「对方真的能学到新东西」时才发通知。
       *
       * store 对 no-op 也返回 `ok`：COMPLETED 上重复确认走幂等分支（`store.ts` 的
       * `kind: 'ok'` 注释），同侧在 PENDING_MEETUP 上重复确认会重新 `now()` 盖章 ——
       * 两者都是「状态没变」，但客户端明确会重试（面交页的 `retryConfirm`、PC 订单详情
       * 响应丢失后再点）。无脑发通知会让同一进展反复推送「对方已确认面交」并污染未读角标。
       *
       * 判据是**对方视角的事件**在动作前后是否相同；相同就不发。收件人始终是对方
       * （发起方自己刚做完这个动作，不需要再被告知一遍）。
       */
      const myNewConfirmedAt =
        role === 'buyer' ? result.row.buyer_confirmed_at : result.row.seller_confirmed_at
      const after = eventKnownToCounterpart(result.row.status, myNewConfirmedAt)
      if (after !== null && after !== before) {
        notify?.({
          userId: recipient,
          event: after,
          conversationId: existing.conversation_id,
          listingId: existing.listing_id,
          transactionId: existing.id,
        })
      }
      return dto
    },

    async cancel(userId, id) {
      if (!isTransactionId(id)) throw notFound()
      const existing = await store.findById(id)
      if (!existing || (existing.buyer_id !== userId && existing.seller_id !== userId)) {
        throw notFound()
      }
      // 同 confirm：动作前的状态要先读出来（内存 store 会原地改行对象）
      const wasCancelled = existing.status === 'CANCELLED'
      const result = await store.cancel(id, userId)
      if (result.kind === 'not-cancellable') {
        throw new TransactionServiceError(409, 'TRANSACTION_NOT_IN_PENDING', '已完成的交易不可取消')
      }
      if (result.kind !== 'ok') throw notFound()
      const [dto] = await toDtos(store, storage, [result.row], userId)
      if (!dto) throw notFound()
      // 已经是 CANCELLED 的重复取消（store 幂等返回现状）不再发第二条通知，理由同 confirm。
      if (!wasCancelled) {
        notify?.({
          userId: existing.buyer_id === userId ? existing.seller_id : existing.buyer_id,
          event: 'CANCELLED',
          conversationId: existing.conversation_id,
          listingId: existing.listing_id,
          transactionId: existing.id,
        })
      }
      return dto
    },

    async issueMeetupToken(userId, id) {
      const row = await loadPendingTxForMeetup(store, userId, id)
      // 出示方是卖家（契约冻结：routes.ts「卖家出示面交码」）；买家是参与者，
      // 但他的页面只负责扫码/输码 —— 403 MEETUP_TOKEN_NOT_ALLOWED（与消费方约束同码）。
      if (row.seller_id !== userId) {
        throw new TransactionServiceError(403, 'MEETUP_TOKEN_NOT_ALLOWED', '只有卖家可以出示面交码')
      }
      // #175：码是派生的，不随机、不重签 —— 读到什么全凭交易 id + 服务端密钥，
      // 所以「确保有行」这一步只是让核销能比对；行早已存在时返回的仍是同一枚码。
      // 派生是**字符串**敏感的，而 PG 的 uuid 比较不分大小写、`isTransactionId` 也接受
      // 大写（`/i`）：必须先归一化，否则同一笔交易用大写 URL 取码会派生出另一枚码并
      // 覆写未核销行的哈希，把卖家刚展示的那一枚作废（Codex 审查 P2）。
      const txId = id.toLowerCase()
      const token = meetupCrypto.deriveToken(txId)
      const code = meetupCrypto.deriveCode(txId)
      const tokenRow = await store.upsertMeetupToken(txId, {
        tokenHash: meetupCrypto.hash(token),
        codeHash: meetupCrypto.hash(code),
        issuedBy: row.seller_id,
      })
      if (!tokenRow) {
        // 前置检查后、持锁写入前，交易被并发 cancel/complete 推入终态（store 内
        // FOR UPDATE 校验落 0 行）。与 loadPendingTxForMeetup 同一口径给 409。
        throw new TransactionServiceError(
          409,
          'TRANSACTION_NOT_IN_PENDING',
          '交易已结束，面交码不再可用',
        )
      }
      return meetupTokenResponseSchema.parse({
        transactionId: encodePublicId(PUBLIC_ID_PREFIX.transaction, txId),
        code,
        qrPayload: meetupCrypto.qrPayload(
          encodePublicId(PUBLIC_ID_PREFIX.transaction, txId),
          token,
        ),
      })
    },

    async getMeetupTokenStatus(userId, id) {
      if (!isTransactionId(id)) throw notFound()
      const row = await store.findById(id)
      if (!row || (row.buyer_id !== userId && row.seller_id !== userId)) throw notFound()
      // #147：终态以**交易**为唯一真相。终态时凭证行必已同事务删除，这里再显式判一次
      // 交易状态，保证「凭证行仍在」（迁移前遗留的旧行 / 任何未来漂移）也不会让卖家
      // 页面显示「有效」而后端实际已失效——即不出现「页面显示有效、后端已过期」。
      if (row.status !== 'PENDING_MEETUP') {
        return meetupTokenStatusResponseSchema.parse({
          transactionId: encodePublicId(PUBLIC_ID_PREFIX.transaction, id),
          status: 'NONE',
          consumedAt: null,
          consumedBy: null,
        })
      }
      const tokenRow = await store.findMeetupToken(id)
      if (!tokenRow) {
        return meetupTokenStatusResponseSchema.parse({
          transactionId: encodePublicId(PUBLIC_ID_PREFIX.transaction, id),
          status: 'NONE',
          consumedAt: null,
          consumedBy: null,
        })
      }
      // 状态全部派生，不落列：CONSUMED / ISSUED（#147：终态行已删，无 EXPIRED）。
      return meetupTokenStatusResponseSchema.parse({
        transactionId: encodePublicId(PUBLIC_ID_PREFIX.transaction, id),
        status: tokenRow.consumed_at != null ? 'CONSUMED' : 'ISSUED',
        consumedAt: toIso(tokenRow.consumed_at),
        consumedBy: tokenRow.consumed_by
          ? encodePublicId(PUBLIC_ID_PREFIX.user, tokenRow.consumed_by)
          : null,
      })
    },

    async redeemMeetupToken(userId, id, input) {
      return consumeMeetup(userId, id, { kind: 'qr', presented: input.qrToken })
    },

    async verifyMeetupCode(userId, id, input) {
      return consumeMeetup(userId, id, { kind: 'code', presented: input.code })
    },
  }
}
