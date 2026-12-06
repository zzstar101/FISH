import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'

/**
 * #758 安卓体验专项：内容卡片不得再用实时背景模糊。
 *
 * 这些卡片都不在 DESIGN §4 允许的玻璃面里（TabBar / 吸顶条 / 悬浮主按钮 /
 * 底部操作栏 / 导航栏圆钮），却会在长列表里逐张渲染；Android 设备对
 * `backdrop-filter` 退化或实时采样开销大，滚动时容易掉帧、正文可读性也会变差。
 *
 * 本仓没有 WXSS 渲染基建，只能读样式源码钉住具体选择器（同
 * `tests/tabbar-capsule-sizing.test.ts` 的先例）。
 */
function stripComments(source: string): string {
  let out = ''
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : end + 1
      continue
    }
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i + 2)
      i = end === -1 ? source.length : end - 1
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') i += 1
        i += 1
      }
      out += quote
      if (i < source.length) out += quote
      continue
    }
    out += ch
  }
  return out
}

function matchingBrace(source: string, open: number): number {
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') i += 1
        i += 1
      }
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function ruleBlocks(source: string, selector: string): string[] {
  const clean = stripComments(source)
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const head = new RegExp(`${escaped}(?![\\w-])[^{};]*\\{`, 'g')
  const blocks: string[] = []
  for (const match of clean.matchAll(head)) {
    const open = (match.index ?? 0) + match[0].length - 1
    const close = matchingBrace(clean, open)
    if (close === -1) continue
    blocks.push(clean.slice(open + 1, close))
  }
  return blocks
}

/** 取 `@mixin <name>` 的声明体（深度扫描，支持参数与块内嵌套） */
function mixinBody(style: string, name: string): string {
  const clean = stripComments(style)
  const parts = name.split('.')
  const plainName = parts[parts.length - 1] ?? name
  const head = new RegExp(`@mixin\\s+${plainName}(?![\\w-])[^{]*\\{`).exec(clean)
  if (!head) return ''
  const open = head.index + head[0].length - 1
  const close = matchingBrace(clean, open)
  return close === -1 ? '' : clean.slice(open + 1, close)
}

function mixinNames(style: string): string[] {
  return [...stripComments(style).matchAll(/@mixin\s+([\w-]+)(?![\w-])/g)].map((match) => match[1])
}

/** 把 `@include <name>;` / `@include <name>();`（含命名空间）就地展开成 mixin 声明体（递归） */
function expandMixins(style: string, mixins: string): string {
  let current = style
  for (let round = 0; round < 10; round += 1) {
    const next = current.replace(
      /@include\s+([\w.-]+)\s*(?:\(\s*\))?\s*;/g,
      (whole, name: string) => {
        const body = mixinBody(mixins, name)
        return body === '' ? whole : body
      },
    )
    if (next === current) return current
    current = next
  }
  return current
}

/** 取块体中的直接声明，跳过嵌套块（用于判断某个选择器自身是否声明了属性） */
function directBody(body: string): string {
  let out = ''
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '{') {
      const close = matchingBrace(body, i)
      if (close === -1) break
      i = close
      continue
    }
    out += body[i]
  }
  return out
}

/** 返回直接包含某个属性声明的所有块头（忽略嵌套块的属性） */
function blockHeadersWithDeclaration(source: string, property: string): string[] {
  const clean = stripComments(source)
  const blocks: Array<{ header: string; body: string }> = []

  function walk(start: number, end: number): void {
    let segmentStart = start
    for (let i = start; i < end; i += 1) {
      if (clean[i] === ';' || clean[i] === '}') {
        segmentStart = i + 1
        continue
      }
      if (clean[i] !== '{') continue
      const close = matchingBrace(clean, i)
      if (close === -1) return
      const header = clean.slice(segmentStart, i).trim().replace(/\s+/g, ' ')
      const body = clean.slice(i + 1, close)
      if (header && !header.startsWith('@media') && !header.startsWith('@supports')) {
        blocks.push({ header, body })
      }
      walk(i + 1, close)
      i = close
      segmentStart = close + 1
    }
  }

  walk(0, clean.length)
  return blocks
    .filter(({ body }) =>
      new RegExp(`(?:^|[;{])\\s*(?:-webkit-)?${property}\\s*:`, 'i').test(directBody(body)),
    )
    .map(({ header }) => header)
}

async function readStyle(path: string): Promise<string> {
  return await Bun.file(new URL(`../src/${path}`, import.meta.url)).text()
}

async function readMixins(): Promise<string> {
  return await readStyle('styles/_mixins.scss')
}

async function listScssFiles(): Promise<string[]> {
  const root = fileURLToPath(new URL('../src/', import.meta.url))
  const files: string[] = []
  for await (const file of new Bun.Glob('**/*.scss').scan({ cwd: root })) {
    files.push(file.replaceAll('\\', '/'))
  }
  return files
}

const FORBIDDEN_CONTENT_CARDS = [
  ['pages/wish/index.scss', ['.mw', '.pool']],
  ['pkg-browse/pages/user/index.scss', ['.uhome__stats', '.uhome__selfnote']],
  ['pkg-browse/pages/watchers/index.scss', ['.wt__banner']],
  ['pkg-trade/pages/transaction-meetup/index.scss', ['.meetup__deal']],
  ['pkg-auth/pages/profile-edit/index.scss', ['.pe__card']],
] as const

/**
 * DESIGN §4 允许的玻璃面及选择器：TabBar、吸顶条、悬浮主按钮、底部操作栏、
 * 导航栏圆钮。选择器级白名单避免「文件里有允许的玻璃组件」就放行同文件其他卡片；
 * 新增选择器必须能归入其中一类，否则应由设计稿先确认再放开。
 */
const ALLOWED_BACKDROP_RULES: Record<string, string[]> = {
  'components/back-top/index.scss': ['.backtop'],
  'components/assistant-panel/index.scss': ['.assistant-panel', '.assistant-panel__bar'],
  'components/assistant-companion/index.scss': ['.assistant-companion__bubble'],
  'components/assistant-subscribe-reminder/index.scss': ['.assistant-subscribe-reminder__bubble'],
  'components/legal-doc/index.scss': ['.ld__agree'],
  'components/nav-bar/index.scss': ['.navfloat__btn', '.navfloat--glass'],
  'components/top-bar/index.scss': ['.topbar--glass', '.topbar__back'],
  'custom-tab-bar/index.scss': ['.tabbar'],
  'pages/chat/index.scss': ['.chat__readall'],
  'pages/home/index.scss': ['.home__catnav'],
  'pkg-browse/pages/listing-detail/index.scss': ['.detail__bar', '.detail__back', '&.is-solid'],
  'pkg-browse/pages/user/index.scss': ['.uhome__navreport'],
  'pkg-rental/_rental-theme.scss': ['@mixin dock'],
  'pkg-rental/pages/rental-detail/index.scss': ['.rd__bar'],
  'pkg-rental/pages/rental-publish/index.scss': ['.rp__bar'],
  'pkg-social/pages/wish-publish/index.scss': ['.wp__bar'],
  'pkg-trade/pages/transaction-meetup/index.scss': ['.meetup__bar'],
  'pkg-vision/pages/vision-result/index.scss': ['.vres__back'],
}

const ALLOWED_MIXINS = ['glass', 'glass-bar', 'float-btn'] as const

const OPAQUE_BACKGROUND =
  /background\s*:\s*(?:var\(--glass-bg\)|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0?\.72\s*\))/i

describe('内容卡片玻璃材质（#758）', () => {
  test('列表内容卡片不得带实时背景模糊且保留不透明背景', async () => {
    const mixins = await readMixins()
    for (const [path, selectors] of FORBIDDEN_CONTENT_CARDS) {
      const source = expandMixins(await readStyle(path), mixins)
      for (const selector of selectors) {
        const blocks = ruleBlocks(source, selector)
        expect(blocks.length, `${path} ${selector}`).toBeGreaterThan(0)
        for (const block of blocks) {
          expect(block, `${path} ${selector}`).not.toMatch(/backdrop-filter\s*:/i)
        }
        expect(
          blocks.some((block) => OPAQUE_BACKGROUND.test(block)),
          `${path} ${selector}`,
        ).toBe(true)
      }
    }
  })

  test('backdrop-filter 只出现在 DESIGN 允许的玻璃组件和选择器上', async () => {
    const mixins = await readMixins()
    const allSources = new Map<string, string>()
    for (const path of await listScssFiles()) {
      allSources.set(path, await readStyle(path))
    }
    const mixinPool = [mixins, ...allSources.values()].join('\n')

    for (const name of ALLOWED_MIXINS) {
      expect(mixinBody(mixins, name), `_mixins.scss @mixin ${name}`).toMatch(
        /(?:^|[;{])\s*(?:-webkit-)?backdrop-filter\s*:/i,
      )
    }
    for (const name of mixinNames(mixins)) {
      if (!/(?:^|[;{])\s*(?:-webkit-)?backdrop-filter\s*:/i.test(mixinBody(mixins, name))) continue
      expect(ALLOWED_MIXINS, `_mixins.scss @mixin ${name} 不属于允许的玻璃 mixin`).toContain(name)
    }

    for (const [path, source] of allSources) {
      if (path === 'styles/_mixins.scss') continue
      const expanded = expandMixins(source, mixinPool)
      const headers = blockHeadersWithDeclaration(expanded, 'backdrop-filter')
      const allowed = ALLOWED_BACKDROP_RULES[path] ?? []
      for (const header of headers) {
        expect(allowed, `${path} ${header} 不属于 DESIGN §4 允许的玻璃组件`).toContain(header)
      }
      for (const selector of allowed) {
        expect(headers, `${path} ${selector} 应保留 backdrop-filter`).toContain(selector)
      }
    }
  })

  test('扫描器能识别 -webkit- 前缀的 backdrop-filter', () => {
    const source = '.foo-card { -webkit-backdrop-filter: blur(20px); }'
    expect(blockHeadersWithDeclaration(source, 'backdrop-filter')).toEqual(['.foo-card'])
  })
})
