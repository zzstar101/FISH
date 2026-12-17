import { describe, expect, test } from 'bun:test'

/**
 * 三点「颜色深度波」加载指示器的接线（弱验证，先例
 * `assistant-subscribe-reminder-wiring.test.ts`）：仓库没有 Taro 组件渲染基建，
 * 只能读源码文本钉住形状 —— 三颗点、依次递增的 `animation-delay`、共用一条
 * `opacity` 关键帧。防止有人把动画改成缩放/旋转、漏掉某一颗点，或者把三点做成
 * 同一延迟，导致「波」不成立。
 */

async function source(rel: string): Promise<string> {
  return Bun.file(new URL(rel, import.meta.url)).text()
}

describe('LoaderDots 三点颜色深度波', () => {
  test('渲染三颗点，且带无障碍语义', async () => {
    const tsx = await source('../src/components/loader-dots/index.tsx')
    // 三个点各一个，类名带 1/2/3 后缀
    expect((tsx.match(/loader-dots__dot--\d/g) ?? []).length).toBe(3)
    expect(tsx).toContain('loader-dots__dot--1')
    expect(tsx).toContain('loader-dots__dot--2')
    expect(tsx).toContain('loader-dots__dot--3')
    // 纯 UI 加载态应可被读屏识别
    expect(tsx).toContain('role="status"')
    expect(tsx).toContain('aria-label="加载中"')
  })

  test('三个点用递增 animation-delay 错开，形成从左到右的波', async () => {
    const scss = await source('../src/components/loader-dots/index.scss')
    // SCSS 用嵌套写法：`&__dot--1` 展开即 `.loader-dots__dot--1`
    expect(scss).toMatch(/&__dot--1\s*\{\s*animation-delay:\s*0s/)
    expect(scss).toMatch(/&__dot--2\s*\{\s*animation-delay:\s*var\(--motion-dot-step\)/)
    expect(scss).toMatch(
      /&__dot--3\s*\{\s*animation-delay:\s*calc\(2 \* var\(--motion-dot-step\)\)/,
    )
  })

  test('共用一条 opacity 深度波关键帧（不是缩放/旋转）', async () => {
    const scss = await source('../src/components/loader-dots/index.scss')
    expect(scss).toContain('@keyframes loader-dots-wave')
    const keyframes = scss.slice(scss.indexOf('@keyframes loader-dots-wave'))
    expect(keyframes).toContain('opacity: 0.32')
    expect(keyframes).toContain('opacity: 1')
    expect(keyframes).toContain('opacity: 0.6')
    // 三个点共用 `.__dot` 上那一条 animation，不是各写一条
    expect((scss.match(/animation:\s*loader-dots-wave/g) ?? []).length).toBe(1)
  })

  test('颜色走设计令牌：默认 --brand，可 --loader-dots-color 覆盖，且不写死色值', async () => {
    const scss = await source('../src/components/loader-dots/index.scss')
    // 默认取品牌色令牌，覆盖口保留
    expect(scss).toContain('var(--loader-dots-color, var(--brand))')
    expect(scss).toContain('background: currentColor')
    // 守门：不许把参考图里的黄/金色写死进来，颜色必须走令牌
    expect(scss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(scss).not.toMatch(/\brgba?\(/)
  })
})
