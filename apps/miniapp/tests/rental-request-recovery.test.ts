import { expect, mock, test } from 'bun:test'
import type { RentalRequestInput } from '@fish/contracts/rentals/orders'

const storage = new Map<string, unknown>()
mock.module('@tarojs/taro', () => ({
  default: {
    getStorageSync: (key: string) => storage.get(key),
    setStorageSync: (key: string, value: unknown) => storage.set(key, value),
    removeStorageSync: (key: string) => storage.delete(key),
  },
}))

const { loadPendingRentalRequests, savePendingRentalRequest } = await import(
  '@/pkg-rental/pages/rental-booking/pending'
)

const request: RentalRequestInput = {
  startDate: '2026-11-23',
  endDateExclusive: '2026-11-25',
  termsVersion: 7,
  clientRequestId: 'e4afff5e-30b9-4ed2-acff-8b9df5c3c562',
}

test('重开预约页可恢复原日期、原条款版本和同一个幂等键', () => {
  const second = { ...request, clientRequestId: '67e34eb1-276e-416a-abb2-16ba1fc46f5b' }
  savePendingRentalRequest('renter', 'listing', request, false)
  savePendingRentalRequest('renter', 'listing', second, false)
  savePendingRentalRequest('renter', 'listing', request, false)
  expect(loadPendingRentalRequests('renter', 'listing')).toEqual([second, request])
  expect(loadPendingRentalRequests('another renter', 'listing')).toEqual([])
  expect(loadPendingRentalRequests('renter', 'another listing')).toEqual([])
  savePendingRentalRequest('renter', 'listing', request, true)
  expect(loadPendingRentalRequests('renter', 'listing')).toEqual([second])
})
