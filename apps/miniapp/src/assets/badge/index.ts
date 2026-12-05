/**
 * 认证徽章资产出口（#534）。页面与组件只从这里取，不直接 import png。
 *
 * 与 `@/assets/lib-icons` 的分工：
 * - `lib-icons` 是**单色语义图标**：字形 × 语义色，由 `tools/icons/build.ts` 从 SVG 生成，
 *   显示尺寸只走 24/32/40/48 的正方形四档，清单外的文件会被生成器删掉；
 * - 这里是**多色横向成品图**（设计稿「认证」3D 徽章整图，275×108px），既不是语义色图标、
 *   也不由图标生成器产出 —— 所以独立目录 + 独立出口，**不要**登记进
 *   `tools/icons/manifest.ts`（那边的生成器按清单删除目录外的文件）。
 *
 * `badge-master.png` 取自 `09f84c2a` 的透明底 3D 魔方「认证」原图（40,809 字节）。
 * `tools/artwork/build.ts` 逐字节复制母版，通行证和认证说明示例按 127×50rpx 显示，
 * 行内槽位按 61×24rpx 显示，各处均使用 aspectFit。
 */
import verifiedBadge from './verified-badge@3x.png'

export type BadgeName = 'verified'

export const BADGE: Readonly<Record<BadgeName, string>> = {
  verified: verifiedBadge,
}
