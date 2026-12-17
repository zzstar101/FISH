import { describe, expect, test } from 'bun:test'
import { galleryHeight, galleryIndex } from '../src/components/trade-detail/gallery'

describe('商品与租赁详情图集', () => {
  test('横图和方图按原比例展示，超长和全景封面限制首屏占用', () => {
    expect(galleryHeight(1200, 900)).toBe(75)
    expect(galleryHeight(900, 900)).toBe(100)
    expect(galleryHeight(900, 1600)).toBe(112)
    expect(galleryHeight(2000, 400)).toBe(60)
  })

  test('拿不到有效尺寸时保留稳定的默认高度', () => {
    expect(galleryHeight(0, 600)).toBe(90)
    expect(galleryHeight(800, Number.NaN)).toBe(90)
  })

  test('九图可切到最后一张，详情刷新减少图片时不展示空白页', () => {
    expect(galleryIndex(8, 9)).toBe(8)
    expect(galleryIndex(8, 3)).toBe(2)
    expect(galleryIndex(2, 1)).toBe(0)
    expect(galleryIndex(0, 0)).toBe(0)
  })
})
