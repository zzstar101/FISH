/**
 * 自定义 TabBar（设计稿的「居中悬浮玻璃胶囊 + 中间凸起发布钮」）。
 *
 * 目录名 `custom-tab-bar/` 是**微信/小程序的固定约定**：`app.json` 里 `tabBar.custom: true`
 * 时，框架不再渲染原生底栏，而是渲染这个目录下的组件（Taro 4 会识别并编译它，
 * 见 `@tarojs/webpack5-runner` 的 `MiniPlugin.js`「自定义 tabBar」）。
 *
 * 为什么用这套而不是「保留原生栏 + 页面里 hideTabBar()」：
 * 1. 原生栏彻底不渲染，不会出现「两套底栏叠加」；
 * 2. 本组件由框架渲染成真正的固定浮层，不依赖页面里的 `position: sticky`，
 *    因此页面根节点写不写 `overflow` 都不会让它失效（踩过这个坑）。
 *
 * 当前选中项从 `Taro.getCurrentPages()` 最后一项的 route 推断 —— 页面组件不需要再传
 * `active`，切页由 `switchTab` 驱动。浏览器预览（TARO_ENV=h5）里没有页面栈，
 * 改从 hash 路由读，保证预览与真机同一套组件。
 *
 * #629：出物页已从 Tab 页改为**二级页**，`tabBar.list` 只剩 4 个普通 Tab。底栏仍是 5 个
 * 槽位（4 个 Tab + 中间的发布**动作钮**），但中间格不是 Tab：点它用 `Taro.navigateTo`
 * 压栈打开出物页，所以它没有选中态，也不走 `switchTab` 的胶囊过渡。槽位索引仍按 5 格算
 * （`TAB_SLOT_RPX`），别把中间格从 `TAB_ITEMS` 里删掉 —— 删了消息/我的会各左移一格。
 */
import { Image, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import { useAuth } from '@/features/auth/store'
import { hydrateUnread, unreadBadgeText, useUnreadSnapshot } from '@/features/chat/unread'
// 只为一个构建期常量就静态 import `@/features/fetchers`（900+ 行的取数 barrel）
// 会把整张取数图拖进底栏——而底栏在**每个** Tab 页都会渲染，属于冷启动必经路径。
// 常量真源本来就在 `features/load-failure.ts`。
import { MOCK_FALLBACK_ENABLED } from '@/features/load-failure'
// 演示兜底的 fixture 取值走 `mock-fallback`：生产构建由 `config/index.ts` 的 alias
// 换成零 `@/mock/*` 依赖的桩，fixture 子图不进底栏（底栏在每个 Tab 页都渲染）。
import { demoTabbarUnread } from '@/features/mock-fallback'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import {
  gateUnreadForNotifyPrefs,
  NOTIFY_PREFS_EVENT,
  readNotifyPrefsFromStorage,
} from '@/features/settings/unread-badge'
import { requestPublishSheet } from '@/lib/publish-sheet-bus'
import { TAB_SLOT_RPX, TAB_TRANSITION_MS, type TabTransitionStart } from '@/lib/tab-transition'
import {
  currentTabRoute as currentRoute,
  readTabTransitionStart,
  switchTabWithTransition,
  TABBAR_ROUTE_EVENT,
  type TabbarRouteChange,
} from '@/lib/tabbar-sync'
import './index.scss'

/** 普通 Tab：`switchTab` 能切换的那 4 个页面 */
type TabKey = 'home' | 'wish' | 'chat' | 'profile'

/** 底栏 5 个槽位的 key —— 4 个 Tab + 中间那一格发布动作钮（#629 起不是 Tab） */
type BarKey = TabKey | 'publish'

type TabItem = {
  key: BarKey
  label: string
  /** 点击后用哪条导航 API 打开的绝对路径：Tab 走 `switchTab`，动作钮走 `navigateTo` */
  path: string
  /** 与页面 route / hash 匹配的片段；动作钮没有（它不是常驻的 Tab 页） */
  route?: string
  /** `tab` = 普通 Tab（有选中态），`action` = 中间动作钮（压栈打开出物页） */
  kind: 'tab' | 'action'
  icon: string
  iconOn: string
}

/** 收窄成「普通 Tab」的判据：`route` 只在 Tab 项上存在 */
function isTabSlot(item: TabItem): item is TabItem & { key: TabKey; route: string } {
  return item.kind === 'tab' && item.route !== undefined
}

/**
 * 底栏 5 个槽位，顺序即渲染顺序。4 个 `kind: 'tab'` 项必须与 `app.config.ts` 的
 * `tabBar.list` 完全一致（`tests/sell-secondary-page.test.ts` 守着这条）；中间那一格
 * 是动作钮，不在 `tabBar.list` 里 —— 它的存在只为占住第 3 个槽位，让消息/我的落回原位。
 */
const TAB_ITEMS: TabItem[] = [
  {
    key: 'home',
    label: '发现',
    path: '/pages/home/index',
    route: 'pages/home/index',
    kind: 'tab',
    icon: ICONS.tabHomeMuted,
    iconOn: ICONS.tabHomeBrand,
  },
  {
    key: 'wish',
    label: '许愿',
    path: '/pages/wish/index',
    route: 'pages/wish/index',
    kind: 'tab',
    icon: ICONS.tabWishMuted,
    iconOn: ICONS.tabWishBrand,
  },
  // 中间「出物」是凸起钮：品牌渐变圆底 + 反白加号，与其余 4 个槽位一样用图标资源绘制。
  // #629 起它压栈打开出物页（那一页已是二级页），所以没有 `route`、没有选中态。
  {
    key: 'publish',
    label: '出物',
    path: '/pages/sell/index',
    kind: 'action',
    icon: ICONS.plusWhite,
    iconOn: ICONS.plusWhite,
  },
  {
    key: 'chat',
    label: '消息',
    path: '/pages/chat/index',
    route: 'pages/chat/index',
    kind: 'tab',
    icon: ICONS.tabMessageMuted,
    iconOn: ICONS.tabMessageBrand,
  },
  {
    key: 'profile',
    label: '我的',
    path: '/pages/profile/index',
    route: 'pages/profile/index',
    kind: 'tab',
    icon: ICONS.tabMeMuted,
    iconOn: ICONS.tabMeBrand,
  },
]

/** TabKey 对应的槽位横坐标（rpx）；5 等分槽宽 × 槽索引。 */
function slotX(key: TabKey): number {
  return TAB_ITEMS.findIndex((item) => item.key === key) * TAB_SLOT_RPX
}

/** 由 route 片段反查它属于哪个普通 Tab；非 Tab route 返回 null。 */
function tabKeyForRoute(route: string): TabKey | null {
  for (const item of TAB_ITEMS) {
    if (isTabSlot(item) && route.includes(item.route)) return item.key
  }
  return null
}

/**
 * ⚠️ 选中态**不能**在渲染期现读 `currentRoute()`（#562 根因 2）：本实例在被别的页面压住
 * 期间仍然挂载，未读快照（`useUnreadSnapshot` / `hydrateUnread`）、`useAuth()` 等异步源
 * 随时会让它重渲染，那时栈顶已不是自己 —— 现读会算出「别的页」→ 把底栏画成别的选中项，
 * 回到本页时 sync 里 `setActive` 与离开前同值 → React bail out → 没人再求值 →
 * 上一次画出来的底栏被原样显示。所以选中态跟着 `active` **状态**走（只由 onShow 广播更新）。
 */

/**
 * #612：最终高光位置仍从实际路由派生；共享意图只为目标实例提供短暂的起点。
 * 不延迟 switchTab、不在点击时抢改选中态；快速打断从同一曲线的位置续接。
 * 槽位仍用显式 rpx：内容区 654rpx / 5 = 130.8rpx，不混用百分比/calc。
 */

export default function CustomTabBar() {
  /**
   * 首帧种子只求值一次：目标页底栏首次挂载时，`readTabTransitionStart()` 会给出
   * 「这次从哪来、此刻在哪、还剩多久」。后续 onShow 广播携带实际 route，不再重读页面栈。
   */
  const [initialStart] = useState<TabTransitionStart | null>(() => readTabTransitionStart())
  const [active, setActive] = useState<TabKey>(
    () => tabKeyForRoute(initialStart?.route ?? currentRoute()) ?? 'home',
  )
  /**
   * 胶囊横向位置（rpx）。正常与 `active` 同步；**目标页首次挂载或复用实例收到广播时**，
   * 起点取「这次从哪来」的当前位置（可能是上一段动画的半程分数位置，#736）——
   * 让首帧就画在起点，再用剩余时长滑到终点，而不是先画到终点、再被重播一遍
   * （A→B→A→B 回弹）。图标/文字始终按 `active`（目标页）立即高亮。
   */
  const [capsuleX, setCapsuleX] = useState<number>(() => initialStart?.x ?? slotX(active))
  /** 本次过渡时长；首帧先以 0ms 画在起点，effect 里再切到剩余时长滑向终点。 */
  const [capsuleMs, setCapsuleMs] = useState(0)
  /** 每次 onShow 广播换一个新对象，驱动「先画起点、再滑到终点」的两阶段渲染（含复用实例）。 */
  const [syncTarget, setSyncTarget] = useState(() => ({
    ms: initialStart?.remainingMs ?? TAB_TRANSITION_MS,
  }))
  /** 首帧种子已消费的动效 id：同一段动效的 onShow 广播不能把胶囊再拉回起点重播一遍。 */
  const lastMotionIdRef = useRef<number | null>(initialStart?.id ?? null)
  /**
   * 动作钮的连点锁：`Taro.navigateTo` 是异步的，第二次点击可能在第一次跳转生效前就进来，
   * 于是压出两个出物页（返回一次还停在出物页）。上锁到 promise 落定为止。
   */
  const navigatingRef = useRef(false)
  /** 「消息」tab 的未读徽标文案（#431 任务二：蓝点 → 红色数字胶囊）；`null` = 不显示 */
  const [badge, setBadge] = useState<string | null>(null)
  const { status: authStatus, user } = useAuth()
  /** 消息页发布的未读快照（见 `features/chat/unread.ts`）；没进过消息页时为 null */
  const unread = useUnreadSnapshot()

  /** 当前账号 id（已登录时非空），effect 依赖它而不是整个 user 对象 */
  const userId = user?.id ?? null

  /**
   * 换账号时**在渲染期**把徽标清空（`adjust-state-during-render`，与
   * `pages/chat/index.tsx` 的身份重置同一写法）。
   *
   * 为什么不能只靠下面的 effect：新账号的快照还没到手时（`unread` 仍是上一个账号的
   * 那份、或 `hydrateUnread` 失败后发的是两项 `null`），`unreadBadgeText` 的「保持上一帧」
   * 会把**上一个账号的未读数**原样留在屏幕上 —— 点进去是另一个账号的未读，等于报错数。
   * 数字比原来的小圆点更容易被当成具体事实，所以这里必须清零，让下面的 effect 从
   * 新账号的快照重新算。
   */
  const [prevUserId, setPrevUserId] = useState<string | null>(userId)
  // AI 助手面板打开时：底栏整体禁用点击（页面层由助手遮罩负责），避免发布/切页被误触。
  const [modalBlocked, setModalBlocked] = useState(false)
  useEffect(() => {
    const handler = (visible: boolean) => setModalBlocked(Boolean(visible))
    Taro.eventCenter.on('assistant-modal', handler)
    return () => {
      Taro.eventCenter.off('assistant-modal', handler)
    }
  }, [])
  if (prevUserId !== userId) {
    setPrevUserId(userId)
    setBadge(null)
  }

  /**
   * 演示构建（`TARO_APP_MOCK=1`，本地没有后端）的红点兜底。排除系统会话 —— 它的未读由「通知」
   * 承载，两边都算会重复计。
   *
   * 真实构建下是 `undefined`：未读数只能来自真实接口，读不到就是「不知道」，
   * 不能用 fixture 先亮一颗点进去什么都没有的幽灵红点。兜底由这里注入而不是
   * `features/chat/unread` 内判断构建开关 —— store 不该知道 fixture 的存在。
   */
  const demoUnread = useMemo(() => (MOCK_FALLBACK_ENABLED ? demoTabbarUnread : undefined), [])

  /**
   * 通知偏好（设置页「通知明细」四行）对底栏红点的闸门。
   *
   * 存储同步读（`getStorageSync`），但底栏实例常驻每个 Tab 页，设置页改开关时它
   * 不会重渲染 —— 所以除了挂载时读一次，还订阅 `NOTIFY_PREFS_EVENT`：设置页每写
   * 一次通知开关就广播一次，这里把版本号 +1，强制下面的徽标 effect 按新偏好重算
   * （同 `lib/tabbar-sync` 的广播模式）。读失败视为「没存过」，按设置页那份默认值处理。
   */
  const [prefsVersion, setPrefsVersion] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 重算只由 prefsVersion（事件广播）驱动，存储不是响应式来源
  const notifyPrefs = useMemo(
    () => readNotifyPrefsFromStorage((key) => Taro.getStorageSync(key)),
    [prefsVersion],
  )

  useEffect(() => {
    const reread = () => setPrefsVersion((version) => version + 1)
    Taro.eventCenter.on(NOTIFY_PREFS_EVENT, reread)
    return () => {
      Taro.eventCenter.off(NOTIFY_PREFS_EVENT, reread)
    }
  }, [])

  /**
   * 冷启动补快照（#129 review P1；#89 收口会话未读那一分量）。
   *
   * 底栏在每个 Tab 页都渲染，用户可能一次都不进消息页 —— 那时没有任何人发布快照。
   * 这里在「已登录 + 本次账号还没有快照」时补一次真实数据：
   * `GET /notifications/unread-count` 与 `GET /conversations/unread-count`
   * （`hydrateUnread` 内部按账号去重，多 Tab 实例只打一次）。
   *
   * 会话未读此前无论哪条路径都来自 fixture（#89 明写的既有债），于是底栏那颗点
   * 与「是否真的还有未读」毫无关系：通知未读为 0、接口失败时它照样亮，也从不随已读
   * 熄灭。现在两项都是真值（#291 起会话未读走专用聚合端点，不再对列表首页求和），
   * 真实接口失败即「不知道」。
   */
  useEffect(() => {
    if (authStatus !== 'authed' || !userId) return
    hydrateUnread(userId, demoUnread)
  }, [authStatus, userId, demoUnread])

  useEffect(() => {
    // 未登录不显示徽标：未读数只能来自已登录账号，匿名时亮起等于在「我的」登录引导卡上
    // 展示别人的未读。
    if (authStatus !== 'authed' || !userId) {
      setBadge(null)
      return
    }
    // 未读消息 + 未读通知的合计，决定消息 tab 的数字胶囊。
    // 优先用本次账号的快照 —— 页内「进会话 / 逐条已读通知」清掉的未读，徽标同步递减。
    // 快照按账号校验：Chat 页实例被销毁（守卫 reLaunch 兜底重开整栈）时没人清快照，
    // 不带归属校验就会拿上一个账号的已读视角熄掉新账号的徽标。
    //
    // 判定走 `unreadBadgeText`（纯函数、有用例）：有分量 `null`（「不知道」：
    // 列表未就绪 / 加载失败 / 真实接口不可达）时**不下「没有未读」的结论、保持上一帧** ——
    // 否则一枚本来亮着的徽标会莫名消失，而用户其实还有未读。
    //
    // 进 `unreadBadgeText` 前先过通知偏好闸门（`gateUnreadForNotifyPrefs`）：用户在
    // 设置页关掉的类别不计入红点 —— 关掉给 `0`（明确的「不计入」），开着才透传
    // （包括 `null`，「不知道」的语义原样保留）。
    if (unread && unread.ownerId === userId) {
      const gated = gateUnreadForNotifyPrefs(unread, notifyPrefs)
      setBadge(
        unreadBadgeText({
          conversations: gated.conversations,
          notifications: gated.notifications,
          previous: badge,
        }),
      )
      return
    }
    // 快照还没到位（补请求在途）。演示构建（`TARO_APP_MOCK=1`，本地没有后端）维持 fixture 现算
    // 口径，真实构建保持上一帧 —— 等 `hydrateUnread` 的真实结果落地再决定，
    // 不能用 fixture 先亮一个数再说，也不能因为「还没到」就把已知的徽标熄掉。
    if (!demoUnread) return
    const gatedFallback = gateUnreadForNotifyPrefs(demoUnread(), notifyPrefs)
    setBadge(
      unreadBadgeText({
        conversations: gatedFallback.conversations,
        notifications: gatedFallback.notifications,
        previous: badge,
      }),
    )
  }, [authStatus, userId, unread, demoUnread, notifyPrefs, badge])

  // 两阶段提交：首帧先按共享动效的当前位置画（复用实例也一样，不依赖隐藏 WebView 上一帧），
  // 下一帧再以剩余时长滑到 `active` 槽。元素不重建，CSS 从当前计算值继续。
  useEffect(() => {
    setCapsuleX(slotX(active))
    setCapsuleMs(syncTarget.ms)
  }, [active, syncTarget])

  // 选中态同步：监听 Tab 页 onShow 广播（lib/tabbar-sync）。复用实例不重新渲染，靠广播感知「我又被显示」。
  // 广播携带实际 route 与 arrive() 的动效快照，各实例不再各自重读页面栈。
  useEffect(() => {
    const sync = (change?: TabbarRouteChange) => {
      const route = change?.route ?? currentRoute()
      const nextActive = tabKeyForRoute(route) ?? 'home'
      const motion = change?.motion
      // 同一段动效可能已经在挂载首帧消费过；onShow 广播只同步选中项，不再重播起点。
      if (motion && motion.id === lastMotionIdRef.current) {
        setActive(nextActive)
        return
      }
      lastMotionIdRef.current = motion?.id ?? null
      // 广播带的是「此刻」的位置：延迟 onShow 时不能跳回 motion.from（那是挂载瞬间的起点）。
      setCapsuleX(change?.x ?? slotX(nextActive))
      setCapsuleMs(0)
      setSyncTarget({ ms: TAB_TRANSITION_MS })
      setActive(nextActive)
    }
    // 没有首帧种子时（首次进入/直接显示），挂载后主动同步一次，避免 onShow 早于 effect 订阅时丢事件。
    if (!initialStart) sync()
    Taro.eventCenter.on(TABBAR_ROUTE_EVENT, sync)
    return () => {
      Taro.eventCenter.off(TABBAR_ROUTE_EVENT, sync)
    }
  }, [initialStart])

  const go = (item: TabItem) => {
    // 中间动作钮：优先由当前可见 Tab 页弹出「发布闲置 / 发布出租」双材质浮层；
    // 无挂载页接管或关闭租赁开关时，回退压栈打开出物页。
    if (item.kind === 'action') {
      if (RENTAL_ENTRY_ENABLED && requestPublishSheet()) return
      // 连点不叠加：跳转在途时忽略后续点击（异步 API，光靠 active 早退挡不住）。
      if (navigatingRef.current) return
      navigatingRef.current = true
      void Taro.navigateTo({ url: item.path })
        .catch(() => undefined)
        .finally(() => {
          navigatingRef.current = false
        })
      return
    }
    // 用实际页面栈判断「已在该 Tab」，不用可能滞后的 active：快速 B→A 时 active 仍停在 A，
    // 会让 A 点击被误吞，页面停在 B。
    if (item.key === tabKeyForRoute(currentRoute())) return
    // 立即导航；只有实际到达的普通 Tab 会消费动效意图。
    switchTabWithTransition(item.path)
  }

  return (
    <View className={`tabbar${modalBlocked ? ' tabbar--blocked' : ''}`}>
      {/*
        选中胶囊：半透明高光层（#686 起不再带实时背景模糊，原因见 index.scss 该规则块注释），
        位置由 `capsuleX`（当前页面路径，首次切入的实例从上一页当前位置起）驱动，
        靠 CSS transform transition 平滑滑动 —— **不再用 key 重建节点 + keyframe 重播**
        （#736：那会让新建节点先画终点、再被动画从起点回放，出现 A→B→A→B 回弹）。
        是 .tabbar 的第一个子元素 → 图标/文字（后面的兄弟）天然盖在它上面；
        `pointer-events: none` 让点击穿透到 tab。坐标保持显式 rpx。
      */}
      <View
        className={`tabbar__capsule tabbar__capsule--${active}`}
        style={{ transform: `translateX(${capsuleX}rpx)`, transitionDuration: `${capsuleMs}ms` }}
      />
      {TAB_ITEMS.map((item) => {
        const on = item.kind === 'tab' && item.key === active
        if (item.kind === 'action') {
          /**
           * 中间凸起钮是**动作**不是 Tab（#629）：点它压栈打开出物页，所以它没有选中态，
           * 也不带 `is-on` —— 出物页不在 `tabBar.list` 里，用户在那里看不到这条底栏。
           */
          return (
            <View key={item.key} className="tabbar__tab tabbar__tab--pub" onClick={() => go(item)}>
              <View
                className="tabbar__pub"
                aria-label={RENTAL_ENTRY_ENABLED ? '发布内容' : '发布闲置'}
              >
                <Image className="tabbar__plus" src={item.icon} mode="aspectFit" />
              </View>
            </View>
          )
        }
        return (
          <View
            key={item.key}
            className={`tabbar__tab${on ? ' is-on' : ''}`}
            onClick={() => go(item)}
          >
            <View className="tabbar__icon">
              <Image className="tabbar__img" src={on ? item.iconOn : item.icon} mode="aspectFit" />
              {item.key === 'chat' && badge ? (
                // 未读数字胶囊（#431 任务二）：1 位 = 正圆、2 位（含 99+）= 胶囊，
                // 形状规则见 index.scss 的 num-badge
                <View className={`tabbar__n num${badge.length > 1 ? ' is-multi' : ''}`}>
                  {badge}
                </View>
              ) : null}
            </View>
            <Text className="tabbar__label">{item.label}</Text>
          </View>
        )
      })}
    </View>
  )
}
