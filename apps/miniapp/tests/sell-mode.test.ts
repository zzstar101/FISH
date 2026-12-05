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
    expect(page).toContain('const modeSwitchLocked = submitting || rentForm.submitting')
    expect(page).toContain("{RENTAL_ENTRY_ENABLED && activeMode === 'rent' ? (")
  })

  /**
   * #739 审查：两份表单曾经同时挂载、用 `display: none` 切换。微信里原生 Input /
   * Textarea / Button 有时不受父级 CSS 隐藏，会在错误的分段露出另一份表单，所以改成
   * 条件渲染；代价是出租表单会卸载，草稿必须由页面级控制器持有。
   */
  test('两个分段都条件渲染，不用 display:none 藏表单；出租草稿在页面级控制器里', async () => {
    const page = await source('pages/sell/index.tsx')
    // 页面自己持有出租表单控制器（卸载后草稿还在）
    expect(page).toContain('const rentForm = useRentalPublishForm()')
    expect(page).toContain('<RentalPublishForm form={rentForm} embedded />')
    // 两个分段各自按 activeMode 条件渲染
    expect(page).toContain("{activeMode === 'sell' ? (")
    expect(page).toContain("{RENTAL_ENTRY_ENABLED && activeMode === 'rent' ? (")
    // 反证：不能再有「两份都挂载 + 用 display 藏」的写法
    expect(page).not.toContain('style={{ display: activeMode')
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
