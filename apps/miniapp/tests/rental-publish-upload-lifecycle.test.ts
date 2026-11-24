import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * 出租发布页上传存活判据的回归。
 *
 * `Taro.chooseMedia` 拉起微信原生相册 / 相机时会触发页面的 `onHide` / `onShow`，
 * 而选图 success 回调与 `onShow` 的先后顺序在 iOS / Android、不同机型版本上不一致。
 * 页面如果拿 `useDidHide` 当上传存活判据，选图返回时 `aliveRef` 可能还是 false，
 * `pickAndUpload` 会在第一处判断静默 return —— 图片不出现、也不弹失败提示。
 *
 * 这条只能在源码层守：它依赖 Taro / 微信运行时的回调顺序，纯函数测试覆盖不到
 * （与 `rental-page-wiring.test.ts` 同一手法）。
 */
const PAGE = readFileSync(
  path.join(import.meta.dir, '..', 'src', 'pkg-rental', 'pages', 'rental-publish', 'index.tsx'),
  'utf8',
)

describe('出租发布页上传存活判据', () => {
  test('不能把页面显隐当成上传任务失效', () => {
    expect(PAGE).not.toContain('useDidHide')
    expect(PAGE).not.toContain('useDidShow')
  })

  test('仍然只在本页卸载时把 aliveRef 置 false', () => {
    expect(PAGE).toMatch(
      /useEffect\(\(\) => \{\s*aliveRef\.current = true\s*return \(\) => \{\s*aliveRef\.current = false\s*\}\s*\}, \[\]\)/,
    )
  })
})
