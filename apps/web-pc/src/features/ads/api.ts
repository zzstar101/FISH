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
  await requestAdWithTimeout(ADS_ROUTES.dismiss(id), { method: 'POST' }, '关闭广告超时，请重试。')
}

export async function fetchAdminNativeAds(signal: AbortSignal): Promise<AdminNativeAd[]> {
  const result = await requestAdWithTimeout(
    ADS_ROUTES.admin,
    { signal },
    '广告列表加载超时，请刷新。',
  )
  return AdminNativeAdsResponseSchema.parse(result).items
}

export async function fetchAdminAdImagePreview(imageObjectKey: string, signal: AbortSignal) {
  const query = new URLSearchParams({ imageObjectKey })
  const result = await requestAdWithTimeout(
    `${ADS_ROUTES.adminImagePreview}?${query}`,
    { signal },
    '原图预览超时，请重试。',
  )
  return AdminAdImagePreviewSchema.parse(result)
}

const AD_REQUEST_TIMEOUT_MS = 15_000

async function requestAdWithTimeout(
  path: string,
  init: RequestInit,
  timeoutMessage: string,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(AD_REQUEST_TIMEOUT_MS)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  try {
    const result = await apiRequest(path, { ...init, signal })
    signal.throwIfAborted()
    return result
  } catch (error) {
    if (timeout.aborted && !init.signal?.aborted) throw new Error(timeoutMessage)
    throw error
  }
}

async function saveNativeAd(
  path: string,
  method: 'POST' | 'PATCH',
  input: UpdateNativeAd,
  signal: AbortSignal,
): Promise<AdminNativeAd> {
  const result = await requestAdWithTimeout(
    path,
    { method, body: JSON.stringify(input), signal },
    '保存请求超时。请先刷新广告列表确认保存结果，再重试。',
  )
  return AdminAdSchema.parse(result)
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
  const result = await requestAdWithTimeout(
    ADS_ROUTES.adminStatus(id),
    { method: 'POST', body: JSON.stringify(input) },
    '更新广告状态超时。请先刷新广告列表确认状态，再重试。',
  )
  return AdminAdSchema.parse(result)
}
