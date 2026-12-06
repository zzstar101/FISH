import { describe, expect, test } from 'bun:test'
import { CAMPUS_COMMEMORATIVE } from '@fish/contracts/growth/cosmetics'
import { deriveCampusPass } from '@/features/profile/campus-pass'

const SRC = new URL('../src/', import.meta.url)

function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

describe('广应科校园通行证（deriveCampusPass）', () => {
  test('未认证态恒为 LV.1 小鱼苗，即使已有交易历史计数也不提前升阶', () => {
    for (const completedTransactions of [null, 0, 30]) {
      const view = deriveCampusPass({ verified: false, completedTransactions })
      expect(view.tier).toBe(1)
      expect(view.levelCode).toBe('LV.1')
      expect(view.title).toBe('小鱼苗')
      expect(view.cardName).toBe('晨雾白瓷卡')
      expect(view.dark).toBe(false)
      expect(view.hasWatermark).toBe(true)
      expect(view.hasStarPrefix).toBe(false)
      expect(view.progressPercent).toBe(0)
      expect(view.progressHint).toBe('去认证 ›')
    }
  })

  test('已认证但交易计数未知（null）时停留 LV.2，不伪造已完成 0 笔与假进度条', () => {
    const view = deriveCampusPass({ verified: true, completedTransactions: null })
    expect(view.tier).toBe(2)
    expect(view.levelCode).toBe('LV.2')
    expect(view.cardName).toBe('清泉薄荷卡')
    expect(view.statusText).toBe('已通过广应科认证')
    expect(view.progressHint).toBeNull()
    expect(view.progressPercent).toBeNull()
  })

  test('已认证后随真实完成交易数精确命中 LV.2–LV.6 与晋级进度', () => {
    const cases = [
      { n: 0, tier: 2, levelCode: 'LV.2', star: false, pct: 0 },
      { n: 2, tier: 2, levelCode: 'LV.2', star: false, pct: 67 },
      { n: 3, tier: 3, levelCode: 'LV.3', star: true, pct: 0 },
      { n: 9, tier: 3, levelCode: 'LV.3', star: true, pct: 86 },
      { n: 10, tier: 4, levelCode: 'LV.4', star: true, pct: 0 },
      { n: 24, tier: 4, levelCode: 'LV.4', star: true, pct: 93 },
      { n: 25, tier: 5, levelCode: 'LV.5', star: true, pct: 0 },
      { n: 49, tier: 5, levelCode: 'LV.5', star: true, pct: 96 },
      { n: 50, tier: 6, levelCode: 'LV.6', star: true, pct: 100 },
      { n: 120, tier: 6, levelCode: 'LV.6', star: true, pct: 100 },
    ] as const

    const cardNames = [
      '清泉薄荷卡',
      '晴空冰蓝卡',
      '碧海极光琉璃卡',
      '晴川鎏金冰蓝卡',
      '极光珠母白金卡',
    ]

    for (const c of cases) {
      const view = deriveCampusPass({ verified: true, completedTransactions: c.n })
      expect(view.tier).toBe(c.tier)
      expect(view.levelCode).toBe(c.levelCode)
      expect(view.cardName).toBe(cardNames[c.tier - 2])
      expect(view.dark).toBe(false)
      expect(view.hasWatermark).toBe(true)
      expect(view.hasStarPrefix).toBe(c.star)
      expect(view.progressPercent).toBe(c.pct)
    }

    const negative = deriveCampusPass({ verified: true, completedTransactions: -2 })
    expect(negative.tier).toBe(2)
    expect(negative.progressPercent).toBe(0)
  })

  test('服务端成长等级与限定外观分别渲染', () => {
    const growth = {
      tier: 5,
      totalExp: 1300,
      currentTierMinExp: 1200,
      nextTierMinExp: 2400,
      progressPercent: 8,
      lockedByVerification: false,
      credit: {
        level: 'HIGH',
        fulfillmentRate: 100,
        goodRate: null,
        completedCount: 5,
        sampleSufficient: true,
      },
      checkin: { checkedInToday: false, streakDays: 0, todayRewardExp: 5 },
      appearance: {
        equippedCardSkin: CAMPUS_COMMEMORATIVE.cardSkin,
        equippedAvatarFrame: CAMPUS_COMMEMORATIVE.avatarFrame,
        equippedTitle: CAMPUS_COMMEMORATIVE.title,
        unlockedExtraCodes: Object.values(CAMPUS_COMMEMORATIVE),
      },
      featuredSeller: true,
    } as const
    const input = { verified: true, completedTransactions: 50 }
    const view = deriveCampusPass({ ...input, growth })
    for (const [equippedCardSkin, skinTier, cardName] of [
      [null, 5, '晴川鎏金冰蓝卡'],
      ['skin_lv3', 3, '晴空冰蓝卡'],
    ] as const) {
      expect(
        deriveCampusPass({
          ...input,
          growth: { ...growth, appearance: { ...growth.appearance, equippedCardSkin } },
        }),
      ).toMatchObject({
        tier: 5,
        skinTier,
        cardName,
        dark: false,
        hasWatermark: true,
        commemorativeSkin: false,
      })
    }
    expect(view).toMatchObject({
      tier: 5,
      levelCode: 'LV.5',
      commemorativeSkin: true,
      title: '晴空纪念使者',
      cardName: '晴空纪念卡',
      avatarFrame: CAMPUS_COMMEMORATIVE.avatarFrame,
      progressPercent: 8,
    })
  })
})

const CAMPUS_CREST_SHA256 = 'd9bc3046a5184e1d15eb25df1dd52a0f7fcb42133af4dfa5a8b6db11a0657e2d'

describe('校徽与通行证接线回归', () => {
  test('campus-crest.png 为 96×96、体积 ≤ 15KB 且 SHA-256 与唯一出口受守卫', async () => {
    const file = Bun.file(new URL('assets/page-illustrations/campus-crest.png', SRC))
    const bytes = new Uint8Array(await file.arrayBuffer())
    expect(pngSize(bytes)).toEqual({ width: 96, height: 96 })
    expect(bytes.byteLength).toBeLessThanOrEqual(15 * 1024)
    expect(new Bun.CryptoHasher('sha256').update(bytes).digest('hex')).toBe(CAMPUS_CREST_SHA256)

    const directRefs: string[] = []
    for await (const rel of new Bun.Glob('**/*.{ts,tsx,scss}').scan({ cwd: SRC.pathname })) {
      const code = await Bun.file(new URL(rel, SRC)).text()
      if (code.includes('campus-crest.png')) directRefs.push(rel)
    }
    expect(directRefs.sort()).toEqual(['assets/page-illustrations/campus.ts'])
  })

  test('「我的」页与认证页正确接线，且未引入被禁用的 backdrop-filter', async () => {
    const profileTsx = await Bun.file(new URL('pages/profile/index.tsx', SRC)).text()
    const profileScss = await Bun.file(
      new URL('components/campus-pass-card/index.scss', SRC),
    ).text()
    const verifyTsx = await Bun.file(new URL('pkg-auth/pages/verify/index.tsx', SRC)).text()
    const verifyScss = await Bun.file(new URL('pkg-auth/pages/verify/index.scss', SRC)).text()

    expect(profileTsx).toContain('deriveCampusPass')
    expect(profileTsx).toContain('<CampusPassCard')
    const card = await Bun.file(new URL('components/campus-pass-card/index.tsx', SRC)).text()
    expect(card).toContain('profile__pass--lv')
    expect(card).toContain('CAMPUS_ASSETS.crest')
    expect(profileTsx).toContain('openPassInfo')
    expect(verifyTsx).toContain('CAMPUS_ASSETS.crest')
    expect(profileScss).not.toMatch(/backdrop-filter\s*:/i)
    expect(verifyScss).not.toMatch(/backdrop-filter\s*:/i)
  })
})
