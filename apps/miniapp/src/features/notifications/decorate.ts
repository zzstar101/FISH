/**
 * 通知的展示层组装（文案 / 跳转目标 / tone）：**零 fixture 依赖**的生产模块。
 *
 * 为什么从 `mock/api.ts` 挪出来：真实接口的**成功路径**也要用它
 * （`features/fetchers.ts` 的 `loadNotifications`），留在 `@/mock/api` 会让整包
 * fixture 被静态拖进生产包的模块图。这里把「拿 listingId 查商品标题」的能力做成
 * 显式参数 `resolve`，本文件不 import 任何 `@/mock/*` 的运行期值。
 *
 * 通知文案 / 跳转目标由前端按 `type` + `payload` 组装（#23：服务端不存文案）。
 *
 * 放在数据层而不是页面里：改文案不用碰 UI；换真实接口时把 title/description
 * 从服务端替进来即可。目标商品已删除/下架时退回愿望页，而不是给一个点不动的死入口。
 *
 * `resolve` 是「拿 listingId 查商品标题」的能力：fixture 场景由 `@/mock/api` 传
 * `findListing`，**真实接口的数据必须显式传 `null`**，原因见 `decorateNotifications`
 * 的注释。
 */
import type { NotificationDto } from '@fish/contracts/notifications/schema'
import { RENTAL_MESSAGING_TITLES } from '@fish/contracts/rentals/messaging'
import { RENTAL_REMINDER_TITLES } from '@fish/contracts/rentals/reminders'
import { formatAmount } from '@/lib/money'
import type { MockListing, MockNotification } from '@/mock/types'

function decorateNotification(
  item: NotificationDto,
  resolve: ((listingId: string) => MockListing | undefined) | null,
): MockNotification {
  if (item.type === 'MATCH') {
    const listingId = item.payload.listingId
    const listing = listingId && resolve ? resolve(listingId) : undefined
    const wishId = item.payload.wishId

    // 没有查询能力时（真实接口）只能给通用文案 + 原地板的跳转目标。
    // 不能因为「查不到标题」就说「已被下架」—— 那是把「不知道」说成了「不存在」。
    if (!resolve) {
      return {
        ...item,
        title: '有新的匹配',
        description: '',
        tone: 'mint',
        target: listingId
          ? { kind: 'listing', listingId }
          : wishId
            ? { kind: 'wish', wishId }
            : null,
      }
    }

    return {
      ...item,
      title: listing ? '你要的闲置出现了' : '有新的匹配',
      description: listing
        ? `${listing.title} · ¥${formatAmount(listing.priceCents)}`
        : '这条匹配对应的商品已经被下架了',
      tone: listing ? 'mint' : 'warn',
      target:
        listing && listingId
          ? { kind: 'listing', listingId }
          : wishId
            ? { kind: 'wish', wishId }
            : null,
    }
  }
  // 契约 P0 只有 MATCH；#14 扩 type 时在这里加分支，页面不用动。
  if (item.type === 'TX') {
    // 收件人由产生点决定（契约注释）：事件即隐含视角，文案按事件写死对谁说。
    const conversationId = item.payload.conversationId
    return {
      ...item,
      title: '交易进展',
      description:
        item.payload.event === 'PROPOSED'
          ? '买家发起了交易确认，等你接受'
          : item.payload.event === 'ACCEPTED'
            ? '卖家接受了你的交易确认，去安排面交吧'
            : item.payload.event === 'REJECTED'
              ? '卖家拒绝了你的交易确认'
              : item.payload.event === 'CONFIRMED'
                ? '对方已确认面交，等你确认'
                : item.payload.event === 'COMPLETED'
                  ? '交易已完成'
                  : item.payload.event === 'CANCELLED'
                    ? '交易已取消'
                    : '',
      tone:
        item.payload.event === 'ACCEPTED' || item.payload.event === 'COMPLETED' ? 'mint' : 'warn',
      /**
       * #520：`PROPOSED` 是「等你处理」的入口语义 —— 提案不落表（永远没有 transactionId），
       * 订阅消息/通知落「我的发布」待确认段：那张卡上买家 / 时间 / 金额与「同意 / 拒绝」都在。
       * 其余事件是交易行状态的进展，仍落会话（会话页顶部状态条与进度气泡按交易行渲染，
       * #551 / #613）。
       */
      target:
        item.payload.event === 'PROPOSED'
          ? { kind: 'mylist', segment: 'pending' }
          : conversationId
            ? { kind: 'conversation', conversationId }
            : null,
    }
  }
  if (item.type === 'MODERATION') {
    // 审核结果：跳「我的发布」看详情（Owner 口径：MODERATION → 我的发布）。
    // `outcome` 在契约里是**可选**的（历史行 / 脏 payload 读不到：见
    // `notifications/schema.ts` 的 `notificationOutcomeSchema`）。缺省或非法值
    // **绝不能**落进「未通过」分支 —— 那等于替服务端宣布商品被拒审。三态处理：
    // 只有明确的 `REJECTED` 才说未通过，读到什么都认不出来时给中性文案。
    const outcome = item.payload.outcome
    const approved = outcome === 'APPROVED'
    const rejected = outcome === 'REJECTED'
    return {
      ...item,
      title: approved ? '商品审核通过' : rejected ? '商品未通过审核' : '商品审核有更新',
      description: approved
        ? '你的闲置已重新上架可见'
        : rejected
          ? '到「我的发布」查看原因并编辑重发'
          : '到「我的发布」查看这条商品的当前状态',
      tone: approved ? 'mint' : 'warn',
      target: { kind: 'mylist' },
    }
  }
  if (item.type === 'ACCOUNT') {
    // 同 MODERATION：缺省 / 非法 `outcome` 不得渲染成「未通过」，只给中性结果文案。
    const outcome = item.payload.outcome
    const approved = outcome === 'APPROVED'
    const rejected = outcome === 'REJECTED'
    return {
      ...item,
      title: item.payload.subject === 'VERIFICATION' ? '校园认证' : '账号通知',
      description: approved
        ? '校园认证通过，享受认证用户权益'
        : rejected
          ? '校园认证未通过，可重新验证'
          : '认证结果有更新，可到认证页查看',
      tone: approved ? 'mint' : 'warn',
      target: item.payload.subject === 'VERIFICATION' ? { kind: 'verify' } : null,
    }
  }
  if (item.type === 'DISPUTE') {
    /*
     * 争议进展（#465 交易争议 / #710 租赁争议）：两者复用同一 `DISPUTE` 类型与事件值域，
     * 但**文案与落点不同**。`disputeScope === 'RENTAL'` 时走租赁分支 —— 否则租赁争议会
     * 显示成「交易争议有更新」且 `target` 为 null（点不动），这是 #710 审查 P1-1。
     */
    if (item.payload.disputeScope === 'RENTAL') {
      const rentalDisputeId = item.payload.rentalDisputeId
      return {
        ...item,
        title: '租赁争议有更新',
        description:
          item.payload.disputeEvent === 'FILED'
            ? '对方就这件租赁发起了争议'
            : item.payload.disputeEvent === 'WITHDRAWN'
              ? '对方撤回了这件租赁的争议'
              : item.payload.disputeEvent === 'RESOLVED'
                ? '租赁争议已处理，该结论为最终结论'
                : '这件租赁的争议状态有变化',
        tone: item.payload.disputeEvent === 'RESOLVED' ? 'mint' : 'warn',
        target: rentalDisputeId === undefined ? null : { kind: 'rentalDispute', rentalDisputeId },
      }
    }
    // `disputeId` 缺失（历史通知或契约可选）时不给 target：点不动的入口比没有入口更糟。
    const disputeId = item.payload.disputeId
    return {
      ...item,
      title: '交易争议有更新',
      description:
        item.payload.disputeEvent === 'FILED'
          ? '对方就这笔交易发起了争议'
          : item.payload.disputeEvent === 'WITHDRAWN'
            ? '对方撤回了这笔交易的争议'
            : item.payload.disputeEvent === 'RESOLVED'
              ? '争议已处理，该结论为最终结论'
              : '这笔交易的争议状态有变化',
      tone: item.payload.disputeEvent === 'RESOLVED' ? 'mint' : 'warn',
      target: disputeId === undefined ? null : { kind: 'dispute', disputeId },
    }
  }
  if (item.type === 'RENTAL') {
    const { rentalOrderId, rentalEvent, rentalReminder } = item.payload
    // #711：到期 / 逾期提醒**没有**对应的 `rentalEvent`（提醒不改订单状态）。先判它，
    // 否则提醒会落进「租赁订单有更新」这个泛指文案里，用户看不出该做什么。
    if (rentalReminder) {
      return {
        ...item,
        title: RENTAL_REMINDER_TITLES[rentalReminder],
        description:
          rentalReminder === 'RETURN_OVERDUE'
            ? '租期已过，请尽快与对方确认归还'
            : '今天是约定归还日，请与对方确认归还',
        tone: rentalReminder === 'RETURN_OVERDUE' ? 'warn' : 'mint',
        target: rentalOrderId ? { kind: 'rentalOrder', orderId: rentalOrderId } : null,
      }
    }
    return {
      ...item,
      title: rentalEvent ? RENTAL_MESSAGING_TITLES[rentalEvent] : '租赁订单有更新',
      description:
        rentalEvent === 'PICKUP_BLOCKED'
          ? '本单预约仍有效，物品归还后可重试'
          : '打开订单查看当前进度',
      tone: rentalEvent === 'PICKUP_BLOCKED' ? 'warn' : 'mint',
      target: rentalOrderId ? { kind: 'rentalOrder', orderId: rentalOrderId } : null,
    }
  }
  if (item.type === 'GROWTH') {
    const tierUp = item.payload.growthEvent === 'TIER_UP'
    return {
      ...item,
      title: tierUp ? '校园通行证升级' : '成长进度有更新',
      description:
        tierUp && item.payload.toTier !== undefined
          ? `已升级至 LV.${item.payload.toTier}`
          : '查看成长中心了解最新进度',
      tone: tierUp ? 'mint' : 'warn',
      target: { kind: 'growth' },
    }
  }
  return { ...item, title: '新通知', description: '', tone: 'warn', target: null }
}

/**
 * 给一批通知补上文案与跳转目标。
 *
 * `resolve` 传函数时按 listingId 回查商品标题（演示 / 回退路径）；传 `null` 表示
 * 「确实没有查询能力」（真实接口路径）—— 此时只给通用文案并保留由 `payload`
 * 推出的跳转目标，**不谎称商品已下架**。
 * 这样「接真接口」与「退 mock」两条路都不会把「查不到」渲染成「不存在」。
 */
export function decorateNotifications(
  items: NotificationDto[],
  resolve: ((listingId: string) => MockListing | undefined) | null,
): MockNotification[] {
  return items.map((item) => decorateNotification(item, resolve))
}
