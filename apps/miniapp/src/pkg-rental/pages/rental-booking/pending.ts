import { type RentalRequestInput, RentalRequestInputSchema } from '@fish/contracts/rentals/orders'
import Taro from '@tarojs/taro'

const storageKey = (userId: string, listingId: string) =>
  `fish:rental-pending:${userId}:${listingId}`

export function loadPendingRentalRequests(userId: string, listingId: string): RentalRequestInput[] {
  try {
    const saved: unknown = Taro.getStorageSync(storageKey(userId, listingId))
    if (!Array.isArray(saved)) return []
    return saved.flatMap((entry) => {
      const parsed = RentalRequestInputSchema.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    })
  } catch {
    return []
  }
}

export function updatePendingRentalRequests(
  requests: RentalRequestInput[],
  request: RentalRequestInput,
  resolved: boolean,
) {
  const others = requests.filter((entry) => entry.clientRequestId !== request.clientRequestId)
  return resolved ? others : [...others, request]
}

export function savePendingRentalRequest(
  userId: string,
  listingId: string,
  request: RentalRequestInput,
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
