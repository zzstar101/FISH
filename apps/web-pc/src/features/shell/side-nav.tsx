import { LiquidGlassLayer } from '@fish/ui/liquid-glass'
import { Link } from '@tanstack/react-router'
import {
  Bookmark,
  Heart,
  History,
  Home,
  MessageCircle,
  MessageSquare,
  PackageOpen,
  Search,
  ShieldCheck,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { useAdminMe } from '../../features/admin/admin-queries'
import { NativeAdCard } from '../../features/ads/native-ad-card'
import { useDismissNativeAd, useNativeAds } from '../../features/ads/queries'
import { useAuth } from '../auth/auth-provider'
import { RENTAL_ENTRY_ENABLED } from '../rental/flag'

/**
 * 一级导航。租赁广场（#712）是独立入口：入口由 `RENTAL_ENTRY_ENABLED` 控制，
 * 关掉后不渲染这一项，但 `/rental*` 直达与历史链接仍可访问。
 */
const BASE_NAV_ITEMS = [
  { to: '/', label: '首页', Icon: Home, exact: true },
  { to: '/search', label: '搜索', Icon: Search, exact: false },
  { to: '/favorites', label: '收藏', Icon: Bookmark, exact: false },
  { to: '/wish', label: '许愿墙', Icon: Heart, exact: false },
  { to: '/messages', label: '消息', Icon: MessageCircle, exact: false },
  { to: '/following', label: '关注', Icon: UsersRound, exact: false },
  { to: '/comments', label: '评论', Icon: MessageSquare, exact: false },
  { to: '/history', label: '足迹', Icon: History, exact: false },
  { to: '/profile', label: '我的', Icon: UserRound, exact: false },
] as const

const NAV_ITEMS = RENTAL_ENTRY_ENABLED
  ? [
      ...BASE_NAV_ITEMS.slice(0, 2),
      // 放在「搜索」之后：租赁是逛的入口，与搜索同属发现路径。
      { to: '/rental', label: '租赁', Icon: PackageOpen, exact: false },
      ...BASE_NAV_ITEMS.slice(2),
    ]
  : BASE_NAV_ITEMS

/** PC Web 左侧一级导航。只保留一级路由，不画移动端底部 TabBar。 */
export function SideNav() {
  const { me } = useAuth()
  // 管理后台入口按服务端身份展示（#467）：`/admin/me` 对非管理员 403，入口不渲染。
  const adminMe = useAdminMe(me !== null)
  const isAdmin = adminMe.data !== undefined
  const sidebarAds = useNativeAds('pc_sidebar')
  const dismissSidebarAd = useDismissNativeAd('pc_sidebar')
  const sidebarAd = sidebarAds.data?.[0]

  return (
    <aside className="sticky top-24 self-start">
      {/*
       * 液态玻璃导航面板。`relative z-0` 只为建层叠上下文，让 warp 的 z-index:-1 待在面板
       * 内部；不能用 isolate，那会把面板变成 backdrop root、折射直接消失。
       *
       * 激活项用「亮玻璃胶囊 + 品牌蓝深档文字」表示当前位置，而不是靠单一颜色：
       * skill 的 nav-state-active 要求当前位置必须被明确高亮，而原写法 `text-brand-deep`
       * 指向一个**并不存在的令牌**（web-pc 没有 --color-brand-deep），激活项文字算出来和
       * 未激活项一模一样。这里换成确实定义了的 --color-lavender（styles.css:45，
       * 注释里就是为「当文字用仍有对比度」留的深档）。
       */}
      <div className="pc-glass relative z-0 rounded-2xl border border-white/55 bg-white/60 p-2.5">
        {/*
         * 磨砂比组件默认（24px）薄，因为这块面板背后是**稳定不动**的水层，没有内容会从它
         * 底下滚过去——liquid-glass.tsx 里警告的「把滚过的文字拖进边缘」在这里不成立。
         * 薄磨砂才留得住气泡边缘，折射才看得见（模糊一条平滑渐变等于没模糊）。
         * 顶栏相反：它底下有商品卡滚动，所以那边沿用默认的厚磨砂。
         */}
        <LiquidGlassLayer blurAmount={0.08} displacementScale={22} />
        <nav aria-label="主导航" className="flex flex-col gap-1">
          {NAV_ITEMS.map(({ to, label, Icon, exact }) => (
            <Link
              activeOptions={{ exact }}
              className="flex h-11 items-center gap-3 rounded-xl px-3 text-ink-2 text-sm transition-colors hover:bg-white/55 hover:text-ink [&.active]:bg-white/80 [&.active]:font-semibold [&.active]:text-lavender"
              key={label}
              to={to}
            >
              <Icon className="size-5" />
              {label}
            </Link>
          ))}
          {isAdmin ? (
            <Link
              className="flex h-11 items-center gap-3 rounded-xl px-3 text-brand text-sm transition-colors hover:bg-white/55 [&.active]:bg-white/80 [&.active]:font-semibold"
              to="/admin"
            >
              <ShieldCheck className="size-5" />
              管理后台
            </Link>
          ) : null}
        </nav>
      </div>

      {sidebarAd ? (
        <div className="mt-6">
          <NativeAdCard
            ad={sidebarAd}
            onDismiss={me ? () => dismissSidebarAd.mutate(sidebarAd.id) : undefined}
          />
        </div>
      ) : null}
    </aside>
  )
}
