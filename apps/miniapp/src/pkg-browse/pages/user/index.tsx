import type { FollowState } from '@fish/contracts/follows/schema'
import { CAMPUS_COMMEMORATIVE, COSMETIC_CATALOG } from '@fish/contracts/growth/cosmetics'
import type { PublicUserProfile } from '@fish/contracts/users/schema'
import { Image, ScrollView, Text, View } from '@tarojs/components'
import type { ScrollViewProps } from '@tarojs/components/types/ScrollView'
import Taro, { useLoad, useRouter } from '@tarojs/taro'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BADGE } from '@/assets/badge'
import { ICONS } from '@/assets/lib-icons'
import { EMPTY_ICONS } from '@/assets/page-illustrations/empty'
import BackTop, { BACK_TOP_THRESHOLD } from '@/components/back-top'
import EmptyState from '@/components/empty-state'
import LoadError from '@/components/load-error'
import NavBar from '@/components/nav-bar'
import UserAvatar from '@/components/user-avatar'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { useAuth } from '@/features/auth/store'
import { fetchBlockState, setBlock } from '@/features/blocks/api'
import {
  type BlockRead,
  blockConfirmModal,
  blockEntryView,
  blockReadOf,
  describeBlockFailure,
} from '@/features/blocks/view'
import {
  loadPublicUserHome,
  loadPublicUserListingsPage,
  MOCK_FALLBACK_ENABLED,
  type PublicUserFailure,
} from '@/features/fetchers'
import { fetchFollowState, setFollow } from '@/features/following/api'
import { cosmeticTier, creditLabel } from '@/features/growth/presentation'
import { outOfMarketLabel } from '@/features/listing/status-mark'
import { PresenceBadge } from '@/features/presence/presence-badge'
import { usePresenceClock } from '@/features/presence/use-presence-now'
import { signatureFirstLine } from '@/features/profile/signature-text'
import { DEMO_SIGNATURES, DEMO_USER_IDS } from '@/features/user/demo-signatures'
import { cancellable } from '@/lib/cancellable'
import { formatAmount } from '@/lib/money'
import { goBackOrHome } from '@/lib/nav-back'
import { backButtonGeometry, readNavMetrics } from '@/lib/nav-metrics'
import { isUnauthenticatedError } from '@/lib/request'
import type { MockListing } from '@/mock/types'
import { homeFailureText } from './home-failure'
import { userListEnd } from './list-end'
import type { Segment, SegmentPage } from './segment-page'
import {
  emptyPage,
  firstPageOf,
  mergeSegmentPage,
  segmentErrorInfo,
  segmentErrorSuffix,
  segmentOfTab,
  segTitleOf,
  shouldRefetch,
  totalOf,
} from './segment-page'
import './index.scss'

/**
 * 他人主页（设计稿 `D:\Downloads\1改\小程序1版user.html`）。
 *
 * **隐私硬规则**（沿用 C2 稿 04 帧的「公开信息边界」，1版稿注解 ⑤ 同口径）：公开页只展示
 * 头像 / 昵称 / 认证徽章 / 个性签名 / 在售数 / 卖出数；
 * **不展示**邮箱、学号、班级、真实姓名、校区。未认证时不占位、不留白（徽章整块不渲染）。
 *
 * **数据来源（#122）**：`GET /users/:userId/public` + `GET /users/:userId/listings`
 * （`@fish/contracts/users/routes`），两个端点匿名可读。页面只渲染契约真有的字段：
 *
 * - **个性签名（稿 `.psign`）：#179 已接真实字段**——`PublicUserProfile.signature`
 *   有值就只取首行展示（见下方 `signatureText`）。
 *   **演示态（Owner 拍板「mock 先行」，仅 dev 演示构建）**：真实字段为空且页主是
 *   演示账号（`features/user/demo-signatures.ts` 按 seed uuid 分键）时落演示文案，
 *   生产闸恒 false——真实空值在生产语义下**整行不渲染、不留白**。⚠️ 不能读本机
 *   存储来顶：本机只有当前登录用户自己的签名，读出来给别人看是错的。
 * - **校区不渲染（#86 F：已从产品整体移除）**：2026-09-22 产品冻结「不采集、不公开校区」，
 *   `users.campus` 列与所有契约字段（`Me` / `ListingSeller` / `PublicUserProfile`）已删除，
 *   本页没有任何 campus 数据可读，也不会显示「XX校区」。
 * - **列表按「在售 / 已售出」分段**（#565）：两段是同一个读端点
 *   `GET /users/:userId/listings`，只差一个 `status`（`OFFLINE` / `RESERVED` 服务端
 *   一律 422，故页面上也只有这两段）。每段按 `PAGE_SIZE = 50` 一页、滚到底按服务端
 *   游标续拉；终点提示按「服务端游标 + 该段真总数」判定，不能只看条数就说
 *   「已经到底了」（见 `./list-end.ts`）。
 * - **好评率不渲染**：仓库没有 reviews / ratings 表，没有真实口径 —— 恒显 `--`，
 *   不编一个百分比（稿里的 98% / 100% 是演示数据，不照抄）。
 * - **卖出数**用契约的 `soldCount`：**公开可见的已售商品数**，与「已售出」段列表同源
 *   （被平台下架的商品不计入）。页头文案仍叫「卖出」，口径已从成交笔数换成商品数。
 * - **「加入 N 天」按稿不展示**（被签名行替换；签名缺字段时不额外补回）。
 *
 * **页面结构（1版稿取舍 ②）**：昵称区跟着内容滚走，导航条常驻但初始透明 ——
 * 下滑过阈值起变玻璃底，**昵称 + 徽章整行滚出视野后**才把「昵称 + 徽章」淡入成
 * 居中标题（`NavBar` 的 `glass` / `titleAlign="center"`，组件默认渲染与旧版逐像素一致）。
 *
 * **本页范围内的取舍（Owner 拍板）**：
 * - **关注钮：真实接线（#188）**。已登录且不是本人主页时渲染，状态取
 *   `GET /users/:userId/follow`、写入走 `POST|DELETE` 同一路径，成功以服务端回包为准；
 *   读到状态之前不渲染（不先画一个「关注」再跳成「已关注」）。匿名访客不渲染。
 *   详见 `follow` / `toggleFollow` 处的注释。
 * - **聊一聊 / 更多钮不做**：发起会话要带 `listingId`（Chat 契约按 `(listingId, 买家)`
 *   复用会话），主页没有商品上下文；「更多」钮按稿 ① 删掉（分享 / 黑名单等真机里走
 *   微信胶囊的 ··· 菜单 —— 那是稿的取舍）。举报一度只有胶囊菜单、没有站内出口；
 *   现在的出口是**顶栏举报钮**（贴微信胶囊，见下方 `navReportAction`，#252；原因枚举
 *   对齐后端 Draft PR #231/#240/#241；main 仍没有 Report 契约，页面按演示/如实缺口双档实现）。
 * - **不做下拉刷新**（稿的 `.refresher` 不实现）。
 */
export default function UserHome() {
  const router = useRouter<{ id?: string; tab?: string }>()
  /**
   * 路径参数就是这个页面的唯一输入。**没有兜底值**：mock 时代那句
   * `?? 'u-lin'` 在真实接口下等于"随手挑一个真实用户给访客看"，
   * 缺 id 一律进 notFound 态（见下面的 `load`）。
   */
  const userId = router.params.id ?? ''
  /** 当前登录账号：只用来识别「这是不是本人主页」（本人不显示举报入口） */
  const { user: authedUser } = useAuth()
  const isSelf = authedUser !== null && authedUser.id === userId

  const [loadState, setLoadState] = useState<'loading' | 'ok' | 'notFound' | 'failed'>('loading')
  /**
   * 整页失败带的错误码（#607）。与分段那条路径的 `page.error` 同源同形状 —— 三个终态里
   * 只有 `failed` 有话说：`notFound` 是「后端说这个人不存在」，不该在空态上贴一个 404 码。
   * `null` = 没有可显示的错误码（存在性判断漂移那支），文案退到不带码的通用句。
   */
  const [homeError, setHomeError] = useState<PublicUserFailure | null>(null)
  const [profile, setProfile] = useState<PublicUserProfile | null>(null)
  /**
   * 列表口径（#581）：**页内切换**，不换页面实例 —— 不 `navigateTo`、不写 URL 参数、
   * 没有转场动画。深链 `?tab=SOLD` 只作初值（非法值回落在售）；代价是返回键不再
   * 「回在售视图」，而是直接退出这个页面（页内切换不产生历史记录）。
   */
  const tabParam = router.params.tab
  const [seg, setSeg] = useState<Segment>(() => segmentOfTab(tabParam))
  /** 当前视图的数据 + 游标。切段会整份重置（见 `switchSegment`）。 */
  const [page, setPage] = useState<SegmentPage>(emptyPage())
  /**
   * 在途列表请求的代号：切段 / 整页重载都 `+1`。响应回来时对不上就整包丢掉 ——
   * 既不许写进新段的视图，也不许替新段归还下面那把闩。
   */
  const generation = useRef(0)
  /**
   * 同步重入闩：`page.loading` 是渲染快照，同一帧里连点两次滚到底（`onScrollToLower`
   * 在内容不满屏时会连发）读到的都是 `false`，会拿同一条游标并发打两次接口。
   */
  const inFlight = useRef(false)

  // `target` 只在「整页终态下点页头两格」时给：资料都没到，只能整页重来，而重来一遍不能
  // 又被 `?tab=` 初值拽回原来那段（#598），所以目标段随参数带过去。
  const load = useCallback(
    async (target?: Segment) => {
      // 重试先清残留：上一轮的终态、旧数据、还在飞的请求都不能带进新一轮。
      setLoadState('loading')
      setProfile(null)
      // 上一轮的码也跟着复位。**目前这行是防御性的、不修画面**：`homeError` 只在
      // `loadState === 'failed'` 那支里被读，而 `loadState` 在同一个同步块里已回到 `loading`
      // （React 批处理成一次渲染，中途那一帧渲染的是骨架屏）——所以码清不清都不会被打出来。
      // 留着是为了「一轮请求的所有残留都在入口处清干净」这条一致性，别据此推断 `LoadError`
      // 在加载中仍然挂着（它没有）。
      setHomeError(null)
      const initial = target ?? segmentOfTab(tabParam)
      // 先作废在途请求并领本轮代号：上一轮还没回来的响应（含列表页）一个字段都不许写进
      // 新一轮。`sent` 还兼着挡**本轮自己**的过期回填（#598 复审 F1）：整页 failed 态的页头
      // 两格相邻，连点「在售→卖出」现实可达 —— 后一次 `load` 会把代号再 +1，前一次的
      // `loadPublicUserHome` 回来对不上就整包丢掉。不挡的话 SOLD 响应先回、ACTIVE 后回，
      // 结果是 `seg === 'SOLD'` 却摆着一份在售首屏，而 `loaded: true` 让 `shouldRefetch`
      // 恒假，没有任何一条路会再修它。
      const sent = ++generation.current
      inFlight.current = false
      // 段回到深链口径（`?tab=` 初值）。`load` 的常规入口是挂载与整页重试，那时用户还没
      // 切过段，`setSeg` 是幂等的 no-op —— 但它是「重载回到初始口径」的唯一落点，别当死代码删。
      setSeg(initial)
      setPage(emptyPage())
      // 顶栏两态也要跟着复位：它们按滚动量算，整页重来后内容全换了，上一轮的值不再成立
      // （`ScrollView` 自 #598 起常驻，重试不再靠卸载重挂来复位这两个 state）。
      setGlassOn(false)
      setTitled(false)

      if (userId === '') {
        // 没有 id 就没有"这个人"，不猜测是谁。
        setLoadState('notFound')
        return
      }

      const result = await loadPublicUserHome(userId)
      // 本轮已被后来的一次 `load` / 切段作废：一个字段都不写（见上面 `sent` 的说明）
      if (sent !== generation.current) return
      if (result.status !== 'ok') {
        // `failed` 把读取层带上来的码落到页面上（#607）；`notFound` 没有码可言。
        setHomeError(result.status === 'failed' ? result.error : null)
        setLoadState(result.status)
        return
      }
      setProfile(result.profile)
      // 首屏那一页：「在售」段直接吃本次响应，「已售出」段拿到空页、由下面的 effect 补拉。
      // 代价是已售出视图会多取一页用不上的在售列表（拆成两次请求会把 notFound / failed
      // 的判定口径一分为二，不值得）。
      setPage(firstPageOf(initial, result))
      setLoadState('ok')
    },
    [tabParam, userId],
  )

  /**
   * 拉当前口径的一页：`cursor === null` 是第一页，否则是「加载更多」的下一页。
   *
   * 两个入口（空页补第一页、滚到底补下一页）都可能并发进来：重入靠同步闩挡，追加时读
   * `prev` 里已展示的条目并按 id 去重（`mergeSegmentPage`），不读闭包里的快照。
   */
  const loadSegment = useCallback(
    async (cursor: string | null) => {
      if (inFlight.current) return
      inFlight.current = true
      const sent = generation.current
      setPage((prev) => ({ ...prev, loading: true, failed: false, error: null }))
      try {
        const next = await loadPublicUserListingsPage(userId, seg, cursor)
        // 切过段 / 重载过：这一份响应作废，一个字段都不写（连 `finally` 也不归还闩）
        if (sent !== generation.current) return
        if (next === null) {
          // 段级 404（页主在这一步注销 / 该段不可见）：**只降级这一段**。
          // 不能整页退到 notFound —— 那会把 `ScrollView` 连页头那两格一起卸载，用户切一次段
          // 就丢掉整页，且 `loadState` 成了终态、补拉 effect 恒假，怎么切都出不来（#598）。
          // 码报不出来：`features/user/api.ts` 已把 404 折成 `null`，服务端的 `code` / `status`
          // 到不了这一层。所以这里**只说一句中性的段内失败**，不替服务端编一个码（早前这一支
          // 自造过一个「列表不存在」的码 + 404，页面于是摆出一个服务端从没说过的码、一个没有
          // 任何一层真的读到的状态）。诊断留给 Console。
          console.error('[miniapp] 他人主页：该段列表 404（该段不可见），按段内失败处理', seg)
          setPage((prev) => ({ ...prev, loading: false, failed: true, error: null }))
          return
        }
        setPage((prev) => ({
          ...mergeSegmentPage(prev, next, cursor),
          loaded: true,
          loading: false,
          failed: false,
          error: null,
        }))
      } catch (error) {
        if (sent !== generation.current) return
        // 列表内的失败只降级列表（页头、顶栏都还在），不把整页打成 failed。
        // `code` / `status` 一并带上并写进页面文案：422 / 401 / 5xx 在端上必须可区分（#598）。
        const info = segmentErrorInfo(error)
        console.error('[miniapp] 他人主页：列表加载失败', seg, info.code, info.status, error)
        setPage((prev) => ({ ...prev, loading: false, failed: true, error: info }))
      } finally {
        if (sent === generation.current) inFlight.current = false
      }
    },
    [seg, userId],
  )

  const items = page.items
  const hasMore = page.nextCursor !== null

  /**
   * 列表还没拉过时补第一页。
   *
   * `failed` 也挡住自动补拉：失败后只认用户点「重试」，否则每次重渲染都会再打一次接口。
   * 谁需要这里补：`load` 只填「在售」的首屏（`firstPageOf`），所以**任何一段只要是空页**
   * 都在这里补第一页 —— 切段后（整份重置成 `emptyPage()`）与深链直接进「已售出」两种情形
   * 都走这条路，不是只有 `?tab=SOLD` 进来的实例（#581 / #582）。
   */
  useEffect(() => {
    // 「该不该补拉」由纯函数决定（样本见 `tests/user-page-tabs.test.ts`）：不看口径，
    // 只看加载态与这段页面的三态，`failed` 一律不自动重试。
    if (!shouldRefetch(loadState, page)) return
    void loadSegment(null)
  }, [loadSegment, loadState, page])

  /**
   * 滚到底补下一页。`onScrollToLower` 在内容不满一屏时也会触发，
   * 所以「没有下一页」与「正在拉」都必须先挡住，不能只靠事件本身。
   * `page.failed` 同样要挡（#598）：失败后 `nextCursor` 还留着，不挡的话用户每上滑一次就
   * 重打同一个游标、再失败一次。重试入口是**显式**的：首屏失败走列表空态那颗「重试」，
   * 续页失败走列表尾部那行「没拉到更多…点这里重试」（见 `page.failed && items.length > 0`）。
   */
  const onScrollToLower = useCallback(() => {
    if (loadState !== 'ok') return
    if (page.loading || page.failed || page.nextCursor === null) return
    void loadSegment(page.nextCursor)
  }, [loadSegment, loadState, page])

  const [left, right] = useMemo(() => {
    const l: MockListing[] = []
    const r: MockListing[] = []
    items.forEach((item, i) => {
      if (i % 2 === 0) l.push(item)
      else r.push(item)
    })
    return [l, r]
  }, [items])

  /**
   * 顶栏滚动联动（稿 `syncNav` 的两段阈值，`onScroll` 的 `scrollTop` 是**设备 px**，
   * 不 ×2 —— 与 `usePageScroll` 同口径，先例注释 `pages/chat/index.tsx`）：
   *
   * 1. **玻璃底**：下滑过 `GLASS_AT` 起导航条变玻璃（稿 40pt 口径，设备 px）；
   * 2. **居中标题**：身份区（昵称行 + 签名）整体滚出滚动口上沿后才淡入。
   *    稿用 `getBoundingClientRect()` 逐帧比对，scroll-view 里逐帧测量会掉帧；
   *    改为数据到位后量一次「身份区底边」相对滚动内容的偏移，滚动时只做数值比较
   *    （先例：`pages/home/index.tsx` 的 `pinAt` —— 量一次 + 滚动量补偿）。
   */
  const GLASS_AT = 40
  const [glassOn, setGlassOn] = useState(false)
  const [titled, setTitled] = useState(false)
  /** 身份区底边相对**滚动内容顶部**的偏移；数据/签名展开态变化后重量 */
  const identityBottomAt = useRef(Number.POSITIVE_INFINITY)
  /**
   * 当前滚动量（内容 px）。两个用途：
   * - 量取时把 `boundingClientRect` 的**视口坐标**换成**内容坐标**（补偿滚动，
   *   否则「先在骨架屏上滚了一段、数据才到」量出来的偏移会少一截）；
   * - 重量之后就地重算标题态，不让标题等到下一次滚动事件才纠正。
   */
  const scrollTopRef = useRef(0)
  /**
   * 导航条总高（状态栏 + 内容行，**设备 px**，见 `nav-metrics.ts`）：
   * 给 `.uhome__topbg` 行内定高用 —— 定色带必须正好铺到导航条下沿，
   * 写死样式表数值会在大状态栏机型上让接缝错位。
   */
  const navMetrics = useMemo(() => readNavMetrics(), [])
  const navTotalHeight = navMetrics.totalHeight
  // 举报钮与返回钮同规格：与微信胶囊等高（2026-10-02 拍板），否则它会把 navfloat
  // 的 flex 行撑高，把返回钮拖离胶囊中线。
  const backGeo = backButtonGeometry(navMetrics.capsuleHeight)
  /**
   * 身份区顶到导航条以下的距离，**设备 px**（行内 px 不经 pxtransform，见 `nav-metrics.ts`）。
   *
   * 稿里导航条**在流内**（状态栏 + 导航行共 87pt），`.headblock{padding-top:6pt}` +
   * `.profile{margin-top:8pt}` 把头像行推到导航条下沿再往下 14pt。本页导航条是绝对定位的
   * 覆盖层、滚动区从 y=0 起，所以要自己让出导航条总高；`.uhome__headblock` 已有那 6pt
   * （12px）上内边距，这里只补剩下的 8pt（16px）。
   */
  const identityTopGap = navTotalHeight + 16

  /** 滚动事件很密：值没变就还同一个值，React 会跳过这轮渲染（先例：home 的 `setCatsPinned`） */
  const onScroll = useCallback((e: { detail: ScrollViewProps.onScrollDetail }) => {
    const st = e.detail.scrollTop
    scrollTopRef.current = st
    const nextGlass = st > GLASS_AT
    setGlassOn((prev) => (prev === nextGlass ? prev : nextGlass))
    // 标题要等身份区整行（含签名）滚出上沿才出现；留 6px 提前量与稿一致（稿 `+6`）
    const nextTitled = st >= identityBottomAt.current - 6
    setTitled((prev) => (prev === nextTitled ? prev : nextTitled))
    // 回到顶部钮：滚过一屏浮现（阈值随共享组件；onScroll 的刻度与本页其它阈值同口径）
    setShowTop(st > BACK_TOP_THRESHOLD)
  }, [])

  /**
   * 「回到顶部」：本页滚动发生在**内滚 ScrollView** 里，`Taro.pageScrollTo` 够不到它；
   * 用会话页（`pages/conversation`）同款的 `scrollIntoView` 方案指向内容顶部的锚点。
   * scrollIntoView 的值不变时原生层不会重滚，所以每处落点都备两个同位的锚点交替指 ——
   * 连点、滚下去再点，每次都能真的滚过去。
   */
  const [topAnchor, setTopAnchor] = useState('')
  /** 回到顶部钮（共享组件）：滚过一屏浮现（onScroll 里置位） */
  const [showTop, setShowTop] = useState(false)
  const backToTop = () => {
    setTopAnchor((prev) => (prev === 'uhome-top-a' ? 'uhome-top-b' : 'uhome-top-a'))
  }

  /** 滚到列表区（页头两格的落点）：同上，写死一个 id 的话第二次点就没反应 */
  const scrollToBody = useCallback(() => {
    setTopAnchor((prev) => (prev === 'uhome-body-a' ? 'uhome-body-b' : 'uhome-body-a'))
  }, [])

  /**
   * 切到另一段 —— **页内切换**：只动本页 state，不压栈、不 `navigateTo` / `redirectTo`、
   * 也不回写 `?tab=`（回写会被路由当成一次跳转重入，看着又像切页）。
   * 已经在当前段时只把列表滚进视野（两格离列表还有一屏页头，点了总得给点反应）。
   */
  const switchSegment = useCallback(
    (next: Segment) => {
      if (next === seg) {
        scrollToBody()
        return
      }
      generation.current += 1 // 在途的旧段响应就此作废
      inFlight.current = false // 闩立刻放开给新段
      setSeg(next)
      setPage(emptyPage()) // 新段从第一页拉，不继承上一段的游标与失败态
      scrollToBody()
      // 整页终态（`notFound` / `failed`）下这两格根本不走这里：`switchSegment` 的调用方只有
      // 页头那两格，而它们在 `profile` 非空（即 `loadState === 'ok'`）时才渲染。终态下另有
      // 一条路直接 `load(next)`（见降级页头），别在这儿再加一条同样够不着的分支。
    },
    [scrollToBody, seg],
  )

  const openSoldListings = useCallback(() => switchSegment('SOLD'), [switchSegment])
  const openActiveListings = useCallback(() => switchSegment('ACTIVE'), [switchSegment])

  /**
   * 量一次身份区底边，换算成**内容坐标**。
   *
   * `boundingClientRect` 给的是**视口坐标**，必须加上当时的滚动量才是它在滚动内容里的
   * 位置。不补偿就会漏掉「先在骨架屏上滚了一段、数据随后才到」这一档：那时视口坐标比
   * 内容坐标小一整个 `scrollTop`，算出的阈值偏小，标题会在昵称还看得见时就冒出来。
   *
   * **量的节点是身份区里最低的那一行**：名片卡 `#uhome-idcard`（身份行 + 下沿等级 / 信用条都在卡内，卡底边就是最低边）/ 签名行 `#uhome-psign` /
   * 本人态提示行 `#uhome-selfnote`（#578，只在 `isSelf` 渲染），三者 rect 底边取 max。
   * 与稿 `syncNav` 同一口径（`p = $('psign'); if (!p || !p.offsetHeight) p = $('profile')`），
   * 只是稿里没有提示行这一档 —— 稿的判据是「身份块整行滚干净才补标题」，所以谁最低就量谁
   * 的底边；量到数据行（`.uhome__stats`）底边会让标题整整晚一行才出现。
   *
   * 量不到（节点未上屏 / 选择器失效）时兜底 `IDENTITY_FALLBACK`：与 home 页的 `pinAt`
   * 兜底同理 —— 不给兜底会变成「标题永远不出现」，给个偏大的估计值最多让标题晚一点
   * 淡入（页头真实高度 ≈ 导航条 91 + 身份区上边距 152 + 名片卡 ≈ 120 + 签名行 ≈ 40，
   * 按设备 px 约 320+）。
   *
   * 量完**就地重算标题态**：长签名展开 / 收起会改变身份区高度（实测折叠 20px → 展开
   * 40px），阈值跟着变；等下一次滚动事件才纠正的话，用户会看到标题「多留」或「早退」
   * 一段。这里直接把当前的 `scrollTop` 拿去比对，不依赖后续事件。
   */
  const IDENTITY_FALLBACK = 320
  const measureIdentity = useCallback(() => {
    void Taro.nextTick(() => {
      Taro.createSelectorQuery()
        .select('#uhome-psign')
        .boundingClientRect()
        .select('#uhome-idcard')
        .boundingClientRect()
        .select('#uhome-selfnote')
        .boundingClientRect()
        .exec((res) => {
          /** 节点在屏且真有高度才算数（`height === 0` 说明它没渲染 / 被裁） */
          const pick = (i: number): { top: number; height: number } | undefined => {
            const rect = res?.[i] as { top?: number; height?: number } | undefined
            const { top, height } = rect ?? {}
            if (typeof top !== 'number' || typeof height !== 'number' || height <= 0)
              return undefined
            return { top, height }
          }
          // 三个节点里取**最低**那行的底边：签名行缺失时退回名片卡底边，但本人态多出来的
          // 提示行（#578）比卡片还低 —— 只退到卡片会让阈值少 22（行距）+ 88（行高）
          // = 110 设计 px，提示行还在屏上时居中标题就淡入了。他人主页没有提示行，
          // `pick(2)` 自然是 undefined，max 退化成稿里的「签名行 ?? 名片卡」。
          const bottoms = [pick(0), pick(1), pick(2)]
            .filter((r): r is { top: number; height: number } => r !== undefined)
            .map((r) => r.top + r.height)
          identityBottomAt.current = bottoms.length
            ? Math.max(...bottoms) + scrollTopRef.current
            : IDENTITY_FALLBACK
          const nextTitled = scrollTopRef.current >= identityBottomAt.current - 6
          setTitled((prev) => (prev === nextTitled ? prev : nextTitled))
        })
    })
  }, [])

  useLoad(() => {
    void load()
  })

  const card = (item: MockListing) => {
    /**
     * 已售 / 已下架（#566）：「已售出」段里的卡按共享卡片同一套形态处理 ——
     * 图片压 50% 黑罩、左上角状态角标压过「0 元送 / 急出」、文字置灰。
     * 图片高度由 `.uhome__img` 定死，灰罩是叠层，不参与布局。
     */
    const outLabel = outOfMarketLabel(item.status)

    return (
      <View
        key={item.id}
        className={outLabel === null ? 'uhome__card' : 'uhome__card uhome__card--out'}
        onClick={() =>
          void Taro.navigateTo({ url: `/pkg-browse/pages/listing-detail/index?id=${item.id}` })
        }
      >
        <View className="uhome__img">
          <Image className="uhome__img-real" src={item.coverUrl} mode="aspectFill" lazyLoad />
          {outLabel === null ? null : <View className="uhome__shade" />}
          {outLabel !== null ? (
            <Text className="uhome__corner uhome__corner--out">{outLabel}</Text>
          ) : item.free ? (
            <Text className="uhome__corner uhome__corner--free">0 元送</Text>
          ) : item.urgent ? (
            <Text className="uhome__corner uhome__corner--hot">急出</Text>
          ) : null}
        </View>
        <View className="uhome__pbody">
          <Text className="uhome__ptitle">{item.title}</Text>
          <View className="uhome__pmeta">
            <Text className="uhome__pprice num">¥{formatAmount(item.priceCents)}</Text>
            {item.originalPriceCents ? (
              <Text className="uhome__porig num">¥{formatAmount(item.originalPriceCents)}</Text>
            ) : null}
          </View>
          <View className="uhome__pfoot">
            {/* 想要数来自契约 `ListingCardSchema.wants`（已建会话的买家数）；字段缺席（老 mock 记录）
                时连分隔点一起不画，避免出现孤立的分隔符 */}
            {item.wants === null ? null : (
              <>
                <Text className="uhome__pwant num">想要 {item.wants}</Text>
                <View className="uhome__dot" />
              </>
            )}
            <Text className="uhome__ptime">{`${Math.floor(item.createdHoursAgo / 24)} 天前`}</Text>
          </View>
        </View>
      </View>
    )
  }

  const verified = profile?.authStatus === 'VERIFIED'

  /**
   * 在线态（#359 第五点）：头像右侧那一列的昵称行下方。
   *
   * 判据走 `features/presence/view`（三处展示位共用）：服务端的 `online` 加上端上按同一
   * TTL 的本地过期 —— 本页进页只拉一次资料，不做过期处理的话，几分钟前拿到的
   * 「在线」会一直挂在屏幕上。`profile` 还没到时不渲染（骨架屏阶段没有在线态可说）。
   *
   * 「现在」走 `usePresenceClock` + `PresenceBadge`（#376 审查回合，性能改造）：本页没有任何
   * 轮询能带来重渲染，直接用 `Date.now()` 只在资料到位那一帧求值一次，那段本地过期永远不会
   * 被触发。那个 30s 一跳的时钟现在只驱动徽标本身重算，页面主体（整屏列表）不跟着重渲染；
   * 本钩子不发请求，页面被盖住时停表。
   */
  usePresenceClock()

  /**
   * 当前分段的**真总数**：在售段用 `activeCount`、已售出段用 `soldCount`，都是服务端给的
   * 数、与页头那两个同源。分段标题右侧的「N 件」也用它 —— 列表是分页的，用 `items.length`
   * 会在还没加载完时低报。
   */
  const segTotal = totalOf(seg, profile)
  const segTitle = segTitleOf(seg)

  /**
   * 列表终点判定（纯函数，用例见 `tests/user-list-end.test.ts`）。
   *
   * 「已经到底了」要两个信号同时点头：服务端游标说没有下一页，且这份列表条数不少于
   * 该段真总数（在售 `activeCount` / 已售出 `soldCount`）。任一条不成立就改说
   * 「仅显示最近 N 件」—— 单看条数会在超过单页上限（50）时把「还有没展示的」
   * 说成「TA 就这些」。`profile` 还没到（加载中）时 `shown` 恒为 0，判定自然是
   * `none`，不提前下结论。
   */
  const end = userListEnd(items.length, segTotal, hasMore)

  /**
   * 演示内容的**唯一闸门**：演示构建 + 页主是演示账号（seed 三号之一，见
   * `features/user/demo-signatures.ts`）。**只**管演示签名行与骨架里的签名占位
   * ——关注钮自 #188 起走真实接口，与它不是一套闸门（见 `follow` 处的说明）。
   *
   * ⚠️ 只判 `MOCK_FALLBACK_ENABLED` 不够：它是独立注入点（`config/index.ts` /
   * `preview/build.mjs`），将来可能单独为真，而那时页面连的可能是真后端 —— 那样每张真实
   * 用户主页都会长出演示签名行。所以再加一层 uuid 白名单。
   *
   * 判据用**路由参数 `userId`** 而不是 `profile.id`：骨架屏阶段 profile 还没到，
   * 而骨架里要不要留签名行占位也取决于同一条判据（留了才不跳高）。
   *
   * ⚠️ 已知口径问题（**先于本单存在**，不在 #188 范围内）：本表与 `DEMO_USER_IDS` 的键是
   * **裸 seed UUID**，而本页 `userId` 是 `usr_` Public ID（导航方给的都是 `seller.id`），
   * 所以这条判据在本页恒为 false —— 演示签名行一直没亮过。另开 Issue 处理，本单不动。
   */
  const isDemoUser = MOCK_FALLBACK_ENABLED && DEMO_USER_IDS.includes(userId)

  /**
   * 签名展示口径（与「我的」页一致）：
   * - **真实字段优先（#179）**：契约 `PublicUserProfile.signature` 有值（服务端 trim 后
   *   的原文，可能多行）就只取首行展示；
   * - 真实字段为 `null`（未填/已清空/演示构建无后端）且是演示构建里的演示账号时，
   *   才落到演示注入表（Owner 拍板 mock 先行，生产闸恒 false）——生产语义下
   *   真实空值就是整行不渲染、不留白，不补任何演示文案。
   * - 只取首行（`signatureFirstLine`），折叠成单行省略号。
   */
  const signatureText = useMemo(() => {
    const real = profile?.signature
    if (real) return signatureFirstLine(real)
    const raw = DEMO_SIGNATURES[userId]
    return isDemoUser && raw ? signatureFirstLine(raw) : ''
  }, [profile?.signature, isDemoUser, userId])

  /** 折叠态是否真被截断：`false` 时点击不展开、箭头不渲染（稿 `.has-more` 判定） */
  const [signHasMore, setSignHasMore] = useState(false)
  const [signOpen, setSignOpen] = useState(false)

  /**
   * 关注按钮（稿 `.btn-follow`）：**真实接线（#188）**。
   *
   * - 只在「已登录 且 不是本人主页」时渲染。匿名访客看到的是公开主页；关注关系是
   *   「我」与 TA 的有向边，未登录没有可读写的状态（接口 401），所以整颗不渲染，
   *   与签名行同一套「字段到位才渲染」的边界。
   * - 初始状态来自 `GET /users/:userId/follow`。**读到之前不渲染按钮** —— 先画一个
   *   「关注」再跳成「已关注」是本地猜测，服务端可能本来就说已关注（验收：成功以
   *   服务端为准、不假翻转）。
   * - 点击走 `POST` / `DELETE /users/:userId/follow`，回包直接采用（含 mutual）；
   *   失败不改状态、只提示。
   * - 换账号 / 退出 / 换页主：`followKeyRef` 让迟到的回包与 finally 一律作废，
   *   不把上一账号的关注状态画到新账号上（验收：迟到任务与旧 finally 不影响新账号）。
   *
   * ⚠️ **没有演示分支**：Owner 2026-09-22 拍板的那颗本地三态钮挂在 `isDemoUser` 上，而
   * 那个判据要求路由参数命中 `DEMO_USER_IDS` —— 那三个键是**裸 seed UUID**，本页的
   * `userId` 却是 `usr_` Public ID（`listing-detail` / `following` 都用 `seller.id` 导航，
   * `GET /users/:userId/public` 也只认 `usr_`）。所以 `isDemoUser` 在本页恒为 false
   * （签名行同样从来没亮过）—— 这是一条**先于本单存在的**白名单口径问题，另开 Issue 处理，
   * 本单不顺手改；这里因此不留一条永远走不到的死分支。
   */
  const [follow, setFollowState] = useState<FollowState | null>(null)
  const [followBusy, setFollowBusy] = useState(false)
  const canFollow = authedUser !== null && !isSelf && userId !== ''
  const followKey = `${authedUser?.id ?? ''}|${userId}`
  const followKeyRef = useRef(followKey)
  followKeyRef.current = followKey

  useEffect(() => {
    setFollowState(null)
    setFollowBusy(false)
    if (!canFollow) return

    const key = followKey
    const run = cancellable(
      () => fetchFollowState(userId),
      () => true,
    )
    void run.promise
      .then((state) => {
        if (followKeyRef.current !== key || state === null) return
        setFollowState(state)
      })
      .catch((error: unknown) => {
        // 读不到就**保持未知**（按钮不渲染），绝不猜一个状态画上去
        if (followKeyRef.current !== key) return
        console.debug('[miniapp] 他人主页：关注状态读取失败', error)
      })
    return run.cancel
  }, [canFollow, followKey, userId])

  const toggleFollow = () => {
    if (followBusy || follow === null || !canFollow) return
    const key = followKey
    const next = !follow.following
    if (next && !guardCampusVerified(authedUser, '关注用户')) return
    setFollowBusy(true)
    const run = cancellable(
      () => setFollow(userId, next),
      () => true,
    )
    void run.promise
      .then((state) => {
        // 成功以服务端回包为准（含 mutual）；迟到的回包丢弃
        if (followKeyRef.current !== key || state === null) return
        setFollowState(state)
      })
      .catch((error: unknown) => {
        if (followKeyRef.current !== key) return
        if (handleCampusVerificationError(error, '关注用户')) return
        void Taro.showToast({
          title: isUnauthenticatedError(error) ? '登录已失效，请重新登录' : '操作失败，请重试',
          icon: 'none',
        })
      })
      .finally(() => {
        if (followKeyRef.current === key) setFollowBusy(false)
      })
  }

  /**
   * 复制 UID（#703）：`setClipboardData` 只写不读（隐私口径见
   * `features/legal/privacy.ts`）。成功 / 失败都给明确 toast，文案与「我的」页同一套；
   * 端上刻意不做「按 uid 搜人」的入口（Issue #703 明确排除），复制只为让本人 / 客服
   * 定位账号。
   */
  const copyUid = async (uid: string) => {
    try {
      await Taro.setClipboardData({ data: uid })
      void Taro.showToast({ title: 'UID 已复制', icon: 'none' })
    } catch (error) {
      console.warn('[miniapp] 复制 UID 失败', error)
      void Taro.showToast({ title: '复制失败', icon: 'none' })
    }
  }

  /**
   * 拉黑入口（#466 端上批次 / #473）：**真实接线**。
   *
   * - 资格与关注钮同一条（`canFollow`：已登录 且 非本人主页）；读到状态之前不渲染、
   *   读失败保持 `null` 整块隐藏（同关注钮「不猜状态」的口径，PC 站是禁用 + 提示，
   *   端上跟同一页的关注钮保持一致更顺）。
   * - 拉黑先过原生确认弹窗（后果说明与 PC 确认弹窗同文，见 `blockConfirmModal`）；
   *   解除是恢复性动作，直接执行。
   * - 成功以服务端 `{blocked}` 为准回填，不本地翻转；回包与 finally 用 epoch 守卫
   *   （`blockKeyRef` 与 `followKeyRef` 同形状：账号|页主，换账号 / 换页主即作废）。
   * - **读到的状态自带归属**（`BlockRead.key`）：渲染与点击都先过 `blockReadOf`，
   *   归属不符就当没读到 —— 否则换页主的那一帧会拿上一个页主的 `blocked` 画出按钮，
   *   于是在 A 的主页点「解除拉黑」发出对 B 的解除（#484 审查第 ① 条）。
   * - 写失败给域内稳定文案（`describeBlockFailure`），401 给登录文案。
   */
  const [blockRead, setBlockRead] = useState<BlockRead | null>(null)
  const [blockBusy, setBlockBusy] = useState(false)
  const blockKeyRef = useRef(followKey)
  blockKeyRef.current = followKey

  useEffect(() => {
    setBlockRead(null)
    setBlockBusy(false)
    if (!canFollow) return

    const key = followKey
    const run = cancellable(
      () => fetchBlockState(userId),
      () => true,
    )
    void run.promise
      .then((state) => {
        if (blockKeyRef.current !== key || state === null) return
        setBlockRead({ key, blocked: state.blocked })
      })
      .catch((error: unknown) => {
        // 读失败保持隐藏（同关注钮「不猜状态」）；401 守卫已在跳登录，不再弹文案
        if (blockKeyRef.current !== key || isUnauthenticatedError(error)) return
        console.debug('[miniapp] 他人主页：拉黑状态读取失败', error)
      })
    return run.cancel
  }, [canFollow, followKey, userId])

  const runBlockWrite = (key: string, nextBlocked: boolean) => {
    setBlockBusy(true)
    const run = cancellable(
      () => setBlock(userId, nextBlocked),
      () => true,
    )
    void run.promise
      .then((state) => {
        if (blockKeyRef.current !== key || state === null) return
        setBlockRead({ key, blocked: state.blocked })
        void Taro.showToast({ title: state.blocked ? '已拉黑' : '已解除拉黑', icon: 'none' })
      })
      .catch((error: unknown) => {
        if (blockKeyRef.current !== key) return
        if (nextBlocked && handleCampusVerificationError(error, '拉黑用户')) return
        void Taro.showToast({
          title: isUnauthenticatedError(error)
            ? '登录已失效，请重新登录'
            : describeBlockFailure(error),
          icon: 'none',
        })
      })
      .finally(() => {
        if (blockKeyRef.current === key) setBlockBusy(false)
      })
  }

  const toggleBlock = () => {
    // 归属不符的旧状态不可操作：点下去会打错人（同 `blockEntryView` 的判据）
    const current = blockReadOf(blockRead, followKey)
    if (blockBusy || current === null || !canFollow) return
    const key = followKey
    if (current.blocked) {
      runBlockWrite(key, false)
      return
    }
    if (!guardCampusVerified(authedUser, '拉黑用户')) return
    void Taro.showModal({
      ...blockConfirmModal(profile?.nickname ?? '该用户'),
      cancelText: '取消',
    })
      .then((res) => {
        // 用户看弹窗的这几秒里可能已经换了账号：这个「确认」不属于新账号，直接丢掉
        if (res.confirm && blockKeyRef.current === key) runBlockWrite(key, true)
      })
      .catch(() => undefined)
  }

  const blockEntry = blockEntryView({ read: blockRead, key: followKey, pending: blockBusy })

  /** 展开态点击收起 / 折叠态点击展开；短签名（`!signHasMore`）点击无效果 */
  const toggleSign = () => {
    if (!signHasMore) return
    setSignOpen((prev) => !prev)
  }

  /**
   * 箭头显隐（稿 `syncSign` 的 `.has-more` 判定）。
   *
   * ⚠️ weapp 的坑（实测）：`Text` 被 `white-space: nowrap; overflow: hidden` 折叠时，
   * `boundingClientRect` 返回的 height 恒等于**单行高**（文本被裁掉，不参与布局），
   * 拿不到「原始文本该有的行数」，DOM 量测判定不了溢出。
   *
   * 因此改用**文本长度阈值**口径：超过一行可容纳的估算字符数才给箭头。这是估计
   * 而非精确值，所以只用于箭头显隐与「点击能否展开」，不影响任何数据口径。
   *
   * 阈值算法：`.uhome__psign` 可用宽 = 750 − 2×40（headblock 左右内边距）− 42（右侧
   * 给箭头留的位）= 628rpx；正文 25rpx，CJK 单字前进宽 ≈ 1em = 25rpx → 一行约 25 字。
   * 取 24 留一格余量。**阈值必须贴着真实容量**：给小了会出现「有箭头但点开毫无变化」
   * （文本本来就没溢出），这比不给箭头更像坏掉。
   */
  const SIGN_CHARS_PER_LINE = 24
  const syncSignOverflow = useCallback(() => {
    setSignHasMore(signatureText.length > SIGN_CHARS_PER_LINE)
  }, [signatureText])

  useEffect(() => {
    syncSignOverflow()
  }, [syncSignOverflow])

  /**
   * 身份区重新上屏（loading 骨架 ↔ 数据、重试）或长度变化（签名展开 / 收起）后重量一次。
   *
   * `profile` / `loadState` 进 deps 是**刻意的多余依赖**：`measureIdentity` 恒定，真正要追的是
   * 「身份区重新渲染」这个时机，而它由这两个状态驱动 —— 只写 `[measureIdentity]` 会漏掉
   * 数据到位后的那次重渲染。这样也顺带覆盖了「加载中先滚动、数据后到」：那次测量用的是
   * 补偿过 `scrollTop` 的内容坐标，量出来的阈值不随滚动量漂移。
   *
   * `signOpen` / `signatureText` 同理：展开长签名会把身份区撑高，阈值必须跟着重量
   * （本 effect 因此必须排在这两个 `const` 之后 —— 依赖数组在渲染期求值，写在前面对
   * 暂时性死区求值会直接 ReferenceError）。
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: 见上，刻意追身份区那次重渲染的时机
  useEffect(() => {
    measureIdentity()
  }, [measureIdentity, profile, loadState, signOpen, signatureText])

  /**
   * 顶栏举报钮与微信胶囊的间距：`.navfloat` 容器自带 32rpx（16pt）右内边距，
   * 这里在它之上再让出 capsuleInset 与那段内边距的差值，按钮右缘正好贴着胶囊左边
   * （「隔壁」）。都在设备 px 口径（32rpx 按屏宽折算，见 nav-metrics.ts 的换算规则）。
   */
  const navReportGap = useMemo(() => {
    try {
      const w = Taro.getWindowInfo().windowWidth
      return Math.max(navMetrics.capsuleInset - (32 * w) / 750, 8)
    } catch {
      return navMetrics.capsuleInset
    }
  }, [navMetrics])

  /**
   * #252：进「举报用户」页。对象三项由 query 带入、页内不可改（公开资料子集：
   * 头像 + 昵称，不带教育邮箱 / 手机号 / 校区 —— #86 边界）。`id` 是**当前契约的
   * uuid**（页面目前不消费该参数，POST /reports 接线时启用）：Report 契约
   * （#231/#240/#241）与 TypeID（#217）冻结后改传 `usr_` 公开 ID。
   * 未登录由举报页的 useAuthGuard 引导登录。
   */
  const goReport = () => {
    const query = [
      `id=${encodeURIComponent(userId)}`,
      profile?.nickname ? `nickname=${encodeURIComponent(profile.nickname)}` : null,
      profile?.avatarUrl ? `avatar=${encodeURIComponent(profile.avatarUrl)}` : null,
    ]
      .filter((part): part is string => part !== null)
      .join('&')
    void Taro.navigateTo({ url: `/pkg-trade/pages/report-user/index?${query}` })
  }

  /**
   * 本人态的出口（#578）：回「我的」。
   *
   * `pages/profile` 是**原生 TabBar 页**，只能 `switchTab`（`navigateTo` 会失败），
   * 写法与 `apps/miniapp/src/pkg-auth/pages/verify/index.tsx:345-348` 的「返回我的主页」同款：
   * 失败兜底提示，不静默吞掉。
   */
  const goMyProfile = () =>
    void Taro.switchTab({ url: '/pages/profile/index' }).catch(
      () => void Taro.showToast({ title: '打开失败，请重试', icon: 'none' }),
    )

  /** 顶栏举报钮（Owner 拍板：贴微信胶囊放）。仅非本人主页渲染，见 isSelf。 */
  const navReportAction =
    profile && !isSelf ? (
      <View
        className={`uhome__navreport${glassOn ? ' is-glass' : ''}`}
        style={{
          marginRight: `${navReportGap}px`,
          ...backGeo.btnStyle,
        }}
        onClick={goReport}
      >
        {/* 位图图标随胶囊等高的钮等比缩放（72px 钮配 40px 图标；原 38，#513 收敛到 40 档） */}
        <Image
          className="uhome__navreport-ic"
          src={ICONS.shieldFg}
          mode="aspectFit"
          style={{
            width: `${Math.round(backGeo.size * (40 / 72))}px`,
            height: `${Math.round(backGeo.size * (40 / 72))}px`,
          }}
        />
      </View>
    ) : null

  /** 导航居中标题：昵称 + 认证徽章（徽章与页头同款，未认证整块不渲染；#563 起同为横向整图，无胶囊外壳） */
  const navTitle = profile ? (
    <>
      <Text className="uhome__navname">{profile.nickname}</Text>
      {verified ? (
        <Image
          className="uhome__badge-ic uhome__badge-ic--nav"
          src={BADGE.verified}
          mode="aspectFit"
        />
      ) : null}
    </>
  ) : null

  /**
   * 按钮在**读到状态之前不渲染**（不先画一个「关注」再跳成「已关注」），
   * 那一格由同宽的 `uhome__follow-skel` 占位顶住：资料先到、关注态后到也不会横跳。
   */
  const followVisible = canFollow && follow !== null
  const followOn = follow?.following === true
  const followBusyView = followBusy

  return (
    <View className="uhome">
      {/* 钉在滚动区后面的浅蓝定色带：只铺到导航条下沿，与页头渐变同起点色，
          滚动时接缝看不出来（稿 `.topbg`）。滚动区压在其上。
          高度行内给：状态栏是设备 px（不经 pxtransform），写死样式表数值会在
          大状态栏机型上让玻璃底最后一段透出页面底色。 */}
      <View className="uhome__topbg" style={{ height: `${navTotalHeight}px` }} />

      <NavBar
        glass={glassOn}
        titleAlign="center"
        title={titled ? navTitle : null}
        actions={navReportAction}
      />

      {/* 三条加载态（loading / ok / 整页终态）共用**同一个**滚区（#598 验收②）：
          整页 failed / notFound 原来是把 ScrollView 整块换掉，页头（含在售 / 卖出两格）
          也跟着被卸载 —— 终态下切段无从点起，用户只剩一块报错。现在报错块退到列表区里
          就地渲染（见下面列表区的第一条分支），页头与两格照常挂载。
          这层的 `{ … }` 是有意的：它让整块 ScrollView 不必为条件退让而重排缩进，
          #578 正在同一个文件的页头与两格里改东西，diff 越小越好合。 */}
      {
        <ScrollView
          className="uhome__scroll"
          scrollY
          enhanced
          showScrollbar={false}
          scrollIntoView={topAnchor}
          onScroll={onScroll}
          // 滚到底自动补下一页（分段共用，见 onScrollToLower）；提前 120px 触发，
          // 让下一页在手指松开前后就接上，避免滚到底再等一次网络
          lowerThreshold={120}
          onScrollToLower={onScrollToLower}
        >
          {/* 回到顶部的两个同位锚点：交替指（见 backToTop 的注释） */}
          <View id="uhome-top-a" />
          <View id="uhome-top-b" />
          {/* 页头进滚动区：渐变块只包身份区（稿 `.headblock` 只含 profile/psign/stats），
              列表区坐在页面底色上；昵称区跟着滚走，导航条常驻按需补标题（稿取舍 ②） */}
          <View className="uhome__headblock">
            {profile ? (
              <View className="uhome__identity" style={{ marginTop: `${identityTopGap}px` }}>
                <View className="uhome__idcard" id="uhome-idcard">
                  <View className="uhome__profile">
                    {/* 头像：契约的 `PublicUserProfileSchema.avatarUrl` 真实存在（可空），
                      有图就渲染真图；没有图渲统一默认头像（#618），不再拿昵称首字顶替。 */}
                    <UserAvatar
                      className="uhome__avatar"
                      src={profile.avatarUrl}
                      frame={profile.pass?.avatarFrame}
                      frameSize="full"
                    />
                    <View className="uhome__pinfo">
                      <View className="uhome__nameRow">
                        <Text className="uhome__pname">{profile.nickname}</Text>
                        {/* 徽章只在 VERIFIED 时渲染：未认证不占位、不留白。
                          #563 起这里只放横向整图（BADGE.verified，61×24）—— 原先的「浅强调胶囊 +
                          小勾 + 「已认证」文案」外壳撤掉了，因为整图自带「认证」字样，再套胶囊底
                          与描边就是两层装饰。别补回外壳类名或文案（契约测试有否定断言）。 */}
                        {verified ? (
                          <Image
                            className="uhome__badge-ic"
                            src={BADGE.verified}
                            mode="aspectFit"
                          />
                        ) : null}
                      </View>
                      {/* UID（#703）：昵称 / 认证徽章行的**下一行**，格式严格
                        `UID 1234567890`（前缀 + 一个空格 + 10 位、不分组），整行可点复制。
                        位置与「我的」页同一层级：昵称（含徽章）之后、在线态 / 签名等其它
                        次级信息之前；`PublicUserProfile.uid` 在公开 DTO 里，匿名访客也看得见。 */}
                      <View
                        className="uhome__uid"
                        aria-role="button"
                        aria-label={`UID ${profile.uid}，点击复制`}
                        onClick={() => void copyUid(profile.uid)}
                      >
                        <Text className="uhome__uid-tx">UID {profile.uid}</Text>
                      </View>
                      {/* 在线态（#359 第五点）：头像右边这一列、昵称 / UID 之后的下一行。绿点 + 文案；
                        「多久没上线」由 `presenceView` 折算成「12 分钟前活跃」这类相对时间。
                        「现在」由组件自己订阅；拿不到在线态时它整块不渲染（不画一个假的「离线」）。 */}
                      <PresenceBadge presence={profile.presence} className="uhome__presence" />
                    </View>
                    {/* 关注按钮（稿 `.btn-follow`）：**头像行内第三格**，昵称块右侧 ——
                      稿的 `.profile` 是 `头像 | 昵称块 | 关注钮` 三格 flex，签名不在这一行里。
                      见上方 `follow` 注释：真实三态，未关注（品牌渐变 + plus）/ 写入中
                      （转圈 + 禁用）/ 已关注（浅底 + check）。
                      已登录且非本人主页、但状态还没读到时，用同宽占位顶住这一格（不横跳）。 */}
                    {followVisible ? (
                      <View
                        className={`uhome__follow${followOn ? ' uhome__follow--on' : ''}${
                          followBusyView ? ' uhome__follow--busy' : ''
                        }`}
                        onClick={toggleFollow}
                      >
                        {followOn ? (
                          <>
                            <Image
                              className="uhome__follow-ic"
                              src={ICONS.checkBrand}
                              mode="aspectFit"
                            />
                            <Text>已关注</Text>
                          </>
                        ) : followBusyView ? (
                          <>
                            <View className="uhome__follow-spin" />
                            <Text>关注中</Text>
                          </>
                        ) : (
                          <>
                            {/* 稿 `.btn-follow` 的图标是 `currentColor` = `--surface`（白），
                              压在品牌渐变底上。别用 `userAddBrand`：那颗是品牌蓝（`#4285ff`），
                              蓝压蓝几乎看不见。`plusWhite` 才是白色那颗（sell 页主按钮同款）。 */}
                            <Image
                              className="uhome__follow-ic"
                              src={ICONS.plusWhite}
                              mode="aspectFit"
                            />
                            <Text>关注</Text>
                          </>
                        )}
                      </View>
                    ) : canFollow ? (
                      <View className="uhome__follow-skel" />
                    ) : null}
                  </View>

                  {/* 等级 / 信用条：名片卡的**下沿整条**，不再是页头里另起的一块。
                    原先它挂在昵称列（`.uhome__pinfo`）里，宽度吃的是「昵称列剩余的横向
                    空间」：本人态被拉成一条从名字右侧横到页面右缘的长条，他人态又被最右侧
                    的关注钮挤成左侧一小块，两边留白不对称，页头读起来像自动布局硬撑出来的
                    空框。现在它与身份行同属 `.uhome__idcard` 这张卡：靠 `margin: 24px -28px
                    -28px` 吃掉卡片内边距贴到左 / 右 / 下三边，圆角交给卡片 `overflow:hidden`
                    裁，内部仍是「左等级 + 右信用」两端对拉。 */}
                  {profile.pass ? (
                    <View
                      className={`uhome__pass ${profile.pass.cardSkin === CAMPUS_COMMEMORATIVE.cardSkin ? 'uhome__pass--campus' : `uhome__pass--lv${cosmeticTier(profile.pass.cardSkin, 'skin') ?? profile.pass.tier}`}`}
                    >
                      <View className="uhome__pass-main">
                        <Text className="uhome__pass-title">
                          LV.{profile.pass.tier}{' '}
                          {COSMETIC_CATALOG.find((item) => item.code === profile.pass?.title)?.name}
                        </Text>
                        {profile.pass.featuredSeller ? (
                          <Text className="uhome__featured">名仕严选</Text>
                        ) : null}
                      </View>
                      <Text className="uhome__pass-meta">
                        {creditLabel[profile.pass.creditLevel]}
                        {profile.pass.fulfillmentRate === null
                          ? ''
                          : ` · 履约 ${profile.pass.fulfillmentRate}%`}
                      </Text>
                    </View>
                  ) : null}
                </View>

                {/* 本人态提示（#578）：本人访问自己的公开主页时，页头给一句
                    「这是你的公开主页」+ 回「我的」的出口。没有这一行，这一屏与他人主页
                    长得一模一样 —— 关注钮 / 举报钮在本人态本来就不渲染（`canFollow` /
                    `navReportAction` 的 `!isSelf` 判据**不动**），空出来的位置没人解释。
                    文案口径对齐 PC 站同款本人态分支
                    （`apps/web-pc/src/features/user-profile/user-profile-page.tsx:106-109`
                    的「这是你的公开主页 · 去个人中心」）。
                    两行而不是一行：右端要让出「回我的 ›」（3 字 ≈ 72rpx + 间距 + 24 图标
                    ≈ 100rpx）与左右各 28rpx 内边距，主句落到一行只剩约 500rpx ——
                    整句 19 字（≈437rpx）会顶满整行且没有主次；拆成主句 + 一行小字，
                    一眼先读到结论。
                    整行可点（88px = 44pt 触摸高度，见 scss），不做成 tiny 链接。
                    `id` 参与滚动联动的身份区测量：无签名时它是身份区最低的一行，
                    `measureIdentity()` 取名片卡 / 签名行 / 提示行三处底边的 max（见该函数注释）。 */}
                {isSelf ? (
                  <View
                    id="uhome-selfnote"
                    className="uhome__selfnote"
                    hoverClass="uhome__selfnote--tap"
                    onClick={goMyProfile}
                  >
                    <View className="uhome__selfnote-copy">
                      <Text className="uhome__selfnote-title">这是你的公开主页</Text>
                      <Text className="uhome__selfnote-sub">别人看到的就是这一页</Text>
                    </View>
                    <View className="uhome__selfnote-exit">
                      <Text className="uhome__selfnote-exit-txt">回我的</Text>
                      <Image
                        className="uhome__selfnote-exit-ic"
                        src={ICONS.chevronRightMuted}
                        mode="aspectFit"
                      />
                    </View>
                  </View>
                ) : null}

                {/* 个性签名（稿 `.psign`）：头像行的**下一行、独占全宽** ——
                    稿把「校区 · 加入天数」换成签名，正是为了吃到全宽（和关注钮挤同一行
                    只剩约 170pt，一句话要折五六行）。字段到位才渲染（演示 mock /
                    将来契约落地）。展示口径与「我的」页一致 —— signatureFirstLine 只取
                    首行；长签名折叠成单行省略号，行尾箭头展开 / 收起；短签名不给空箭头。
                    `id` 给滚动联动量「身份块滚干净了没」（稿 `syncNav` 量的就是这个节点）。 */}
                {signatureText ? (
                  <View
                    className={`uhome__psign${signOpen ? ' uhome__psign--open' : ''}`}
                    id="uhome-psign"
                    onClick={toggleSign}
                  >
                    <Text className="uhome__psign-txt">{signatureText}</Text>
                    {signHasMore ? (
                      <Image
                        className="uhome__psign-toggle"
                        src={ICONS.chevronDownMuted}
                        mode="aspectFit"
                      />
                    ) : null}
                  </View>
                ) : null}

                {/* 两格就是列表入口（#581）：整格可点（`--link` 给足触控高度），
                    计数取契约的 `activeCount` / `soldCount`，不用 `items.length`（分页会低报） */}
                <View className="uhome__stats">
                  <View
                    className="uhome__stat uhome__stat--link"
                    hoverClass="uhome__stat--tap"
                    onClick={openActiveListings}
                  >
                    <Text className="uhome__stat-num num">{profile.activeCount}</Text>
                    <Text className="uhome__stat-label">在售</Text>
                  </View>
                  <View
                    className="uhome__stat uhome__stat--link"
                    hoverClass="uhome__stat--tap"
                    onClick={openSoldListings}
                  >
                    <Text className="uhome__stat-num num">{profile.soldCount}</Text>
                    <Text className="uhome__stat-label">卖出</Text>
                  </View>
                  <View className="uhome__stat">
                    <Text className="uhome__stat-num num">
                      {profile.pass?.goodRate == null ? '--' : `${profile.pass.goodRate}%`}
                    </Text>
                    <Text className="uhome__stat-label">好评率</Text>
                  </View>
                </View>

                {/* 拉黑入口（#466 端上批次 / #473）：读到我与页主的拉黑关系后才渲染；
                    拉黑先过确认弹窗、解除直接执行。匿名访客 / 本人主页 / 读失败都不渲染。 */}
                {blockEntry.visible ? (
                  <View className="uhome__blockrow">
                    <Text
                      className={`uhome__block${blockEntry.blocked ? ' is-on' : ''}${
                        blockEntry.busy ? ' is-busy' : ''
                      }`}
                      onClick={toggleBlock}
                    >
                      {blockEntry.label}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : loadState === 'failed' ? (
              /* 整页加载失败（#598 验收②）：两格必须还在、还能点 —— 点一下就是「按这一段
                 整页重拉」，目标段随 `load(next)` 带过去（不带就被 `?tab=` 拽回原段）。
                 资料没到 ⇒ 头像 / 昵称 / 关注钮一概不画（不编一个假人），计数也无从谈起、
                 退成 `--`；只保留两格与它们各自的点击。
                 notFound（页主不存在）不画两格：那个人没有列表可切，点了也没有意义。
                 `.uhome__identity` + `identityTopGap` 与另两态同口径：`NavBar` 是透明覆盖层，
                 少了这层让位，两格会顶到状态栏 / 返回钮那一带（#598 复审 F2）。 */
              <View className="uhome__identity" style={{ marginTop: `${identityTopGap}px` }}>
                <View className="uhome__stats">
                  <View
                    className="uhome__stat uhome__stat--link"
                    hoverClass="uhome__stat--tap"
                    onClick={() => void load('ACTIVE')}
                  >
                    <Text className="uhome__stat-num num">--</Text>
                    <Text className="uhome__stat-label">在售</Text>
                  </View>
                  <View
                    className="uhome__stat uhome__stat--link"
                    hoverClass="uhome__stat--tap"
                    onClick={() => void load('SOLD')}
                  >
                    <Text className="uhome__stat-num num">--</Text>
                    <Text className="uhome__stat-label">卖出</Text>
                  </View>
                </View>
              </View>
            ) : loadState === 'notFound' ? null : (
              /* 资料没拿到之前先给页头骨架：头像盘 + 昵称条 + 关注钮占位 + 数据行条
                  （稿 04 帧的页头骨架）。
                  **关注钮要占位**（#188 起它是真实钮：已登录且非本人主页时必然渲染），
                  不占位的话状态一到，那颗钮会把昵称区挤窄、整行横跳一次。
                  签名条反过来**不**占位：它只在演示白名单命中时才渲染，真实构建恒不出现
                  （见 `signatureText` 的说明）。
                  id 与数据态同一套：loading 期也要参与「身份块滚干净了没」的测量。 */
              <View className="uhome__identity" style={{ marginTop: `${identityTopGap}px` }}>
                {/* 骨架也套同一张名片卡（`.uhome__idcard` + 28px 内边距 + 下沿等级条占位）：
                  数据态的头像行坐在这张卡里，骨架若不套卡，数据一到头像会往下挪 28px、
                  下面的签名 / 统计卡整块跳一次。等级条占位同高同底色，避免它插进来时再跳。 */}
                <View className="uhome__idcard" id="uhome-idcard">
                  <View className="uhome__profile">
                    <View className="uhome__skel-disc" />
                    <View className="uhome__skel-col">
                      <View className="uhome__skel-bar" style={{ width: '60%' }} />
                      <View
                        className="uhome__skel-bar uhome__skel-bar--sm"
                        style={{ width: '42%' }}
                      />
                    </View>
                    {/* 关注钮占位：与 `.uhome__follow` 同高、同圆角，宽度取「已关注 + check」那一档 */}
                    {canFollow ? <View className="uhome__follow-skel" /> : null}
                  </View>
                  <View className="uhome__pass uhome__pass--skel">
                    <View className="uhome__skel-bar" style={{ width: '38%' }} />
                    <View
                      className="uhome__skel-bar uhome__skel-bar--sm"
                      style={{ width: '30%' }}
                    />
                  </View>
                </View>
                {isDemoUser ? (
                  <View className="uhome__psign" id="uhome-psign">
                    <View className="uhome__skel-bar" style={{ width: '62%' }} />
                  </View>
                ) : null}
                <View className="uhome__stats">
                  {[0, 1, 2].map((i) => (
                    <View key={`st-${i}`} className="uhome__stat">
                      <View className="uhome__skel-bar" style={{ width: '64px' }} />
                      <View
                        className="uhome__skel-bar uhome__skel-bar--sm"
                        style={{ width: '72px' }}
                      />
                    </View>
                  ))}
                </View>
              </View>
            )}
          </View>

          {/* 列表区坐在页面底色上（稿 `.inner` 是 headblock 的兄弟节点，不在渐变块内）。
              两个同位空锚点是页头两格的落点（#581，见 `scrollToBody`）：锚点顶到滚区 y=0 时，
              列表标题还得落在绝对定位的导航条下方，所以锚点要比列表上沿高出导航条那么多。
              **负 margin 必须配等高的 `height`**：只有负 margin 的话，这块高度为 0 的锚点区
              会把后面整个列表区永久上移 `navTotalHeight`（页头与列表之间的留白远没有那么大，
              列表标题会压到统计卡上）；配上 `height` 后净位移为 0，锚点则正好高出列表上沿
              `navTotalHeight`（`navTotalHeight` 与页头让位同一口径，行内 px 不经 pxtransform） */}
          <View style={{ marginTop: `-${navTotalHeight}px`, height: `${navTotalHeight}px` }}>
            <View id="uhome-body-a" />
            <View id="uhome-body-b" />
          </View>
          <View className="uhome__body">
            <View className="uhome__sect">
              {/* 口径入口在页头（#581），这一行只报「在看哪一段 + 这一段有多少件」。
                  件数取该段的服务端真总数（在售 `activeCount` / 已售出 `soldCount`），
                  不用 items.length —— 列表是分页的，用它会在还没加载完时低报。 */}
              <Text className="uhome__sect-title">{`TA 的${segTitle}`}</Text>
              <Text className="uhome__sect-cnt num">
                {/* 整页终态时下面那块是报错，不是「还在拉」，别在这儿写「加载中」 */}
                {loadState === 'failed' || loadState === 'notFound'
                  ? ''
                  : profile
                    ? `${segTotal} 件`
                    : '加载中'}
              </Text>
            </View>

            {loadState === 'failed' ? (
              <LoadError
                title="主页加载失败"
                // 码要落到端上（#607）：这句以前是写死的「网络异常，请重试」，422 / 401 / 5xx
                // 全长得一样，真机上没有 Console 就无从区分「版本不匹配」「会话失效」「服务端挂了」。
                // 与分段那条路径共用 `segmentErrorSuffix`，只是前半句不同（见 ./home-failure.ts）。
                text={homeFailureText(homeError)}
                onRetry={() => {
                  // 保住用户已经切到的段（`load()` 无参会被 `?tab=` 拽回初值），并把滚动挪回
                  // 顶部：`ScrollView` 自 #598 起常驻，`scrollTop` 会留着，而 `glassOn` /
                  // `titled` 已按「整页重来」复位 —— 不归位就是「导航条透明、居中标题不出现」
                  // 直到用户再滚一次（#598 复审 F8/F10）。
                  backToTop()
                  void load(seg)
                }}
              />
            ) : loadState === 'notFound' ? (
              <EmptyState
                title="用户不存在"
                text="这个主页的主人可能已注销，或链接已失效"
                icon="box"
                actionText="返回"
                onAction={() => {
                  goBackOrHome()
                }}
              />
            ) : loadState === 'loading' || (!page.loaded && !page.failed) ? (
              <View className="uhome__grid">
                {[0, 1].map((col) => (
                  <View key={`skcol-${col}`} className="uhome__col">
                    {[0, 1].map((i) => (
                      <View key={`sk-${col}-${i}`} className="uhome__skel">
                        <View className="uhome__skel-img" />
                        <View className="uhome__skel-lines">
                          <View className="uhome__skel-bar" />
                          <View className="uhome__skel-bar" style={{ width: '56%' }} />
                        </View>
                      </View>
                    ))}
                  </View>
                ))}
              </View>
            ) : page.failed && items.length === 0 ? (
              /* 列表失败只降级列表：页头、顶栏都还在，所以不用整页 LoadError。
                 文案尾巴带上 `code` / `status`：422 / 401 / 5xx 在端上必须能分辨（#598），
                 真机验收拿不到 Console 时就看这一行。 */
              <EmptyState
                title="列表加载失败"
                text={`${segTitle}商品没拉到，其它内容不受影响${segmentErrorSuffix(page.error)}`}
                icon="box"
                actionText="重试"
                onAction={() => void loadSegment(null)}
              />
            ) : items.length === 0 ? (
              <View className="uhome__empty">
                <View className="uhome__empty-disc">
                  <Image className="uhome__empty-ic" src={EMPTY_ICONS.box} mode="aspectFit" />
                </View>
                <Text className="uhome__empty-title">{`TA 暂无${segTitle}商品`}</Text>
                <Text className="uhome__empty-text">
                  {seg === 'ACTIVE'
                    ? 'TA 的东西都被抢光啦，有新上架会出现在这里'
                    : 'TA 成交的商品会出现在这里'}
                </Text>
              </View>
            ) : (
              <View className="uhome__grid">
                <View className="uhome__col">{left.map(card)}</View>
                <View className="uhome__col">{right.map(card)}</View>
              </View>
            )}

            {/* 加载更多（滚到底自动补一页，见 `onScrollToLower`）：只给一行小字，
                不做整块遮罩 —— 已经在看的商品不该被挡住 */}
            {page.loading && items.length > 0 ? (
              <View className="uhome__list-end">
                <View className="uhome__list-end-line" />
                <Text className="uhome__list-end-txt num">加载中</Text>
                <View className="uhome__list-end-line" />
              </View>
            ) : null}

            {/* 列表终点（稿 `.list-end`）：只有**确认这份列表就是全部**时才说「已经到底了」。
                每段都可能不止一页（`PAGE_SIZE = 50`，滚到底按游标续拉），游标说还有下一页、
                或该段真总数大于已展示条数时改说「仅显示最近 N 件」，不能宣称 TA 就这些
                （判定见 `./list-end.ts`）。
                两条都**不带总数**：稿的 N 是列表长度，与服务端 COUNT 口径不同，带上会打架。 */}
            {/* 续页失败（#598 复审 M1）：商品已经在屏上、只是「更多」没拉到。
                既不能整块换成上面的失败空态（那会把已展示的商品一起藏掉），也不能让
                `list-end` 继续报「仅显示最近 N 件」这种正常文案 —— 一句好话、零诊断、没出口。
                这里就地给一行可点的重试：`nextCursor` 还在，点一下就是重打同一游标。 */}
            {page.failed && items.length > 0 ? (
              <View
                className="uhome__list-end"
                hoverClass="uhome__list-end--tap"
                onClick={() => void loadSegment(page.nextCursor)}
              >
                <View className="uhome__list-end-line" />
                <Text className="uhome__list-end-txt num">
                  {`没拉到更多${segmentErrorSuffix(page.error)}，点这里重试`}
                </Text>
                <View className="uhome__list-end-line" />
              </View>
            ) : end === 'end' ? (
              <View className="uhome__list-end">
                <View className="uhome__list-end-line" />
                <Text className="uhome__list-end-txt num">已经到底了</Text>
                <View className="uhome__list-end-line" />
              </View>
            ) : end === 'partial' ? (
              <View className="uhome__list-end">
                <View className="uhome__list-end-line" />
                <Text className="uhome__list-end-txt num">{`仅显示最近 ${items.length} 件`}</Text>
                <View className="uhome__list-end-line" />
              </View>
            ) : null}
          </View>
        </ScrollView>
      }

      {/* 回到顶部（内滚容器版：滚回由 scrollIntoView 锚点完成，见 backToTop） */}
      <BackTop show={showTop} onTop={backToTop} />
    </View>
  )
}
