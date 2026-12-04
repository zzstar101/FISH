import { describe, expect, test } from 'bun:test'

const read = (file: string) => Bun.file(new URL(`../src/${file}`, import.meta.url)).text()

describe('首页方案 B', () => {
  test('顶栏恢复品牌比例与搜索胶囊，一级分类收紧为 18rpx', async () => {
    const styles = await read('pages/home/index.scss')
    expect(styles).toMatch(/\.home__logo-wrap \{[^}]*width: 202px;[^}]*height: 48px/)
    expect(styles).toMatch(/\.home__search \{[^}]*height: 64px;[^}]*border-radius: var\(--r-pill\)/)
    expect(styles).toMatch(/\.home__cat \{[^}]*min-height: 68px;[^}]*border-radius: 18px/)
    expect(styles).toMatch(/\.home__grid \.pcard \{\s*border-radius: 20px/)
    expect(styles).toMatch(/\.home__grid \.pcard__cond,[^}]*border-radius: 12px/)
  })

  test('闲置、租赁与广告采用同高全出血画报和底部暗幕', async () => {
    const [styles, home, rental, ads] = await Promise.all([
      read('pages/home/index.scss'),
      read('pages/home/index.tsx'),
      read('pages/home/rental-channel.tsx'),
      read('components/native-glass-ad-slot/index.scss'),
    ])
    expect(styles).toContain('$home-hero-height: 416px')
    expect(styles).toContain('$home-hero-radius: 24px')
    for (const hero of ['home__banner-swiper', 'home__rental-hero']) {
      const rule = styles.slice(styles.indexOf(`.${hero} {`)).split('}')[0]
      expect(rule).toContain('height: $home-hero-height')
      expect(rule).toContain('border-radius: $home-hero-radius')
    }
    expect(home).toContain('variant="hero"')
    expect(home).toContain('className="home__hero-scrim"')
    expect(rental).toContain('className="home__hero-scrim"')
    expect(home).toContain('className="home__banner-swiper home__hero-placeholder"')
    expect(home).toMatch(
      /const hasRentalHero = rental.loading\s*\? \(lastSettledRentalHero.current \?\? true\)/,
    )
    expect(home).toMatch(
      /<RentalHero rental=\{rental\} \/>\s*<View className="home__banner-dots-spacer"/,
    )
    expect(rental).toMatch(
      /if \(!heroItem\) \{\s*return <View className="home__rental-hero home__hero-placeholder"/,
    )
    expect(styles).toMatch(/\.home__hero-scrim \{[^}]*rgba\(15, 23, 42, 0\.88\) 100%/)
    expect(styles).toMatch(/\.home__hero-price \{[^}]*height: 68px;[^}]*border-radius: 16px/)
    expect(ads).toMatch(/\.native-ad--hero \{[^}]*height: 100%;[^}]*border-radius: 24px/)
    expect(ads).toMatch(/\.native-ad--hero[\s\S]*?&::before \{[^}]*rgba\(15, 23, 42, 0\.88\) 100%/)
    expect(home + rental + styles).not.toMatch(
      /home__(?:hero-tray|rental-hero-tray|channel-seg|wish-echo|quick-action|campus-live)/,
    )
  })

  test('吸顶分类导航恢复仓库主线的淡蓝玻璃底与分隔线', async () => {
    const styles = await read('pages/home/index.scss')
    const catnav = styles.slice(
      styles.indexOf('.home__catnav {'),
      styles.indexOf('.home__catnav-scroll'),
    )
    expect(catnav).toContain('background: rgba(238, 244, 255, 0.82)')
    expect(catnav).toContain('backdrop-filter: blur(36px) saturate(180%)')
    expect(catnav).toContain('border-bottom: 2px solid var(--accent-faint)')
    expect(catnav).toContain('box-shadow: 0 24px 48px -44px rgba(23, 35, 61, 0.6)')
    expect(styles).toContain('--home-category-accent: #a67536')
    expect(styles).toMatch(/\.home__catnav-label \{[^}]*color: #71809c/)
    expect(styles).toMatch(
      /\.home__catnav-item\.is-on \{\s*\.home__catnav-label \{\s*color: #17233d/,
    )
    expect(styles).toMatch(
      /\.home__catnav-item\.is-on \{[\s\S]*?&::after \{[^}]*width: 36px;[^}]*height: 6px;[^}]*background: var\(--home-category-accent\)/,
    )
  })
})
