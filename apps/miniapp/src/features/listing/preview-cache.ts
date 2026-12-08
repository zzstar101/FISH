import type { ListingDetailView } from '@/mock/api'
import type { MockListing, MockUser } from '@/mock/types'

/**
 * 列表卡 → 商品详情页的 0ms 瞬时预览接力缓存（纯内存，不落磁盘）。
 *
 * 点击商品卡时列表页已经持有封面图、标题、价格、成色标签与卖家基础信息；
 * 在 `navigateTo` 前把它们暂存到这里，详情页进场第 0ms 即可跳过整屏骨架屏直接出图出价，
 * 同时后台并行拉取完整详情、留言、卖家公开资料与同类推荐并在落地时无缝替换。
 *
 * 身份隔离：每条记录绑定写入时的 `viewerKey`（由调用方传入会话代次/指纹），
 * 换号或退出后旧预览立即失效，绝不串号；且 `consume` 为一次性消费，手动重试不会复用旧预览。
 */

export const LISTING_PREVIEW_TTL_MS = 30_000
const MAX_PREVIEW_ENTRIES = 16

type PreviewEntry = {
  view: ListingDetailView
  viewerKey: string
  expiresAt: number
}

export type ListingPreviewCache = {
  stash(listing: MockListing, seller: MockUser | null, viewerKey?: string): void
  consume(id: string, viewerKey?: string): ListingDetailView | null
  clear(): void
}

function buildPreviewView(listing: MockListing, seller: MockUser | null): ListingDetailView {
  const resolvedSeller: MockUser = seller ??
    listing.seller ?? {
      id: listing.sellerId,
      nickname: '',
      avatarUrl: null,
      authStatus: 'UNVERIFIED',
      soldCount: null,
      goodRate: null,
    }
  const images =
    listing.images.length > 0 ? listing.images : listing.coverUrl ? [listing.coverUrl] : []
  return {
    listing: {
      ...listing,
      images,
      sellerId: resolvedSeller.id || listing.sellerId,
    },
    seller: resolvedSeller,
    comments: [],
    similar: [],
  }
}

export function createListingPreviewCache(options?: {
  ttlMs?: number
  now?: () => number
  defaultViewerKey?: () => string
}): ListingPreviewCache {
  const ttlMs = options?.ttlMs ?? LISTING_PREVIEW_TTL_MS
  const now = options?.now ?? Date.now
  const defaultViewerKey = options?.defaultViewerKey ?? (() => '')
  const entries = new Map<string, PreviewEntry>()

  return {
    stash(listing, seller, viewerKey = defaultViewerKey()) {
      if (!listing.id) return
      if (entries.size >= MAX_PREVIEW_ENTRIES && !entries.has(listing.id)) {
        const oldestKey = entries.keys().next().value
        if (oldestKey !== undefined) entries.delete(oldestKey)
      }
      entries.set(listing.id, {
        view: buildPreviewView(listing, seller),
        viewerKey,
        expiresAt: now() + ttlMs,
      })
    },

    consume(id, viewerKey = defaultViewerKey()) {
      const entry = entries.get(id)
      if (!entry) return null
      entries.delete(id)
      if (entry.viewerKey !== viewerKey) return null
      if (now() >= entry.expiresAt) return null
      return entry.view
    },

    clear() {
      entries.clear()
    },
  }
}

export const listingPreviewCache = createListingPreviewCache()
