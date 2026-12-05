import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const source = (path: string) => readFileSync(join(import.meta.dir, '..', 'src', path), 'utf8')

describe('V3.1 对抗性审查回归', () => {
  test('装扮馆逐槽保留预览选择并组合卡面、头像框与称号', () => {
    const page = source('pkg-growth/pages/cosmetics/index.tsx')
    expect(page).toContain('({ ...previous, [active]: item.code })')
    expect(page).toContain('preview.cardSkin ?? data.equipped.equippedCardSkin')
    expect(page).toContain('preview.avatarFrame ?? data.equipped.equippedAvatarFrame')
    expect(page).toContain('preview.title ?? data.equipped.equippedTitle')
    expect(page).toContain('<CampusPassCard')
    expect(page).toContain('pass={previewPass}')
    expect(page).toContain('item.slot === active')
    expect(page).toContain('inspecting && item.unlocked')
  })

  test('intent_strip 把赞助标签叠在缩略图上，利益点独立放在横排右侧', () => {
    const component = source('components/native-glass-ad-slot/index.tsx')
    const styles = source('components/native-glass-ad-slot/index.scss')
    expect(component).toContain('native-ad__sponsor--strip')
    expect(component).toContain('<View className="native-ad__aside">')
    expect(component).toContain('<Text className="native-ad__benefit">{ad.benefitText}</Text>')
    expect(styles).toContain('.native-ad__sponsor--strip')
    expect(styles).toContain('.native-ad__aside')
    expect(styles).toContain('border: 2px solid var(--gold-border)')
  })

  test('关闭广告会作废更早发起的刷新响应', () => {
    const hook = source('features/ads/use-intent-strip-ad.ts')
    expect(hook).toMatch(/ADS_ROUTES\.dismiss\(id\)[\s\S]*?sequence\.current\+\+/)
  })

  test('公开通行证展示名仕资格并保持深色卡阶称号对比', () => {
    const page = source('pkg-browse/pages/user/index.tsx')
    const styles = source('pkg-browse/pages/user/index.scss')
    expect(page).toContain('profile.pass.featuredSeller ?')
    expect(page).toContain('className="uhome__featured"')
    expect(page).toContain('名仕严选')
    expect(styles).toContain('.uhome__pass--lv3 .uhome__pass-title')
    expect(styles).toContain('.uhome__pass--lv4 .uhome__pass-title')
    expect(styles).toContain('.uhome__pass--lv5 .uhome__pass-title')
    expect(styles).toContain('color: #ffe8b8')
    expect(styles).toContain('color: #ffe4ec')
    expect(styles).toContain('color: #f3ca82')
  })

  test('面交交易码说明在深色卡片上使用浅色文字', () => {
    const styles = source('pkg-trade/pages/transaction-meetup/index.scss')
    expect(styles).toMatch(/\.meetup__code-ttl\s*\{[^}]*color: rgba\(255, 255, 255, 0\.82\)/)
  })

  test('全阶通行证使用单层外框与同透明度的魔方暗纹', () => {
    const styles = source('components/campus-pass-card/index.scss')
    const card = source('components/campus-pass-card/index.tsx')
    const profile = source('pages/profile/index.tsx')
    const cosmetics = source('pkg-growth/pages/cosmetics/index.tsx')
    for (const text of [card, styles]) expect(text).not.toContain('profile__crest-medal')
    for (const text of [card, profile, cosmetics]) expect(text).not.toContain('useObsidianDefault')
    expect(styles).not.toMatch(/\.profile__pass--lv[1-6][^}]*::(?:before|after)/)
    expect(styles).toMatch(/\.profile__pass\s*\{[^}]*border-radius: 32px;/)
    expect(styles).toMatch(/\.profile__pass-wm\s*\{[^}]*opacity: 0\.095;[^}]*pointer-events: none;/)
    expect(styles).not.toMatch(/\.profile__pass--lv[1-6]\s+\.profile__pass-wm/)
    expect(profile).toMatch(/className="profile__page-title"[\s\S]*?>\s*我的\s*<\/Text>/)
    expect(card).toContain('pass.skinTier ?? pass.tier')
    expect(card).toContain('profile__avatar-frame--lv${pass.tier}')
    for (const tier of [1, 2, 3, 4, 5, 6]) {
      expect(styles).toContain(`.profile__avatar-frame--lv${tier}`)
    }
    const profileStyles = source('pages/profile/index.scss')
    const hero = profileStyles.match(/^\.profile__hero-bg\s*\{([^}]*)\}/m)?.[1] ?? ''
    for (const color of ['#6ca0ff', '#5ec1ff', '#8cf2ff', '#b0fae9', '#f7faff']) {
      expect(hero).toContain(color)
    }
    expect(profile).toContain("go('装扮馆', GROWTH_PAGES.cosmetics)")
    expect(profile).toContain("go('EXP 账本', GROWTH_PAGES.ledger)")
    expect(card).toContain('className="profile__pass-wm" src={CAMPUS_ASSETS.crest}')
  })

  test('等级胶囊缩为标签档，点击热区保留 S 档高度', () => {
    const card = source('components/campus-pass-card/index.tsx')
    const styles = source('components/campus-pass-card/index.scss')
    const hitArea = styles.match(/^\.profile__tier-pill\s*\{([^}]*)\}/m)?.[1] ?? ''
    const label = styles.match(/^\.profile__tier-txt\s*\{([^}]*)\}/m)?.[1] ?? ''
    expect(hitArea).toContain('min-height: var(--btn-h-sm)')
    expect(hitArea).not.toContain('background:')
    expect(label).toContain('height: var(--btn-h-label)')
    expect(label).toContain('padding: 0 var(--btn-px-label)')
    expect(label).toContain('background: var(--pass-pill-bg)')
    expect(card).toMatch(/className="profile__tier-pill"[^>]*onClick={openPassInfo}/)
  })

  test('装扮馆的卡面缩略图底槽独立于穿戴状态，成长中心使用实际皮肤主题', () => {
    const wardrobe = source('pkg-growth/pages/cosmetics/index.scss')
    expect(wardrobe).toMatch(/^\.wardrobe__sample\s*\{[^}]*position: relative;[^}]*height: 138px;/m)
    const center = source('pkg-growth/pages/center/index.tsx')
    expect(center).toContain('campusPassSkin(')
    expect(center).toContain('growth-page__crest profile__pass--lv${skinTier}')
  })

  test('会话保留面交票券与交易状态', () => {
    const convStyles = source('pkg-social/pages/conversation/index.scss')
    const convPage = source('pkg-social/pages/conversation/index.tsx')
    expect(convStyles).toContain('.conv__txstage-pill.is-warn')
    expect(convStyles).toContain('.conv__ticket')
    expect(convPage).toContain('<MeetupTicketCard')
  })
})
