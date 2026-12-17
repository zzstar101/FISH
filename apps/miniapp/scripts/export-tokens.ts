import { resolve } from 'node:path'
import postcss from 'postcss'
import { compile } from 'sass'

const app = resolve(import.meta.dir, '..')

export function readTokens() {
  const values = new Map<string, string>()
  const css = compile(resolve(app, 'src/styles/_tokens.scss')).css
  postcss.parse(css).walkRules('page', (rule) => {
    rule.walkDecls(/^--/, ({ prop, value }) => {
      if (values.has(prop)) throw new Error(`Duplicate token ${prop}`)
      values.set(prop, value.replace(/\s+/g, ' '))
    })
  })
  function expand(key: string, stack: string[] = []): string {
    const value = values.get(key)
    if (!value || stack.includes(key)) {
      throw new Error(`Invalid token path: ${[...stack, key].join(' → ')}`)
    }
    return value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => expand(name, [...stack, key]))
  }
  return Array.from(values, ([name, source]) => ({ name, source, resolved: expand(name) }))
}

if (import.meta.main) {
  const dir = process.argv[2]
  if (!dir) throw new Error('Usage: bun scripts/export-tokens.ts <output-directory>')
  const tokens = readTokens()
  const css = tokens.map(({ name, source }) => {
    const preview = source.replace(/(\d+(?:\.\d+)?)px\b/g, (_, n: string) => `${Number(n) / 2}px`)
    return `  ${name}: ${preview};`
  })
  const csv = tokens.map(({ name, source, resolved }) =>
    [name, source, resolved].map((field) => `"${field.replaceAll('"', '""')}"`).join(','),
  )
  await Bun.write(
    resolve(dir, 'tokens.css'),
    `/* 375px 预览，尺寸为源码的一半 */\n:root {\n${css.join('\n')}\n}\n`,
  )
  await Bun.write(
    resolve(dir, 'tokens.json'),
    JSON.stringify({ designWidth: 750, unit: 'SCSS px → rpx', tokens }, null, 2),
  )
  await Bun.write(
    resolve(dir, 'tokens.csv'),
    `\uFEFF令牌,源码值（px 转 rpx）,解析值（px 转 rpx）\r\n${csv.join('\r\n')}\r\n`,
  )
  console.log(`Exported ${tokens.length} tokens`)
}
