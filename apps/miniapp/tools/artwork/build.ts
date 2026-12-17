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
 * | Kubai Icons SVG | 首页分类、个人中心、空状态 | 72² / 96² / 144² | 显示尺寸 × 1.5 |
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
import { TONES } from '../icons/manifest'
import { indexedPng } from './indexed-png'

const HERE = import.meta.dir
const ICON_OUT_DIR = `${HERE}/../../src/assets/page-illustrations`
const BADGE_OUT_DIR = `${HERE}/../../src/assets/badge`

/** Owner 指定保留 09f84c2a 透明底徽章原图的字节。 */
const BADGE_MASTER = 'badge-master.png'

/** 广应科立体纯校徽母版：512×512 透明底，供通行证暗纹与认证页印章使用 */
const CAMPUS_CREST_MASTER = 'campus-crest-master.png'
const CAMPUS_CREST_SIZE = 96

const KUBAI_ARTWORKS = [
  { name: 'home-recommend', source: 'svg/crown', width: 96 },
  { name: 'home-rental', source: 'svg/calendar-clock', width: 144 },
  { name: 'home-books', source: 'svg/book-stack', width: 96 },
  { name: 'home-digital', source: 'svg/headphones', width: 96 },
  { name: 'home-transport', source: 'svg/bicycle', width: 96 },
  { name: 'home-daily', source: 'svg/mug', width: 96 },
  { name: 'home-sports', source: 'svg/dumbbell', width: 96 },
  { name: 'home-apparel', source: 'svg/shirt', width: 96 },
  { name: 'home-beauty', source: 'svg/lipstick', width: 96 },
  { name: 'home-other', source: 'svg/gift', width: 96 },
  { name: 'empty-box', source: 'svg/package', width: 144 },
  { name: 'empty-search', source: 'svg/search', width: 144 },
  { name: 'empty-message', source: 'svg/message-square', width: 144 },
  { name: 'empty-bell', source: 'svg/bell', width: 144 },
  { name: 'empty-users', source: 'svg/users', width: 144 },
  { name: 'empty-shield', source: 'svg/shield', width: 144 },
  { name: 'empty-clock', source: 'svg/clock', width: 144 },
  { name: 'empty-heart', source: 'svg/heart', width: 144 },
  { name: 'empty-order', source: 'svg/receipt', width: 144 },
  { name: 'profile-onsale', source: 'svg/store', width: 96 },
  { name: 'profile-sold', source: 'svg/package-right', width: 96 },
  { name: 'profile-bought', source: 'svg/shopping-bag', width: 96 },
  { name: 'profile-rental', source: 'svg/calendar-clock', width: 96 },
  { name: 'profile-review', source: 'svg/messages-star', width: 96 },
  { name: 'profile-verify', source: 'svg-duotone-mono/badge-verified', width: 72 },
  { name: 'profile-cosmetics', source: 'svg-duotone-mono/shirt', width: 72 },
  { name: 'profile-ledger', source: 'svg-duotone-mono/book-text', width: 72 },
  { name: 'profile-invite', source: 'svg-duotone-mono/users-round', width: 72 },
  { name: 'profile-reports', source: 'svg-duotone-mono/flag', width: 72 },
] as const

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

for (const { name, source, width } of KUBAI_ARTWORKS) {
  const path = Bun.resolveSync(`kubai-icons-static/${source}.svg`, HERE)
  const svg = await Bun.file(path).text()
  const png = renderSvg(svg.replaceAll('currentColor', TONES.brand), width)
  await Bun.write(`${ICON_OUT_DIR}/${name}.png`, png)
  console.log(`${name}.png  ${png.length} B`)
}

for (const item of WISH_ARTWORKS) {
  const png = renderSvg(await Bun.file(`${HERE}/${item.name}-master.svg`).text(), item.width)
  if (png.length > item.maxBytes) {
    throw new Error(`${item.name}.png: ${png.length} B exceeds ${item.maxBytes} B`)
  }
  await Bun.write(`${ICON_OUT_DIR}/${item.name}.png`, png)
  console.log(`${`${item.name}.png`.padEnd(22)}${png.length} B`)
}

const keep = new Set([
  ...KUBAI_ARTWORKS.map(({ name }) => `${name}.png`),
  ...WISH_ARTWORKS.map((item) => `${item.name}.png`),
])
for (const f of readdirSync(ICON_OUT_DIR)) {
  if (/^(home|profile|empty|wish)-.*\.png$/.test(f) && !keep.has(f)) {
    unlinkSync(`${ICON_OUT_DIR}/${f}`)
  }
}

/**
 * 把矢量 SVG 母版光栅化到目标宽度。
 * 同样走 resvg，确保 macOS / Linux CI 产物逐字节一致。
 */
function renderSvg(svg: string, width: number): Uint8Array {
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
