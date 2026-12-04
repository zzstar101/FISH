import type { AdminAuditTargetType } from '@fish/contracts/admin/schema'
import {
  decodePublicId,
  encodePublicId,
  isPublicId,
  PUBLIC_ID_PREFIX,
  type PublicIdPrefix,
} from '@fish/shared/public-id'

const targets = {
  USER: { prefix: PUBLIC_ID_PREFIX.user, table: 'users' },
  LISTING: { prefix: PUBLIC_ID_PREFIX.listing, table: 'listings' },
  MODERATION_RECORD: {
    prefix: PUBLIC_ID_PREFIX.moderationRecord,
    table: 'listing_moderation_records',
  },
  CHAT_MODERATION_RECORD: {
    prefix: PUBLIC_ID_PREFIX.chatModerationRecord,
    table: 'chat_moderation_records',
  },
  WISH_MODERATION_RECORD: {
    prefix: PUBLIC_ID_PREFIX.wishModerationRecord,
    table: 'wish_moderation_records',
  },
  PROFILE_MODERATION_RECORD: {
    prefix: PUBLIC_ID_PREFIX.profileModerationRecord,
    table: 'profile_moderation_records',
  },
  REVIEW_MODERATION_RECORD: {
    prefix: PUBLIC_ID_PREFIX.reviewModerationRecord,
    table: 'review_moderation_records',
  },
  REPORT: { prefix: PUBLIC_ID_PREFIX.report, table: 'reports' },
  USER_RESTRICTION: { prefix: PUBLIC_ID_PREFIX.userRestriction, table: 'user_restrictions' },
  DISPUTE: { prefix: PUBLIC_ID_PREFIX.dispute, table: 'disputes' },
  FEEDBACK: { prefix: PUBLIC_ID_PREFIX.feedback, table: 'feedback' },
  NATIVE_AD_SLOT: { prefix: PUBLIC_ID_PREFIX.nativeAdSlot, table: 'native_ad_slots' },
  // #710：租赁争议是独立表与独立前缀（`rdp_`）。
  RENTAL_DISPUTE: { prefix: PUBLIC_ID_PREFIX.rentalDispute, table: 'rental_disputes' },
} as const satisfies Record<AdminAuditTargetType, { prefix: PublicIdPrefix; table: string }>

export function auditTargetInfo(type: AdminAuditTargetType) {
  return targets[type]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** Never emit a raw or unprovable historical resource ID from an audit response. */
export async function projectAuditId(
  prefix: PublicIdPrefix,
  table: string,
  value: unknown,
  resolveLegacy: (table: string, oldId: string) => Promise<string | null>,
): Promise<string | null> {
  if (isPublicId(prefix, value)) return value
  if (typeof value !== 'string' || !UUID.test(value)) return null
  try {
    return encodePublicId(prefix, value)
  } catch {
    const replacement = await resolveLegacy(table, value)
    if (!replacement) return null
    try {
      return encodePublicId(prefix, replacement)
    } catch {
      return null
    }
  }
}

export function decodeAuditFilter(
  type: AdminAuditTargetType | undefined,
  value: string,
): { id: string; table: string } | null {
  const possible = type ? [targets[type]] : Object.values(targets)
  for (const { prefix, table } of possible) {
    if (isPublicId(prefix, value)) return { id: decodePublicId(prefix, value), table }
  }
  return null
}

/** Database JSON stays verbatim; only known nested references are projected at read time. */
export async function projectAuditSnapshot(
  value: unknown,
  resolveLegacy: (table: string, oldId: string) => Promise<string | null>,
): Promise<unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const result = { ...value } as Record<string, unknown>
  for (const [key, prefix, table] of [
    ['sourceReportId', PUBLIC_ID_PREFIX.report, 'reports'],
    ['manualRecordId', PUBLIC_ID_PREFIX.moderationRecord, 'listing_moderation_records'],
    ['reporterId', PUBLIC_ID_PREFIX.user, 'users'],
    // 争议处理快照（#465）里带的是参与方与交易，逐字段投影成公开 ID 再返回。
    ['disputeId', PUBLIC_ID_PREFIX.dispute, 'disputes'],
    ['transactionId', PUBLIC_ID_PREFIX.transaction, 'transactions'],
    // #710 租赁争议：订单引用（audit 的 after 里叫 `rentalOrderId`）。
    ['rentalOrderId', PUBLIC_ID_PREFIX.rentalOrder, 'rental_orders'],
    // 租赁争议自身（#710）：与交易争议的 `disputeId`（`dsp_`）分开投影。
    ['rentalDisputeId', PUBLIC_ID_PREFIX.rentalDispute, 'rental_disputes'],
    ['initiatorId', PUBLIC_ID_PREFIX.user, 'users'],
    ['respondentId', PUBLIC_ID_PREFIX.user, 'users'],
    // 反馈处理快照（#463）只带提交人。
    ['submitterId', PUBLIC_ID_PREFIX.user, 'users'],
  ] as const) {
    if (key in result && result[key] !== null) {
      const publicId = await projectAuditId(prefix, table, result[key], resolveLegacy)
      if (publicId) result[key] = publicId
      else delete result[key]
    }
  }
  if ('targetId' in result && result.targetId !== null) {
    const targetType = result.targetType
    const target =
      typeof targetType === 'string' && Object.hasOwn(targets, targetType)
        ? targets[targetType as AdminAuditTargetType]
        : null
    const publicId = target
      ? await projectAuditId(target.prefix, target.table, result.targetId, resolveLegacy)
      : null
    if (publicId) result.targetId = publicId
    else delete result.targetId
  }
  return result
}
