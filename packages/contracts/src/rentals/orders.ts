import { z } from 'zod'
import { ListingIdSchema, RentalOrderIdSchema, UserIdSchema } from '../system/public-id'
import { RENTAL_MAX_DAYS, RENTAL_MIN_DAYS, RentalTermsSchema } from './schema'

export const RENTAL_REQUEST_TTL_HOURS = 2

const DAY_MS = 86_400_000

export function rentalDays(startDate: string, endDateExclusive: string): number {
  return (Date.parse(endDateExclusive) - Date.parse(startDate)) / DAY_MS
}

export function addRentalDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10)
}

// Shanghai observes UTC+8 year-round for the dates offered by the reservation calendar.
export function shanghaiRentalDate(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

const rentalDateSchema = z.iso.date().refine((value) => !value.startsWith('0000-'))
const rangeFields = { startDate: rentalDateSchema, endDateExclusive: rentalDateSchema }

function validRange(range: { startDate: string; endDateExclusive: string }) {
  const days = rentalDays(range.startDate, range.endDateExclusive)
  return days >= RENTAL_MIN_DAYS && days <= RENTAL_MAX_DAYS
}

const rangeValidation = {
  path: ['endDateExclusive'],
  message: '归还日期须晚于取物日期，租期为 1–90 天',
}

export const RentalAvailabilityQuerySchema = z
  .strictObject(rangeFields)
  .refine(validRange, rangeValidation)

export const RentalOrderTermsSchema = RentalTermsSchema.omit({ updatedAt: true })
const termsVersion = RentalOrderTermsSchema.shape.termsVersion

export const RentalAvailabilitySchema = z.object({
  today: rentalDateSchema,
  terms: RentalOrderTermsSchema,
  /** 对外统一为不可租日期，包含订单占用和出租方暂停。 */
  occupiedDates: z.array(rentalDateSchema),
})

export const RentalOwnerAvailabilitySchema = z.object({
  today: rentalDateSchema,
  bookedDates: z.array(rentalDateSchema),
  pausedDates: z.array(rentalDateSchema),
})

export const RentalAvailabilityChangeSchema = z.strictObject({
  action: z.enum(['pause', 'restore']),
  dates: z
    .array(rentalDateSchema)
    .min(1)
    .max(RENTAL_MAX_DAYS)
    .transform((dates) => [...new Set(dates)].sort()),
})

export const RentalAvailabilityChangeResultSchema = z.object({
  changedDates: z.array(rentalDateSchema),
  skippedBookedDates: z.array(rentalDateSchema),
})

export type RentalOwnerAvailability = z.infer<typeof RentalOwnerAvailabilitySchema>
export type RentalAvailabilityChange = z.infer<typeof RentalAvailabilityChangeSchema>
export type RentalAvailabilityChangeResult = z.infer<typeof RentalAvailabilityChangeResultSchema>

export const RentalRequestInputSchema = z
  .strictObject({
    ...rangeFields,
    termsVersion,
    clientRequestId: z.uuid().transform((id) => id.toLowerCase()),
  })
  .refine(validRange, rangeValidation)

export const RentalOrderTermsVersionInputSchema = z.strictObject({ termsVersion })

export const RentalOrderRoleSchema = z.enum(['renter', 'owner'])

export const RentalOrderListQuerySchema = z.strictObject({
  role: RentalOrderRoleSchema,
  cursor: RentalOrderIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

export const RentalOrderStatusSchema = z.enum([
  'REQUESTED',
  'ACCEPTED',
  'REJECTED',
  'WITHDRAWN',
  'CANCELLED',
  'EXPIRED',
  'IN_USE',
  'COMPLETED',
])

export const RentalOrderSchema = z.object({
  id: RentalOrderIdSchema,
  listingId: ListingIdSchema,
  title: z.string(),
  ownerId: UserIdSchema,
  renterId: UserIdSchema,
  role: RentalOrderRoleSchema,
  status: RentalOrderStatusSchema,
  ...rangeFields,
  rentCents: z.number().int().nonnegative(),
  terms: RentalOrderTermsSchema,
  // Only present while a pending request needs reconfirmation.
  currentTerms: RentalOrderTermsSchema.nullable(),
  expiresAt: z.iso.datetime(),
  requestExpired: z.boolean(),
  createdAt: z.iso.datetime(),
  acceptedAt: z.iso.datetime().nullable(),
  canCancel: z.boolean(),
})

export const RentalOrderListSchema = z.object({
  items: z.array(RentalOrderSchema),
  nextCursor: RentalOrderIdSchema.nullable(),
})

export type RentalAvailability = z.infer<typeof RentalAvailabilitySchema>
export type RentalAvailabilityQuery = z.infer<typeof RentalAvailabilityQuerySchema>
export type RentalRequestInput = z.infer<typeof RentalRequestInputSchema>
export type RentalOrder = z.infer<typeof RentalOrderSchema>
export type RentalOrderTerms = z.infer<typeof RentalOrderTermsSchema>
export type RentalOrderRole = z.infer<typeof RentalOrderRoleSchema>
export type RentalOrderListQuery = z.infer<typeof RentalOrderListQuerySchema>
export type RentalOrderList = z.infer<typeof RentalOrderListSchema>
