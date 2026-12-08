import { describe, expect, test } from 'bun:test'
import { createListingPreviewCache } from '@/features/listing/preview-cache'
import type { MockListing, MockUser } from '@/mock/types'

function sampleListing(id = 'lst_demo1'): MockListing {
  return {
    id,
    title: 'iPad Pro 11 寸 256G',
    priceCents: 320000,
    originalPriceCents: null,
    category: 'DIGITAL',
    sub: '',
    condition: 'LIKE_NEW',
    status: 'ACTIVE',
    urgent: false,
    negotiable: true,
    free: false,
    coverUrl: 'https://cdn.example.com/listings/cover.jpg',
    images: [],
    ratio: '3x4',
    badge: null,
    description: '',
    spec: '',
    sellerId: 'usr_seller1',
    seller: null,
    views: 12,
    wants: 3,
    createdHoursAgo: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
  }
}

const sampleSeller: MockUser = {
  id: 'usr_seller1',
  nickname: '广应科小王',
  avatarUrl: null,
  authStatus: 'VERIFIED',
  soldCount: null,
  goodRate: null,
}

describe('createListingPreviewCache', () => {
  test('stash → consume 一次性返回瞬时预览并填充 coverUrl 到 images', () => {
    let nowMs = 1_000
    const cache = createListingPreviewCache({ ttlMs: 30_000, now: () => nowMs })
    cache.stash(sampleListing(), sampleSeller, 'epoch-1')

    const preview = cache.consume('lst_demo1', 'epoch-1')
    expect(preview).not.toBeNull()
    expect(preview?.listing.title).toBe('iPad Pro 11 寸 256G')
    expect(preview?.listing.images).toEqual(['https://cdn.example.com/listings/cover.jpg'])
    expect(preview?.seller.nickname).toBe('广应科小王')

    // 一次性消费：第二次读取返回 null（手动重试不复用旧预览）
    expect(cache.consume('lst_demo1', 'epoch-1')).toBeNull()

    // 身份代次不匹配不串号
    cache.stash(sampleListing(), sampleSeller, 'epoch-1')
    expect(cache.consume('lst_demo1', 'epoch-2')).toBeNull()

    // 超时过期丢弃
    cache.stash(sampleListing(), sampleSeller, 'epoch-1')
    nowMs = 31_001
    expect(cache.consume('lst_demo1', 'epoch-1')).toBeNull()
  })
})
