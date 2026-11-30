import { describe, expect, test } from 'bun:test'
import { resolveSellMode } from '@/pages/sell/mode'

async function source(relative: string): Promise<string> {
  return await Bun.file(new URL(`../src/${relative}`, import.meta.url)).text()
}

describe('出物页的出售 / 出租模式', () => {
  test('默认出售；只有显式 mode=rent 且租赁入口开启时才默认出租', () => {
    expect(resolveSellMode(undefined, true)).toBe('sell')
    expect(resolveSellMode('sell', true)).toBe('sell')
    expect(resolveSellMode('rent', true)).toBe('rent')
    expect(resolveSellMode('rent', false)).toBe('sell')
    expect(resolveSellMode('other', true)).toBe('sell')
  })

  test('出物页从 URL 读取模式，并用开关兜底', async () => {
    const page = await source('pages/sell/index.tsx')
    expect(page).toContain('resolveSellMode(router.params.mode, RENTAL_ENTRY_ENABLED)')
    expect(page).toContain('RentalPublishForm')
    expect(page).toContain('const showModeTabs = RENTAL_ENTRY_ENABLED && !editing')
    expect(page).toContain('const modeSwitchLocked = submitting || rentSubmitting')
    expect(page).toContain('{RENTAL_ENTRY_ENABLED ? (')
  })

  test('租赁广场与我的出租空态都打开出物页的出租分段', async () => {
    const square = await source('pkg-rental/pages/rental-square/index.tsx')
    const mine = await source('pkg-rental/pages/rental-mine/index.tsx')

    expect(square).toContain("navigateTo({ url: '/pages/sell/index?mode=rent' })")
    expect(mine).toContain("navigateTo({ url: '/pages/sell/index?mode=rent' })")
    expect(square).not.toContain("navigateTo({ url: '/pkg-rental/pages/rental-publish/index' })")
    expect(mine).not.toContain("navigateTo({ url: '/pkg-rental/pages/rental-publish/index' })")
  })
})
