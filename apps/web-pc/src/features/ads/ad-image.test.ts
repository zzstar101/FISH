import { expect, test } from 'bun:test'
import { ApprovedAdImageKeySchema, NativeAdTargetSchema } from '@fish/contracts/ads/schema'
import { approvedAdImageKey } from './ad-image'

const user = 'usr_01jc000000e00800000000000b'
const media = 'med_01jc000000e008000000001w02'
const original = `listings/${user}/${media}.png`
const review = `listing-review-media/${user}/${media}.png`

test('广告只使用公开原图，拒绝待审键与缩略图', () => {
  expect(ApprovedAdImageKeySchema.safeParse(review).success).toBe(false)
  expect(approvedAdImageKey(review)).toBeNull()
  expect(approvedAdImageKey(`https://cdn.example.com/${review}`)).toBeNull()
  expect(approvedAdImageKey(`listings/${user}/${media}-thumb.webp`)).toBeNull()
  expect(approvedAdImageKey(original)).toBe(original)
  expect(approvedAdImageKey(`https://cdn.example.com/bucket/${original}?v=1`)).toBe(original)
})

test('广告表单与 API 共用跳转校验', () => {
  for (const input of ['/search', '/pc/wish', 'http://example.com', 'https://name@example.com']) {
    expect(NativeAdTargetSchema.safeParse(input).success).toBe(false)
  }
  expect(NativeAdTargetSchema.parse(' /pkg-browse/pages/search/index?q=camera ')).toBe(
    '/pkg-browse/pages/search/index?q=camera',
  )
  expect(NativeAdTargetSchema.safeParse('https://example.com/campus').success).toBe(true)
})
