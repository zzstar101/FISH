import { z } from 'zod'
import { ALLOWED_IMAGE_MIME, MAX_IMAGE_BYTES } from '../listings/schema'
import { MediaIdSchema, UserIdSchema } from '../system/public-id'
import { RentalOrderStatusSchema } from './orders'

export const RENTAL_HANDOVER_MAX_EVIDENCE_BYTES = MAX_IMAGE_BYTES
export const RENTAL_HANDOVER_EVIDENCE_PER_PARTICIPANT = 3

export const RentalHandoverPhaseSchema = z.enum(['PICKUP', 'RETURN'])
export type RentalHandoverPhase = z.infer<typeof RentalHandoverPhaseSchema>

const confirmations = z.object({
  ownerConfirmedAt: z.iso.datetime().nullable(),
  renterConfirmedAt: z.iso.datetime().nullable(),
})

export const RentalHandoverEvidenceSchema = z.object({
  id: MediaIdSchema,
  phase: RentalHandoverPhaseSchema,
  uploaderId: UserIdSchema,
  mimeType: z.enum(ALLOWED_IMAGE_MIME),
  sizeBytes: z.number().int().min(1).max(RENTAL_HANDOVER_MAX_EVIDENCE_BYTES),
  createdAt: z.iso.datetime(),
})
export type RentalHandoverEvidence = z.infer<typeof RentalHandoverEvidenceSchema>

export const RentalHandoverSchema = z.object({
  status: RentalOrderStatusSchema,
  canCancel: z.boolean(),
  canConfirmPickup: z.boolean(),
  canStartReturn: z.boolean(),
  canConfirmReturn: z.boolean(),
  evidenceUploadPhase: RentalHandoverPhaseSchema.nullable(),
  pickup: confirmations,
  return: confirmations,
  returnStartedAt: z.iso.datetime().nullable(),
  returnedAt: z.iso.datetime().nullable(),
  returnedOn: z.iso.date().nullable(),
  overdueDays: z.number().int().nonnegative(),
  evidence: z.array(RentalHandoverEvidenceSchema),
})
export type RentalHandover = z.infer<typeof RentalHandoverSchema>
