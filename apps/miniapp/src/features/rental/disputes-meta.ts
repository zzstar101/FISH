/**
 * 租赁争议的展示文案（#710 RNT-06）。
 *
 * 契约枚举 → 中文标签用 `Record<契约联合, …>` 钉住完整性：契约加一种类型而这里漏写，
 * typecheck 会直接报错，不会在端上显示成空白。
 */
import type {
  RentalDisputeResolution,
  RentalDisputeStatus,
  RentalDisputeType,
} from '@fish/contracts/rentals/disputes'

/** 胶囊的三种基调：warn（处理中）/ ok（已处理）/ off（已撤回、不成立）。 */
export type RentalDisputeTone = 'warn' | 'ok' | 'off'

type RentalDisputeTypeMeta = {
  label: string
  /** 选中后给用户的一句话说明，帮他确认选对了。 */
  hint: string
  /** 说明输入框的占位文案。 */
  placeholder: string
}

export const RENTAL_DISPUTE_TYPE_META: Record<RentalDisputeType, RentalDisputeTypeMeta> = {
  ITEM_DAMAGE: {
    label: '物品损坏',
    hint: '归还时发现物品有明显损坏或功能异常。',
    placeholder: '损坏在哪里？比如屏幕裂痕、接口失灵、配件缺失…',
  },
  ITEM_LOST: {
    label: '物品未归还',
    hint: '约定归还时间已过，物品仍未归还或联系不上对方。',
    placeholder: '写下约定归还时间与目前的联系情况。',
  },
  DEPOSIT_DISPUTE: {
    label: '押金纠纷',
    hint: '双方对押金是否应退、退多少有分歧（平台不代收、不托管押金）。',
    placeholder: '写明约定的押金金额、实际结算情况与分歧点。',
  },
  OTHER: {
    label: '其他',
    hint: '不属于上面三类，需要管理员介入的其他租赁纠纷。',
    placeholder: '请具体说明发生了什么（选「其他」时必填）。',
  },
}

/** 发起页的类型顺序（从最常见的开始）。 */
export const RENTAL_DISPUTE_TYPE_ORDER: readonly RentalDisputeType[] = [
  'ITEM_DAMAGE',
  'ITEM_LOST',
  'DEPOSIT_DISPUTE',
  'OTHER',
]

type RentalDisputeStatusMeta = {
  label: string
  tone: RentalDisputeTone
}

export const RENTAL_DISPUTE_STATUS_META: Record<RentalDisputeStatus, RentalDisputeStatusMeta> = {
  PENDING: { label: '处理中', tone: 'warn' },
  RESOLVED: { label: '已处理', tone: 'ok' },
  WITHDRAWN: { label: '已撤回', tone: 'off' },
}

export const RENTAL_DISPUTE_RESOLUTION_LABEL: Record<RentalDisputeResolution, string> = {
  UPHELD: '反馈成立',
  DISMISSED: '反馈不成立',
  INCONCLUSIVE: '证据不足，无法认定',
}

/** 详情页对「证据已过保存期」的说明（#704 M0 第 5 条：90 天后删对象、留元数据）。 */
export const RENTAL_DISPUTE_EVIDENCE_EXPIRED = '证据已过保存期（90 天）'

/**
 * 服务端错误码 → 端上提示。
 *
 * 每个码都给出「用户下一步能做什么」，而不是复述服务端 message：`RENTAL_DISPUTE_ORDER_INELIGIBLE`
 * 的真实原因是「这单还没开始履约」，直接说人话更有用。
 */
export function rentalDisputeFailureText(error: unknown): string {
  if (!(error instanceof Error)) return '操作失败，请稍后重试'
  const code = (error as { code?: unknown }).code
  switch (code) {
    case 'RENTAL_DISPUTE_ORDER_INELIGIBLE':
      return '这单还没开始取物，无法发起争议'
    case 'RENTAL_DISPUTE_NOT_PENDING':
      return '该争议已处理或已撤回'
    case 'RENTAL_DISPUTE_CONFLICT':
      return '该争议已被处理，请刷新查看'
    case 'RENTAL_DISPUTE_ATTACHMENT_LIMIT':
      return '图片数量已达上限（6 张）'
    case 'RENTAL_DISPUTE_ATTACHMENT_INVALID':
      return '图片无法使用，请重新选择'
    case 'RENTAL_DISPUTE_MESSAGE_NOT_FOUND':
      return '该消息不属于本订单的会话'
    case 'RENTAL_DISPUTE_NOT_FOUND':
      return '争议不存在或无权查看'
    case 'RENTAL_DISPUTE_ORDER_NOT_FOUND':
      return '订单不存在或不属于你'
    case 'VALIDATION_FAILED':
      return '请检查填写的内容'
    case 'USER_RESTRICTED':
      return '账号受限，暂不能操作'
    case 'ACCOUNT_DELETION_PENDING':
      return '注销申请处理中，暂不能操作'
    default:
      return '操作失败，请稍后重试'
  }
}
