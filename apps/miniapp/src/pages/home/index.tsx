import { Button, Image, ScrollView, Swiper, SwiperItem, Text, View } from '@tarojs/components'
import Taro, {
  useDidHide,
  useDidShow,
  useLoad,
  usePageScroll,
  useReachBottom,
  useReady,
  useShareAppMessage,
  useUnload,
} from '@tarojs/taro'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BRAND } from '@/assets/brand'
import { ICONS } from '@/assets/lib-icons'
import { HOME_PAGE_ICONS } from '@/assets/page-illustrations/home'
import BackTop, { BACK_TOP_THRESHOLD } from '@/components/back-top'
import EmptyState from '@/components/empty-state'
import InviteLandingSheet from '@/components/invite-landing-sheet'
import LoadError from '@/components/load-error'
import LoaderDots from '@/components/loader-dots'
import NativeGlassAdSlot from '@/components/native-glass-ad-slot'
import ProductCard from '@/components/product-card'
import PublishSheet from '@/components/publish-sheet'
import { scanPageUrl } from '@/components/scan-tabs/tabs'
import TopBar from '@/components/top-bar'
import { loadCategoryListings, loadHomeFeed } from '@/features/fetchers'
import { homeFeedCache } from '@/features/home/feed-cache'
import type { FeedAttribution } from '@/features/recommendation/attribution'
import { readHiddenListingIds } from '@/features/recommendation/hidden'
import { flushRecommendationQueue } from '@/features/recommendation/queue'
import {
  type FeedTrackingContext,
  useFeedImpressions,
} from '@/features/recommendation/use-impressions'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import { INVITE_QUERY_KEY, pickInviteEntry } from '@/lib/invite'
import { clearPendingInvite, peekPendingInvite } from '@/lib/invite-pending'
import { categoryLabel, conditionLabel, HOME_CATEGORIES } from '@/lib/listing-labels'
import { formatYuan } from '@/lib/money'
import { readNavMetrics } from '@/lib/nav-metrics'
import { onSessionChanged } from '@/lib/session'
import { useTabTransition } from '@/lib/use-tab-transition'
import type { ListingCategory, MockListing } from '@/mock/types'
import { canAutoPlayBanner, nextHeroListings, selectHeroFeatured } from './banners'
import { applyLoadResult, homeListState } from './list-state'
import { INITIAL_MOUNT_COUNT, mountPrefix, nextMountCount } from './mount-batch'
import { CATEGORY_SCROLL_DURATION, NAV_SETTLE_MS, resolveCategorySettle } from './nav-settle'
import {
  RENTAL_SEARCH_PLACEHOLDER,
  RentalFilters,
  RentalGridSection,
  RentalHero,
  RentalSearch,
} from './rental-channel'
import { useHomeAds } from './use-home-ads'
import { useHomeRental } from './use-home-rental'
import './index.scss'

type HomeCategory = ListingCategory | 'ALL' | 'RENTAL'

const HOME_NAV_CATEGORIES: readonly { key: HomeCategory; label: string; pinnedLabel?: string }[] = [
  { key: 'ALL', label: '精选', pinnedLabel: '推荐' },
  ...(RENTAL_ENTRY_ENABLED
    ? [{ key: 'RENTAL', label: '租赁', pinnedLabel: '租赁广场' } as const]
    : []),
  ...HOME_CATEGORIES.filter(({ key }) => key !== 'ALL'),
]

/** 瀑布流列宽（设计值 = 2×pt）：750 - 左右各 28 - 列间距 20，再除以 2 */
const COLUMN_WIDTH = 337

/** `.home__catnav` 的 96rpx 高度在 750 设计宽度下折合的逻辑 px；量不到时兜底 */
const HOME_CATNAV_FALLBACK_HEIGHT = 48

/** 设计稿的错落比例 → 图片区高度 */
const RATIO_HEIGHT: Record<MockListing['ratio'], number> = {
  '1x1': COLUMN_WIDTH,
  '4x5': Math.round((COLUMN_WIDTH * 5) / 4),
  '5x6': Math.round((COLUMN_WIDTH * 6) / 5),
  '3x4': Math.round((COLUMN_WIDTH * 4) / 3),
  '4x3': Math.round((COLUMN_WIDTH * 3) / 4),
}

function splitColumns(items: MockListing[]): [MockListing[], MockListing[]] {
  const left: MockListing[] = []
  const right: MockListing[] = []
  items.forEach((item, index) => {
    if (index % 2 === 0) left.push(item)
    else right.push(item)
  })
  return [left, right]
}

export default function Home() {
  // 右上角菜单转发：分享出去落地本页（tab 页天然支持冷启动直入）。
  // 封面用 5:4 品牌图（包内路径）；不给 imageUrl 时微信会截当前页做封面，没有品牌元素。
  useShareAppMessage(() => ({
    title: '鱼小应 · 校园闲置好物，来看看',
    path: '/pages/home/index',
    imageUrl: BRAND.share,
  }))
  const [inviteCode, setInviteCode] = useState('')
  const [inviteOpen, setInviteOpen] = useState(false)
  const [pendingInvite, setPendingInvite] = useState<string | null>(() => peekPendingInvite())
  /** 上一次已处理的原始 `inv`：冷启动（useLoad）与热启动（useDidShow）两条路共用 */
  const lastInviteEntryRef = useRef<string | null>(null)
  const [items, setItems] = useState<MockListing[]>([])
  const [heroListings, setHeroListings] = useState<readonly MockListing[]>([])
  /**
   * 分批挂载（#595）：已挂载的**可见卡目标数**。`items` 始终保存整批 feed，
   * 渲染只取前缀（见 `mountPrefix`），滚动触底时按批上调，全部结果都能滚到。
   *
   * 回到初始批量的时机：切分类 / 首次进页 / 身份重置 / 下拉刷新（下拉只能在顶部触发）。
   * 保留下来的时机：同分类原地换数据（`load` 里的 `sameScreen`，例如「再点当前分类重试」），
   * 以及身份重置时人还滚在深处（`keepMountCountRef`，否则新列表比原来短，位置会被夹回去）。
   */
  const [mountedCount, setMountedCount] = useState(INITIAL_MOUNT_COUNT)
  /**
   * 「身份重置后紧接着的那一次 `load` 要保住已挂出的批量」（#595）。
   *
   * 身份变化会把 `lastGoodRef` 清空，于是 `load` 里的 `sameScreen` 必然为 false、把批量
   * 收回首屏 —— 但那一屏还撑着 `identityScrollHeight`，列表一缩，位置就被夹回第 10 张末尾。
   * 人在顶部时不需要这个信号（照常收回首屏批量），所以只在深滚动时置位，
   * 由紧跟着的那次 `load` 读一次即清，不会漏到后面的加载上。
   */
  const keepMountCountRef = useRef(false)
  /**
   * 已经成功上屏的列表**属于哪个分类**（`null` = 还没成功加载过，或上一次加载失败已作废）。
   *
   * 与 `category`（用户刚点的那个）分开记：切分类时 `category` 立刻变，但屏幕上还是
   * 上一个分类的商品，两者不一致的这段时间必须显示加载态 —— 否则选中态已经跳到
   * 「教材书籍」、下面仍是推荐流的商品，用户会把旧数据当成新分类的结果
   * （#137 review P1）。`reqSeq` 只防旧响应覆盖新响应，防不了这一层错认。
   *
   * 失败时一并作废（置 `null`）：失败后 `items` 已被清空，屏幕上没有属于任何分类的
   * 有效数据；不置空的话，重试一个「上次成功过」的分类时会闪假空态（见 `resolveLoadedFor`）。
   *
   * 下拉刷新重拉的是**当前分类**，两者相等 → 不闪骨架屏，列表原地留着。
   */
  const [loadedFor, setLoadedFor] = useState<ListingCategory | 'ALL' | null>(null)
  /** 真实接口失败且没有回退 mock（生产口径）：显示错误态，不显示空态、更不显示演示数据 */
  const [failed, setFailed] = useState(false)
  /**
   * 上一次加载失败了，但屏幕上的旧列表被留住了（`applyLoadResult` 的 `previous` 生效）。
   *
   * 单独立一个标志，因为那时 `failed` 已经被压回 `false`（屏幕不是错误块，是旧列表）。
   * 不留标记的话「再点一次当前分类就当重试」那条路径会变成死代码，用户只剩下拉刷新
   * 一个入口，而且列表看起来和刷新成功没有区别 —— 一句话都没人告诉他这次没刷上。
   */
  const [staleAfterFailure, setStaleAfterFailure] = useState(false)
  // 身份清空期间只保留滚动所需的几何高度，不保留旧商品；不能用骨架卡数量猜像素高度。
  const [identityScrollHeight, setIdentityScrollHeight] = useState<number | null>(null)
  // 身份变化可能发生在别的页面上；首页几何只取首页自己显示时记录的窗口高度。
  const homeViewportHeightRef = useRef(0)

  /**
   * 本机「不感兴趣」名单：进页读一次，`useDidShow` 每次回到本页再读一次。
   *
   * 为什么要重读：名单是**跨页**的 —— 在商品详情页的「同类推荐」里隐藏了 B，返回首页时
   * 首页的 `items`（当初加载时就过滤过一次）里 B 还在。卡片只靠自己 mount 时读一次名单，
   * 是发现不了这件事的；页面这份 state 一变，卡片就会跟着不渲染（见 `components/product-card`
   * 的 `hidden` 入参）。
   */
  const [hiddenIds, setHiddenIds] = useState<readonly string[]>(() => readHiddenListingIds())
  /** `hiddenIds` 的镜像：`useDidShow` 的回调是常驻闭包，要读「上一轮已经隐藏了哪些」 */
  const hiddenIdsRef = useRef<readonly string[]>(hiddenIds)
  hiddenIdsRef.current = hiddenIds

  /**
   * 当前分类。`ALL` = 首页的「推荐」，不是契约里的枚举值。
   *
   * 分类**不是另一个页面**：它与「推荐」同级，在首页原地切换（顶栏与悬浮底栏都保持不变），
   * 与消息页把通知并进「通知」tab 是同一套做法。
   */
  const [category, setCategory] = useState<ListingCategory | 'ALL'>('ALL')
  const [channel, setChannel] = useState<'IDLE' | 'RENTAL'>('IDLE')
  const rental = useHomeRental({ active: channel === 'RENTAL' && RENTAL_ENTRY_ENABLED })
  const rentalResetRef = useRef(rental.resetForIdentityChange)
  rentalResetRef.current = rental.resetForIdentityChange

  /**
   * 请求序号：连点分类时只认**最后一次**发出的结果。
   *
   * 用 ref 而不是 state：它只在回调里读写、不参与渲染。没有它的话，先发的请求后返回
   * 就会覆盖后发的结果 —— 连点「推荐 → 数码 → 教材书籍」时，用户看到的是数码的商品，
   * 而选中态在教材书籍上。
   */
  const reqSeq = useRef(0)

  /**
   * 屏幕上**正在显示的那一批**（以及它属于哪个分类）的镜像。
   *
   * 存在的唯一理由：`load()` 失败时要判断「能不能不清屏」（见 `applyLoadResult` 的
   * `previous`），而 `load` 是随渲染重建的闭包，读不到最新的 `items` / `loadedFor`。
   *
   * **它必须恒等于屏幕事实**，每次 `load` 落屏后无条件跟写。写成「只在成功时更新」会让它
   * 退化成「历史上成功过的那一批」：按推荐成功 → 换分类失败清屏 → 再按推荐失败时，
   * 被清掉的旧列表会被复活到屏幕上，`failed` 还被压成 `false`、错误块消失 ——
   * 用户看到的是一次假成功。
   */
  const lastGoodRef = useRef<{
    items: MockListing[]
    loadedFor: ListingCategory | 'ALL' | null
  }>({ items: [], loadedFor: null })

  /**
   * 埋点上下文：本次推荐请求的 `requestId` 与「公开 id → 全局 position」。
   *
   * 退 mock（演示构建）或分类列表时 `requestId` 为 `null` —— 此时**不发** IMPRESSION /
   * QUICK_SKIP：契约强制这两个事件必须带 requestId + position，没有归因就发等于制造必然被拒的事件。
   */
  const [feedContext, setFeedContext] = useState<FeedTrackingContext>({
    requestId: null,
    positions: new Map(),
  })
  /**
   * 事件回调（点开 / 长按）里要读**最新**的上下文，但它们是随渲染重建的闭包 ——
   * 用 ref 兜住，免得把上下文塞进每个回调的依赖里、或在滚动时反复重建回调。
   */
  const feedContextRef = useRef(feedContext)
  feedContextRef.current = feedContext

  /**
   * 实际挂载的那一段（#595）。曝光观察器只认 observe 时刻已存在的节点，
   * 所以观察与渲染都吃这份前缀：每挂一批，观察器跟着重建一次，新卡才收得到曝光。
   * `useMemo` 保住引用稳定 —— 滚动触发的重渲染不该反复重建观察器。
   */
  const mountedItems = useMemo(
    () => mountPrefix(items, hiddenIds, mountedCount),
    [items, hiddenIds, mountedCount],
  )

  /** 曝光 / 快速划过的判定（观察器、计时、去重都在里面） */
  const impressions = useFeedImpressions({ items: mountedItems, contextRef: feedContextRef })

  /** 从推荐流上屏的卡片才有归因；分类列表与退 mock 都是 `null`（详情页照样发 DETAIL_VIEW，只是不带） */
  const attributionOf = (listingId: string): FeedAttribution | null => {
    const { requestId, positions } = feedContext
    const position = positions.get(listingId)
    if (!requestId || position === undefined) return null
    return { requestId, position }
  }

  /**
   * 卡片菜单里点了「不感兴趣」之后的**页面**账。
   *
   * 通用那几件事（弹菜单、发 HIDE、记本地隐藏名单、把卡片自己摘掉）都在卡片里
   * （`components/product-card`）—— 首页 / 搜索 / 相似推荐三处复用同一张卡，行为必须一致，
   * 所以不再由各页面各接一遍长按回调。这里只留两件只有页面才知道的事：
   *
   * 1. 先结算它的曝光计时：卡片马上要被移除，留着计时器会在它消失之后补发一条曝光。
   *    结算原因传 `dismissed` —— 菜单这次交互被卡片吃掉了紧随的 tap（`swallowNextTapRef`），
   *    `markOpened` 根本没跑过；按默认的「离开视口」结算会把这不足 1s 的停留
   *    再记一条 QUICK_SKIP，等于把一次明确表态说成「没看上就划过去了」。
   * 2. 把 id 记进 `hiddenIds`：卡片据此就地不渲染，而**不从 `items` 里删**。
   *    删了会重新分列（`splitColumns` 按 index 奇偶），它后面的每张卡都会换列 ——
   *    跨父节点移动在 React 里就是卸载重挂（图片重载、状态重来），用户看到的是整屏跳一下。
   */
  const onDislikeListing = (item: MockListing) => {
    impressions.settleListing(item.id, 'dismissed')
    setHiddenIds((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]))
  }

  /**
   * 把 `scope` 的本地快照先上屏（#631）。
   *
   * 只服务**进页**（`load('ALL')`）：切分类照旧骨架屏 —— 本单的范围就是冷启动进页，
   * 而且分类列表先上屏一份可能已经卖掉的旧货，更容易让人误判。所以写入点也只落 `ALL`，
   * 读的 scope 与写的严格同一个，不会拿「推荐」的货去顶别的分类。没有可用快照就什么都不
   * 动，页面照旧走骨架屏 → 列表/错误态。
   *
   * 三件必须一起做的账：
   *
   * 1. **归因上下文置空**：快照没有 `requestId` / `positions`。`use-impressions` 里
   *    `if (!requestId) return` 因此不会给这些卡发 IMPRESSION / QUICK_SKIP，进详情也没
   *    归因 —— 它们本来就不是这次推荐会话的结果，契约不许把没有真实 requestId 的数据
   *    算进曝光。
   * 2. **`lastGoodRef` 跟写**：快照就是此时的屏幕事实。网络失败时 `applyLoadResult` 拿
   *    它当 `previous`，列表原地留住（#626 的口径：同一分类的旧数据可留）。
   * 3. **`failed` / `staleAfterFailure` 归零**：这一瞬还没有失败可言。
   *
   * 返回值 = 这次真的把快照画上去了。`load()` 用它判断「这一屏是快照顶上的」——进页失败时
   * 页面不出错误块（旧数据被 `held` 留住），需要据此补一句旧数据提示。
   */
  const paintSnapshot = (scope: ListingCategory | 'ALL', keepMountCount: boolean): boolean => {
    const snapshot = homeFeedCache.read(scope)
    if (!snapshot) return false
    // 本机隐藏名单优先：快照里可能还留着在别的页面被「不感兴趣」的卡片
    const hidden = new Set(readHiddenListingIds())
    const visible = snapshot.items.filter((item) => !hidden.has(item.id))
    if (visible.length === 0) return false
    lastGoodRef.current = { items: visible, loadedFor: scope }
    setItems(visible)
    setHeroListings((prev) => nextHeroListings(prev, scope, visible, false))
    /*
      快照是新的一屏：回到初始批量（#595）。随后网络成功若保留这一屏（held），
      `load` 里的 sameScreen 会认下它、不再重置，已滚出来的批量得以延续。
      唯一的例外是身份重置时人还滚在深处 —— 这一屏是原地重建、不是新进页，
      批量一缩位置就会被 `identityScrollHeight` 夹回去。这个信号必须由 `load`
      **传进来**：`keepMountCountRef` 在 `load` 入口已经读一次即清了。
    */
    if (!keepMountCount) setMountedCount(INITIAL_MOUNT_COUNT)
    setLoadedFor(scope)
    setFailed(false)
    setStaleAfterFailure(false)
    setFeedContext({ requestId: null, positions: new Map() })
    return true
  }

  /**
   * 拉一次列表并结转到屏幕上。
   *
   * 返回值给「用户主动点的那一次」（下拉刷新）用：`failed` = 这次真的失败了，
   * `held` = 失败但屏幕上的旧数据留住了（见 `applyLoadResult` 的 `previous`）。
   * 静默重试（进页 / 切分类）不读返回值 —— 它们失败时用户看得见的反馈是错误块或旧列表本身。
   */
  const load = async (
    next: ListingCategory | 'ALL',
  ): Promise<{ failed: boolean; held: boolean; discarded?: boolean }> => {
    const seq = reqSeq.current + 1
    reqSeq.current = seq
    /*
      身份重置那次重拉要保住已挂出的批量（#595）：`lastGoodRef` 已被清空，下面的
      `sameScreen` 必然为 false，但这一屏是「人还滚在深处」的重建，批量一缩位置就会被夹回。
      在**入口**读一次即清 —— 后面两道闸（序号 / 身份）都可能提前返回，放在落屏处读会让
      标志漏给下一次加载。
    */
    const keepMountCount = keepMountCountRef.current
    keepMountCountRef.current = false
    /*
      身份指纹在**请求发出时**就捕获（#631）：快照要按身份隔离，而账号可能在这条请求
      在途时被切走。写入时 `write` 会拿它跟当前身份比对，对不上就一个字都不落盘。
    */
    const viewerAtRequest = homeFeedCache.viewer()
    // 先摘掉错误态：上一个分类加载失败留下的错误块不属于 `next`，
    // 不摘的话切分类时会先闪一下「加载失败」再变骨架屏。
    setFailed(false)
    /*
      发请求之前先把「推荐」的快照上屏（#631）：冷启动省掉一整屏骨架。只有 `ALL` 有快照 ——
      切分类照旧骨架屏（本单范围是进页，Owner 拍板）。
      判据是「屏幕上现在什么都没有」（`lastGoodRef`，屏幕事实，不是 `loadedFor` state ——
      `paintSnapshot` 里的 `setLoadedFor` 在同一次渲染内还不生效）：真进页才画；已经在别的
      分类里、切回「推荐」时不画，否则会拿 24 条快照去顶刚拉到的 50 条，列表先缩再涨。
    */
    const paintedSnapshot =
      next === 'ALL' && lastGoodRef.current.items.length === 0
        ? paintSnapshot(next, keepMountCount)
        : false
    // 「真实接口优先、只有演示构建才退 mock」由 fetchers 统一负责，页面不自己 try/catch。
    // `ALL` 是首页的「推荐」= 全部：契约的 `category` 没有 ALL 这个值，由 fetchers 决定不传。
    const result =
      next === 'ALL' ? await loadHomeFeed('ALL') : await loadCategoryListings(next, '综合')
    // 期间又切过分类：这次结果已经过期，丢弃（否则会把新分类的商品覆盖成旧分类的）
    if (seq !== reqSeq.current) return { failed: false, held: false, discarded: true }
    /*
      身份那道闸（#652）：这次请求是**上一个身份**发出去的（`viewerAtRequest` 记的就是它），
      而落地时本地已经是另一个人了 —— 这份数据一个字节都不许上屏，也不许落快照。

      正常路径上它已经被上一条挡住：身份一变，`onSessionChanged` 的订阅会立刻 `load()` 一次、
      把 `reqSeq` 推上去，旧响应回来时序号必然过期。但 `reqSeq` 是「又发了一次请求」的意思，
      不是「换了个人」的意思 —— 这条按身份本身判，不依赖重建有没有跑起来。
    */
    if (viewerAtRequest !== homeFeedCache.viewer())
      return { failed: false, held: false, discarded: true }
    /*
      本地隐藏名单在这里过滤（R1 没有服务端隐藏接口，见 `recommendation/hidden`）。
      过滤发生在**取数之后、上屏之前**：`positions` 仍按服务端那份 feed 的原始下标算，
      重新编号会让后续曝光与详情归因整体错位。
    */
    const hidden = new Set(readHiddenListingIds())
    const visible = result.items.filter((item) => !hidden.has(item.id))
    /*
      这一屏是不是「原地换数据」（#595）：同一个分类、屏幕上已经有货。
      是 → 保留已挂出的批量（同分类下拉刷新 / 快照被网络结果接替 / 失败留住旧列表），
      用户滚到深处刷新不该被拽回第一屏；不是（切分类 / 首次进页 / 失败清屏后）→ 回初始批量。
      必须在 `lastGoodRef` 被下面覆盖**之前**读，读的就是此刻的屏幕事实。
    */
    const sameScreen =
      lastGoodRef.current.loadedFor === next && lastGoodRef.current.items.length > 0
    /*
      三件套一次结转（纯函数，`./list-state.ts`）。`loadedFor` 的口径：
      成功 → 置为 `next`；失败 → 看屏幕上有没有**同一分类**的旧数据：
        · 有 → 留着（`previous`），`loadedFor` 保持 `next`、`failed` 压成 false →
          列表原地不动，重试在途也不会闪骨架屏；
        · 没有 → 作废为 `null` + `failed: true` → 错误块。
      后者的理由不变：失败时 `items` 已清空，屏幕上没有属于任何分类的有效数据；若保留旧值，
      失败后重试期间 `loadedFor === category` 成立而 `items` 为空 → 渲染「这个分类还没有
      闲置」，把「没读到」说成「这个分类没货」。判定逻辑与用例见 `./list-state.ts`。
    */
    const applied = applyLoadResult({
      requested: next,
      items: visible,
      failed: result.failed,
      previous: lastGoodRef.current,
    })
    /*
      失败但旧数据留住了（`held`）：屏幕上的还是上次成功那批，所以**不动**归因上下文 ——
      那份 `requestId` / `positions` 正是这批商品的来源。清掉的话，`use-impressions` 里
      `if (!requestId) return` 会让整屏商品在下次成功加载前一条曝光都不发（也不发
      QUICK_SKIP、进详情没有归因）；而契约只禁「没有真实 requestId 的数据计入」，
      没要求把已经有归因的数据弃用。旧段会被 `use-impressions` 按各自 requestId 结算，
      去重键 `${requestId}:${listingId}` 与保留下来的数据同源，不会重复计。
    */
    const held = result.failed && !applied.failed
    if (!held) {
      // 上下文与列表同一次渲染生效：曝光观察器建起来时就已经能拿到 requestId 与序号
      setFeedContext({
        requestId: result.requestId ?? null,
        positions: result.positions ?? new Map(),
      })
    }
    // 恒等于屏幕事实（含「失败清屏」这一种），见 `lastGoodRef` 的注释
    lastGoodRef.current = { items: applied.items, loadedFor: applied.loadedFor }
    setItems(applied.items)
    setHeroListings((prev) => nextHeroListings(prev, next, applied.items, result.failed))
    // 换了一屏才回初始批量；原地换数据保留已挂出的部分（#595，判据见 sameScreen / keepMountCount）
    if (!sameScreen && !keepMountCount) setMountedCount(INITIAL_MOUNT_COUNT)
    setFailed(applied.failed)
    setStaleAfterFailure(held)
    setLoadedFor(applied.loadedFor)
    // 与新列表同次落地释放高度；新列表确实更短时允许自然夹到新的末尾。
    setIdentityScrollHeight(null)
    /*
      这一屏是快照顶上的，而这次请求又失败了：列表被 `held` 留住了，页面**不出现**错误块，
      屏幕上就再没有任何「这是半小时前的货」的信号（下拉刷新那条 toast 只有在用户主动刷新时
      才会出现）。进页这次补一句，别让旧货看起来像刚刷出来的。
      只在真进页画了快照时才弹：切分类/重试时不会走到这里，也不会重复打扰。
    */
    if (paintedSnapshot && result.failed) {
      Taro.showToast({ title: '网络不太行，先看上次的', icon: 'none' })
    }
    /*
      只给**这次真的拿到结果**的那一次落盘：`held`（失败但旧数据留住了）落的是上一次的
      数据，重写一遍没有意义，还会把 `savedAt` 刷新成「刚刚」，让一份旧列表看起来更新。
      也只落「推荐」：首页进页拉的就是它，分类列表的快照不在本单范围（见 `paintSnapshot`）。
    */
    if (!result.failed && next === 'ALL') {
      homeFeedCache.write(next, applied.items, viewerAtRequest)
    }
    return { failed: result.failed, held }
  }

  /**
   * `category` 的镜像：会话清理的回调是**常驻闭包**（订阅只注册一次，见下面的 `useLoad`），
   * 读不到之后重渲染出来的 `category`。不镜像的话，用户切到「教材书籍」再退出登录，
   * 重拉的还是「推荐」。
   */
  const categoryRef = useRef<ListingCategory | 'ALL'>(category)
  categoryRef.current = category

  /**
   * 身份变了：退出登录、登录、匿名→已登录、A→B 换号，以及会话被后端撤销的 401。屏幕上这一屏
   * 商品属于**上一个**身份，必须整体作废重拉（#650 两个退出方向、#652 补齐登录方向）。
   *
   * 为什么只有订阅能治：身份变化是个**事件** —— 不切分类、不发请求，`useDidShow` 也不会
   * 因为它多跑一次，页面自己察觉不到。用户退出登录后回到首页，看到的还是上一个账号的推荐流
   * （含他那份「不感兴趣」过滤结果），点进详情才发现自己已经未登录；换号后看到的则是上一个人的
   * 商品，点进去按新身份报错，像「点了没反应」。
   *
   * 清四样，缺一样都会把旧身份的东西留在屏幕上、归因里或埋点里：
   * - `items` + `lastGoodRef`：后者不清的话，重拉失败时 `applyLoadResult` 会把上一个身份的
   *   商品当成「同一分类的旧数据」留住（`previous` 命中），既串号又谎报成功；
   * - `loadedFor` 归零：新一批还没到，`loadedFor === category` 一旦成立，空数组就渲染成
   *   「这个分类还没有闲置」（判定顺序见 `./list-state.ts`）；
   * - `feedContext`：`requestId` / `positions` 属于上一个身份那次推荐请求，留着就会拿旧
   *   requestId 给新数据记曝光；
   * - 在途的可见段（`impressions`）：**丢弃，不结算**。结算会把上一个身份看到的停留补发成
   *   IMPRESSION / QUICK_SKIP，而服务端按**投递那一刻**的身份校验归属（`recommendation/service.ts`
   *   的 `ownsRequest()` 对不上就判 `identity_mismatch` 拒收）—— 补发不会记账，但会白跑一趟请求
   *   并把拒收计数冲高，正是 `recommendation/queue` 在身份变化时清队列要避免的事。
   *
   * 重拉的是**当前分类**而不是 `load('ALL')`：分类选中态不是身份数据，不该被一次退出登录
   * 重置；何况重拉 `ALL` 会把 `loadedFor` 记成 `ALL`、`category` 还停在别的档上，两者对不上
   * → `homeListState` 恒给骨架屏，重拉成功也还是骨架屏。
   *
   * 在途的旧身份请求由 `load()` 里两道闸拦住：重建必然推一次 `reqSeq`（旧响应序号过期），
   * 外加身份指纹那道（发出时的 `viewerAtRequest` 与落地时不同就丢弃，见 `load()` 里的注释）。
   * 本机「不感兴趣」名单（`hiddenIds`）不动：那是本机口径，不跟着账号走。
   *
   * 重拉不会打转：Feed 与分类列表都**匿名可用**（`apps/api/src/modules/recommendation/router.ts`
   * 不挂 `requireAuth`），退出后的这次请求照常 200，不会再靠 401 清一次会话来触发下一轮。
   */
  const resetForIdentityChange = () => {
    setIdentityScrollHeight((previous) =>
      Math.max(previous ?? 0, scrollTopRef.current + homeViewportHeightRef.current),
    )
    impressions.discardAll()
    lastGoodRef.current = { items: [], loadedFor: null }
    setFeedContext({ requestId: null, positions: new Map() })
    setItems([])
    setHeroListings([])
    rentalResetRef.current()
    /*
      批量（#595）：在顶部就收回首屏批量；已经滚在深处则**保留** —— 下面
      `identityScrollHeight` 正撑着原滚动位置，只挂 10 张的话新列表比原来短，
      位置会被夹到第 10 张末尾（改前全量挂载不会有这个塌缩）。
      保留不能只靠「不清 state」：`lastGoodRef` 刚被清空，紧接着那次 `load` 的
      `sameScreen` 必然为 false、会把批量收回首屏，所以还要给它一个信号
      （`keepMountCountRef`，见 `load` 入口）。
    */
    if (scrollTopRef.current <= 0) setMountedCount(INITIAL_MOUNT_COUNT)
    else keepMountCountRef.current = true
    setLoadedFor(null)
    void load(categoryRef.current)
  }

  /** `resetForIdentityChange` 的镜像：订阅只注册一次，回调必须调到**最新**那份闭包 */
  const resetRef = useRef(resetForIdentityChange)
  resetRef.current = resetForIdentityChange

  /** 会话清理订阅的退订函数：页面卸载时摘掉，别让迟到的清理去写已销毁的页面（见下面 `useUnload`） */
  const unsubscribeSessionRef = useRef<(() => void) | null>(null)

  const openInvite = useCallback((code: string) => {
    setInviteCode(code)
    setInviteOpen(true)
    setPendingInvite(null)
    clearPendingInvite()
  }, [])

  const handleInviteEntry = useCallback(
    (raw: unknown) => {
      const entry = pickInviteEntry(raw, lastInviteEntryRef.current)
      if (!entry) return
      lastInviteEntryRef.current = entry.raw
      if (!entry.code) {
        void Taro.showToast({ title: '邀请码无效', icon: 'none' })
        return
      }
      // 匿名也先看邀请人：弹层里的「收下通行证」才要求登录（由弹层自己把码暂存）
      openInvite(entry.code)
    },
    [openInvite],
  )

  const closeInvite = useCallback(() => {
    setInviteOpen(false)
    setInviteCode('')
    setPendingInvite(null)
    clearPendingInvite()
  }, [])

  const handleInviteAccepted = useCallback(() => {
    clearPendingInvite()
    setPendingInvite(null)
    void Taro.showToast({ title: '已收下通行证', icon: 'success' })
  }, [])

  useEffect(() => {
    // 登录成功回到首页时，弹层里暂存的邀请码在这里补开；不再自动踢去登录页
    if (pendingInvite) openInvite(pendingInvite)
  }, [pendingInvite, openInvite])

  useLoad((options) => {
    /*
      订阅挂在 `useLoad` 而不是 `useDidShow`：身份可能在**本页不可见**时变化（在设置页点
      「退出登录」、再登录成另一个账号），那时首页还在页面栈里；挂到 `useDidShow` 上要等
      用户切回来才补，这中间它照样挂着上一个身份的商品。

      订阅的是「会话变了」（`onSessionChanged`）而不是登录态快照：快照在改昵称、换头像
      这些同一个人身上的更新里也会变（`features/auth/store` 的 `applyProfile`），订阅它
      会让首页被无谓地打回骨架屏重拉一次。会话变了 = 本地是谁变了，退出 / 401 / 登录 /
      换号四个方向都在这一条通道上，不会漏也不会重复重置（#652）。
    */
    unsubscribeSessionRef.current = onSessionChanged(() => resetRef.current())
    // `load()` 会先把 `next` 的快照上屏（#631），网络回来再原地替换；没有快照就是骨架屏
    void load('ALL')
    // 冷启动带着邀请参数进首页；热启动不会再走 useLoad，由下面的 useDidShow 补读
    handleInviteEntry(options?.[INVITE_QUERY_KEY])
  })

  useDidShow(() => {
    /*
      热启动补读：App 在后台时点分享卡片 `/pages/home/index?inv=CODE` 进来，tab 页的
      `onLoad` 不会再触发，只有 `onShow`。`getEnterOptionsSync()` 返回的是本次启动 /
      进入的参数，热启动时就是分享卡片那一份。
      与 `useLoad` 共用 `lastInviteEntryRef`：切 Tab 回首页时读到的是同一份参数，
      不会重复弹层 / 重复 toast。
    */
    handleInviteEntry(Taro.getEnterOptionsSync().query?.[INVITE_QUERY_KEY])
    // 登录回来时接着上次的邀请：pending 在登录页跳转前已落盘
    const storedInvite = peekPendingInvite()
    if (storedInvite) setPendingInvite(storedInvite)
    homeViewportHeightRef.current = Taro.getWindowInfo().windowHeight
    // 回到这个页面时补一次冲刷：队列里攒着的事件不该等到下一个 15s 定时器（见 `recommendation/queue`）
    void flushRecommendationQueue()
    /*
      本机隐藏名单是跨页的：别的页面刚隐藏的商品要在这里跟着消失（见 `hiddenIds`）。

      **新增的那些要先结算曝光计时**：`useDidShow` 会把可见段的计时重新武装，而这些卡片马上
      会因为 `hidden` 变成真而卸载 —— 不结算就会为一张已经不在屏幕、且刚被用户明确表态的卡
      补发一条 IMPRESSION。原因传 `dismissed`，与菜单里那次表态同一个口径。
      判定放在 updater 外面：state updater 必须是纯函数。
    */
    const next = readHiddenListingIds()
    const known = hiddenIdsRef.current
    /*
      名单没变就别写 state（#595）：`readHiddenListingIds()` 每次都返回新数组，无条件
      `setHiddenIds` 会让 `mountedItems` 换引用 → 曝光观察器 disconnect 重建、整屏卡重渲染。
      回到本页（`navigateBack`、切 Tab）频率很高，这份开销不值得。
    */
    const unchanged = next.length === known.length && next.every((id, index) => id === known[index])
    if (unchanged) return
    for (const id of next) {
      if (!known.includes(id)) impressions.settleListing(id, 'dismissed')
    }
    setHiddenIds(next)
  })

  // 下拉刷新改由下方的「自管下拉」接管（见 onHomeTouchStart/Move/End 与 runHomeRefresh）：
  // 原生下拉会把整页（含 fixed 顶栏）一起拖走且无自定义视觉，已关闭 enablePullDownRefresh。

  const [left, right] = useMemo(() => splitColumns(mountedItems), [mountedItems])

  /**
   * 屏幕上真能看到的件数：`items` 减去本机隐藏的。
   *
   * 隐藏的列表项**不从 `items` 里删**（删了后面的卡会重新分列并重挂载，见 `onDislikeListing`），
   * 所以空态判定必须读这个数 —— 读 `items.length` 的话，全部隐藏完时既没有卡片、也没有文案。
   */
  const visibleCount = useMemo(
    () => items.filter((item) => !hiddenIds.includes(item.id)).length,
    [items, hiddenIds],
  )

  /*
    滚动触底再挂一批（#595）：首屏只挂 INITIAL_MOUNT_COUNT 张可见卡，滚到底按批增量，
    直到整批 feed 全部挂出 —— 首页没有翻页入口，全部结果必须滚动可达。

    总数用 `visibleCount` 而不是 `items.length`：隐藏卡不从 `items` 里删（见上），
    拿原始条数当上限会让 `count` 永远差着隐藏的那几张，每次触底都白跑一次
    `setState` → 新数组 → 观察器重建 + 整屏重渲染，而画面毫无变化。
    只增不减；已全挂时 updater 返回原值，React 直接 bail，不产生多余渲染。
    Taro 生命周期回调每渲染刷新（fnRef），闭包里的 `visibleCount` 恒为最新。
  */
  useReachBottom(() => {
    if (channel === 'RENTAL') {
      void rental.loadMore()
      return
    }
    setMountedCount((count) => nextMountCount(count, visibleCount))
  })

  /**
   * 商品区渲染形态：error / skeleton / empty / list。
   *
   * 判定是纯函数（`./list-state.ts`，带用例）：`loadedFor !== category` 时屏幕上的
   * 列表还没对上用户选的分类 —— 含首次进页（`loadedFor` 为 `null`，`items` 也为空，
   * 直接走空态判断会先闪一下「这个分类还没有闲置」再出商品）、切分类在途、
   * 以及加载失败作废后的重试在途。这几种情况都给骨架屏：既不能继续展示上一个
   * 分类的商品（旧数据冒充新分类），也不能显示空态（「没货」是成功后的结论）。
   */
  const listState = homeListState({ loadedFor, category, failed, itemCount: visibleCount })

  const goSearch = () => {
    void Taro.navigateTo({ url: '/pkg-browse/pages/search/index' })
  }

  /** 跳转在途：防连点压出两层扫码页 */
  const [visionBusy, setVisionBusy] = useState(false)

  /**
   * 识图（#324 / #583）：相机图标走独立命中区，进扫码页的「拍图搜」tab
   * （与搜索页识图按钮同一个落点，拍 / 选图 → 整图上传 → 识图结果页都在那页）。
   */
  const visionSearch = async () => {
    if (visionBusy) return
    setVisionBusy(true)
    try {
      await Taro.navigateTo({ url: scanPageUrl('photo') })
    } catch {
      void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
    } finally {
      setVisionBusy(false)
    }
  }

  const onCameraTap = (event: { stopPropagation: () => void }) => {
    event.stopPropagation()
    void visionSearch()
  }

  const onSearchTap = () => {
    if (channel === 'IDLE') {
      goSearch()
      return
    }
    rental.toggleSearch()
    if (scrollTopRef.current > 0) {
      void Taro.pageScrollTo({ scrollTop: 0, duration: 160 })
    }
  }

  /**
   * 分类切换：**在原地换一批商品**，不跳页。
   *
   * 顶栏与悬浮底栏由首页自己持有，所以分类视图与「推荐」共用它们；
   * 商品列表按分类重新取数，卡片仍是首页那套瀑布流（`ProductCard`），不换成分类页的自绘卡。
   *
   * 切完的落点（Owner 2026-09-28 拍板，闲鱼口径）：滚到「文字导航刚好吸顶」的位置，
   * 不再回列表顶 —— 吸顶条下方正好是新一批商品的开头；页面还没滚到吸顶点时保持原位，
   * 不把用户往下拽。重复点**当前**分类不重新取数（没有新信息可拿），但也不是完全
   * no-op：失败态（含「失败但旧列表留住了」的兜底态）当作「重试」，成功态只做落点归位。
   *
   * 归位期间（Owner 反馈「切换 tag 不需要抖动」）把吸顶判定**锁在当前值**：滚动动画
   * 途中 `scrollTop` 会贴着阈值来回、新分类列表替换时页面高度先塌再涨，两者都会让
   * `scrollTop >= pinAt` 瞬间翻 false，吸顶条滑出一半又被拽回 —— 视觉即抖动。
   * 锁到动画结束（`NAV_SETTLE_MS` > `CATEGORY_SCROLL_DURATION`）再恢复跟随。
   *
   * 「锁」只跟着**真的会发生滚动**的那一跳走（`resolveCategorySettle`）：页面还没过
   * 吸顶点时落点就是当前位置，这一跳不带位移、也不需要在途锁 —— 否则用户点完分类立刻
   * 下滑的那 260ms 里吸顶条出不来（判定被钉在旧值上，而此刻本该跟手出现）。
   */
  const onCategoryTap = (key: HomeCategory) => {
    if (key === 'RENTAL') {
      if (channel === 'IDLE') switchChannel('RENTAL')
      return
    }
    if (channel === 'RENTAL') {
      switchChannel('IDLE')
      if (key !== category) setCategory(key)
      if (key !== category || failed || staleAfterFailure) void load(key)
      return
    }
    // 已滚过吸顶点 → 归位到刚好吸顶；还没滚到 → 原地不动（`repositions` 同时决定是否上锁）
    const { target, repositions } = resolveCategorySettle(scrollTopRef.current, pinAt.current)
    if (repositions) lockNavSettle()
    else releaseNavSettle()
    if (key === category) {
      // 兜底态（旧列表压着一次失败）也要能重试：那时 `failed` 是 false，只判 `failed` 会漏
      if (failed || staleAfterFailure) void load(key)
      if (repositions)
        void Taro.pageScrollTo({ scrollTop: target, duration: CATEGORY_SCROLL_DURATION })
      return
    }
    setCategory(key)
    void load(key)
    if (repositions)
      void Taro.pageScrollTo({ scrollTop: target, duration: CATEGORY_SCROLL_DURATION })
  }

  /**
   * 顶栏高度：运行时读微信胶囊算出来的（见 `@/lib/nav-metrics`）。
   * 下面那条固定分类导航要落在它**下方**，所以用同一个来源，而不是写死一个数字。
   */
  const navHeight = useMemo(() => readNavMetrics().totalHeight, [])

  const openingOrdersRef = useRef(false)
  const switchChannel = (next: 'IDLE' | 'RENTAL') => {
    pendingCategorySettleRef.current = scrollTopRef.current >= pinAt.current
    if (pendingCategorySettleRef.current) lockNavSettle()
    else releaseNavSettle()
    if (next === 'IDLE') rental.closePanels()
    setChannel(next)
  }

  const openRentalOrders = () => {
    if (openingOrdersRef.current) return
    openingOrdersRef.current = true
    void Taro.navigateTo({ url: '/pkg-rental/pages/rental-orders/index' })
      .catch(() => {
        void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
      })
      .finally(() => {
        openingOrdersRef.current = false
      })
  }

  const [bannerIndex, setBannerIndex] = useState(0)
  const ads = useHomeAds()
  const featured = selectHeroFeatured(heroListings, hiddenIds)
  const banners = featured
    ? [
        { kind: 'featured' as const, listing: featured, title: featured.title },
        ...ads.hero.slice(0, 2).map((ad) => ({ kind: 'ad' as const, title: ad.title, ad })),
      ]
    : []
  const feedAd = category === 'ALL' && !staleAfterFailure ? ads.feed[0] : undefined
  // 保留原商品的列与挂载节点，插在第八张可见自然卡之后。
  const adAnchor = feedAd
    ? mountedItems.filter((item) => !hiddenIds.includes(item.id))[7]?.id
    : undefined
  const currentBanner = bannerIndex < banners.length ? bannerIndex : 0
  const [bannerPageVisible, setBannerPageVisible] = useState(false)
  const [bannerInView, setBannerInView] = useState(true)
  const [bannerManuallyChanged, setBannerManuallyChanged] = useState(false)
  const bannerExitAt = useRef(Number.POSITIVE_INFINITY)
  useDidShow(() => {
    setBannerPageVisible(true)
    setBannerManuallyChanged(false)
  })
  useDidHide(() => setBannerPageVisible(false))

  /**
   * 纯文字分类导航（`home__catnav`）的显隐。
   *
   * 图标条**不吸顶**，随内容滚走；滚到它完全离开顶栏下沿之后，才在顶栏下方固定出这条
   * 文字导航。设计稿是「同一个元素吸顶后把图标高度收成 0」，但元素高度突变会把下面的
   * 瀑布流整体拽上去一截 —— 所以这里拆成两条：图标条正常滚走，文字条固定在流外。
   */
  const [catsPinned, setCatsPinned] = useState(false)
  /** 回到顶部钮（共享组件）：滚过一屏浮现 */
  const [showTop, setShowTop] = useState(false)
  const scrollTopRef = useRef(0)
  /** 图标条下沿越过顶栏下沿时的滚动位置；挂载后量一次 */
  const pinAt = useRef(Number.POSITIVE_INFINITY)
  /** 分类归位动画进行中：期间吸顶判定锁定（见 onCategoryTap 的抖动注释） */
  const navSettleRef = useRef(false)
  /** 归位锁的释放定时器。换一轮先清旧的、卸载时清掉，见 `lockNavSettle` */
  const navSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 从吸顶栏切换闲置与租赁时，等新页头量完再归位。 */
  const pendingCategorySettleRef = useRef(false)

  /*
   * 自管下拉刷新（#803 三点视觉 + #804 接管重做的最终形态）：
   *
   * 微信原生下拉会把**整页连 fixed 顶栏一起**拖下去、且只有系统转圈，无法自定义；
   * 这里改成「顶栏钉死、下方内容层整体跟手下移、上方露出浅蓝底 + 三点波动」——
   * 与用户确认的目标视觉一致（内容跟手、刷新状态可见）。只在页面顶部接管，松手越过
   * 阈值触发刷新，回弹交给 CSS transition，避免每帧抖动。
   */
  const [pullDistance, setPullDistance] = useState(0)
  /** 手指正按着拖（true 时关掉 transition，跟手不拖泥带水） */
  const [pullActive, setPullActive] = useState(false)
  const refreshingRef = useRef(false)
  /** 本次下拉的起始 clientY；非空表示正在接管这次手势 */
  const pullStartRef = useRef<number | null>(null)
  /** 本次下拉的起始 clientX；用于方向锁（顶部横滑时不接管） */
  const pullStartXRef = useRef<number | null>(null)
  /** 本次手势手指的**原始**位移（未阻尼）—— 阈值按它判，避免阻尼把「拉了却没触发」 */
  const pullRawRef = useRef(0)
  /** 页面是否在顶部（下拉只允许在此刻接管） */
  const atTopRef = useRef(true)
  /**
   * 触发刷新的**手指原始位移**阈值（px）。按手指原始位移判，阻尼只影响观感。
   * 44 对齐微信原生（约 45px）—— 原来的 60 要拉得更用力才触发，手感偏「紧」。
   */
  const PULL_TRIGGER_RAW = 44
  /** 下拉位移上限（px）：橡胶带曲线的渐近线，越拉越沉但不是硬截断 */
  const PULL_MAX = 140
  /**
   * 橡胶带曲线：内容位移 = PULL_MAX × (1 − e^(−raw / PULL_MAX))。
   * 起手约 0.85:1 跟手（比线性 0.5 阻尼轻近一半），越往后阻尼越大、自然收住。
   * 原来的线性阻尼是「一直等比例费劲」，这正是用户说的「像弹簧绷着、很难下拉」。
   */
  const rubberBand = (raw: number) => PULL_MAX * (1 - Math.exp(-raw / PULL_MAX))
  /** 刷新态最短展示时长（ms）：请求再快也让三点转够一会儿，避免「闪一下什么都没有」 */
  const REFRESH_MIN_MS = 450
  /**
   * 「算在顶部」的容差（px）。真机上 scrollTop 常常是 0.5 / 1 / 2 这种小数或回弹余量，
   * 用 `<= 0` 严格判会导致「明明在顶部却完全不接管下拉」——正是用户反馈的「下拉没刷新」。
   */
  const PULL_AT_TOP_TOLERANCE = 8
  /**
   * 收起内容层时要**短暂保留** transform，让 0.36s 的回弹过渡真的播放：
   * 若收起时和 `pullDistance=0` 在同一次渲染里把行内 style 整个摘掉，`transform` 与
   * `transition` 会一起消失，内容层直接跳回原位、没有回弹（代码评审指出的问题）。
   * 动画结束（约 0.4s）后再摘掉，避免 `.home__sheet` 长期成为 fixed 后代的包含块
   * （吸顶分类栏会因此滚走，见样式表里的注释）。
   */
  const [sheetClosing, setSheetClosing] = useState(false)
  const sheetClosingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** `pullDistance` 的渲染镜像：收起前据此判断「之前是否真的被拉开过」 */
  const pullDistanceRef = useRef(0)
  pullDistanceRef.current = pullDistance
  const collapseSheet = () => {
    const hadOffset = pullDistanceRef.current > 0
    setPullDistance(0)
    if (!hadOffset) return
    setSheetClosing(true)
    if (sheetClosingTimer.current) clearTimeout(sheetClosingTimer.current)
    sheetClosingTimer.current = setTimeout(() => setSheetClosing(false), 400)
  }
  useEffect(
    () => () => {
      if (sheetClosingTimer.current) clearTimeout(sheetClosingTimer.current)
    },
    [],
  )

  const runHomeRefresh = async () => {
    refreshingRef.current = true
    const startedAt = Date.now()
    let refreshedOk = false
    try {
      if (channel === 'RENTAL') {
        // `reload` 自己吞异常（失败时可能已弹过「刷新失败」并保留旧列表），
        // 必须读它返回的 `ok`，否则租赁频道失败也会走到下面的「已刷新」。
        const rentalOutcome = await rental.reload({ silent: true })
        refreshedOk = rentalOutcome.ok
      } else {
        // 下拉刷新只可能在顶部触发，这里没有「用户在深处」这回事：
        // 把已挂出的批量收回首屏，正是 #595 要的首屏开销。
        setMountedCount(INITIAL_MOUNT_COUNT)
        const outcome = await load(category)
        if (outcome.discarded) {
          // 这次结果被更新的一次加载 / 身份切换作废，什么都没上屏：不能报「已刷新」
          refreshedOk = false
        } else if (outcome.failed) {
          refreshedOk = false
          // 失败但旧数据留住了（held）：列表不动，看不出「刷了个寂寞」，补一句提示；
          // 没有旧数据时屏幕已是带重试的错误块，再叠 toast 就是重复告知。
          if (outcome.held) Taro.showToast({ title: '刷新失败，请稍后再试', icon: 'none' })
        } else {
          refreshedOk = true
        }
      }
    } catch (error) {
      refreshedOk = false
      console.warn('[home] 下拉刷新异常', error)
    } finally {
      // 请求再快也让三点转够最短时长，别「闪一下就没了」看不出刷新过
      const rest = REFRESH_MIN_MS - (Date.now() - startedAt)
      if (rest > 0) await new Promise((resolve) => setTimeout(resolve, rest))
      refreshingRef.current = false
      setPullActive(false)
      // 走 collapseSheet：保留 transform 播放 0.36s 回弹，而不是直接跳回
      collapseSheet()
    }
    if (refreshedOk) Taro.showToast({ title: '已刷新', icon: 'none', duration: 1000 })
  }

  const onHomeTouchStart = (event: unknown) => {
    pullRawRef.current = 0
    pullStartXRef.current = null
    if (refreshingRef.current || !atTopRef.current) {
      pullStartRef.current = null
      return
    }
    const touch = (event as { touches?: Array<{ clientY?: number; clientX?: number }> } | null)
      ?.touches?.[0]
    pullStartRef.current = typeof touch?.clientY === 'number' ? touch.clientY : null
    pullStartXRef.current = typeof touch?.clientX === 'number' ? touch.clientX : null
    if (pullStartRef.current !== null) setPullActive(true)
  }

  const onHomeTouchMove = (event: unknown) => {
    if (pullStartRef.current === null) return
    // 滚动一旦离开顶部（例如这次手势其实是往上滚列表）就立刻放弃接管，避免误位移
    if (!atTopRef.current) {
      pullStartRef.current = null
      pullStartXRef.current = null
      setPullActive(false)
      collapseSheet()
      return
    }
    const touch = (event as { touches?: Array<{ clientY?: number; clientX?: number }> } | null)
      ?.touches?.[0]
    if (!touch || typeof touch.clientY !== 'number') return
    const deltaY = touch.clientY - pullStartRef.current
    const deltaX =
      typeof touch.clientX === 'number' && pullStartXRef.current !== null
        ? touch.clientX - pullStartXRef.current
        : 0
    // 方向锁：横向分量更大时（顶部横滑 banner / 分类栏）整段放弃接管，别误触发下拉刷新
    if (Math.abs(deltaX) > Math.abs(deltaY)) {
      pullStartRef.current = null
      pullStartXRef.current = null
      setPullActive(false)
      collapseSheet()
      return
    }
    if (deltaY <= 0) {
      // 手指回到起点上方：只收视觉，不清「峰值」—— 真机上松手前常有 1–2px 回抖，
      // 清掉峰值会让一次明明拉够了的手势变成没触发（正是「拉了却不刷新」的来源之一）。
      collapseSheet()
      return
    }
    pullRawRef.current = Math.max(pullRawRef.current, deltaY)
    // 取整再写：位移是 px，小数位只会白多渲染几帧（页面很重，掉帧会显得「卡且硬」）
    setPullDistance(Math.round(rubberBand(deltaY)))
    // 越过阈值立即触发（与微信原生在下拉过程中就触发一致）——不依赖松手的 touchend：
    // 模拟器/部分机型松手不一定派发 touchend，只有 move 是可靠的。
    // 这里**不回写位移**：抢行把高度改成固定值会「往回跳一下」，正是生硬感的来源之一。
    if (!refreshingRef.current && pullRawRef.current >= PULL_TRIGGER_RAW) {
      pullStartRef.current = null
      pullStartXRef.current = null
      setPullActive(false)
      void runHomeRefresh()
    }
  }

  const onHomeTouchEnd = (event: unknown) => {
    if (pullStartRef.current === null) return
    const startY = pullStartRef.current
    pullStartRef.current = null
    pullStartXRef.current = null
    setPullActive(false)
    // 以 touchend 的落点（changedTouches）为准再算一次原始位移；拿不到就退回移动过程中的峰值
    const endTouch =
      (
        event as {
          changedTouches?: Array<{ clientY?: number }>
          touches?: Array<{ clientY?: number }>
        } | null
      )?.changedTouches?.[0] ??
      (event as { touches?: Array<{ clientY?: number }> } | null)?.touches?.[0]
    const endRaw = typeof endTouch?.clientY === 'number' ? endTouch.clientY - startY : 0
    const raw = Math.max(pullRawRef.current, endRaw)
    // 阈值按**手指原始位移**判：阻尼只影响观感，不该把触发门槛一起翻倍
    if (raw >= PULL_TRIGGER_RAW) {
      // 就地停在当前高度等刷新结束（不再拉到固定高度再弹），回弹交给 CSS transition
      void runHomeRefresh()
    } else {
      // 走 collapseSheet：保留 transform 播放 0.36s 回弹，而不是直接跳回
      collapseSheet()
    }
    pullRawRef.current = 0
  }

  /**
   * 按**当前**滚动位置重算吸顶态。锁定期间 `usePageScroll` 把判定钉在旧值上，解锁时
   * 必须自己补这一算（见 `lockNavSettle` 的注释）。
   */
  const syncCatsPinned = () => {
    const next = scrollTopRef.current >= pinAt.current
    // 值没变就把同一个值还回去，React 会跳过这轮渲染（与 `usePageScroll` 同口径）
    setCatsPinned((prev) => (prev === next ? prev : next))
  }

  /** 只清账（定时器 + 锁标志），不碰 React 状态 —— 卸载路径用它 */
  const clearNavSettle = () => {
    if (navSettleTimerRef.current) {
      clearTimeout(navSettleTimerRef.current)
      navSettleTimerRef.current = null
    }
    navSettleRef.current = false
  }

  /**
   * 上锁 / 解锁吸顶判定（`usePageScroll` 里据此决定跟不跟阈值）。
   *
   * 每次上锁都**先清掉上一轮的定时器**：连点 A→B→C 时，A 的定时器会在 C 的滚动动画
   * 还没跑完时把 `navSettleRef` 置回 false，判定随即在动画途中翻面 —— 正是这层锁要消除
   * 的抖动。计时从**最后一次**归位算起（审查 P2）。
   *
   * 解锁时**按当前位置重算一次**：锁定期间那些滚动事件都被强制成旧值了，解锁后若不再
   * 有滚动事件（用户已经停手），判定就会永远停在锁住的那一刻。端上实测过这条 ——
   * 归位那跳会被**骨架屏**的 maxScroll 夹住（列表替换时页面变矮，滚不到 `pinAt`），
   * 于是页面停在阈值以下、吸顶条却还挂着，与「回到顶部应淡化收起」自相矛盾。
   * 重算放在动画结束之后（`NAV_SETTLE_MS` > `CATEGORY_SCROLL_DURATION`），不会再引入抖动。
   *
   * 用全局 `setTimeout` 而不是 `window.setTimeout`（审查 P1）：真机的小程序逻辑层是
   * JSCore / V8 环境，没有浏览器 `window`，那行会抛 `ReferenceError`，分类切换在
   * `load()` / `pageScrollTo()` 之前就断掉。⚠️ **开发者工具测不出这条** —— 它的模拟器
   * 自己注入了浏览器式全局（实测 `typeof window === 'object'`、`window === globalThis`、
   * `window.setTimeout` 可用），`@tarojs/runtime` 则只把窗口对象挂在 `env` 上、不设全局
   * 别名。所以这里同时用 `tests/home-sticky-nav-wiring.test.ts` 按源码钉住写法。
   * 本仓 `login-confirm` / `user` 两页同此写法。
   */
  const lockNavSettle = () => {
    if (navSettleTimerRef.current) clearTimeout(navSettleTimerRef.current)
    navSettleRef.current = true
    navSettleTimerRef.current = setTimeout(() => {
      navSettleTimerRef.current = null
      navSettleRef.current = false
      syncCatsPinned()
    }, NAV_SETTLE_MS)
  }

  /** 这一跳不需要归位 → 别把上一轮的锁留着，判定立刻恢复跟随滚动 */
  const releaseNavSettle = () => {
    clearNavSettle()
    syncCatsPinned()
  }

  // 卸载清掉未释放的锁定时器：迟到的回调不该写回已销毁的页面（也不该再 setState）
  useUnload(clearNavSettle)

  /*
    会话清理订阅也要在卸载时摘掉（见 `resetForIdentityChange`）：页面已经销毁还留在监听表里，
    下次退出登录时它会对着已卸载的页面 `setState`。

    单独起一条 `useUnload` 而不是并进上面那条：`useUnload(clearNavSettle)` 是既有行为，
    「卸载路径只清账、不 setState」也有测试盯着（`tests/home-sticky-nav-wiring.test.ts`）。
    同一页面注册多条生命周期回调是 Taro 支持的（`mergePageInstance` 把回调串成数组），
    本页 `useTabTransition` 内部就已经有一条。
  */
  useUnload(() => {
    unsubscribeSessionRef.current?.()
    unsubscribeSessionRef.current = null
  })

  const navSettleOpsRef = useRef({ lockNavSettle, releaseNavSettle })
  navSettleOpsRef.current = { lockNavSettle, releaseNavSettle }
  const measureSeqRef = useRef(0)

  const measureHomeLayout = useCallback(() => {
    const measureSeq = ++measureSeqRef.current
    Taro.createSelectorQuery()
      .select('.home__banner-swiper')
      .boundingClientRect()
      .select('.home__cats-wrap')
      .boundingClientRect()
      .select('.home__catnav')
      .boundingClientRect()
      .selectViewport()
      .scrollOffset()
      .exec((res) => {
        if (measureSeq !== measureSeqRef.current) return
        const bannerRect = res?.[0] as { bottom?: number } | undefined
        const rect = res?.[1] as { top?: number; height?: number } | undefined
        const catnavRect = res?.[2] as { height?: number } | undefined
        const viewport = res?.[3] as { scrollTop?: number } | undefined
        if (typeof viewport?.scrollTop === 'number') {
          scrollTopRef.current = viewport.scrollTop
        }
        if (typeof bannerRect?.bottom !== 'number') {
          bannerExitAt.current = Number.POSITIVE_INFINITY
          setBannerInView(true)
        } else {
          bannerExitAt.current = bannerRect.bottom + scrollTopRef.current - navHeight
          setBannerInView(scrollTopRef.current < bannerExitAt.current)
        }
        const catnavHeight =
          typeof catnavRect?.height === 'number' && catnavRect.height > 0
            ? catnavRect.height
            : HOME_CATNAV_FALLBACK_HEIGHT
        // `boundingClientRect` 给的是视口坐标，加上当时的滚动量才是它在页面里的位置
        // 顺延一条文字导航的高度再亮起：标题先滚过固定条，既不遮挡正文，
        // 也不需要为了吸顶态在顶部常驻预留 96rpx 空白。
        const measured =
          typeof rect?.top === 'number' && typeof rect?.height === 'number'
            ? rect.top + scrollTopRef.current + rect.height - navHeight + catnavHeight
            : Number.NaN
        // 偶发量不到分类栏时，优先用量到的轮播下沿，而非在轮播中途就显示吸顶条。
        const bannerBottom = bannerExitAt.current
        const fallback = Number.isFinite(bannerBottom) ? bannerBottom + 140 + catnavHeight : 95
        pinAt.current = Number.isFinite(measured) ? Math.max(0, measured) : fallback
        if (pendingCategorySettleRef.current) {
          pendingCategorySettleRef.current = false
          const { target, repositions } = resolveCategorySettle(scrollTopRef.current, pinAt.current)
          if (repositions) {
            navSettleOpsRef.current.lockNavSettle()
            void Taro.pageScrollTo({ scrollTop: target, duration: CATEGORY_SCROLL_DURATION })
          } else {
            navSettleOpsRef.current.releaseNavSettle()
          }
          return
        }
        setCatsPinned((prev) => {
          if (navSettleRef.current) return prev
          return scrollTopRef.current >= pinAt.current
        })
      })
  }, [navHeight])

  useReady(() => {
    measureHomeLayout()
  })

  // 底栏选中态的真源是页面路径：本页 onShow 时广播一次（见 lib/tabbar-sync）
  const tabContentClass = useTabTransition()
  const hasBanner = banners.length > 0
  const hasBannerDots = banners.length > 1
  const idleHeroLoading = !hasBanner && loadedFor === null && listState === 'skeleton'
  const rentalHasFeaturedItem = Boolean(rental.heroItem)
  const lastSettledRentalHero = useRef<boolean | null>(null)
  useEffect(() => {
    if (channel === 'RENTAL' && !rental.loading) {
      lastSettledRentalHero.current = rentalHasFeaturedItem
    }
  }, [channel, rental.loading, rentalHasFeaturedItem])
  const hasRentalHero = rental.loading
    ? (lastSettledRentalHero.current ?? true)
    : rentalHasFeaturedItem
  // biome-ignore lint/correctness/useExhaustiveDependencies: 频道、轮播或租赁搜索改变一级分类的布局
  useEffect(() => {
    Taro.nextTick(() => {
      measureHomeLayout()
    })
  }, [channel, hasBanner, idleHeroLoading, hasRentalHero, rental.searchOpen, measureHomeLayout])
  usePageScroll(({ scrollTop }) => {
    scrollTopRef.current = scrollTop
    // 自管下拉只在页面顶部接管；离开顶部就把「可下拉」标志落下（下拉中滚走也会即时失效）
    atTopRef.current = scrollTop <= PULL_AT_TOP_TOLERANCE
    setBannerInView(scrollTop < bannerExitAt.current)
    // 分类归位动画期间吸顶判定锁定在当前值（防阈值边界抖动，见 onCategoryTap）
    const next = navSettleRef.current ? catsPinned : scrollTop >= pinAt.current
    // 滚动事件很密：值没变就把同一个值还回去，React 会跳过这轮渲染
    setCatsPinned((prev) => (prev === next ? prev : next))
    // 回到顶部钮：滚过一屏浮现（阈值随共享组件）
    setShowTop(scrollTop > BACK_TOP_THRESHOLD)
  })

  const backToTop = () => {
    void Taro.pageScrollTo({ scrollTop: 0, duration: 300 })
  }

  const renderFeedCard = (item: MockListing) => (
    <Fragment key={item.id}>
      <ProductCard
        listing={item}
        seller={item.seller}
        hideFeaturedSeller={staleAfterFailure}
        imageHeight={RATIO_HEIGHT[item.ratio]}
        attribution={attributionOf(item.id)}
        onOpen={() => impressions.markOpened(item.id)}
        hidden={hiddenIds.includes(item.id)}
        onDislike={() => onDislikeListing(item)}
      />
      {feedAd && adAnchor === item.id ? (
        <View className="home__feed-ad">
          <NativeGlassAdSlot ad={feedAd} onDismiss={ads.dismiss} />
        </View>
      ) : null}
    </Fragment>
  )

  const selectedCategory = channel === 'RENTAL' ? 'RENTAL' : category
  // 让接替显示的分类条先对齐当前项，用户手动滑动的是另一条。
  const categoryAnchor =
    selectedCategory === 'RENTAL' || selectedCategory === 'BOOKS' ? 'ALL' : selectedCategory
  const renderCategoryItems = (className: 'home__cat' | 'home__catnav-item', labelClass: string) =>
    HOME_NAV_CATEGORIES.map(({ key, label, pinnedLabel }) => (
      <View
        key={key}
        id={`${className}-${key}`}
        className={`${className} ${className}--${key}${key === selectedCategory ? ' is-on' : ''}`}
        onClick={() => onCategoryTap(key)}
      >
        {className === 'home__cat' ? (
          <Image className="home__cat-icon" src={HOME_PAGE_ICONS[key]} mode="aspectFit" />
        ) : null}
        <Text className={labelClass}>
          {className === 'home__catnav-item' ? (pinnedLabel ?? label) : label}
        </Text>
      </View>
    ))

  return (
    <View
      className={`home${pullDistance > 0 ? ' is-pulling' : ''}`}
      style={identityScrollHeight === null ? undefined : { minHeight: `${identityScrollHeight}px` }}
      onTouchStart={onHomeTouchStart}
      onTouchMove={onHomeTouchMove}
      onTouchEnd={onHomeTouchEnd}
      onTouchCancel={onHomeTouchEnd}
    >
      {/*
        顶栏 `fixed` 钉在顶部、脱离文档流，用自身的 `.topbar__spacer` 在流里撑出等高空位。
        自管下拉（#803 视觉 + #804 接管重做）：顶栏保持不动，下方「内容层」整体跟手下移，
        上方露出浅蓝底 + 三点波动。所以顶栏放在内容层之外，其余内容统一包进 `.home__sheet`。
      */}
      <TopBar
        variant="glass"
        spacer
        left={
          <View className="home__logo-wrap">
            <Image className="home__logo" src={BRAND.lockup} mode="aspectFit" />
          </View>
        }
        center={
          <View className="home__search" onClick={onSearchTap}>
            <View className="home__search-cam-hit" aria-label="拍照识图" onClick={onCameraTap}>
              <Image className="home__search-cam" src={ICONS.cameraMuted} mode="aspectFit" />
            </View>
            <Text className="home__search-ph">
              {channel === 'RENTAL'
                ? rental.appliedKeyword || RENTAL_SEARCH_PLACEHOLDER
                : '搜「键盘」「考研教材」'}
            </Text>
            <Image className="home__search-icon" src={ICONS.searchMuted} mode="aspectFit" />
          </View>
        }
      />

      {/*
        下拉时从屏幕顶铺下来的同色背板（对齐闲鱼：顶部是一整块连续的色）。
        `z-index: 34` 压在顶栏（40）下面 —— 磨砂顶栏隔着玻璃看到的就是这块蓝，
        而不是页面渐变，接缝因此消失。
      */}
      <View
        className={`home__pull-bg${pullDistance > 0 ? ' is-visible' : ''}`}
        style={{ height: `${navHeight + pullDistance}px` }}
        aria-hidden={pullDistance === 0}
      />

      {/*
        三点刷新带：贴在顶栏下沿、高度随手指增长，松手 / 刷新完成高度归零。
        底色交给背板，这里只居中三点；`top` 让 2px 塞进顶栏底下，避免接缝亮线。
      */}
      <View
        className={`home__pull${pullDistance > 0 ? ' is-visible' : ''}`}
        style={{ height: `${pullDistance + 2}px`, top: `${navHeight - 2}px` }}
        aria-hidden={pullDistance === 0}
      >
        <LoaderDots className="home__pull-dots" />
      </View>

      <View
        className="home__sheet"
        style={
          pullDistance > 0 || sheetClosing
            ? {
                transform: `translateY(${pullDistance}px)`,
                transition: pullActive ? 'none' : 'transform 0.36s cubic-bezier(0.22, 1, 0.36, 1)',
              }
            : undefined
        }
      >
        <View className="home__head">
          {channel === 'RENTAL' ? (
            <>
              <RentalSearch rental={rental} />
              {hasRentalHero ? (
                <>
                  <RentalHero rental={rental} />
                  <View className="home__banner-dots-spacer" aria-hidden />
                </>
              ) : null}
            </>
          ) : hasBanner ? (
            <View className="home__banner">
              <Swiper
                className="home__banner-swiper"
                circular
                current={currentBanner}
                autoplay={canAutoPlayBanner(bannerPageVisible, bannerInView, bannerManuallyChanged)}
                interval={5000}
                duration={340}
                onChange={({ detail }) => {
                  setBannerIndex(detail.current)
                  if (detail.source === 'touch') setBannerManuallyChanged(true)
                }}
              >
                {banners.map((banner) =>
                  banner.kind === 'featured' ? (
                    <SwiperItem key={banner.listing.id}>
                      <View
                        className="home__hero"
                        onClick={() =>
                          void Taro.navigateTo({
                            url: `/pkg-browse/pages/listing-detail/index?id=${banner.listing.id}`,
                          })
                        }
                      >
                        <Image
                          className="home__banner-image"
                          src={banner.listing.coverUrl}
                          mode="aspectFill"
                        />
                        <View className="home__hero-scrim" />
                        <View className="home__hero-label">
                          <View className="home__hero-label-dot" />
                          <Text>校内精选 · {conditionLabel(banner.listing.condition)}</Text>
                        </View>
                        {banner.listing.seller?.authStatus === 'VERIFIED' ? (
                          <View className="home__hero-verified">
                            <Text>同校认证</Text>
                          </View>
                        ) : null}
                        <View className="home__hero-footer">
                          <View className="home__hero-copy">
                            <Text className="home__hero-title">{banner.listing.title}</Text>
                            <Text className="home__hero-subtitle">
                              {conditionLabel(banner.listing.condition)} ·{' '}
                              {categoryLabel(banner.listing.category)}
                              {(banner.listing.wants ?? 0) > 0
                                ? ` · ${banner.listing.wants}人想要`
                                : ''}
                            </Text>
                          </View>
                          <View className="home__hero-price">
                            <Text>{formatYuan(banner.listing.priceCents)}</Text>
                            <Image
                              className="home__hero-price-chevron"
                              src={ICONS.chevronRightMuted}
                              mode="aspectFit"
                            />
                          </View>
                        </View>
                      </View>
                    </SwiperItem>
                  ) : (
                    <SwiperItem key={banner.ad.id}>
                      <NativeGlassAdSlot ad={banner.ad} variant="hero" onDismiss={ads.dismiss} />
                    </SwiperItem>
                  ),
                )}
              </Swiper>
              {hasBannerDots ? (
                <View className="home__banner-dots">
                  {banners.map((banner, index) => (
                    <Button
                      key={banner.kind === 'ad' ? banner.ad.id : banner.listing.id}
                      className="home__banner-dot-hit"
                      hoverClass="none"
                      onClick={() => {
                        setBannerManuallyChanged(true)
                        setBannerIndex(index)
                      }}
                    >
                      <Text className="home__banner-accessible">
                        {`第${index + 1}张：${banner.title}${index === currentBanner ? '，当前图片' : ''}`}
                      </Text>
                      <View
                        className={`home__banner-dot${index === currentBanner ? ' is-on' : ''}`}
                      />
                    </Button>
                  ))}
                </View>
              ) : (
                <View className="home__banner-dots-spacer" aria-hidden />
              )}
            </View>
          ) : idleHeroLoading ? (
            <View className="home__banner" aria-hidden>
              <View className="home__banner-swiper home__hero-placeholder" />
              <View className="home__banner-dots-spacer" />
            </View>
          ) : null}

          <View className="home__cats-wrap">
            <ScrollView
              className="home__cats"
              scrollX
              enableFlex
              scrollIntoView={catsPinned ? `home__cat-${categoryAnchor}` : undefined}
            >
              <View className="home__cats-inner">
                {renderCategoryItems('home__cat', 'home__cat-label')}
              </View>
            </ScrollView>
          </View>
          {channel === 'RENTAL' ? (
            <RentalFilters rental={rental} onOpenOrders={openRentalOrders} />
          ) : null}
        </View>

        <View className={`home__grid ${tabContentClass}`}>
          {channel === 'RENTAL' ? (
            <RentalGridSection rental={rental} />
          ) : listState === 'error' ? (
            <LoadError onRetry={() => void load(category)} />
          ) : listState === 'skeleton' ? (
            /*
            分类切换中 / 首次进页 / 失败后重试在途：列表还没对上当前分类，给骨架屏而不是
            继续展示上一个分类的商品（#137 review P1），也不是空态（那会被读成「这个分类没货」）。
          */
            <View className="waterfall">
              <View className="waterfall__col">
                {[0, 1].map((i) => (
                  <View key={`sk-l-${i}`} className="home__skel">
                    <View className="home__skel-img" />
                    <View className="home__skel-bar" style={{ width: '76%' }} />
                    <View className="home__skel-bar" style={{ width: '42%' }} />
                  </View>
                ))}
              </View>
              <View className="waterfall__col">
                {[0, 1].map((i) => (
                  <View key={`sk-r-${i}`} className="home__skel">
                    <View className="home__skel-img" />
                    <View className="home__skel-bar" style={{ width: '68%' }} />
                    <View className="home__skel-bar" style={{ width: '36%' }} />
                  </View>
                ))}
              </View>
            </View>
          ) : listState === 'empty' ? (
            /*
            两种「空」不是一回事：`items` 空 = 这个分类确实没货；`items` 非空而可见数为 0 =
            用户自己把它们逐张标了「不感兴趣」。后者说成「这个分类还没有闲置」是把自己的
            操作结果说成事实缺失（搜索页同款处理见 `pages/search`）。
          */
            <EmptyState
              title={items.length === 0 ? '这个分类还没有闲置' : '这些商品都不感兴趣了'}
              text={
                items.length === 0
                  ? '换个分类看看，或到许愿墙发一条心愿'
                  : '这个分类的闲置都被你标过「不感兴趣」，换个分类看看'
              }
            />
          ) : (
            <View className="waterfall">
              <View className="waterfall__col">{left.map(renderFeedCard)}</View>
              <View className="waterfall__col">{right.map(renderFeedCard)}</View>
            </View>
          )}
        </View>
      </View>

      {/*
        流内分类栏滚出视口后，由同一套分类的吸顶条接管。
        **必须留在 `.home__sheet` 之外**：它是 `position: fixed`，而 sheet 在下拉时会挂
        `transform`。transform 祖先会把 fixed 后代的包含块改成自己 —— 分类栏就跟着内容滚走，
        表现正是「下滑到底本该吸顶的分类栏不出现、回顶时闪一下」。
      */}
      <View
        className={`home__catnav${catsPinned ? ' is-pinned' : ''}`}
        style={{ top: `${navHeight}px` }}
      >
        <ScrollView
          className="home__catnav-scroll"
          scrollX
          enableFlex
          scrollIntoView={catsPinned ? undefined : `home__catnav-item-${categoryAnchor}`}
        >
          <View className="home__catnav-inner">
            {renderCategoryItems('home__catnav-item', 'home__catnav-label')}
          </View>
        </ScrollView>
      </View>

      {/* 回到顶部：Tab 页抬到底栏上方 */}
      <BackTop show={showTop} onTop={backToTop} bottom="147rpx" />
      <PublishSheet route="pages/home/index" />
      <InviteLandingSheet
        open={inviteOpen}
        code={inviteCode}
        onClose={closeInvite}
        onAccepted={handleInviteAccepted}
      />
    </View>
  )
}
