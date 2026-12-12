export type SellMode = 'sell' | 'rent'

/**
 * 出物页的发布类型。
 *
 * 默认出售；只有入口显式带 `?mode=rent` 且租赁入口开关打开时才默认出租。
 * 开关关闭（`TARO_APP_RENTAL=0`）时即使 URL 带 rent 也落回出售，避免露出被关闭的入口。
 */
export function resolveSellMode(mode: string | undefined, rentalEntryEnabled: boolean): SellMode {
  return rentalEntryEnabled && mode === 'rent' ? 'rent' : 'sell'
}
