/**
 * 「从我的发布进出物页」的一次性交接位。
 *
 * 为什么需要它：编辑目标塞不进 query（沿用既有导航约定），所以交接目标不走 URL，
 * 只走一次性的模块级交接：
 *
 * ```
 * 我的发布页：requestSellEdit(id) → Taro.navigateTo('/pages/sell/index')
 * 出物页：    useDidShow 里 takeSellHandoff() → 取到就进编辑模式
 * ```
 *
 * #733 之后「再次上架 / 重新上架」直接调服务端 `POST /listings/:id/relist`，不再预填出物页，
 * 因此这里只剩编辑一种模式。
 *
 * **取一次就失效**（`takeSellHandoff` 立即清空）是刻意的：否则用户之后再从底栏点「出物」
 * 会莫名其妙又进上一次的编辑态，把「新建」和「改某一件」搅在一起。
 */
export type SellHandoff = { kind: 'edit'; listingId: string }

let pending: SellHandoff | null = null

/** 我的发布页调用：请求出物页进入这条商品的编辑态 */
export function requestSellEdit(listingId: string): void {
  pending = { kind: 'edit', listingId }
}

/** 出物页调用：取走并清空待取交接；没有则返回 `null` */
export function takeSellHandoff(): SellHandoff | null {
  const handoff = pending
  pending = null
  return handoff
}
