import {
  RentalAvailabilitySchema,
  RentalOrderListSchema,
  type RentalOrderRole,
  RentalOrderSchema,
  type RentalRequestInput,
} from '@fish/contracts/rentals/orders'
import { RENTAL_ORDER_ROUTES } from '@fish/contracts/rentals/routes'
import { apiRequest } from '@/lib/request'

export async function fetchRentalAvailability(
  id: string,
  startDate: string,
  endDateExclusive: string,
) {
  return RentalAvailabilitySchema.parse(
    await apiRequest(RENTAL_ORDER_ROUTES.availability(id), {
      query: { startDate, endDateExclusive },
    }),
  )
}

export async function requestRentalOrder(id: string, input: RentalRequestInput) {
  return RentalOrderSchema.parse(
    await apiRequest(RENTAL_ORDER_ROUTES.request(id), {
      method: 'POST',
      body: input,
    }),
  )
}

export async function fetchRentalOrders(role: RentalOrderRole, cursor?: string) {
  return RentalOrderListSchema.parse(
    await apiRequest(RENTAL_ORDER_ROUTES.base, {
      query: { role, cursor },
    }),
  )
}

export async function fetchRentalOrder(id: string) {
  return RentalOrderSchema.parse(await apiRequest(RENTAL_ORDER_ROUTES.detail(id)))
}

export type RentalOrderAction = 'accept' | 'reject' | 'withdraw' | 'cancel' | 'reconfirm'

export async function actOnRentalOrder(
  id: string,
  action: Exclude<RentalOrderAction, 'reconfirm'> | { termsVersion: number },
) {
  const reconfirm = typeof action !== 'string'
  const path = reconfirm ? RENTAL_ORDER_ROUTES.reconfirm(id) : RENTAL_ORDER_ROUTES[action](id)
  return RentalOrderSchema.parse(
    await apiRequest(path, { method: 'POST', body: reconfirm ? action : undefined }),
  )
}
