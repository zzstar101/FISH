import type { MockListing } from '@/mock/types'

/** 与 --grid-gutter、--grid-gap 联动，由令牌测试校验实际列宽。 */
const COLUMN_WIDTH = (750 - 2 * 28 - 20) / 2

export const RATIO_HEIGHT: Record<MockListing['ratio'], number> = {
  '1x1': COLUMN_WIDTH,
  '4x5': Math.round((COLUMN_WIDTH * 5) / 4),
  '5x6': Math.round((COLUMN_WIDTH * 6) / 5),
  '3x4': Math.round((COLUMN_WIDTH * 4) / 3),
  '4x3': Math.round((COLUMN_WIDTH * 3) / 4),
}
