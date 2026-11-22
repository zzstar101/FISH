import {
  type RentalOrderTerms,
  RentalOrderTermsSchema,
  type RentalRequestInput,
  RentalRequestInputSchema,
} from '@fish/contracts/rentals/orders'
import Taro from '@tarojs/taro'

export type PendingRentalRequest = { input: RentalRequestInput; terms: RentalOrderTerms }

const storageKey = (userId: string, listingId: string) =>
  `fish:rental-pending:${userId}:${listingId}`

export function loadPendingRentalRequests(
  userId: string,
  listingId: string,
): PendingRentalRequest[] {
  try {
    const saved: unknown = Taro.getStorageSync(storageKey(userId, listingId))
    if (!Array.isArray(saved)) return []
    return saved.flatMap((entry) => {
      if (!entry || typeof entry !== 'object' || !('input' in entry) || !('terms' in entry))
        return []
      const input = RentalRequestInputSchema.safeParse(entry.input)
      const terms = RentalOrderTermsSchema.safeParse(entry.terms)
      return input.success && terms.success && input.data.termsVersion === terms.data.termsVersion
        ? [{ input: input.data, terms: terms.data }]
        : []
    })
  } catch {
    return []
  }
}

export function updatePendingRentalRequests(
  requests: PendingRentalRequest[],
  request: PendingRentalRequest,
  resolved: boolean,
) {
  const others = requests.filter(
    (entry) => entry.input.clientRequestId !== request.input.clientRequestId,
  )
  return resolved ? others : [...others, request]
}

export function savePendingRentalRequest(
  userId: string,
  listingId: string,
  request: PendingRentalRequest,
  resolved: boolean,
) {
  try {
    const key = storageKey(userId, listingId)
    const previous = loadPendingRentalRequests(userId, listingId)
    const updated = updatePendingRentalRequests(previous, request, resolved)
    if (updated.length) Taro.setStorageSync(key, updated)
    else Taro.removeStorageSync(key)
  } catch {
    // Keep the in-memory retry available when device storage is unavailable.
  }
}
