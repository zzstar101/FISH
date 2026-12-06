/**
 * 页面成品图生成器：`bun run --filter @fish/miniapp artwork`
 *
 * 与 `tools/brand`（母版 + 生成器）同一治理口径：**母版留在 `tools/artwork/`，
 * 产物写进 `src/assets/`**，CI 会重跑一遍并校验 `src/assets` 无 diff。
 *
 * 为满足小程序主包的体积预算（#695），插画与交易入口图按显示尺寸出图。
 * 认证徽章使用 Owner 指定的 275×108 透明底原图，生成时从母版逐字节复制。
 *
 * 出图宽度 = 显示 rpx × 1.5（750rpx 设计宽 → 375pt，再 ×3 —— 与 `tools/brand` 同一条
 * 换算，也是 `lib-icons` 的惯例：显示 48rpx 的图标入库 72px）。
 *
 * | 母版                            | 产物                                          | 输出    | 依据                                        |
 * | ------------------------------- | --------------------------------------------- | ------- | ------------------------------------------- |
 * | `badge-master.png` 275×108      | `src/assets/badge/verified-badge@3x.png`      | 275×108 | `09f84c2a` 原图，通行证 127×50、行内 61×24 |
 * | `campus-crest-master.png` 512²  | `src/assets/page-illustrations/campus-crest.png` | 96×96 | 通行证水印与认证页 64rpx 立体校徽印章      |
 * | `profile-*-master.png` 256²     | `src/assets/page-illustrations/profile-*.png` | 72×72   | `pages/profile` 的 `.profile__cell-ic` 48rpx |
 * | `wish-pool-floor-master.svg`    | `src/assets/page-illustrations/wish-pool-floor.png` | 540×465 | 许愿池底鹅卵石与池角琉璃荷叶（PNG-8，≤ 35 KiB） |
 * | `wish-koi-gold-master.svg`      | `src/assets/page-illustrations/wish-koi-gold.png` | 198×99 | 许愿池鎏金锦鲤（显示 132×66rpx）           |
 * | `wish-koi-ice-master.svg`       | `src/assets/page-illustrations/wish-koi-ice.png` | 198×99 | 许愿池冰蓝锦鲤（显示 132×66rpx）           |
 *
 * 徽章显示宽度按 275:108 的画布比例四舍五入，各消费位使用 `aspectFit`。
 *
 * 输出是确定的（同一母版重跑字节不变）。母版是设计稿原字节，换图必须找 Owner 出手稿重出，
 * 不要自己缩图后覆盖母版。
 */
import { readdirSync, unlinkSync } from 'node:fs'
import { initWasm, Resvg } from '@resvg/resvg-wasm'
import { indexedPng } from './indexed-png'

const HERE = import.meta.dir
const ICON_OUT_DIR = `${HERE}/../../src/assets/page-illustrations`
const BADGE_OUT_DIR = `${HERE}/../../src/assets/badge`

/** Owner 指定保留 09f84c2a 透明底徽章原图的字节。 */
const BADGE_MASTER = 'badge-master.png'

/** 广应科立体纯校徽母版：512×512 透明底，供通行证暗纹与认证页印章使用 */
const CAMPUS_CREST_MASTER = 'campus-crest-master.png'
const CAMPUS_CREST_SIZE = 96

/** 「我的」交易入口图：母版 256×256，显示 48rpx */
const PROFILE_ICONS = [
  'profile-onsale',
  'profile-sold',
  'profile-bought',
  'profile-review',
  'profile-reports',
] as const
const PROFILE_ICON_SIZE = 72

/** 许愿池矢量装饰母版与输出画布尺寸（显示 rpx × 1.5） */
const WISH_ARTWORKS = [
  { name: 'wish-pool-floor', width: 540, maxBytes: 35 * 1024 },
  { name: 'wish-koi-gold', width: 198, maxBytes: 8 * 1024 },
  { name: 'wish-koi-ice', width: 198, maxBytes: 8 * 1024 },
] as const

await initWasm(
  await Bun.file(Bun.resolveSync('@resvg/resvg-wasm/index_bg.wasm', HERE)).arrayBuffer(),
)

await Bun.write(`${BADGE_OUT_DIR}/verified-badge@3x.png`, Bun.file(`${HERE}/${BADGE_MASTER}`))
console.log('verified-badge@3x.png  275×108')

await Bun.write(
  `${ICON_OUT_DIR}/campus-crest.png`,
  await resize(`${HERE}/${CAMPUS_CREST_MASTER}`, CAMPUS_CREST_SIZE, CAMPUS_CREST_SIZE),
)
console.log(`campus-crest.png       ${CAMPUS_CREST_SIZE}×${CAMPUS_CREST_SIZE}`)

for (const name of PROFILE_ICONS) {
  await Bun.write(
    `${ICON_OUT_DIR}/${name}.png`,
    await resize(`${HERE}/${name}-master.png`, PROFILE_ICON_SIZE, PROFILE_ICON_SIZE),
  )
  console.log(`${`${name}.png`.padEnd(22)}${PROFILE_ICON_SIZE}×${PROFILE_ICON_SIZE}`)
}

for (const item of WISH_ARTWORKS) {
  const png = await renderSvg(`${HERE}/${item.name}-master.svg`, item.width)
  if (png.length > item.maxBytes) {
    throw new Error(`${item.name}.png: ${png.length} B exceeds ${item.maxBytes} B`)
  }
  await Bun.write(`${ICON_OUT_DIR}/${item.name}.png`, png)
  console.log(`${`${item.name}.png`.padEnd(22)}${png.length} B`)
}

// 只清理本生成器负责的 `profile-*.png` 与 `wish-*.png`（同目录还有首页分类图与 banner，不归这里管）：
// 母版改名 / 退役后不会留下没人引用的旧图
const keep = new Set([
  ...PROFILE_ICONS.map((name) => `${name}.png`),
  ...WISH_ARTWORKS.map((item) => `${item.name}.png`),
])
for (const f of readdirSync(ICON_OUT_DIR)) {
  if ((f.startsWith('profile-') || (f.startsWith('wish-') && f.endsWith('.png'))) && !keep.has(f)) {
    unlinkSync(`${ICON_OUT_DIR}/${f}`)
  }
}

/**
 * 把矢量 SVG 母版光栅化到目标宽度。
 * 同样走 resvg，确保 macOS / Linux CI 产物逐字节一致。
 */
async function renderSvg(path: string, width: number): Promise<Uint8Array> {
  const svg = await Bun.file(path).text()
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { loadSystemFonts: false },
  })
  const image = resvg.render()
  const png = indexedPng(image.pixels, image.width, image.height)
  image.free()
  resvg.free()
  return png
}

/**
 * 把母版位图重采样到目标画布。
 *
 * 走 resvg（而不是 `sips` / `sharp`）：母版是位图，套一层 `<image>` 后由 resvg 缩放，
 * 跨平台（macOS / Linux CI）逐字节一致，与 `tools/brand` 同一个渲染器。
 */
async function resize(path: string, width: number, height: number): Promise<Uint8Array> {
  const master = new Uint8Array(await Bun.file(path).arrayBuffer())
  const href = `data:image/png;base64,${Buffer.from(master).toString('base64')}`
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `viewBox="0 0 ${width} ${height}">` +
    `<image href="${href}" width="${width}" height="${height}"/></svg>`
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { loadSystemFonts: false },
  })
  const image = resvg.render()
  const png = image.asPng()
  image.free()
  resvg.free()
  return png
}
