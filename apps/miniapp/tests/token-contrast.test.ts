import { expect, test } from 'bun:test'
import { readTokens } from '../scripts/export-tokens'

const tokens = new Map(readTokens().map(({ name, resolved }) => [name, resolved]))

function token(key: string) {
  const value = tokens.get(key)
  if (!value) throw new Error(`Missing token ${key}`)
  return value
}

function rgb(hex: string) {
  if (!/^#[\da-f]{6}$/i.test(hex)) throw new Error(`Expected opaque RGB, received ${hex}`)
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))
}

function luminance(channels: number[]) {
  const weights = [0.2126, 0.7152, 0.0722]
  return channels.reduce((total, c, i) => {
    const s = c / 255
    const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    return total + (weights[i] ?? 0) * linear
  }, 0)
}

function check(fg: string, bg: number[]) {
  const a = luminance(rgb(token(fg)))
  const b = luminance(bg)
  const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  expect(ratio, `${fg} on rgb(${bg.join(',')})`).toBeGreaterThanOrEqual(4.5)
}

test('我方引用文字在实际叠加底色上可读', () => {
  const overlay = token('--quote-bg-mine')
  const match = /^rgba\(\s*255,\s*255,\s*255,\s*([\d.]+)\s*\)$/.exec(overlay)
  if (!match) throw new Error(`Expected translucent white, received ${overlay}`)
  const alpha = Number(match[1])
  const background = rgb(token('--bubble-mine')).map((c) =>
    Math.round(255 * alpha + c * (1 - alpha)),
  )
  check('--quote-fg-mine', background)
})

test('数字徽标白字与深红底色对比度', () => {
  check('--text-inverse', rgb(token('--badge-count-bg')))
})

test('红色金额与警示色独立，在卡片和输入框上可读', () => {
  expect(token('--price-hot')).not.toBe(token('--danger'))
  for (const bg of ['--bg-card', '--bg-page', '--ice', '--danger-weak']) {
    check('--price-hot', rgb(token(bg)))
  }
})

test('缺省说明在浅色背景上可读，骨架底色与高光区分', () => {
  for (const bg of ['--bg-page', '--bg-card']) check('--state-description', rgb(token(bg)))
  const base = luminance(rgb(token('--skeleton-base')))
  const highlight = luminance(rgb(token('--skeleton-highlight')))
  expect(base).toBeLessThan(highlight)
  expect(highlight).toBeLessThan(luminance(rgb(token('--bg-page'))))
})

test('主按钮白字在两端和中间色上都可读', () => {
  const stops = token('--btn-primary-bg').match(/#[a-f\d]{6}/gi) ?? []
  expect(stops).toHaveLength(2)
  const [start, end] = stops
  if (!start || !end) throw new Error('Expected two gradient stops')
  const a = rgb(start)
  const b = rgb(end)
  for (let step = 0; step <= 100; step++) {
    const t = step / 100
    check(
      '--btn-primary-fg',
      a.map((c, i) => Math.round(c * (1 - t) + (b[i] ?? 0) * t)),
    )
  }
})

test('辅助文字在页面和卡片底上都可读', () => {
  for (const key of ['--bg-page', '--bg-card', '--ice', '--accent-weak'])
    check('--text-caption', rgb(token(key)))
})

test('筛选、商品属性和营销角标的文字与底色可区分', () => {
  for (const role of ['filter', 'control-selected', 'tag-attribute', 'tag-promo']) {
    check(`--${role}-fg`, rgb(token(`--${role}-bg`)))
  }
})
