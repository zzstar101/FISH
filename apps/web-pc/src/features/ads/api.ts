import { ADS_ROUTES } from '@fish/contracts/ads/routes'
import {
  AdminAdImagePreviewSchema,
  AdminNativeAdSchema as AdminAdSchema,
  AdminNativeAdsResponseSchema,
  type AdPlacement,
  AdSlotsResponseSchema,
  type AdStatus,
  type CreateNativeAd,
  type NativeAdSlot,
  SetNativeAdStatusSchema,
  type UpdateNativeAd,
} from '@fish/contracts/ads/schema'
import { WISH_ROUTES } from '@fish/contracts/wishes/routes'
import {
  type TrendingWishesResponse,
  trendingWishesResponseSchema,
} from '@fish/contracts/wishes/schema'
import { apiRequest } from '../../lib/api-client'

export type AdminNativeAd = typeof AdminAdSchema._output

export async function fetchNativeAds(
  placement: AdPlacement,
  signal: AbortSignal,
): Promise<NativeAdSlot[]> {
  const query = new URLSearchParams({ placements: placement })
  const result = AdSlotsResponseSchema.parse(
    await apiRequest(`${ADS_ROUTES.slots}?${query}`, { signal }),
  )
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

export async function fetchAdminAdImagePreview(imageObjectKey: string, signal: AbortSignal) {
  const query = new URLSearchParams({ imageObjectKey })
  return AdminAdImagePreviewSchema.parse(
    await apiRequest(`${ADS_ROUTES.adminImagePreview}?${query}`, { signal }),
  )
}

const SAVE_AD_TIMEOUT_MS = 15_000

async function saveNativeAd(
  path: string,
  method: 'POST' | 'PATCH',
  input: UpdateNativeAd,
  signal: AbortSignal,
): Promise<AdminNativeAd> {
  const timeout = AbortSignal.timeout(SAVE_AD_TIMEOUT_MS)
  try {
    return AdminAdSchema.parse(
      await apiRequest(path, {
        method,
        body: JSON.stringify(input),
        signal: AbortSignal.any([signal, timeout]),
      }),
    )
  } catch (error) {
    if (timeout.aborted && !signal.aborted) {
      throw new Error('保存请求超时。请先刷新广告列表确认保存结果，再重试。')
    }
    throw error
  }
}

export function createNativeAd(input: CreateNativeAd, signal: AbortSignal): Promise<AdminNativeAd> {
  return saveNativeAd(ADS_ROUTES.admin, 'POST', input, signal)
}

export function updateNativeAd(
  id: string,
  input: UpdateNativeAd,
  signal: AbortSignal,
): Promise<AdminNativeAd> {
  return saveNativeAd(ADS_ROUTES.adminDetail(id), 'PATCH', input, signal)
}

export async function setNativeAdStatus(id: string, status: AdStatus): Promise<AdminNativeAd> {
  const input = SetNativeAdStatusSchema.parse({ status })
  return AdminAdSchema.parse(
    await apiRequest(ADS_ROUTES.adminStatus(id), { method: 'POST', body: JSON.stringify(input) }),
  )
}
