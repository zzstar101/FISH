import type { RentalDetail } from '@fish/contracts/rentals/schema'

type RentalVisibilityState = Pick<
  RentalDetail,
  'status' | 'moderationStatus' | 'governanceDelisted'
>

/**
 * 出租详情页能否向当前访客开放预约档期。
 *
 * 契约约定（`packages/contracts/src/rentals/schema.ts`）：非本人视角下 `moderationStatus`
 * 恒为 `null`（未过审/被治理下架的商品服务端已直接返回 404），因此不能写成 `=== 'APPROVED'`。
 */
export function canBookRental(
  input: RentalVisibilityState & { isOwner: boolean; entryEnabled: boolean },
): boolean {
  return (
    !input.isOwner &&
    input.entryEnabled &&
    input.status === 'ACTIVE' &&
    (input.moderationStatus === null || input.moderationStatus === 'APPROVED') &&
    !input.governanceDelisted
  )
}

/** 出租详情卡片顶部状态提示，优先级与底部管理栏保持一致。 */
export function rentalTopNotice(input: RentalVisibilityState): string | null {
  if (input.governanceDelisted) return '已被平台下架，请联系客服'
  if (input.moderationStatus === 'REVIEW') return '审核中，通过后自动公开'
  if (input.moderationStatus === 'BLOCKED') return '未通过审核，暂不可上架'
  if (input.status !== 'ACTIVE') return '当前已下架，其他用户看不到这件出租'
  return null
}

export function rentalCalendarDateIntent(input: {
  selectingEnd: boolean
  embedded: boolean
  validStart: boolean
  validReturn: boolean
}): 'pickup' | 'return' | null {
  if (input.selectingEnd && input.validReturn) return 'return'
  if ((!input.selectingEnd || input.embedded) && input.validStart) return 'pickup'
  return null
}
