import type { NotificationDto } from '@fish/contracts/notifications/schema'
import { RENTAL_MESSAGING_TITLES } from '@fish/contracts/rentals/messaging'
import { RENTAL_REMINDER_TITLES } from '@fish/contracts/rentals/reminders'
import { ApiError } from '../../lib/api-client'
import { disputeResolutionLabel } from '../disputes/meta'

export type NotificationTarget =
  | { kind: 'listing'; listingId: string }
  | { kind: 'wish'; wishId: string }
  /** TX：会话详情（`/messages/:conversationId`），PC 有这一页 */
  | { kind: 'conversation'; conversationId: string }
  /** MODERATION：我的发布（`/mylist`）—— 未通过时原因在那里 */
  | { kind: 'mylist' }
  /** DISPUTE：用户侧争议详情（`/disputes/:disputeId`，本人是当事人） */
  | { kind: 'dispute'; disputeId: string }
  | { kind: 'none' }

/**
 * 点击通知跳到哪。**按 `type` 分流**：payload 里的 `listingId` 不是万能落点 ——
 * TX / MODERATION 的 payload 也带 `listingId`，一律跳商品详情会与文案承诺的落点
 * 打架（TX 的进展在会话里、MODERATION 的原因在「我的发布」），且未通过审核的商品
 * 详情页本身打不开。空字符串不当作有效目标。
 */
export function notificationTarget(item: NotificationDto): NotificationTarget {
  switch (item.type) {
    case 'TX': {
      const conversationId = item.payload.conversationId?.trim()
      return conversationId ? { kind: 'conversation', conversationId } : { kind: 'none' }
    }
    case 'MODERATION':
      return { kind: 'mylist' }
    // ACCOUNT：PC 没有认证页，文案只陈述结果，不给死链接。
    // RENTAL（含 #711 的到期 / 逾期提醒）：PC 侧租赁订单页由 RNT-08 交付，在那之前
    // 一律 `none` —— 指向尚不存在的路由等于给用户一个必然 404 的入口。
    case 'ACCOUNT':
    case 'RENTAL':
    case 'GROWTH':
      return { kind: 'none' }
    case 'MATCH': {
      const listingId = item.payload.listingId?.trim()
      if (listingId) return { kind: 'listing', listingId }
      const wishId = item.payload.wishId?.trim()
      if (wishId) return { kind: 'wish', wishId }
      return { kind: 'none' }
    }
    // DISPUTE（#496）：争议通知的收件人一定是当事人（发起人或被诉方），
    // 用户侧 `/disputes/:disputeId` 已上线，直接落到那条争议的详情。
    // 空字符串不当作有效目标（与其它 kind 同口径）。
    case 'DISPUTE': {
      // #710：租赁争议与交易争议复用同一通知类型，靠 `disputeScope` 分流。
      // PC 尚无租赁争议详情页（端上交付在小程序），因此不给目标 —— 指向不存在的路由
      // 等于给用户一个必然 404 的死入口。文案仍区分「租赁争议」，用户可回小程序处理。
      if (item.payload.disputeScope === 'RENTAL') return { kind: 'none' }
      const disputeId = item.payload.disputeId?.trim()
      return disputeId ? { kind: 'dispute', disputeId } : { kind: 'none' }
    }
  }
}

export function notificationCopy(item: NotificationDto): {
  emoji: string
  title: string
  description: string
} {
  switch (item.type) {
    case 'MATCH':
      return {
        emoji: '🎯',
        title: '许愿有匹配结果',
        description: '找到了一件可能符合你愿望的闲置。',
      }
    // 任务一扩展的三类：文案与 `notificationTarget` 的落点必须一致（见那里的注释）。
    case 'TX':
      return {
        emoji: '🤝',
        title: '交易有新的进展',
        description: txEventCopy(item.payload.event),
      }
    case 'MODERATION':
      /*
       * 落点是 `/mylist`，文案只能说那里**真的**有的东西：PC「我的发布」对未通过的商品
       * 只给一个「审核未通过」标记，既没有未通过原因、也不给编辑入口（`BLOCKED` 的
       * `actionEnabled` / `editEnabled` 都是 `false`）。写「查看原因并编辑重发」会把用户
       * 送到一个什么都没有的页面 —— 小程序端那句成立，是因为那边两样都有。
       *
       * `outcome` 契约里可选（历史行 / 脏 payload 读不到）：缺省或非法值**不能**落进
       * 「未通过」分支，那等于替服务端宣布商品被拒审。只有明确的 `REJECTED` 才这么说。
       */
      switch (item.payload.outcome) {
        case 'APPROVED':
          return { emoji: '✅', title: '商品审核通过', description: '你的闲置已重新上架可见。' }
        case 'REJECTED':
          return {
            emoji: '⚠️',
            title: '商品未通过审核',
            description: '到「我的发布」可以看到这条商品。',
          }
        default:
          return {
            emoji: '🔔',
            title: '商品审核有更新',
            description: '到「我的发布」可以看到这条商品。',
          }
      }
    case 'ACCOUNT':
      // 同 MODERATION：缺省 / 非法 `outcome` 只给中性结果，不谎称认证未通过。
      switch (item.payload.outcome) {
        case 'APPROVED':
          return { emoji: '🎓', title: '校园认证通过', description: '已完成校园认证。' }
        case 'REJECTED':
          return { emoji: '⚠️', title: '校园认证未通过', description: '可以重新提交验证。' }
        default:
          return { emoji: '🔔', title: '认证结果有更新', description: '可以到认证页查看当前状态。' }
      }
    // DISPUTE（#496）：与 `notificationTarget` 一致——落点是那条争议的详情，
    // 已处理时文案带上与详情页同源的结论标签（`disputeResolutionLabel`）。
    case 'RENTAL':
      // #711：到期 / 逾期提醒与订单里程碑分开 —— 提醒没有 `rentalEvent`。
      if (item.payload.rentalReminder) {
        return {
          emoji: item.payload.rentalReminder === 'RETURN_OVERDUE' ? '⏰' : '📅',
          title: RENTAL_REMINDER_TITLES[item.payload.rentalReminder],
          description:
            item.payload.rentalReminder === 'RETURN_OVERDUE'
              ? '租期已过，请尽快与对方确认归还。'
              : '今天是约定归还日，请与对方确认归还。',
        }
      }
      return {
        emoji: '🔔',
        title: item.payload.rentalEvent
          ? RENTAL_MESSAGING_TITLES[item.payload.rentalEvent]
          : '租赁订单有更新',
        description: '',
      }
    case 'DISPUTE':
      // #710：租赁争议文案与交易争议分开（否则租赁争议显示成「交易争议」）。
      if (item.payload.disputeScope === 'RENTAL') {
        return {
          emoji: '⚖️',
          title: '租赁争议有更新',
          description: disputeEventCopy(item.payload.disputeEvent, item.payload.resolution),
        }
      }
      return {
        emoji: '⚖️',
        title: '交易争议有更新',
        description: disputeEventCopy(item.payload.disputeEvent, item.payload.resolution),
      }
    case 'GROWTH':
      return {
        emoji: '🏅',
        title: item.payload.growthEvent === 'TIER_UP' ? '校园通行证升级' : '成长进度有更新',
        description:
          item.payload.growthEvent === 'TIER_UP' && item.payload.toTier !== undefined
            ? `已升级至 LV.${item.payload.toTier}。`
            : '你的成长进度有更新。',
      }
  }
}

/**
 * 争议通知一句话。`disputeEvent` 缺席（历史行 / 脏 payload）时退回不含事件信息的通用句，
 * 与 `txEventCopy` 同一姿态——不编一个可能不对的进展。
 *
 * `RESOLVED` 带上与争议详情页**同源**的结论标签（`features/disputes/meta.ts`）：
 * 用户侧票面（#496）已交付详情页，通知不能只说「已处理」却把结论藏起来；
 * `resolution` 缺席（历史行 / 脏 payload）时仍退回中性句，不编结论。
 */
function disputeEventCopy(
  event: NotificationDto['payload']['disputeEvent'],
  resolution: NotificationDto['payload']['resolution'],
): string {
  switch (event) {
    case 'FILED':
      return '对方就这笔交易发起了争议。'
    case 'WITHDRAWN':
      return '对方撤回了这笔交易的争议。'
    case 'RESOLVED': {
      const label = disputeResolutionLabel(resolution ?? null)
      return label === null ? '争议已处理，该结论为最终结论。' : `争议已处理，结论：${label}。`
    }
    default:
      return '这笔交易的争议状态有变化。'
  }
}

/**
 * TX 一行里说给**收件人**听的那句。收件人由产生点决定（契约注释），事件本身即视角：
 * `PROPOSED` 只发卖家、`ACCEPTED` / `REJECTED` 只发买家、`CONFIRMED` / `COMPLETED` /
 * `CANCELLED` 只发对方 —— 所以按事件写死措辞是安全的，不需要再区分角色。
 *
 * 六种事件各给一句：`event` 缺席（历史行 / 脏 payload）时退回不含事件信息的通用句，
 * 而不是留空行或编一个可能不对的进展。
 */
function txEventCopy(event: NotificationDto['payload']['event']): string {
  switch (event) {
    case 'PROPOSED':
      return '买家发起了交易确认，等你接受。'
    case 'ACCEPTED':
      return '卖家接受了你的交易确认，去安排面交吧。'
    case 'REJECTED':
      return '卖家拒绝了你的交易确认。'
    case 'CONFIRMED':
      return '对方已确认面交，等你确认。'
    case 'COMPLETED':
      return '交易已完成。'
    case 'CANCELLED':
      return '交易已取消。'
    default:
      return '打开会话查看这笔交易的当前状态。'
  }
}

export function notificationReadErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === 'NOTIFICATION_NOT_FOUND') {
    return '通知不存在或已失效'
  }
  return '标记已读失败，请重试'
}

export function notificationTargetErrorMessage(target: NotificationTarget): string | null {
  switch (target.kind) {
    case 'listing':
      return '目标商品已不存在，已留在通知列表'
    case 'wish':
      // `/wish/$wishId` 已上线（#446）；这句只在「预检发现愿望已删/不可见」时出现。
      return '该愿望不存在或不可见，已留在通知列表'
    case 'conversation':
    case 'mylist':
    // `/disputes/:disputeId` 是静态路由，没有「目标不存在」的预检；收件人必然是当事人
    // （通知由服务端只发给双方），点进去是详情或该条的 404 空态。
    case 'dispute':
    case 'none':
      return null
  }
}
