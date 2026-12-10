import { isPublicId, PUBLIC_ID_PREFIX, type PublicIdPrefix } from '@fish/shared/public-id'
import { z } from 'zod'

/** Each resource has its own schema/type; no cross-resource ID can pass validation. */
export function publicIdSchema<P extends PublicIdPrefix>(prefix: P) {
  return z.custom<`${P}_${string}`>((value) => isPublicId(prefix, value), {
    error: `需要规范的 ${prefix}_ Public ID`,
  })
}

export const UserIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.user)
export const ListingIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.listing)
export const WishIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.wish)
export const MatchIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.match)
export const ConversationIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.conversation)
export const MessageIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.message)
export const TransactionIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.transaction)
export const RentalOrderIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.rentalOrder)
export const CommentIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.comment)
export const ReviewIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.review)
export const NotificationIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.notification)
export const ReportIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.report)
export const DisputeIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.dispute)
/** 租赁争议（#710）：与交易争议分属两个域，前缀独立（`rdp_`）。 */
export const RentalDisputeIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.rentalDispute)
export const FeedbackIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.feedback)
export const UserRestrictionIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.userRestriction)
export const MediaIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.media)
export const ModerationRecordIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.moderationRecord)
export const ChatModerationRecordIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.chatModerationRecord)
export const WishModerationRecordIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.wishModerationRecord)
export const ProfileModerationRecordIdSchema = publicIdSchema(
  PUBLIC_ID_PREFIX.profileModerationRecord,
)
export const ReviewModerationRecordIdSchema = publicIdSchema(
  PUBLIC_ID_PREFIX.reviewModerationRecord,
)
export const LegacyMediaAuditItemIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.legacyMediaAuditItem)
export const NativeAdSlotIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.nativeAdSlot)
export const ExpLedgerIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.expLedger)
export const InvitationIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.invitation)
export const AuditLogIdSchema = publicIdSchema(PUBLIC_ID_PREFIX.auditLog)

export type UserId = z.infer<typeof UserIdSchema>
export type ListingId = z.infer<typeof ListingIdSchema>
export type WishId = z.infer<typeof WishIdSchema>
export type MatchId = z.infer<typeof MatchIdSchema>
export type ConversationId = z.infer<typeof ConversationIdSchema>
export type MessageId = z.infer<typeof MessageIdSchema>
export type TransactionId = z.infer<typeof TransactionIdSchema>
export type CommentId = z.infer<typeof CommentIdSchema>
export type ReviewId = z.infer<typeof ReviewIdSchema>
export type NotificationId = z.infer<typeof NotificationIdSchema>
export type ReportId = z.infer<typeof ReportIdSchema>
export type DisputeId = z.infer<typeof DisputeIdSchema>
/** 租赁争议（#710）。 */
export type RentalDisputeId = z.infer<typeof RentalDisputeIdSchema>
export type FeedbackId = z.infer<typeof FeedbackIdSchema>
export type UserRestrictionId = z.infer<typeof UserRestrictionIdSchema>
export type MediaId = z.infer<typeof MediaIdSchema>
export type ModerationRecordId = z.infer<typeof ModerationRecordIdSchema>
export type ChatModerationRecordId = z.infer<typeof ChatModerationRecordIdSchema>
export type WishModerationRecordId = z.infer<typeof WishModerationRecordIdSchema>
export type ProfileModerationRecordId = z.infer<typeof ProfileModerationRecordIdSchema>
export type ReviewModerationRecordId = z.infer<typeof ReviewModerationRecordIdSchema>
export type LegacyMediaAuditItemId = z.infer<typeof LegacyMediaAuditItemIdSchema>
export type InvitationId = z.infer<typeof InvitationIdSchema>
export type AuditLogId = z.infer<typeof AuditLogIdSchema>
