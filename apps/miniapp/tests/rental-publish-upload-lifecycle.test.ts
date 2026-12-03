import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * 出租发布页上传存活判据的回归。
 *
 * `Taro.chooseMedia` 拉起微信原生相册 / 相机时会触发页面的 `onHide` / `onShow`，
 * 而选图 success 回调与 `onShow` 的先后顺序在 iOS / Android、不同机型版本上不一致。
 * 页面如果拿 `useDidHide` 当上传存活判据，选图返回时存活标记可能还是 false，
 * `pickAndUpload` 会在第一处判断静默 return —— 图片不出现、也不弹失败提示。
 *
 * #739 之后表单状态搬到了 `features/rental/publish/use-form.ts` 的控制器里，
 * 判据跟着搬家：这里改为守控制器源码。
 *
 * 这条只能在源码层守：它依赖 Taro / 微信运行时的回调顺序，纯函数测试覆盖不到
 * （与 `rental-page-wiring.test.ts` 同一手法）。
 */
const FORM = readFileSync(
  path.join(import.meta.dir, '..', 'src', 'features', 'rental', 'publish', 'use-form.ts'),
  'utf8',
)

describe('出租发布表单上传存活判据', () => {
  test('不能把页面显隐当成上传任务失效', () => {
    expect(FORM).not.toContain('useDidHide')
    expect(FORM).not.toContain('useDidShow')
  })

  test('仍然只在组件卸载时把 mountedRef 置 false', () => {
    expect(FORM).toMatch(
      /useEffect\(\(\) => \{\s*mountedRef\.current = true\s*return \(\) => \{\s*mountedRef\.current = false\s*\}\s*\}, \[\]\)/,
    )
  })
})
