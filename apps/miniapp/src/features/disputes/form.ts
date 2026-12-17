import type { DisputeType } from '@fish/contracts/disputes/schema'
import type { RentalDisputeType } from '@fish/contracts/rentals/disputes'

export const DISPUTE_FIELDS = ['type', 'detail'] as const

export function disputeFieldErrors(type: DisputeType | RentalDisputeType | null, detail: string) {
  if (type === null) return { type: '请选择争议类型' }
  if (type === 'OTHER' && !detail.trim()) return { detail: '选择「其他」时，请说明发生了什么' }
  return {}
}
