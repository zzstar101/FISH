import { describe, expect, test } from 'bun:test'
import {
  consumeWishesDirty,
  consumeWishReturnToMine,
  markWishesDirty,
} from '../src/features/wish/refresh'
import { wishPoolKeyword } from '../src/pages/wish/list-state'

describe('晴光锦鲤许愿池', () => {
  test('热词能匹配全角和带多余空白的池底数据', () => {
    expect(wishPoolKeyword('  ｉＰａｄ　 电容笔 ')).toBe('ipad 电容笔')
    expect(wishPoolKeyword('机械键盘')).not.toBe(wishPoolKeyword('无线机械键盘'))
  })

  test('发布回流把实际创建的 ID 一次性交给许愿页', () => {
    markWishesDirty('wsh_created')
    expect(consumeWishReturnToMine()).toBe('wsh_created')
    expect(consumeWishReturnToMine()).toBeNull()
    expect(consumeWishesDirty()).toBe(true)
    expect(consumeWishesDirty()).toBe(false)
  })
})
