import type { RentalSort } from '@fish/contracts/rentals/schema'

const PRODUCT_TYPES = [
  {
    value: 'camera',
    label: '相机',
    match:
      /相机|微单|单反|摄像机|摄影机|镜头|拍立得|gopro|insta360|(?:(?:大疆|dji)\s*(?:osmo\s*)?|osmo\s*)(?:pocket|action)|(?:索尼|sony)\s*(?:[aα]\d{1,4}(?:[crs])?(?:\s*(?:m\d|iv|i{2,3}|v))?|zv[-\s]?(?:e\d+|\d+[a-z]?))\b|(?:佳能|canon)\s*(?:eos\s*)?(?:r\d+|\d{1,4}d\b)|(?:富士|fujifilm)\s*x[-\s]?(?:t|s|h|e|pro)\d+|(?:理光|ricoh)\s*gr\b|(?:尼康|nikon)\s*(?:z\s*(?:fc|f|\d)|d\d{2,4}\b)/i,
  },
  {
    value: 'phone',
    label: '手机',
    match:
      /手机|iphone|安卓机|(?:华为|huawei)\s*(?:mate(?!\s*pad|\s*book)|nova(?=\s*\d)|pura|p\d{2}\b)|(?:小米|xiaomi)\s*(?:civi|1\d(?:pro|max|ultra|lite|s|t)?\b)|redmi\s*k|(?:荣耀|honor)\s*magic(?!\s*pad|\s*book)|(?:三星|samsung)\s*(?:galaxy\s*)?[sz]\d|\b(?:oppo|vivo)\s*(?:find|reno|x\d)/i,
  },
  {
    value: 'computer',
    label: '电脑平板',
    match:
      /电脑|笔记本|台式机|平板|macbook|\bmac\s+mini(?:\s*m\d+)?\b|ipad|thinkpad|(?:mate|magic)\s*(?:pad|book)|\bgalaxy\s*tab(?:\s*[as]\d+)?\b|surface\s*(pro|go)/i,
  },
  {
    value: 'gaming',
    label: '游戏设备',
    match: /游戏机|游戏手柄|掌机|nintendo|switch|playstation|ps[45]\b|xbox|steam\s*deck/i,
  },
  {
    value: 'av',
    label: '影音设备',
    match: /投影|耳机|音箱|音响|麦克风|录音笔|显示器|电视|airpods/i,
  },
] as const

export type RentalProductType = (typeof PRODUCT_TYPES)[number]['value'] | 'other'

export const RENTAL_PRODUCT_TYPES = [
  { value: 'all', label: '全部' },
  ...PRODUCT_TYPES,
  { value: 'other', label: '其他数码' },
] as const

/** 出租接口只有数码一级分类，按标题中先出现的设备名称或型号归类。 */
export function classifyRentalProduct(title: string): RentalProductType {
  let firstIndex = title.length
  let type: RentalProductType = 'other'
  for (const { match, value } of PRODUCT_TYPES) {
    const index = title.search(match)
    if (index >= 0 && index < firstIndex) {
      firstIndex = index
      type = value
    }
  }
  return type
}

function beijingTodayIso(): string {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

function addOneDay(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const next = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + 1))
  return next.toISOString().slice(0, 10)
}

/** 根据后端返回的 `nextAvailableDate`（YYYY-MM-DD）生成简洁可取日签。 */
export function formatRentalAvailability(
  nextAvailableDate: string | null,
  todayIso: string = beijingTodayIso(),
): { text: string; live: boolean } {
  if (!nextAvailableDate) return { text: '暂不可约', live: false }
  if (nextAvailableDate <= todayIso) return { text: '今日可取', live: true }
  if (nextAvailableDate === addOneDay(todayIso)) return { text: '明日可取', live: true }
  const parts = nextAvailableDate.split('-')
  const month = parts[1] ?? ''
  const day = parts[2] ?? ''
  return { text: `${month}.${day} 可取`, live: false }
}

/** 汇总当前非默认排序与最短可租天数筛选项，用于筛选按钮摘要提示。 */
export function formatRentalFilterSummary(sort: RentalSort, days: number | undefined): string {
  const tokens: string[] = []
  if (sort === 'priceAsc') tokens.push('低价')
  else if (sort === 'priceDesc') tokens.push('高价')
  if (days !== undefined) tokens.push(`${days}天+`)
  return tokens.join(' · ')
}
