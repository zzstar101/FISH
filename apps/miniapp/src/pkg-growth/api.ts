import { GROWTH_ROUTES } from '@fish/contracts/growth/routes'
import {
  GrowthAppearanceSchema,
  GrowthCheckinResponseSchema,
  GrowthCosmeticsSchema,
  GrowthLedgerResponseSchema,
  GrowthOverviewSchema,
  type UpdateGrowthAppearance,
} from '@fish/contracts/growth/schema'
import { apiRequest } from '@/lib/request'

export async function fetchGrowth() {
  return GrowthOverviewSchema.parse(await apiRequest(GROWTH_ROUTES.overview))
}

export async function checkIn() {
  return GrowthCheckinResponseSchema.parse(
    await apiRequest(GROWTH_ROUTES.checkin, { method: 'POST', body: {} }),
  )
}

export async function fetchLedger(cursor?: string) {
  const path = cursor
    ? `${GROWTH_ROUTES.ledger}?cursor=${encodeURIComponent(cursor)}`
    : GROWTH_ROUTES.ledger
  return GrowthLedgerResponseSchema.parse(await apiRequest(path))
}

export async function fetchCosmetics() {
  return GrowthCosmeticsSchema.parse(await apiRequest(GROWTH_ROUTES.cosmetics))
}

export async function saveAppearance(input: UpdateGrowthAppearance) {
  return GrowthAppearanceSchema.parse(
    await apiRequest(GROWTH_ROUTES.appearance, { method: 'PATCH', body: input }),
  )
}
