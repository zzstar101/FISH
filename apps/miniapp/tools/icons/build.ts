import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { initWasm, Resvg } from '@resvg/resvg-wasm'
import { MANIFEST, TONES, type Tone } from './manifest'

export const ICON_PX = 72

const ROOT = join(import.meta.dir, '..', '..')
export const OUT_DIR = join(ROOT, 'src', 'assets', 'lib-icons')
export const ENTRY = join(ROOT, 'src', 'assets', 'lib-icons.ts')

export interface RenderedIcon {
  /** 文件名，如 `chevron-right-muted@3x.png` */
  file: string
  /** 出口键，如 `chevronRightMuted` */
  key: string
  glyph: string
  tone: Tone
  png: Uint8Array
  /** RGBA，ICON_PX × ICON_PX */
  pixels: Uint8Array
}

const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())

export const iconKey = (glyph: string, tone: Tone) =>
  camel(glyph) + tone[0]?.toUpperCase() + tone.slice(1)

let ready: Promise<void> | undefined
function init() {
  ready ??= (async () => {
    const wasm = Bun.resolveSync('@resvg/resvg-wasm/index_bg.wasm', import.meta.dir)
    await initWasm(await Bun.file(wasm).arrayBuffer())
  })()
  return ready
}

export async function renderAll(): Promise<RenderedIcon[]> {
  await init()
  const out: RenderedIcon[] = []
  for (const [glyph, spec] of Object.entries(MANIFEST)) {
    for (const tone of spec.tones) {
      const variant = spec.active && tone === 'brand' ? 'svg-duotone-mono' : spec.variant
      const path = Bun.resolveSync(
        `kubai-icons-static/${variant}/${spec.name}.svg`,
        import.meta.dir,
      )
      const source = await Bun.file(path).text()
      const svg = spec.filled ? source.replaceAll('fill="none"', 'fill="currentColor"') : source
      const colored = svg.replaceAll('currentColor', TONES[tone])
      const resvg = new Resvg(colored, {
        fitTo: { mode: 'width', value: ICON_PX },
        font: { loadSystemFonts: false },
      })
      const img = resvg.render()
      out.push({
        file: `${glyph}-${tone}@3x.png`,
        key: iconKey(glyph, tone),
        glyph,
        tone,
        png: img.asPng(),
        pixels: new Uint8Array(img.pixels),
      })
      img.free()
      resvg.free()
    }
  }
  return out
}

export function entrySource(icons: RenderedIcon[]): string {
  const sorted = [...icons].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  const imports = sorted.map((i) => `import ${i.key} from '@/assets/lib-icons/${i.file}'`)
  const keys = [...icons].map((i) => `  ${i.key},`)
  return `/**
 * 图标资产出口（唯一入口）。**本文件由 \`tools/icons/build.ts\` 生成，不要手改。**
 *
 * Kubai Icons · MIT · 映射见 tools/icons/manifest.ts。运行 bun run icons 重建。
 */
${imports.join('\n')}

export const ICONS = {
${keys.join('\n')}
} as const

export type IconName = keyof typeof ICONS
`
}

if (import.meta.main) {
  const icons = await renderAll()
  const keep = new Set(icons.map((i) => i.file))
  for (const f of readdirSync(OUT_DIR)) {
    if (!keep.has(f)) unlinkSync(join(OUT_DIR, f))
  }
  for (const i of icons) await Bun.write(join(OUT_DIR, i.file), i.png)
  await Bun.write(ENTRY, entrySource(icons))
  console.log(`icons: ${icons.length} png → ${OUT_DIR}`)
}
