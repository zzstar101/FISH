import type { z } from 'zod'
import type { GrowthTierSchema } from './schema'

const TIER_COSMETICS = [
  { tier: 1, cardSkin: '晴空初遇白瓷卡', avatarFrame: '冰蓝单环', title: '小鱼苗' },
  { tier: 2, cardSkin: '微风涟漪薄荷卡', avatarFrame: '薄荷气泡框', title: '冒泡鱼' },
  { tier: 3, cardSkin: '跃浪晴川釉金卡', avatarFrame: '晴蓝金双轨框', title: '跃浪鱼' },
  { tier: 4, cardSkin: '暮色潮汐琉璃卡', avatarFrame: '紫蓝珊瑚框', title: '珊瑚鲸' },
  { tier: 5, cardSkin: '深海蓝曜黑金卡', avatarFrame: '曜金鲲翼框', title: '鎏金鲲' },
  { tier: 6, cardSkin: '全息棱镜白金卡', avatarFrame: '星海极光皇冠框', title: '星海龙鱼' },
] as const

export type CosmeticSlot = 'cardSkin' | 'avatarFrame' | 'title'
export type CosmeticCatalogItem = {
  code: string
  slot: CosmeticSlot
  name: string
} & (
  | { unlockMode: 'TIER'; requiredTier: z.infer<typeof GrowthTierSchema> }
  | { unlockMode: 'GRANT' }
)

export const CAMPUS_COMMEMORATIVE = {
  cardSkin: 'skin_campus_commemorative',
  avatarFrame: 'frame_campus_commemorative',
  title: 'title_campus_commemorative',
} as const

const defaults = TIER_COSMETICS.flatMap<CosmeticCatalogItem>(
  ({ tier, cardSkin, avatarFrame, title }) => [
    {
      code: `skin_lv${tier}`,
      slot: 'cardSkin',
      name: cardSkin,
      unlockMode: 'TIER',
      requiredTier: tier,
    },
    {
      code: `frame_lv${tier}`,
      slot: 'avatarFrame',
      name: avatarFrame,
      unlockMode: 'TIER',
      requiredTier: tier,
    },
    { code: `title_lv${tier}`, slot: 'title', name: title, unlockMode: 'TIER', requiredTier: tier },
  ],
)

export const COSMETIC_CATALOG: readonly CosmeticCatalogItem[] = [
  ...defaults,
  {
    code: CAMPUS_COMMEMORATIVE.cardSkin,
    slot: 'cardSkin',
    name: '晴空纪念卡',
    unlockMode: 'GRANT',
  },
  {
    code: CAMPUS_COMMEMORATIVE.avatarFrame,
    slot: 'avatarFrame',
    name: '晴空纪念头像框',
    unlockMode: 'GRANT',
  },
  { code: CAMPUS_COMMEMORATIVE.title, slot: 'title', name: '晴空纪念使者', unlockMode: 'GRANT' },
]
