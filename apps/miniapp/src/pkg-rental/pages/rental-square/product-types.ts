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

// 出租接口只有数码一级分类。以标题中先出现的设备名称或型号为准，避免随附配件盖过主商品。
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
