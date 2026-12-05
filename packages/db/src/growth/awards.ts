import type { ExpRef } from '../schema/growth'
import { EXP_REWARDS } from './credit'

export function verificationAward(userId: string) {
  return {
    sourceType: 'CAMPUS_VERIFY',
    deltaExp: EXP_REWARDS.CAMPUS_VERIFY,
    idempotencyKey: `verify:${userId}`,
  } as const
}

export function tradeAward(
  sourceType: 'TX_COMPLETED' | 'RENTAL_COMPLETED',
  refId: string,
  userId: string,
  counterpartyUserId: string,
) {
  const sale = sourceType === 'TX_COMPLETED'
  const refType: ExpRef = sale ? 'transaction' : 'rental_order'
  return {
    sourceType,
    deltaExp: EXP_REWARDS[sourceType],
    idempotencyKey: `${sale ? 'tx_complete' : 'rental_complete'}:${refId}:${userId}`,
    counterpartyUserId,
    refType,
    refId,
  }
}

export function reviewAwardKey(transactionId: string, authorId: string) {
  return `tx_review:${transactionId}:${authorId}`
}

export function reviewAward(transactionId: string, authorId: string, reviewId: string) {
  return {
    sourceType: 'TX_REVIEW_CREATED',
    deltaExp: EXP_REWARDS.TX_REVIEW_CREATED,
    idempotencyKey: reviewAwardKey(transactionId, authorId),
    refType: 'review',
    refId: reviewId,
  } as const
}
