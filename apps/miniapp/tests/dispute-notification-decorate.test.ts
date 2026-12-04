import { describe, expect, test } from 'bun:test'
import { type NotificationDto, notificationTypeSchema } from '@fish/contracts/notifications/schema'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { decorateNotifications } from '../src/mock/api'

/**
 * `decorate.ts` 的**全类型覆盖**守卫（#465）。
 *
 * 背景：`decorateNotification` 是一条 if 链 + 末尾兜底 `{ title: '新通知', description: '' }`。
 * 契约新增 `notificationTypeSchema` 取值时，谁都不会编译失败 —— 新类型的通知会静默退化成
 * 「新通知」+ 空描述。这条用例把「枚举里每一个 type 都必须有专属分支」变成断言：
 * 谁扩枚举就得在这里补 payload，从而被迫看一眼 `decorate.ts`。
 */

const UUID = '0199a000-0000-7000-8000-000000000001'
const otherUuid = '0199a000-0000-7000-8000-000000000002'
const notificationId = encodePublicId(PUBLIC_ID_PREFIX.notification, UUID)
const listingId = encodePublicId(PUBLIC_ID_PREFIX.listing, UUID)
const wishId = encodePublicId(PUBLIC_ID_PREFIX.wish, otherUuid)
const conversationId = encodePublicId(PUBLIC_ID_PREFIX.conversation, UUID)
const transactionId = encodePublicId(PUBLIC_ID_PREFIX.transaction, UUID)
const rentalOrderId = encodePublicId(PUBLIC_ID_PREFIX.rentalOrder, UUID)
const disputeId = encodePublicId(PUBLIC_ID_PREFIX.dispute, UUID)

function dto(overrides: Partial<NotificationDto>): NotificationDto {
  return {
    id: notificationId,
    type: 'MATCH',
    payload: {},
    readAt: null,
    createdAt: '2026-10-06T00:00:00.000Z',
    ...overrides,
  }
}

/** 兜底文案：任何 type 只要落到它，就说明 `decorate.ts` 缺一个分支。 */
const FALLBACK_TITLE = '新通知'

const sampleByType: Record<NotificationDto['type'], NotificationDto> = {
  MATCH: dto({ type: 'MATCH', payload: { matchId: notificationId, listingId, wishId } }),
  TX: dto({ type: 'TX', payload: { event: 'COMPLETED', conversationId, listingId } }),
  MODERATION: dto({ type: 'MODERATION', payload: { listingId, outcome: 'APPROVED' } }),
  RENTAL: dto({ type: 'RENTAL', payload: { rentalOrderId, rentalEvent: 'REQUESTED' } }),
  ACCOUNT: dto({ type: 'ACCOUNT', payload: { subject: 'VERIFICATION', outcome: 'APPROVED' } }),
  DISPUTE: dto({
    type: 'DISPUTE',
    payload: { disputeId, transactionId, disputeEvent: 'FILED' },
  }),
  GROWTH: dto({ type: 'GROWTH', payload: { growthEvent: 'TIER_UP', fromTier: 2, toTier: 3 } }),
}

describe('decorateNotifications —— 契约枚举的每个 type 都有专属分支', () => {
  test('notificationTypeSchema 的每个取值都在用例里（扩枚举时这里会先红）', () => {
    expect(Object.keys(sampleByType).sort()).toEqual([...notificationTypeSchema.options].sort())
  })

  test('每个 type 都不落到「新通知」兜底（真实接口路径 resolve = null）', () => {
    for (const type of notificationTypeSchema.options) {
      const [item] = decorateNotifications([sampleByType[type]], null)
      expect(item?.title).not.toBe(FALLBACK_TITLE)
      // MATCH 在 `resolve === null`（真实接口没有查标题的能力）时刻意给空描述：
      // 拿不到标题就说「已被下架」是把「不知道」说成「不存在」，见 decorate.ts 注释。
      if (type !== 'MATCH') {
        expect(item?.description.length ?? 0).toBeGreaterThan(0)
      }
    }
  })
})

describe('GROWTH 升阶通知', () => {
  test('展示真实新阶位并跳转成长中心', () => {
    const [item] = decorateNotifications([sampleByType.GROWTH], null)
    expect(item?.title).toBe('校园通行证升级')
    expect(item?.description).toBe('已升级至 LV.3')
    expect(item?.target).toEqual({ kind: 'growth' })
  })
})

describe('DISPUTE 通知（#465）', () => {
  test('三种 disputeEvent 各有文案；RESOLVED 是 mint，其余 warn', () => {
    const [filed] = decorateNotifications(
      [dto({ type: 'DISPUTE', payload: { disputeId, transactionId, disputeEvent: 'FILED' } })],
      null,
    )
    expect(filed?.title).toBe('交易争议有更新')
    expect(filed?.description).toBe('对方就这笔交易发起了争议')
    expect(filed?.tone).toBe('warn')

    const [withdrawn] = decorateNotifications(
      [dto({ type: 'DISPUTE', payload: { disputeId, transactionId, disputeEvent: 'WITHDRAWN' } })],
      null,
    )
    expect(withdrawn?.description).toBe('对方撤回了这笔交易的争议')

    const [resolved] = decorateNotifications(
      [
        dto({
          type: 'DISPUTE',
          payload: { disputeId, transactionId, disputeEvent: 'RESOLVED', resolution: 'UPHELD' },
        }),
      ],
      null,
    )
    expect(resolved?.description).toBe('争议已处理，该结论为最终结论')
    expect(resolved?.tone).toBe('mint')
  })

  test('disputeEvent 缺席（历史行 / 脏 payload）给中性句，不编事件', () => {
    const [item] = decorateNotifications(
      [dto({ type: 'DISPUTE', payload: { disputeId, transactionId } })],
      null,
    )
    expect(item?.description).toBe('这笔交易的争议状态有变化')
  })

  test('三个事件都跳到同一条争议详情（#497 用户侧页面）', () => {
    for (const disputeEvent of ['FILED', 'WITHDRAWN', 'RESOLVED'] as const) {
      const [item] = decorateNotifications(
        [dto({ type: 'DISPUTE', payload: { disputeId, transactionId, disputeEvent } })],
        null,
      )
      expect(item?.target).toEqual({ kind: 'dispute', disputeId })
    }
  })

  test('payload 里没有 disputeId（历史行）时不给跳转目标：点不动的入口比没有更糟', () => {
    const [item] = decorateNotifications(
      [dto({ type: 'DISPUTE', payload: { transactionId, disputeEvent: 'FILED' } })],
      null,
    )
    expect(item?.target).toBeNull()
  })
})

/**
 * #711 RNT-07：租赁到期 / 逾期提醒。
 *
 * 提醒与订单里程碑共用 `type = 'RENTAL'`，但**没有** `rentalEvent`。若 `decorate.ts` 不先判
 * `rentalReminder`，提醒会落进「租赁订单有更新」这个泛指文案 —— 用户看不出今天该归还。
 */
describe('RENTAL 到期提醒（#711）', () => {
  test('RETURN_DUE / RETURN_OVERDUE 各有专属文案，不落进「订单有更新」', () => {
    const [due] = decorateNotifications(
      [dto({ type: 'RENTAL', payload: { rentalOrderId, rentalReminder: 'RETURN_DUE' } })],
      null,
    )
    expect(due?.title).toBe('今天是归还日')
    expect(due?.tone).toBe('mint')

    const [overdue] = decorateNotifications(
      [dto({ type: 'RENTAL', payload: { rentalOrderId, rentalReminder: 'RETURN_OVERDUE' } })],
      null,
    )
    expect(overdue?.title).toBe('租赁已逾期，请尽快归还')
    expect(overdue?.tone).toBe('warn')
  })

  test('提醒落到订单详情；没有 rentalOrderId 时不给死入口', () => {
    const [target] = decorateNotifications(
      [dto({ type: 'RENTAL', payload: { rentalOrderId, rentalReminder: 'RETURN_DUE' } })],
      null,
    )
    expect(target?.target).toEqual({ kind: 'rentalOrder', orderId: rentalOrderId })

    const [orphan] = decorateNotifications(
      [dto({ type: 'RENTAL', payload: { rentalReminder: 'RETURN_DUE' } })],
      null,
    )
    expect(orphan?.target).toBeNull()
  })

  test('里程碑文案不受影响（带 rentalEvent 的行仍走 RENTAL_MESSAGING_TITLES）', () => {
    const [accepted] = decorateNotifications(
      [dto({ type: 'RENTAL', payload: { rentalOrderId, rentalEvent: 'ACCEPTED' } })],
      null,
    )
    expect(accepted?.title).toBe('租赁预约已接受')
  })
})

/**
 * #710 审查 P1-1：租赁争议通知必须显示成「租赁争议」并落到租赁争议详情。
 *
 * 两种争议复用同一 `DISPUTE` 通知类型；原实现只读 `disputeId`，于是租赁争议的通知
 * 显示成「交易争议有更新」且 `target` 为 null（点不动）。
 */
describe('DISPUTE 通知 · 租赁争议域（#710）', () => {
  const rentalDisputeId = encodePublicId(PUBLIC_ID_PREFIX.rentalDispute, otherUuid)

  test('disputeScope=RENTAL → 租赁文案 + 租赁争议落点', () => {
    const [item] = decorateNotifications(
      [
        dto({
          type: 'DISPUTE',
          payload: {
            disputeScope: 'RENTAL',
            rentalDisputeId,
            disputeEvent: 'FILED',
          },
        }),
      ],
      null,
    )
    expect(item?.title).toBe('租赁争议有更新')
    expect(item?.description).toContain('这件租赁')
    expect(item?.target).toEqual({ kind: 'rentalDispute', rentalDisputeId })
  })

  test('RESOLVED 仍是 mint；缺 rentalDisputeId 时不给死入口', () => {
    const [resolved] = decorateNotifications(
      [
        dto({
          type: 'DISPUTE',
          payload: { disputeScope: 'RENTAL', rentalDisputeId, disputeEvent: 'RESOLVED' },
        }),
      ],
      null,
    )
    expect(resolved?.tone).toBe('mint')
    expect(resolved?.title).toBe('租赁争议有更新')

    const [orphan] = decorateNotifications(
      [dto({ type: 'DISPUTE', payload: { disputeScope: 'RENTAL', disputeEvent: 'FILED' } })],
      null,
    )
    expect(orphan?.target).toBeNull()
  })

  test('未带 disputeScope（历史行）仍走交易争议文案', () => {
    const [item] = decorateNotifications(
      [dto({ type: 'DISPUTE', payload: { disputeId, transactionId, disputeEvent: 'FILED' } })],
      null,
    )
    expect(item?.title).toBe('交易争议有更新')
    expect(item?.target).toEqual({ kind: 'dispute', disputeId })
  })
})
