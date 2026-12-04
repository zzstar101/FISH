import { ADS_ROUTES } from '@fish/contracts/ads/routes'
import {
  AdminNativeAdSchema as AdminAdSchema,
  AdminNativeAdsResponseSchema,
  type AdPlacement,
  AdSlotsResponseSchema,
  type AdStatus,
  type CreateNativeAd,
  type NativeAdSlot,
  SetNativeAdStatusSchema,
} from '@fish/contracts/ads/schema'
import { WISH_ROUTES } from '@fish/contracts/wishes/routes'
import {
  type TrendingWishesResponse,
  trendingWishesResponseSchema,
} from '@fish/contracts/wishes/schema'
import { apiRequest } from '../../lib/api-client'

export type AdminNativeAd = typeof AdminAdSchema._output

export async function fetchNativeAds(placement: AdPlacement): Promise<NativeAdSlot[]> {
  const query = new URLSearchParams({ placements: placement })
  const result = AdSlotsResponseSchema.parse(await apiRequest(`${ADS_ROUTES.slots}?${query}`))
  return result.slots[placement] ?? []
}

export async function fetchTrendingWishes(): Promise<TrendingWishesResponse> {
  const query = new URLSearchParams({ limit: '8' })
  return trendingWishesResponseSchema.parse(await apiRequest(`${WISH_ROUTES.trending}?${query}`))
}

export async function dismissNativeAd(id: string): Promise<void> {
  await apiRequest(ADS_ROUTES.dismiss(id), { method: 'POST' })
}

export async function fetchAdminNativeAds(): Promise<AdminNativeAd[]> {
  return AdminNativeAdsResponseSchema.parse(await apiRequest(ADS_ROUTES.admin)).items
}

export async function createNativeAd(input: CreateNativeAd): Promise<AdminNativeAd> {
  return AdminAdSchema.parse(
    await apiRequest(ADS_ROUTES.admin, { method: 'POST', body: JSON.stringify(input) }),
  )
}

export async function updateNativeAd(
  id: string,
  input: Partial<CreateNativeAd>,
): Promise<AdminNativeAd> {
  return AdminAdSchema.parse(
    await apiRequest(ADS_ROUTES.adminDetail(id), { method: 'PATCH', body: JSON.stringify(input) }),
  )
}

export async function setNativeAdStatus(id: string, status: AdStatus): Promise<AdminNativeAd> {
  const input = SetNativeAdStatusSchema.parse({ status })
  return AdminAdSchema.parse(
    await apiRequest(ADS_ROUTES.adminStatus(id), { method: 'POST', body: JSON.stringify(input) }),
  )
}
