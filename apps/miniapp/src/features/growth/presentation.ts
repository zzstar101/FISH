import type { GrowthOverview } from '@fish/contracts/growth/schema'

type Tier = GrowthOverview['tier']
type CreditLevel = GrowthOverview['credit']['level']

export function cosmeticTier(
  code: string | null | undefined,
  prefix: 'skin' | 'frame' | 'title',
): Tier | undefined {
  if (!code?.startsWith(`${prefix}_lv`) || code.length !== prefix.length + 4) return
  const tier = Number(code.slice(-1))
  if (tier === 1 || tier === 2 || tier === 3 || tier === 4 || tier === 5 || tier === 6) return tier
}

export const creditLabel: Record<CreditLevel, string> = {
  NEW: '样本积累中',
  NORMAL: '信用正常',
  GOOD: '信用良好',
  HIGH: '高信誉',
  EXCELLENT: '信用优秀',
  RESTRICTED: '信用受限',
}
