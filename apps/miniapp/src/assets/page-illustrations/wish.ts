import koiGold from './wish-koi-gold.png'
import koiIce from './wish-koi-ice.png'
import poolFloor from './wish-pool-floor.png'

/**
 * 许愿池装饰素材出口（由 `tools/artwork/build.ts` 从 SVG 母版确定性生成）。
 * - `poolFloor`: 540×465（池底鹅卵石 + 池角琉璃荷叶透明图）
 * - `koiGold`: 198×99（鎏金锦鲤，显示 132×66rpx）
 * - `koiIce`: 198×99（冰蓝锦鲤，显示 132×66rpx）
 */
export const WISH_POOL_ASSETS = {
  poolFloor,
  koiGold,
  koiIce,
} as const
