import { describe, expect, test } from 'bun:test'
import type { NotificationDto } from '@fish/contracts/notifications/schema'
import { ApiError } from '../../lib/api-client'
import {
  notificationCopy,
  notificationReadErrorMessage,
  notificationTarget,
  notificationTargetErrorMessage,
} from './notification-view'

function item(
  payload: NotificationDto['payload'],
  type: NotificationDto['type'] = 'MATCH',
): NotificationDto {
  return {
    id: 'n1',
    type,
    payload,
    readAt: null,
    createdAt: '2026-09-26T00:00:00.000Z',
  }
}

describe('notification view', () => {
  test('MATCH prioritizes a listing target and falls back to a wish target', () => {
    expect(notificationTarget(item({ listingId: 'l1', wishId: 'w1' }))).toEqual({
      kind: 'listing',
      listingId: 'l1',
    })
    expect(notificationTarget(item({ wishId: 'w1' }))).toEqual({ kind: 'wish', wishId: 'w1' })
    expect(notificationTarget(item({ matchId: 'm1' }))).toEqual({ kind: 'none' })
  })

  /*
   * payload 里的 `listingId` 不是万能落点：TX / MODERATION 的 payload 也带它
   * （见 `apps/api/src/app.ts` 与 `moderation/store.ts` 的写入），一律跳商品详情会与
   * 文案承诺的落点打架，且未通过审核的商品详情页本身打不开。
   */
  test('TX 跳会话、MODERATION 跳我的发布，都不按 payload 的 listingId 跳商品', () => {
    expect(notificationTarget(item({ listingId: 'l1', conversationId: 'c1' }, 'TX'))).toEqual({
      kind: 'conversation',
      conversationId: 'c1',
    })
    // TX 缺 conversationId（历史行 / 脏 payload）：不跳，而不是拿 listingId 凑
    expect(notificationTarget(item({ listingId: 'l1' }, 'TX'))).toEqual({ kind: 'none' })
    expect(
      notificationTarget(item({ listingId: 'l1', outcome: 'REJECTED' }, 'MODERATION')),
    ).toEqual({ kind: 'mylist' })
    // ACCOUNT：PC 没有认证页，不给死链接
    expect(
      notificationTarget(item({ subject: 'VERIFICATION', outcome: 'APPROVED' }, 'ACCOUNT')),
    ).toEqual({ kind: 'none' })
  })

  test('renders MATCH copy and keeps fallback messages explicit', () => {
    expect(notificationCopy(item({ matchId: 'm1' }))).toEqual({
      emoji: '🎯',
      title: '许愿有匹配结果',
      description: '找到了一件可能符合你愿望的闲置。',
    })
    expect(
      notificationReadErrorMessage(new ApiError('NOTIFICATION_NOT_FOUND', 404, '通知不存在')),
    ).toBe('通知不存在或已失效')
    expect(notificationReadErrorMessage(new Error('network'))).toBe('标记已读失败，请重试')
    // `/wish/$wishId` 上线后（#446），wish 文案只在「预检发现目标不可见」时出现
    expect(notificationTargetErrorMessage({ kind: 'wish', wishId: 'w1' })).toBe(
      '该愿望不存在或不可见，已留在通知列表',
    )
    // 会话 / 我的发布是静态路由，没有「目标不存在」这一说
    expect(
      notificationTargetErrorMessage({ kind: 'conversation', conversationId: 'c1' }),
    ).toBeNull()
    expect(notificationTargetErrorMessage({ kind: 'mylist' })).toBeNull()
  })

  test('renders the three new types instead of an unknown-type fallback', () => {
    expect(notificationCopy(item({ event: 'PROPOSED' }, 'TX'))).toEqual({
      emoji: '🤝',
      title: '交易有新的进展',
      description: '买家发起了交易确认，等你接受。',
    })
    expect(notificationCopy(item({ listingId: 'l1', outcome: 'APPROVED' }, 'MODERATION'))).toEqual({
      emoji: '✅',
      title: '商品审核通过',
      description: '你的闲置已重新上架可见。',
    })
    expect(notificationCopy(item({ outcome: 'REJECTED' }, 'MODERATION')).title).toBe(
      '商品未通过审核',
    )
    expect(
      notificationCopy(item({ subject: 'VERIFICATION', outcome: 'APPROVED' }, 'ACCOUNT')),
    ).toEqual({ emoji: '🎓', title: '校园认证通过', description: '已完成校园认证。' })
    expect(
      notificationCopy(item({ growthEvent: 'TIER_UP', fromTier: 2, toTier: 3 }, 'GROWTH')),
    ).toEqual({ emoji: '🏅', title: '校园通行证升级', description: '已升级至 LV.3。' })
    expect(notificationTarget(item({ growthEvent: 'TIER_UP' }, 'GROWTH'))).toEqual({ kind: 'none' })
  })

  /*
   * `outcome` 在契约里是**可选**字段（历史行 / 脏 payload 读不到）。只有明确的
   * `REJECTED` 才允许说「未通过」—— 否则缺省值会被渲染成一次并不存在的拒审。
   */
  test('outcome 缺席时不渲染成「未通过」', () => {
    expect(notificationCopy(item({ listingId: 'l1' }, 'MODERATION')).title).toBe('商品审核有更新')
    expect(notificationCopy(item({ listingId: 'l1' }, 'MODERATION')).description).toContain(
      '我的发布',
    )
    expect(notificationCopy(item({ subject: 'VERIFICATION' }, 'ACCOUNT')).title).toBe(
      '认证结果有更新',
    )
  })

  /*
   * TX 的 `event` 是「谁在什么时候学到什么」的唯一信息源：不说事件的话，六种进展
   * （等接受 / 已接受 / 被拒 / 对方已确认 / 已完成 / 已取消）在列表上长得一模一样。
   * `event` 缺席（历史行 / 脏 payload）时退回不含事件信息的通用句，不留空行。
   */
  test('TX 按 event 给不同措辞，事件缺席时退回通用句', () => {
    const descriptionOf = (event: NotificationDto['payload']['event']) =>
      notificationCopy(item({ listingId: 'l1', conversationId: 'c1', event }, 'TX')).description

    expect(descriptionOf('ACCEPTED')).toBe('卖家接受了你的交易确认，去安排面交吧。')
    expect(descriptionOf('REJECTED')).toBe('卖家拒绝了你的交易确认。')
    expect(descriptionOf('CONFIRMED')).toBe('对方已确认面交，等你确认。')
    expect(descriptionOf('COMPLETED')).toBe('交易已完成。')
    expect(descriptionOf('CANCELLED')).toBe('交易已取消。')
    expect(descriptionOf(undefined)).toBe('打开会话查看这笔交易的当前状态。')
  })

  /*
   * DISPUTE（#496）：用户侧 `/disputes/:disputeId` 已上线，收件人一定是当事人
   * （发起人或被诉方），所以落点就是那条争议的详情；`disputeId` 为空才退回「不跳」。
   * 文案照 TX 的规矩按 `disputeEvent` 分岔，`RESOLVED` 带出与详情页同源的结论标签。
   */
  test('DISPUTE 落到争议详情，已处理时带出结论、事件缺席时退回通用句', () => {
    expect(notificationTarget(item({ disputeId: 'd1' }, 'DISPUTE'))).toEqual({
      kind: 'dispute',
      disputeId: 'd1',
    })
    // 空字符串 / 脏 payload 不当作有效目标
    expect(notificationTarget(item({ disputeId: '  ' }, 'DISPUTE'))).toEqual({ kind: 'none' })
    expect(notificationTarget(item({}, 'DISPUTE'))).toEqual({ kind: 'none' })
    expect(notificationTargetErrorMessage({ kind: 'dispute', disputeId: 'd1' })).toBeNull()

    expect(notificationCopy(item({ disputeId: 'd1', disputeEvent: 'FILED' }, 'DISPUTE'))).toEqual({
      emoji: '⚖️',
      title: '交易争议有更新',
      description: '对方就这笔交易发起了争议。',
    })
    expect(
      notificationCopy(item({ disputeId: 'd1', disputeEvent: 'WITHDRAWN' }, 'DISPUTE')).description,
    ).toBe('对方撤回了这笔交易的争议。')
    // 结论标签与 `/disputes/:disputeId` 详情页同源（features/disputes/meta.ts）
    expect(
      notificationCopy(
        item({ disputeId: 'd1', disputeEvent: 'RESOLVED', resolution: 'UPHELD' }, 'DISPUTE'),
      ).description,
    ).toBe('争议已处理，结论：反馈成立。')
    expect(
      notificationCopy(
        item({ disputeId: 'd1', disputeEvent: 'RESOLVED', resolution: 'DISMISSED' }, 'DISPUTE'),
      ).description,
    ).toBe('争议已处理，结论：反馈不成立。')
    // 历史行 / 脏 payload 缺 resolution：不编结论
    expect(
      notificationCopy(item({ disputeId: 'd1', disputeEvent: 'RESOLVED' }, 'DISPUTE')).description,
    ).toBe('争议已处理，该结论为最终结论。')
    expect(notificationCopy(item({ disputeId: 'd1' }, 'DISPUTE')).description).toBe(
      '这笔交易的争议状态有变化。',
    )
  })
})

/**
 * #711 RNT-07：租赁到期 / 逾期提醒。
 *
 * 提醒与订单里程碑共用 `type = 'RENTAL'` 但没有 `rentalEvent`；PC 侧租赁订单页由 RNT-08 交付，
 * 所以这里**只断言文案**，不硬凑一个尚不存在的路由（指向不存在的页 = 必然 404 的死入口）。
 */
describe('RENTAL 到期提醒（#711）', () => {
  test('RETURN_DUE / RETURN_OVERDUE 各有专属文案，不落进「订单有更新」', () => {
    expect(
      notificationCopy(
        item(
          { rentalOrderId: 'rno_00000000000000000000000000', rentalReminder: 'RETURN_DUE' },
          'RENTAL',
        ),
      ).title,
    ).toBe('今天是归还日')
    expect(
      notificationCopy(
        item(
          { rentalOrderId: 'rno_00000000000000000000000000', rentalReminder: 'RETURN_OVERDUE' },
          'RENTAL',
        ),
      ).title,
    ).toBe('租赁已逾期，请尽快归还')
  })

  test('里程碑文案不受影响', () => {
    expect(
      notificationCopy(
        item(
          { rentalOrderId: 'rno_00000000000000000000000000', rentalEvent: 'ACCEPTED' },
          'RENTAL',
        ),
      ).title,
    ).toBe('租赁预约已接受')
  })

  test('PC 侧租赁通知当前不给跳转目标（订单页尚未交付）', () => {
    expect(
      notificationTarget(
        item(
          { rentalOrderId: 'rno_00000000000000000000000000', rentalReminder: 'RETURN_DUE' },
          'RENTAL',
        ),
      ),
    ).toEqual({
      kind: 'none',
    })
  })
})

/**
 * #710 审查 P1-1：租赁争议通知在 PC 上显示「租赁争议」而不是「交易争议」。
 * PC 尚无租赁争议详情页，所以不给跳转目标（不给必然 404 的死链）。
 */
describe('DISPUTE 通知 · 租赁争议域（#710）', () => {
  test('disputeScope=RENTAL → 租赁文案，且不给死链', () => {
    const created = item({ disputeScope: 'RENTAL', disputeEvent: 'FILED' }, 'DISPUTE')
    expect(notificationCopy(created).title).toBe('租赁争议有更新')
    expect(notificationTarget(created)).toEqual({ kind: 'none' })
  })

  test('未带 disputeScope 的历史行仍走交易争议', () => {
    const legacy = item(
      { disputeId: 'dsp_01a20000000000000000000000', disputeEvent: 'FILED' },
      'DISPUTE',
    )
    expect(notificationCopy(legacy).title).toBe('交易争议有更新')
    expect(notificationTarget(legacy).kind).toBe('dispute')
  })
})
