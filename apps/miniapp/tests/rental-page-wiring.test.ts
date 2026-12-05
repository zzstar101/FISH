import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { RENTAL_DEPOSIT_NOTICE } from '@fish/contracts/rentals/schema'

/**
 * 租赁页面的**接线守卫**（#706）。
 *
 * 这些断言看起来像「读源码找字符串」，但它们守的是审查实测会静默回归的几件事：
 * 押金免责声明被折叠、价格丢 `¥`、入口开关失效。这三条在端上没法用纯函数测 ——
 * 它们只存在于渲染结构里，所以只能对源码断言（与 `preview-routes.test.ts`、
 * `font-size-scale.test.ts` 同一手法，仓库已有先例）。
 */
const SRC = path.join(import.meta.dir, '..', 'src')
const read = (...segments: string[]) => readFileSync(path.join(SRC, ...segments), 'utf8')

const detailPage = read('pkg-rental', 'pages', 'rental-detail', 'index.tsx')
const publishPage = read('pkg-rental', 'pages', 'rental-publish', 'index.tsx')
const squarePage = read('pkg-rental', 'pages', 'rental-square', 'index.tsx')
const homePage = read('pages', 'home', 'index.tsx')
const homeRentalChannel = read('pages', 'home', 'rental-channel.tsx')
const useHomeRental = read('pages', 'home', 'use-home-rental.ts')
const wishPage = read('pages', 'wish', 'index.tsx')
const chatPage = read('pages', 'chat', 'index.tsx')
const profilePage = read('pages', 'profile', 'index.tsx')
const listingLabels = read('lib', 'listing-labels.ts')
const publishSheet = read('components', 'publish-sheet', 'index.tsx')
const customTabBar = read('custom-tab-bar', 'index.tsx')
const ordersPage = read('pkg-rental', 'pages', 'rental-orders', 'index.tsx')

describe('押金说明：详情页必须常驻可见、不折叠', () => {
  test('直接渲染契约里的 full 文案（不是改写后的副本）', () => {
    // 用常量而不是字面量：改写文案会让这条失败，但换行/空白不会。
    expect(detailPage).toContain('RENTAL_DEPOSIT_NOTICE.full')
    // 且不能是「拼出来的一句话」—— 必须整段引用。
    expect(detailPage).not.toContain('RENTAL_DEPOSIT_NOTICE.full.slice')
  })

  test('没有把它包进任何折叠/条件分支', () => {
    // 折叠的实现形态：`{expanded ?` / `{showNotice &&` / `<Collapse`。
    // 这条挡的是「加一个展开更多」这类改动 —— Owner 冻结的是「默认可见、不得折叠」。
    expect(detailPage).not.toMatch(/\{[a-zA-Z]*[Ee]xpanded[^}]*RENTAL_DEPOSIT_NOTICE/)
    expect(detailPage).not.toMatch(/RENTAL_DEPOSIT_NOTICE\.full[^<]*&&/)
  })

  test('契约文案本身没有被改短（防止有人改 schema 绕过上一条）', () => {
    expect(RENTAL_DEPOSIT_NOTICE.full).toContain('不代收、不托管、不垫付、不赔付')
    expect(RENTAL_DEPOSIT_NOTICE.full).toContain('不承担资金责任')
  })
})

describe('价格必须带 ¥ 符号（验收要求 ¥xx/天）', () => {
  test('首页租赁频道与广场卡片渲染 ¥', () => {
    expect(homeRentalChannel).toMatch(/¥\{formatAmount\(/)
    expect(squarePage).toMatch(/¥\{formatAmount\(/)
  })

  test('详情页渲染 ¥', () => {
    expect(detailPage).toMatch(/¥\{formatAmount\(/)
  })
})

test('租赁详情采用悬浮导航全出血头图并内嵌票券档期日历', () => {
  expect(detailPage).toContain('<NavBar')
  expect(detailPage).not.toContain('nextAvailableDate')
  expect(detailPage).toContain('embedded')
  expect(detailPage).toContain('onSelectionChange={setBookingDates}')
  expect(detailPage).toMatch(/endDateExclusive=\$\{bookingDates\.endDateExclusive\}/)
})

describe('租赁入口开关', () => {
  test('首页从流内与吸顶两条一级分类原地切换租赁，底栏发布分流继续可用', () => {
    expect(homePage).toContain("const [channel, setChannel] = useState<'IDLE' | 'RENTAL'>('IDLE')")
    expect(homePage).toContain("switchChannel('RENTAL')")
    expect(homePage).not.toContain('/pkg-rental/pages/rental-square/index')
    expect(homePage).toContain('/pkg-rental/pages/rental-orders/index')
    expect(homePage).toContain('<PublishSheet route="pages/home/index" />')
    expect(wishPage.match(/<PublishSheet route="pages\/wish\/index" \/>/g)).toHaveLength(2)
    expect(chatPage.match(/<PublishSheet route="pages\/chat\/index" \/>/g)).toHaveLength(2)
    expect(profilePage.match(/<PublishSheet route="pages\/profile\/index" \/>/g)).toHaveLength(4)

    expect(publishSheet).toContain('shouldAcceptPublishSheet')
    expect(publishSheet).toContain('currentTabRoute()')
    expect(publishSheet).toContain('catchMove')
    expect(homePage).toContain('rental.closePanels()')
    expect(homePage).toContain('rental.appliedKeyword || RENTAL_SEARCH_PLACEHOLDER')
    expect(homePage).toContain('rental.toggleSearch()')
    expect(homePage).toContain('if (scrollTopRef.current > 0)')
    expect(publishPage).toContain('RENTAL_LISTING_STATUS_CHANGED')
    expect(useHomeRental).toContain('shouldKeepRentalListOnReload')
    expect(useHomeRental).toContain('deriveRentalFeedSlices')
    expect(useHomeRental).toContain('页面打开失败，请重试')

    expect(homePage).toContain("{ key: 'ALL', label: '精选', pinnedLabel: '推荐' }")
    expect(homePage).toContain("{ key: 'RENTAL', label: '租赁', pinnedLabel: '租赁广场' }")
    expect(homePage).toContain("className === 'home__cat' && key === 'RENTAL'")
    expect(homePage).toContain("className === 'home__catnav-item' ? (pinnedLabel ?? label) : label")
    expect(homePage).toContain('HOME_NAV_CATEGORIES.map')
    expect(homePage).toContain("renderCategoryItems('home__cat', 'home__cat-label')")
    expect(homePage).toContain("renderCategoryItems('home__catnav-item', 'home__catnav-label')")
    expect(homePage).toContain(
      'if (key !== category || failed || staleAfterFailure) void load(key)',
    )
    expect(homePage).toMatch(
      /scrollIntoView=\{catsPinned \? `home__cat-\$\{categoryAnchor\}` : undefined\}/,
    )
    expect(homePage).toMatch(
      /scrollIntoView=\{catsPinned \? undefined : `home__catnav-item-\$\{categoryAnchor\}`\}/,
    )
    expect(homePage).not.toContain('loadWishes')
    expect(homeRentalChannel).toContain('onClick={onOpenOrders}')
    expect(homeRentalChannel).toContain('我的租赁 ›')
    expect(homeRentalChannel).toContain('onClick={rental.toggleFilter}')
    expect(listingLabels).not.toContain("'RENTAL'")

    expect(customTabBar).toContain('requestPublishSheet()')
    expect(publishSheet).toContain('/pages/sell/index')
    expect(publishSheet).toContain('/pkg-rental/pages/rental-publish/index')
    expect(publishSheet).toContain('/pkg-rental/pages/rental-mine/index')
    expect(ordersPage).toContain('/pkg-rental/pages/rental-mine/index')
  })

  test('开关来自构建常量，且缺省为开', async () => {
    const flag = await import('@/features/rental/flag')
    // 测试环境没有注入 __RENTAL_ENTRY_ENABLED__ → 按「开」处理（漏注入不该让功能消失）。
    expect(flag.RENTAL_ENTRY_ENABLED).toBe(true)
  })
})

test('租赁广场把分类筛选应用到展示结果', () => {
  expect(squarePage).toContain('classifyRentalProduct(item.title) === productType')
  expect(squarePage).toContain('visibleItems.map')
  expect(squarePage).not.toContain('可租 7 天')
})
