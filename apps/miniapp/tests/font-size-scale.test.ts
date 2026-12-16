import { expect, test } from 'bun:test'
import { resolve } from 'node:path'
import { readTokens } from '../scripts/export-tokens'

const root = resolve(import.meta.dir, '..')
const tokens = new Map(readTokens().map(({ name, resolved }) => [name, resolved]))
const scale = [20, 22, 24, 26, 28, 32, 34, 40, 48, 54]

test('字号阶梯与设计约定一致，已有档位直接引用令牌', async () => {
  const names = ['2xs', 'xs', 'sm', 'body', 'lead', 'title', 'lg', 'h3', 'h2', 'h1']
  expect(names.map((name) => tokens.get(`--fs-${name}`))).toEqual(scale.map((n) => `${n}px`))
  const issues: string[] = []
  for (const file of new Bun.Glob('src/**/*.scss').scanSync(root)) {
    const scss = await Bun.file(resolve(root, file)).text()
    const code = scss.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    for (const [match, size] of code.matchAll(/\bfont-size:\s*(\d+)px\s*[;}]/g)) {
      if (scale.includes(Number(size))) issues.push(`${file}: ${match}`)
    }
  }
  expect(issues).toEqual([])
})

test('组件别名全部可解析，页面与原生配置同色', async () => {
  for (const [key, value] of tokens) expect(value, key).not.toContain('var(')
  for (const [role, base] of [
    ['--bubble-mine', '--brand'],
    ['--quote-fg-mine', '--text-primary'],
    ['--card-border', '--border-default'],
    ['--state-gap', '--space-12'],
    ['--tag-pending-bg', '--brand'],
    ['--nav-title-weight', '--fw-semibold'],
  ] as const) {
    expect(tokens.has(base)).toBe(true)
    expect(tokens.get(role)).toBe(tokens.get(base))
  }
  const config = await Bun.file(resolve(root, 'src/app.config.ts')).text()
  expect(config).toContain(`selectedColor: '${tokens.get('--brand')?.toUpperCase()}'`)
  expect(config).toContain(`backgroundColor: '${tokens.get('--bg-page')?.toUpperCase()}'`)
})
