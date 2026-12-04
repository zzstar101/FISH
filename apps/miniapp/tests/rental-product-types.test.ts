import { expect, test } from 'bun:test'
import {
  classifyRentalProduct,
  formatRentalAvailability,
  formatRentalFilterSummary,
} from '../src/features/rental/product-types'
import { classifyRentalProduct as classifyFromSquare } from '../src/pkg-rental/pages/rental-square/product-types'

test('用常见型号识别相机和手机，优先匹配标题中先出现的设备', () => {
  expect(classifyRentalProduct('佳能 R50')).toBe('camera')
  expect(classifyRentalProduct('富士 X-T30 II')).toBe('camera')
  expect(classifyRentalProduct('索尼 A6400')).toBe('camera')
  expect(classifyRentalProduct('小米 17')).toBe('phone')
  expect(classifyRentalProduct('iPhone 16 附赠镜头保护套')).toBe('phone')
  expect(classifyRentalProduct('小米 55 英寸电视')).toBe('av')
  expect(classifyRentalProduct('充电宝')).toBe('other')
})

test('只有品牌和型号的相机仍可在相机分类找到', () => {
  for (const title of ['DJI Pocket 3', 'Sony A7C II', '尼康 D750', 'Canon 5D Mark IV']) {
    expect(classifyRentalProduct(title)).toBe('camera')
  }
})

test('识别数码商品常用的系列和型号别名', () => {
  expect(classifyRentalProduct('华为 P60 Pro')).toBe('phone')
  expect(classifyRentalProduct('联想 ThinkPad X1 Carbon')).toBe('computer')
  expect(classifyRentalProduct('AirPods Pro 2')).toBe('av')
  expect(classifyRentalProduct('Sony A7II')).toBe('camera')
})

test('区分同系列手机和平板，识别紧接型号的版本名', () => {
  expect(classifyRentalProduct('大疆 Pocket 3')).toBe('camera')
  expect(classifyRentalProduct('理光 GR IIIx')).toBe('camera')
  expect(classifyRentalProduct('华为 MatePad 11')).toBe('computer')
  expect(classifyRentalProduct('小米14Ultra')).toBe('phone')
  expect(classifyRentalProduct('荣耀 MagicBook 14 笔记本')).toBe('computer')
  expect(classifyRentalProduct('荣耀 MagicPad 2 平板')).toBe('computer')
})

test('只有品牌和型号的相机、台式机、手机和平板仍进入正确分类', () => {
  expect(classifyRentalProduct('索尼 A7M4')).toBe('camera')
  expect(classifyRentalProduct('Sony ZV-E10')).toBe('camera')
  expect(classifyRentalProduct('Mac mini M4')).toBe('computer')
  expect(classifyRentalProduct('华为 nova 13')).toBe('phone')
  expect(classifyRentalProduct('三星 Galaxy Tab S9')).toBe('computer')
  expect(classifyRentalProduct('三星 Galaxy S24')).toBe('phone')
})

test('识别电脑和平板型号的连写形式', () => {
  expect(classifyRentalProduct('Mac miniM4')).toBe('computer')
  expect(classifyRentalProduct('三星 Galaxy TabS9')).toBe('computer')
  expect(classifyRentalProduct('三星GalaxyTab S9')).toBe('computer')
  expect(classifyFromSquare('佳能 R50')).toBe('camera')
})

test('formatRentalAvailability 生成今日/明日/具体日期/不可约文案', () => {
  expect(formatRentalAvailability(null, '2026-12-02')).toEqual({ text: '暂不可约', live: false })
  expect(formatRentalAvailability('2026-12-01', '2026-12-02')).toEqual({
    text: '今日可取',
    live: true,
  })
  expect(formatRentalAvailability('2026-12-02', '2026-12-02')).toEqual({
    text: '今日可取',
    live: true,
  })
  expect(formatRentalAvailability('2026-12-03', '2026-12-02')).toEqual({
    text: '明日可取',
    live: true,
  })
  expect(formatRentalAvailability('2026-12-31', '2026-12-31')).toEqual({
    text: '今日可取',
    live: true,
  })
  expect(formatRentalAvailability('2027-01-01', '2026-12-31')).toEqual({
    text: '明日可取',
    live: true,
  })
  expect(formatRentalAvailability('2026-12-06', '2026-12-02')).toEqual({
    text: '12.06 可取',
    live: false,
  })
})

test('formatRentalFilterSummary 生成非默认排序与天数摘要', () => {
  expect(formatRentalFilterSummary('newest', undefined)).toBe('')
  expect(formatRentalFilterSummary('priceAsc', undefined)).toBe('低价')
  expect(formatRentalFilterSummary('priceDesc', 3)).toBe('高价 · 3天+')
  expect(formatRentalFilterSummary('newest', 7)).toBe('7天+')
})
