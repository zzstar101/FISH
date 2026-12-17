import { expect, test } from 'bun:test'
import { resolve } from 'node:path'
import postcss from 'postcss'
import { compileString } from 'sass'
import { readTokens } from '../scripts/export-tokens'
import { RATIO_HEIGHT } from '../src/components/product-card/layout'

const values = new Map(readTokens().map(({ name, resolved }) => [name, resolved]))
const app = resolve(import.meta.dir, '..')
function number(key: string) {
  const value = values.get(`--${key}`)
  if (!value) throw new Error(`Missing ${key}`)
  return Number.parseFloat(value)
}

const styles = postcss.parse(
  compileString(
    `
  @use 'styles/mixins' as *;
  .regular { @include card; }
  .dock { @include glass-bar; }
  .filter { @include filter-chip; }
  .status { @include status-pill; }
  .condition { @include attribute-tag; }
  .promo { @include badge-corner; }
  .free { @include badge-corner(free); }
  .submit { @include btn-brand; }
  .skeleton { @include skeleton; }
`,
    { loadPaths: [resolve(app, 'src')] },
  ).css,
)

function property(selector: string, prop: string) {
  let value: string | undefined
  styles.walkRules((rule) => {
    if (rule.selectors.includes(selector))
      rule.walkDecls(prop, (decl) => {
        value = decl.value
      })
  })
  return value
}

test('双列图片宽高由页面留白与列间距共同决定', async () => {
  const width = (750 - 2 * number('grid-gutter') - number('grid-gap')) / 2
  for (const [ratio, height] of Object.entries(RATIO_HEIGHT)) {
    const [w = 0, h = 0] = ratio.split('x').map(Number)
    expect(height).toBe(Math.round((width * h) / w))
  }
  for (const page of [
    'pages/home',
    'pkg-browse/pages/search',
    'pkg-browse/pages/listing-detail',
    'pkg-vision/pages/vision-result',
  ]) {
    const file = resolve(app, 'src', page, 'index')
    const css = await Bun.file(`${file}.scss`).text()
    expect(css).toContain('var(--grid-gutter)')
    expect(css).toContain('var(--grid-gap)')
    expect(await Bun.file(`${file}.tsx`).text()).toContain(
      "from '@/components/product-card/layout'",
    )
  }
})

test('商品、列表、功能卡的层次与浮栏投影相互独立', () => {
  expect(['card-product-radius', 'card-radius', 'card-feature-radius'].map(number)).toEqual([
    20, 36, 40,
  ])
  expect(number('card-title-size')).toBeGreaterThan(number('fs-body'))
  expect(number('card-title-weight')).toBeGreaterThan(number('fw-regular'))
  expect(property('.regular', 'box-shadow')).toBe('var(--shadow-card)')
  expect(property('.dock', 'box-shadow')).toBe('var(--shadow-dock)')
  expect(values.get('--shadow-card')).not.toEqual(values.get('--shadow-dock'))
})

test('四类标签区分可点击项和静态信息', () => {
  expect(property('.filter.is-on', 'color')).toBe('var(--control-selected-fg)')
  expect(property('.condition', 'background')).toBe('var(--tag-attribute-bg)')
  expect(property('.status.is-pending', 'background')).toBe('var(--tag-pending-bg)')
  expect(property('.promo', 'color')).toBe('var(--tag-promo-fg)')
  expect(property('.free', 'color')).toBe('var(--ok-ink)')
  expect(property('.promo', 'height')).toBe('var(--tag-promo-height)')
  expect(number('filter-height')).toBeGreaterThan(number('tag-status-height'))
  expect(number('tag-status-height')).toBeGreaterThan(number('tag-promo-height'))
})

test('提交中保持文案可读，按钮和加载动画支持减少动态效果', () => {
  for (const [state, role] of [
    [':active', 'pressed'],
    ['.is-pressed', 'pressed'],
    ['[disabled]', 'disabled'],
    ['.is-loading', 'loading'],
    ['.is-busy', 'loading'],
  ] as const) {
    expect(property(`.submit${state}`, 'opacity')).toBe(`var(--btn-${role}-opacity)`)
  }
  expect(number('btn-loading-opacity')).toBeGreaterThan(number('btn-disabled-opacity'))
  expect(number('motion-dot-step') * 2).toBeLessThan(number('motion-dots'))
  expect(number('motion-press')).toBeLessThan(number('motion-panel'))
  const reduced: string[] = []
  styles.walkAtRules('media', (rule) => {
    if (rule.params.includes('prefers-reduced-motion: reduce'))
      rule.walkDecls((decl) => {
        if (decl.value === 'none') reduced.push(decl.prop)
      })
  })
  expect(reduced).toContain('transition')
  expect(reduced).toContain('animation')
})
