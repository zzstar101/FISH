import { CAMPUS_COMMEMORATIVE, COSMETIC_CATALOG } from '@fish/contracts/growth/cosmetics'
import type { GrowthOverview } from '@fish/contracts/growth/schema'
import { cosmeticTier, creditLabel } from '@/features/growth/presentation'

/**
 * 「广应科校园通行证」六阶（LV.1–LV.6）纯逻辑视图模型。
 *
 * 优先使用服务端成长等级与已穿戴外观。成长数据未就绪时，按认证状态
 * 和已有的完成交易数展示兼容卡面。
 */

export type CampusPassTier = 1 | 2 | 3 | 4 | 5 | 6

export type CampusPassInput = {
  /** 是否已完成广应科教育邮箱认证 */
  verified: boolean
  growth?: GrowthOverview | undefined
  /** 已完成交易笔数；`null` 表示接口尚未就绪或失败，绝不伪造为 0 */
  completedTransactions: number | null
}

export type CampusPassView = {
  tier: CampusPassTier
  levelCode: `LV.${CampusPassTier}`
  skinTier?: CampusPassTier
  commemorativeSkin?: boolean
  avatarFrame?: string
  title: string
  cardName: string
  /** 套系 A 六阶均使用浅色卡面 */
  dark: boolean
  /** 套系 A 六阶均叠印右下方校徽暗纹 */
  hasWatermark: boolean
  /** LV.3–LV.6 等级胶囊带 `✦ ` 星标前缀 */
  hasStarPrefix: boolean
  /** 卡内状态说明文案 */
  statusText: string
  /** 右侧晋级提示文案；`null` 时不渲染 */
  progressHint: string | null
  /** 进度条百分比（0–100）；交易计数未知时为 `null`，不画假进度条 */
  progressPercent: number | null
  /** 点击等级胶囊时的说明弹窗正文 */
  modalSummary: string
}

type TierMeta = {
  tier: CampusPassTier
  title: string
  cardName: string
  dark: boolean
  hasWatermark: boolean
  hasStarPrefix: boolean
  minTx: number
  nextTx: number | null
  nextLevel: `LV.${CampusPassTier}` | null
}

const TIER_META: Record<CampusPassTier, TierMeta> = {
  1: {
    tier: 1,
    title: '小鱼苗',
    cardName: '晨雾白瓷卡',
    dark: false,
    hasWatermark: true,
    hasStarPrefix: false,
    minTx: 0,
    nextTx: null,
    nextLevel: null,
  },
  2: {
    tier: 2,
    title: '冒泡鱼',
    cardName: '清泉薄荷卡',
    dark: false,
    hasWatermark: true,
    hasStarPrefix: false,
    minTx: 0,
    nextTx: 3,
    nextLevel: 'LV.3',
  },
  3: {
    tier: 3,
    title: '跃浪鱼',
    cardName: '晴空冰蓝卡',
    dark: false,
    hasWatermark: true,
    hasStarPrefix: true,
    minTx: 3,
    nextTx: 10,
    nextLevel: 'LV.4',
  },
  4: {
    tier: 4,
    title: '珊瑚鲸',
    cardName: '碧海极光琉璃卡',
    dark: false,
    hasWatermark: true,
    hasStarPrefix: true,
    minTx: 10,
    nextTx: 25,
    nextLevel: 'LV.5',
  },
  5: {
    tier: 5,
    title: '鎏金鲲',
    cardName: '晴川鎏金冰蓝卡',
    dark: false,
    hasWatermark: true,
    hasStarPrefix: true,
    minTx: 25,
    nextTx: 50,
    nextLevel: 'LV.6',
  },
  6: {
    tier: 6,
    title: '星海龙鱼',
    cardName: '极光珠母白金卡',
    dark: false,
    hasWatermark: true,
    hasStarPrefix: true,
    minTx: 50,
    nextTx: null,
    nextLevel: null,
  },
}

/** 卡面可随等级变化，也可穿戴指定等级或纪念卡面。 */
export function campusPassSkin(tier: CampusPassTier, equippedSkin: string | null) {
  const commemorativeSkin = equippedSkin === CAMPUS_COMMEMORATIVE.cardSkin
  const skinTier = commemorativeSkin ? 2 : (cosmeticTier(equippedSkin, 'skin') ?? tier)
  const { cardName, dark, hasWatermark } = TIER_META[skinTier]
  return {
    skinTier,
    commemorativeSkin,
    cardName: commemorativeSkin ? '晴空纪念卡' : cardName,
    dark,
    hasWatermark,
  }
}

function tierForCompleted(count: number): CampusPassTier {
  if (count >= 50) return 6
  if (count >= 25) return 5
  if (count >= 10) return 4
  if (count >= 3) return 3
  return 2
}

/** 根据认证状态与真实完成交易笔数计算「广应科校园通行证」展示态。 */
export function deriveCampusPass(input: CampusPassInput): CampusPassView {
  if (input.growth) {
    const { tier, totalExp, appearance, credit, nextTierMinExp, lockedByVerification } =
      input.growth
    const titleTier = cosmeticTier(appearance.equippedTitle, 'title') ?? tier
    const levelCode = `LV.${tier}` as const
    const statusText = lockedByVerification
      ? '完成校园认证 · +100 EXP'
      : credit.fulfillmentRate === null
        ? creditLabel[credit.level]
        : `履约 ${credit.fulfillmentRate}% · ${creditLabel[credit.level]}`
    return {
      tier,
      ...campusPassSkin(tier, appearance.equippedCardSkin),
      ...(appearance.equippedAvatarFrame ? { avatarFrame: appearance.equippedAvatarFrame } : {}),
      levelCode,
      title:
        COSMETIC_CATALOG.find(
          (item) => item.code === appearance.equippedTitle && item.slot === 'title',
        )?.name ?? TIER_META[titleTier].title,
      hasStarPrefix: TIER_META[tier].hasStarPrefix,
      statusText,
      progressHint: lockedByVerification
        ? '去认证 ›'
        : nextTierMinExp === null
          ? '已达最高阶'
          : `${totalExp} / ${nextTierMinExp} EXP`,
      progressPercent: input.growth.progressPercent,
      modalSummary: `${levelCode} · ${totalExp} EXP`,
    }
  }

  if (!input.verified) {
    const meta = TIER_META[1]
    return {
      tier: meta.tier,
      levelCode: 'LV.1',
      title: meta.title,
      cardName: meta.cardName,
      dark: meta.dark,
      hasWatermark: meta.hasWatermark,
      hasStarPrefix: meta.hasStarPrefix,
      statusText: '完成校园认证解锁通行证',
      progressHint: '去认证 ›',
      progressPercent: 0,
      modalSummary: `当前为 LV.1 ${meta.title}（${meta.cardName}）。完成广应科教育邮箱认证后立即升级 LV.2 ${TIER_META[2].cardName}，解锁校内发布与交易能力。`,
    }
  }

  if (input.completedTransactions === null) {
    const meta = TIER_META[2]
    return {
      tier: meta.tier,
      levelCode: 'LV.2',
      title: meta.title,
      cardName: meta.cardName,
      dark: meta.dark,
      hasWatermark: meta.hasWatermark,
      hasStarPrefix: meta.hasStarPrefix,
      statusText: '已通过广应科认证',
      progressHint: null,
      progressPercent: null,
      modalSummary:
        '已通过广应科校园认证。通行证随已完成面交交易数自动升阶（LV.2→LV.6，分别对应 0 / 3 / 10 / 25 / 50 笔完成交易）。',
    }
  }

  const n = Math.max(0, Math.floor(input.completedTransactions))
  const tier = tierForCompleted(n)
  const meta = TIER_META[tier]
  const levelCode = `LV.${tier}` as const
  const statusText = n > 0 ? `广应科认证 · 已完成 ${n} 笔交易` : '广应科认证 · 欢迎校内面交'

  if (meta.nextTx === null || meta.nextLevel === null) {
    return {
      tier,
      levelCode,
      title: meta.title,
      cardName: meta.cardName,
      dark: meta.dark,
      hasWatermark: meta.hasWatermark,
      hasStarPrefix: meta.hasStarPrefix,
      statusText,
      progressHint: '已达最高阶',
      progressPercent: 100,
      modalSummary: `当前为 ${levelCode} ${meta.title}（${meta.cardName}），已达成 50+ 笔校内面交最高阶。`,
    }
  }

  const span = meta.nextTx - meta.minTx
  const progressPercent = Math.min(100, Math.max(0, Math.round(((n - meta.minTx) / span) * 100)))
  const remaining = meta.nextTx - n

  return {
    tier,
    levelCode,
    title: meta.title,
    cardName: meta.cardName,
    dark: meta.dark,
    hasWatermark: meta.hasWatermark,
    hasStarPrefix: meta.hasStarPrefix,
    statusText,
    progressHint: `再完成 ${remaining} 笔升 ${meta.nextLevel}`,
    progressPercent,
    modalSummary: `当前为 ${levelCode} ${meta.title}（${meta.cardName}），已完成 ${n} 笔交易，再完成 ${remaining} 笔即可晋级 ${meta.nextLevel}。`,
  }
}
