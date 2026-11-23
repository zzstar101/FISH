import { expect, test } from 'bun:test'
import { classifyRentalProduct } from '../src/pkg-rental/pages/rental-square/product-types'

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
