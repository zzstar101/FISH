/**
 * 交易域 API（#114 与 #70 的联调层）。
 *
 * `/transactions` 整条挂在 `requireAuth` 之下，必须登录。面交码（meetup token）
 * 的路径常量与响应形状都冻结在 `@fish/contracts/transactions`：
 * - 取码是**卖家**的端点（#176 起幂等「确保并读取」：同一笔交易恒返回**同一枚**
 *   明文码与 qrPayload，重复调用不换码、不改 `issuedAt`，只清零失败计数与锁定；
 *   买家调用 403）；
 * - 核销是**买家**的端点（redeem 出示 QR token / verify-code 出示 6 位码），
 *   成功响应的 `nextAction` 固定为 `CONFIRM_DELIVERY` —— 由客户端接着调 confirm；
 * - 扫码页交付的 QR 原文由契约包 `meetup-qr` 解析（transactionId + token），
 *   meetup 页据此调 redeem；6 位码只在面交页输入，走 verify-code。
 */

import { type MessageDto, messageDtoSchema } from '@fish/contracts/chat/schema'
import { TRANSACTION_REVIEW_ROUTES } from '@fish/contracts/transaction-reviews/routes'
import {
  type TransactionReview,
  type TransactionReviewCreateInput,
  TransactionReviewDeleteResponseSchema,
  type TransactionReviewResponse,
  TransactionReviewResponseSchema,
  type TransactionReviewsResponse,
  TransactionReviewsResponseSchema,
} from '@fish/contracts/transaction-reviews/schema'
import { TRANSACTION_ROUTES } from '@fish/contracts/transactions/routes'
import {
  type MeetupTokenResponse,
  type MeetupTokenStatusResponse,
  type MeetupVerificationResponse,
  meetupTokenResponseSchema,
  meetupTokenStatusResponseSchema,
  meetupVerificationResponseSchema,
  type TransactionDto,
  type TransactionListResponse,
  type TransactionRole,
  type TransactionStatus,
  transactionDtoSchema,
  transactionListResponseSchema,
} from '@fish/contracts/transactions/schema'
import { listSnapshots } from '@/features/list-snapshots'
import { apiRequest, isApiError } from '@/lib/request'

/** 列表单页上限。契约 `transactionListQuerySchema.limit` 的上限是 50，超了被 422 拒掉。 */
const PAGE_SIZE = 50

/**
 * 翻页硬上限。契约刻意不给 `total` / `hasMore`（见 `transactionListQuerySchema` 的说明），
 * 所以订单页的「共 N 笔」与筛选计数只能靠**把整份列表取完**才算得准；这个上限只用来兜住
 * 「服务端一直回同一个 cursor」这类 bug，不让页面卡在无限循环里（正常用户的交易量远小于它）。
 */
const MAX_PAGES = 10

export type TransactionListPage = {
  items: TransactionDto[]
  /**
   * 列表**不完整**。两种成因：翻页到 `MAX_PAGES` 上限，或服务端游标没有前进（见下）。
   * 调用方不能拿它的长度当总数 —— 页面据此不显示由总数派生的那几处文案。
   */
  truncated: boolean
}

/** 取一页交易（游标分页）。`cursor` 是不透明串，只能原样回传上一页的 `nextCursor`。 */
export async function fetchTransactions(
  args: { role?: TransactionRole; status?: TransactionStatus; cursor?: string } = {},
): Promise<TransactionListResponse> {
  const payload = await apiRequest(TRANSACTION_ROUTES.base, {
    query: { role: args.role, status: args.status, limit: PAGE_SIZE, cursor: args.cursor },
  })
  return transactionListResponseSchema.parse(payload)
}

/** `fetchAllTransactions` 的可选过滤：只取某个状态的交易 */
export type FetchAllTransactionsOptions = { status?: TransactionStatus }

/**
 * 取完某个视角下的全部交易（游标翻页）。
 *
 * 为什么一次取完而不是做无限滚动：订单页的统计行、筛选胶囊计数、区块标题与「已经到底了」
 * 全是**派生值**，只有拿到完整集合才诚实。契约没有 `total`，服务端的 `status` 只能单值过滤，
 * 所以「分四次请求去凑计数」反而更糟（四次请求之间还会出现自相矛盾的中间态）。
 *
 * `options.status`：相机页浮层只认「待面交」，带上它才不会被前面几百笔已完成挤掉
 * `MAX_PAGES` 窗口（#674 审查 7）。订单页不传，照旧取全部。
 */
export async function fetchAllTransactions(
  role: TransactionRole,
  options: FetchAllTransactionsOptions = {},
): Promise<TransactionListPage> {
  const items: TransactionDto[] = []
  let cursor: string | undefined

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await fetchTransactions({ role, status: options.status, cursor })
    const next = result.nextCursor

    // 游标没前进 = 服务端在重复给同一页。此时**不能收下这一页**：它与上一页是同一批数据，
    // 收下会让列表翻倍、`key` 重复，还会让 `truncated: false` 把「重复的完整」当成真的完整。
    // 按「列表不完整」返回，页面就不会拿它的长度当总数（`MAX_PAGES` 耗尽那条路径同理）。
    if (next !== null && next === cursor) return { items, truncated: true }

    items.push(...result.items)
    if (next === null) return { items, truncated: false }
    cursor = next
  }

  return { items, truncated: true }
}

export async function fetchTransaction(id: string): Promise<TransactionDto> {
  const payload = await apiRequest(TRANSACTION_ROUTES.detail(id))
  return transactionDtoSchema.parse(payload)
}

/**
 * 卖家取码（#176 起是幂等「确保并读取」）：同一笔交易恒返回同一枚 `code` / `qrPayload`，
 * 重复调用**不换码**、不改 `issuedAt`；每次调用清零失败计数与锁定（卖家专属的解锁路径，
 * 码值不变）。买家调用仍 403 `MEETUP_TOKEN_NOT_ALLOWED`。
 */
export async function issueMeetupToken(id: string): Promise<MeetupTokenResponse> {
  const payload = await apiRequest(TRANSACTION_ROUTES.issueMeetupToken(id), { method: 'POST' })
  return meetupTokenResponseSchema.parse(payload)
}

/** 当前面交凭证状态（无明文；NONE 表示还没有取过码）。 */
export async function fetchMeetupTokenStatus(id: string): Promise<MeetupTokenStatusResponse> {
  const payload = await apiRequest(TRANSACTION_ROUTES.meetupTokenStatus(id))
  return meetupTokenStatusResponseSchema.parse(payload)
}

/** 买家出示二维码核销（qrToken 是 payload `t` 参数的原始 token）。 */
export async function redeemMeetupToken(
  id: string,
  qrToken: string,
): Promise<MeetupVerificationResponse> {
  const payload = await apiRequest(TRANSACTION_ROUTES.redeemMeetupToken(id), {
    method: 'POST',
    body: { qrToken },
  })
  return meetupVerificationResponseSchema.parse(payload)
}

/** 买家手动输入 6 位码核销。 */
export async function verifyMeetupCode(
  id: string,
  code: string,
): Promise<MeetupVerificationResponse> {
  const payload = await apiRequest(TRANSACTION_ROUTES.verifyMeetupCode(id), {
    method: 'POST',
    body: { code },
  })
  return meetupVerificationResponseSchema.parse(payload)
}

/** 双方确认面交（核销成功后的 nextAction；幂等，第二侧确认触发 COMPLETED + 商品 SOLD）。 */
export async function confirmTransaction(id: string): Promise<TransactionDto> {
  const finish = listSnapshots.startMutation(['buyer', 'seller', 'favorites'])
  try {
    const payload = await apiRequest(TRANSACTION_ROUTES.confirm(id), { method: 'POST' })
    return transactionDtoSchema.parse(payload)
  } finally {
    finish()
  }
}

/*
 * ---- 卖家对买家提案的回应（「我的发布」的待确认行用；Web 会话页同一对端点） ----
 *
 * 这一对端点的**响应形状不同**，必须分别在解析处收口：
 * 拒绝只往会话写一条 `tx.rejected` SYSTEM 消息，响应体是 `MessageDto`；
 * 接受是唯一创建交易行的端点，响应体是 `TransactionDto`。
 *
 * 两者的响应都**不是**商品状态：商品在提案阶段一直是 `ACTIVE`（`propose` 不落表、不改商品），
 * 由**接受**这一步把它置 `RESERVED`。所以调用方拿到的结论要按这个顺序读：拒绝之后这件商品
 * 仍在售；接受之后才进「待面交」。
 */

/** 卖家拒绝提案（`POST /transactions/proposals/reject`）：会话里写入 `tx.rejected` SYSTEM 消息。 */
export async function rejectProposal(conversationId: string): Promise<MessageDto> {
  const payload = await apiRequest(TRANSACTION_ROUTES.reject, {
    method: 'POST',
    body: { conversationId },
  })
  return messageDtoSchema.parse(payload)
}

/**
 * 卖家接受提案并创建交易（`POST /transactions`，201 `TransactionDto`）。
 *
 * `amountCents` 必须由调用方把**提案那条消息里的金额**原样带回来：提案不落库，
 * 服务端无处可读（契约 `transactionAcceptInputSchema` 的注释）。
 *
 * 重试口径（契约冻结，别按直觉改成幂等）：响应丢失后重试可能收到 409
 * `LISTING_NOT_ACTIVE` —— 那是「商品已不是 ACTIVE」（并发买家赢了 / 已接受过），
 * 不代表这次操作失败，调用方应以会话内 `tx.accepted` 或订单列表为准。
 */
export async function acceptTransaction(
  conversationId: string,
  amountCents: number,
): Promise<TransactionDto> {
  const finish = listSnapshots.startMutation(['buyer', 'seller', 'favorites'])
  try {
    const payload = await apiRequest(TRANSACTION_ROUTES.accept, {
      method: 'POST',
      body: { conversationId, amountCents },
    })
    return transactionDtoSchema.parse(payload)
  } finally {
    finish()
  }
}

/*
 * ---- 取消交易（订单卡的写路径） ----
 */

/**
 * 取消交易（`POST /transactions/:id/cancel`，双方都可调）。幂等：对已 `CANCELLED`
 * 的重复取消返回现状（200）；`COMPLETED` 上 409 `TRANSACTION_NOT_IN_PENDING`。
 */
export async function cancelTransaction(id: string): Promise<TransactionDto> {
  const finish = listSnapshots.startMutation(['buyer', 'seller', 'favorites'])
  try {
    const payload = await apiRequest(TRANSACTION_ROUTES.cancel(id), { method: 'POST' })
    return transactionDtoSchema.parse(payload)
  } finally {
    finish()
  }
}

/*
 * ---- 交易评价边（#195 PR2：`/transactions/:id/review`，GET 读 / POST 建 / DELETE 删） ----
 *
 * 资源身份是 (transaction_id, author_id)，本人一笔最多一条，端上不必记住评价行的 id。
 * 仅 `COMPLETED` 交易可评（409 `TRANSACTION_NOT_COMPLETED`）；重复提交 409
 * `TRANSACTION_REVIEW_EXISTS`（POST 不静默吞）；评价不可修改、本人可物理删除（幂等）。
 */

/** 读我在一笔交易下的评价。没有时 404 `REVIEW_NOT_FOUND`（调用方按 `ApiError.code` 分支）。 */
export async function fetchMyTransactionReview(id: string): Promise<TransactionReview> {
  const payload = await apiRequest(TRANSACTION_REVIEW_ROUTES.reviewEdge(id))
  return TransactionReviewResponseSchema.parse(payload)
}

/** 创建我的评价（201）。重复评价 409 —— 不做本地「已评过」的猜测，以服务端为准。 */
export async function createTransactionReview(
  id: string,
  input: TransactionReviewCreateInput,
): Promise<TransactionReviewResponse> {
  const payload = await apiRequest(TRANSACTION_REVIEW_ROUTES.reviewEdge(id), {
    method: 'POST',
    body: input,
  })
  return TransactionReviewResponseSchema.parse(payload)
}

/** 删除我的评价。幂等：返回本次实际删除行数（0 = 本来就没有）。 */
export async function deleteMyTransactionReview(id: string): Promise<number> {
  const payload = await apiRequest(TRANSACTION_REVIEW_ROUTES.reviewEdge(id), { method: 'DELETE' })
  return TransactionReviewDeleteResponseSchema.parse(payload).deleted
}

/**
 * 读一笔交易的**两方**评价（`GET /transactions/:id/reviews`，面交页完成态的对账块用）。
 * 至多两行（buyer / seller 各一），不分页；作者身份由每行的 `authorRole` 承载。
 */
export async function fetchTransactionReviews(id: string): Promise<TransactionReviewsResponse> {
  const payload = await apiRequest(TRANSACTION_REVIEW_ROUTES.ofTransaction(id))
  return TransactionReviewsResponseSchema.parse(payload)
}

/*
 * ---- 买家发起提案（详情页「立即购买」确认弹层用；与上面卖家半边同一对端点） ----
 *
 * `POST /transactions/proposals` 往会话写一条 `tx.proposal` SYSTEM 消息，响应体就是那条
 * 消息（与 `rejectProposal` 同形状）。商品在提案阶段仍是 `ACTIVE` —— 提案**不是商品状态**：
 * 只有卖家接受（`acceptTransaction`）才创建交易行并把商品置 `RESERVED`。
 *
 * `amountCents` **必须等于该商品的挂价**（#676：改价权归卖家，免费送恒 0）；服务端拿
 * `listings.price_cents` 比对，不等即 `422 PROPOSAL_AMOUNT_MISMATCH` 拒绝。提案本身不落金额，
 * 卖家接受时仍以请求体重传的值为准（契约 `transactionAcceptInputSchema` 注释同源）。
 * 服务端允许重复提案（不会为同一会话产生两笔有效交易，只是会话里多一条提案）；
 * 小程序详情页的 `buyRequested` 只是**本页内存标记**（不落库），重进页面即复位、
 * 可再次发起——所以确认一次后进「待店家确认」终态只是**页面跳转后的自然结果**，
 * 不是服务端限制，也不是「重复提案暂无入口」（PC 站的入口同样不受限）。
 */

/** 买家发起交易确认（`POST /transactions/proposals`）。 */
export async function proposeTransaction(
  conversationId: string,
  amountCents: number,
): Promise<MessageDto> {
  const payload = await apiRequest(TRANSACTION_ROUTES.proposals, {
    method: 'POST',
    body: { conversationId, amountCents },
  })
  return messageDtoSchema.parse(payload)
}

/**
 * 发起交易确认失败的展示文案（口径与 PC 站 `describeProposeFailure` 一致）。
 *
 * 两种**状态漂移**都标 `refresh: true`，页面必须重新取详情，而不是把过期页面留在原地：
 * `LISTING_NOT_ACTIVE`（被他人拍下或已下架）与 `PROPOSAL_AMOUNT_MISMATCH`
 * （#676：服务端强制提案金额等于挂价，卖家改过价就会撞上 —— 弹层里展示的挂价已经旧了）。
 */
export function describeProposeFailure(error: unknown): { message: string; refresh: boolean } {
  if (isApiError(error)) {
    if (error.code === 'LISTING_NOT_ACTIVE') {
      return { message: '商品已不在售，可能已被他人拍下', refresh: true }
    }
    if (error.code === 'PROPOSAL_AMOUNT_MISMATCH') {
      return { message: '卖家已更新挂价，请按最新挂价重新确认', refresh: true }
    }
    if (error.code === 'NOT_CONVERSATION_BUYER') {
      return { message: '只有买家可以发起交易确认', refresh: false }
    }
    if (error.code === 'CONVERSATION_NOT_FOUND') {
      return { message: '会话不存在或不可访问', refresh: false }
    }
    if (error.code === 'VALIDATION_FAILED') {
      return { message: '金额不合法，请核对后重试', refresh: false }
    }
    return { message: error.message, refresh: false }
  }
  return { message: '发起交易确认失败，请重试', refresh: false }
}
