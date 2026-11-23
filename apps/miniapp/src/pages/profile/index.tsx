import { Image, Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { useEffect, useMemo, useRef, useState } from 'react'
import { BADGE } from '@/assets/badge'
import { BRAND } from '@/assets/brand'
import { ICONS } from '@/assets/lib-icons'
import { PROFILE_PAGE_ICONS } from '@/assets/page-illustrations/profile'
import { scanPageUrl } from '@/components/scan-tabs/tabs'
import UserAvatar from '@/components/user-avatar'
import {
  applyProfile,
  clearLocalSession,
  revokeServerSession,
  useAuth,
} from '@/features/auth/store'
import { loadProfile, type ProfileView } from '@/features/fetchers'
import { updateProfile } from '@/features/profile/api'
import { realCounts } from '@/features/profile/counts'
import { reconcileSavedSignature } from '@/features/profile/signature-cache'
import { signatureFirstLine } from '@/features/profile/signature-text'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import { cancellable } from '@/lib/cancellable'
import { readNavMetrics } from '@/lib/nav-metrics'
import { isApiError } from '@/lib/request'
import { useTabTransition } from '@/lib/use-tab-transition'
import { acceptsRefreshedProfile, isLatestLoad, isNotOlderThan, shouldRefreshOnShow } from './view'
import './index.scss'

/**
 * 「我的」页，按 3版稿（`小程序3版profile.html`）+ Owner 的口头修订落地：
 * 个人资料与四项数字同卡 → 五格交易卡 → 四条帮助与设置胶囊 → 版权行。
 *
 * - **本页没有任何吸顶元素**：不挂 `top-bar`，顶部只按胶囊栅格留出初始空档；
 * - **点头像 / 昵称进「编辑资料」页**（#86 B）：微信不开放读取头像与昵称，只能由用户
 *   在编辑页用 `chooseAvatar` / `type="nickname"` 主动选；本页自己不摆「编辑」行，
 *   扫码钮与头像同一行对齐；
 * - 数字栏（收藏 / 历史浏览 / 关注 / 愿望）只摆数字不摆图标；
 *   图标栏改为**右上角红色小圆点、圆点内显数量**（纯 --danger，不要压棕的红）。
 *
 * 数据走 `features/fetchers.ts` 的 `loadProfile()`。数字栏与圆点只在拿到
 * `GET /profile` 后按真实值渲染，拿不到就显示占位（收藏 / 足迹 / 关注显示 `—`、
 * 圆点不显示），不回退 mock（演示构建的回退口径见 fetchers `loadProfile` 的 catch）。
 *
 * **已经 Owner 确认的取舍**：
 * - 签名行**可编辑**（2026-09-20 拍板）：点击弹输入框、真实输入并保存到服务端
 *   （#179：`PATCH /profile` 的 `signature` 字段，以服务端成功为准）；只展示**首行**，
 *   过长由省略号收尾，未设置过时显示「设置个性签名」占位；
 * - 「编辑个人资料」「隐私」两行不渲染：编辑入口已挂在头像 / 昵称上（见上），
 *   隐私入口在设置页里；
 * - 稿里的「清除演示数据」行不渲染：本地没有任何演示数据存储可清。
 *
 * **退出登录**与设置页同一套两步走：先 `revokeServerSession()` 把服务端会话注销
 * （失败要告知，否则用户以为退了、会话其实还有效），再 `clearLocalSession()`
 * 广播 `anonymous`，本页随之切到未登录形态。
 *
 * 「帮助与设置」里的**意见反馈**与**关于与版本**两行已接上真实页面
 * （`pages/feedback` / `pages/about`，两者都是未定内容页面，实际内容由 zzstar 决策）；
 * 「联系客服」仍无落地页，点击按 toast 处理。
 */

/**
 * 数字栏格子（3版稿 4 格栏改纯数字）。
 *
 * `count` 为 `null` = **系统不知道**（未登录 / 还没拿到 profile / 读不到该计数），
 * 页面显示 `—`；只有真实拿到数字才显示数字。收藏（#190）、关注（#188）与足迹（本次
 * 接 `GET /me/view-history` 的 `total`，见 `fetchers.ts` 的 `loadProfile`）都已有数据源。
 */
type StatCell = {
  key: string
  label: string
  url?: string
  tab?: boolean
  count: number | null
}

/** 图标栏格子（5 格）。`count` > 0 时在右上角显示红色数量圆点（纯 --danger） */
type IconCell = {
  key: string
  label: string
  icon: string
  url?: string
  tab?: boolean
  count?: number
}

/**
 * 带输入框的弹窗（微信基础库 2.17.1+ 的 `editable`）。
 *
 * Taro 4 的 `showModal` 类型还没收这两个字段
 * （`@tarojs/taro/types/api/ui/interaction.d.ts` 的 `Option` 只有 `content`，
 * `SuccessCallbackResult` 也不回传 `content`），所以这里补一层**窄**类型桥接 ——
 * 只声明缺的那两个字段，其余仍走 Taro 的类型检查，不放松类型、也不用 `any`。
 */
type EditableModalOption = Taro.showModal.Option & {
  /** 弹窗内是否带输入框；`true` 时 `content` 是输入框初值 */
  editable: boolean
  placeholderText?: string
}
type EditableModalResult = Taro.showModal.SuccessCallbackResult & { content?: string }

function showEditableModal(option: EditableModalOption): Promise<EditableModalResult> {
  return Taro.showModal(option) as Promise<EditableModalResult>
}

/** 「帮助与设置」列表行。`url` 缺省 = 页面未落地，点击按 toast 处理 */
type Row = {
  key: string
  title: string
  icon: string
  url?: string
}

export default function Profile() {
  const [profile, setProfile] = useState<ProfileView | null>(null)
  /** 退出登录 in-flight 守卫：确认弹窗出现前快速双击，只允许走一轮注销 */
  const [loggingOut, setLoggingOut] = useState(false)

  // 标题本身随页面滚动，按同一原生胶囊栅格对齐，不新增吸顶层。
  const nav = useMemo(() => readNavMetrics(), [])
  const navHeight = nav.totalHeight
  const profileTitle = (
    <Text
      className="profile__page-title"
      style={{
        top: `${nav.statusBarHeight + nav.capsuleGap}px`,
        lineHeight: `${nav.capsuleHeight}px`,
      }}
    >
      我的
    </Text>
  )

  /**
   * 切走时暂停页头动效。tab 页常驻不销毁 —— `useDidShow`/`useDidHide` 只是切显隐，
   * 页面藏起来后 `heroGlow`(opacity) 与 `heroSweep`(transform) 仍按帧推进，白占合成器。
   * 加一个 class 让 WXSS 把 `animation-play-state` 置 paused，从当前帧冻结、回来继续跑
   * （规则见 index.scss）。真机上的停帧与衔接观感未实测，见 PR #624 的取证记录。
   */
  const [pageHidden, setPageHidden] = useState(false)
  useDidShow(() => setPageHidden(false))
  useDidHide(() => setPageHidden(true))
  const pageClass = pageHidden ? 'profile profile--anim-paused' : 'profile'

  const { status: authStatus, user: authUser } = useAuth()
  /** 只有**确定**未登录才显示登录引导（`unknown` = 冷启动 `GET /me` 还没回来） */
  const anonymous = authStatus === 'anonymous'

  /**
   * 在途取数的**序号**：换号（登录态 effect 重跑）与卸载各前进一次，让上一账号 /
   * 上一轮的响应在落地前就被判过期。见下方 `useDidShow` 的返回刷新。
   */
  const loadSeqRef = useRef(0)

  /**
   * 当前展示的 `profile` 快照出自哪一次取数（序号见上）。
   *
   * 首屏那一次（登录态 effect）与返回刷新（`useDidShow`）是**两条**请求：首屏请求更早发出，
   * 弱网下却可能**更晚**返回 —— 若不加这层，它会把返回刷新刚拿到的更新快照覆盖回旧值，
   * 等于「丢掉了这次刷新」。落地前比一次序号即可。
   *
   * 这层不会把「刷新失败」误判成「没有数据」：刷新失败时不会写 `shownSeqRef`，
   * 更早发出的首屏响应仍然可以落地。
   */
  const shownSeqRef = useRef(0)

  /**
   * 拿到真实登录态后才打 `GET /profile`。
   *
   * 依赖 `authUser?.id` 而不是只有 `authStatus`：换账号是 `authed → authed`，
   * 只看状态不会重拉，页面上会短暂留着上一个账号的数据。
   *
   * **两处防串号，缺一不可**（独立审查的 P1：跨账号 stale write）：
   * 1. effect 开头先 `setProfile(null)` —— 否则 `authed(A) → authed(B)` 之间，
   *    渲染用的 `profile?.user ?? authUser` 里还挂着 A 的那份 `profile`；
   * 2. 取数包成 `cancellable`（cleanup 里取消）—— 换账号 / 退出时，上一轮请求的响应必须丢弃。
   *    只比对「响应的 user.id === 发请求时的 user.id」**不够**：那只证明响应属于当时的用户，
   *    不能证明现在登录的还是同一个人 —— A 的响应在 B 登录之后回来时，上面那条同样成立，
   *    于是 B 会短暂看到 A 的昵称、商品、愿望和统计。
   *
   * `loadSeqRef` 在这里一并前进：`useDidShow` 的返回刷新走的是**另一条**请求，
   * 不在这个 effect 的 `cancellable` 生命周期里，换号时必须靠序号把它作废。
   */
  useEffect(() => {
    loadSeqRef.current += 1
    const seq = loadSeqRef.current
    setProfile(null)
    if (authStatus !== 'authed' || !authUser) return

    const forUserId = authUser.id
    const load = cancellable(
      () => loadProfile(),
      // 第二处防串号之外再比一次 `shownSeqRef`：返回刷新若已经拿到并展示了更新的快照，
      // 这一次更早发出的响应就不许再落地（详见 `shownSeqRef` 的说明）。
      (next) =>
        next !== null && next.user.id === forUserId && isNotOlderThan(seq, shownSeqRef.current),
    )
    void load.promise.then((next) => {
      if (!next) return
      shownSeqRef.current = seq
      setProfile(next)
    })

    return load.cancel
  }, [authStatus, authUser])

  /** 卸载：在途的返回刷新不得再写状态（Tab 页实例常驻，但热重载 / 内存回收仍会卸载） */
  useEffect(
    () => () => {
      loadSeqRef.current += 1
    },
    [],
  )

  /**
   * 返回本页时重拉统计与资料（#170 D）。
   *
   * 本页是 Tab 页，切走再切回**不会重新挂载**，所以「认证 / 改昵称 / 上架 / 下单之后
   * 回到我的」拿到的是上次拉取的快照：认证完仍写「未认证」、改了昵称仍是旧昵称、
   * 上架商品后「在售」红点不动。`useDidShow` 在每次显示时补一次重拉。
   *
   * 四个约束：
   * - **首次 show 让渡**给上面的登录态 effect（那一次时点更准，且冷启动 `unknown`
   *   时本页不该发受限请求），不跳过就会一进页双发；
   * - **静默刷新**：不清 `profile`、不闪 `—`，新快照到了直接换；
   * - **失败保留旧数据**：`acceptsRefreshedProfile` 对 `null` 返回 false，一次弱网
   *   不会把刚看到的统计翻成未知；
   * - **迟到作废**：序号或账号对不上就丢弃（换号 / 退出 / 卸载后到达的响应）。
   *
   * 登录回跳时会与登录态 effect 各打一次 `GET /profile`（同一个账号、幂等 GET），
   * 与 `pages/match`、`pages/orders-buy` 的同一手法保持一致，不额外加去重状态。
   */
  const skipFirstShowRef = useRef(true)
  const authedRef = useRef(false)
  const userIdRef = useRef<string | null>(authUser?.id ?? null)
  authedRef.current = authStatus === 'authed'
  userIdRef.current = authUser?.id ?? null
  // 底栏选中态的真源是页面路径：本页 onShow 时广播一次（见 lib/tabbar-sync）
  const tabContentClass = useTabTransition()
  useDidShow(() => {
    const firstShow = skipFirstShowRef.current
    skipFirstShowRef.current = false
    const currentUserId = userIdRef.current
    if (
      !shouldRefreshOnShow({
        firstShow,
        authed: authedRef.current,
        userId: currentUserId,
      }) ||
      // 与 `canLoad` 里的 `userId !== null` 重复，但这里是**类型收窄**所必需：
      // 下面要把 `currentUserId` 当 `string` 传给 `acceptsRefreshedProfile` / `forUserId`。
      currentUserId === null
    ) {
      return
    }
    const seq = loadSeqRef.current + 1
    loadSeqRef.current = seq
    const forUserId = currentUserId
    void loadProfile().then((next) => {
      if (!isLatestLoad(seq, loadSeqRef.current)) return
      if (!acceptsRefreshedProfile(next, forUserId, userIdRef.current)) return
      // 记账：这一份快照已经展示，比它更早发出的响应（首屏那一次）不得再覆盖它。
      shownSeqRef.current = seq
      setProfile(next)
    })
  })

  /**
   * 只使用**真实数据**，不回退 mock（演示构建的回退口径见 fetchers）。
   *
   * 统计与资料在每次显示时由上面的 `useDidShow` 静默重拉（#170 D），
   * 「发布 / 认证 / 改昵称 / 上下架之后回到我的」看到的是服务端的最新值。
   */
  const user = profile?.user ?? authUser
  /**
   * 三个来自真接口的计数（`null` = 还没拿到 / 请求失败）。折叠成 0 就等于把
   * 「未知」说成「你有 0 条」，见 `@/features/profile/counts` 的口径说明。
   */
  const counts = realCounts(profile)

  const verified = user?.authStatus === 'VERIFIED'

  /**
   * 个性签名（#179）：服务端真值为准（`Me.signature`，PATCH 响应 / GET /profile 同源）。
   *
   * `savedSig` 只做**本次会话内保存成功后的即时反馈**（免等下一次 /profile 轮询）：
   * 按账号 id 分键，换账号后旧保存值自动失效（forUser 不匹配 → 落回服务端数据），
   * 旧账号的成功/失败不会污染新账号 —— 与 `loadProfile` 的 cancellable 防串号同一取向。
   *
   * 签名现在有**两个写入者**（本页内联弹窗 + 编辑资料页）：后者保存成功只广播 store，
   * 所以 store 一变就要调和一次（见下方 effect 与 `features/profile/signature-cache`），
   * 否则缓存会永久压住新签名，弹窗还会把旧值原样写回服务端。
   */
  const [savedSig, setSavedSig] = useState<{ forUser: string | null; text: string | null }>(() => ({
    forUser: null,
    text: null,
  }))
  const userId = user?.id ?? null
  const signature = savedSig.forUser === userId ? savedSig.text : (user?.signature ?? null)

  useEffect(() => {
    if (!authUser) return
    setSavedSig((prev) => reconcileSavedSignature(prev, authUser))
  }, [authUser])

  /**
   * 编辑签名：弹输入框 → `PATCH /profile`（服务端成功为准，失败可重试、不先宣称成功）；
   * 空输入 = 清空（服务端归一化为 null）。响应回来时若已换号/退出（userIdRef 变了），
   * 不应用结果、不弹成功 —— 旧账号的写入任务就此作废。
   */
  const editSignature = () => {
    if (!userId) return
    const ownerId = userId
    void (async () => {
      let res: EditableModalResult
      try {
        res = await showEditableModal({
          title: '个性签名',
          editable: true,
          placeholderText: '设置个性签名',
          content: signature ?? '',
          confirmText: '保存',
          cancelText: '取消',
        })
      } catch (error) {
        // 老 Android 上「点取消 / 点蒙层」走的是 fail 回调（Taro 把 showModal 包成
        // reject），不是 cancel 分支；页面卸载 / 重复点击同理。一律按「没保存」处理，
        // 只留痕不打扰用户（真机上 showModal 一定存在，这里不会是「功能不可用」）。
        console.debug('[miniapp] 个性签名弹窗未完成，按未保存处理', error)
        return
      }
      if (!res.confirm) return
      // 不支持 `editable` 的基础库会忽略该参数：弹窗没有输入框，也**不回传 content**。
      // 不能把「平台没给内容」当成「用户清空了」（那会静默删掉已设置的签名）
      if (typeof res.content !== 'string') {
        toast('当前微信版本不支持编辑个性签名')
        return
      }
      try {
        const updated = await updateProfile({ signature: res.content })
        // 已换号 / 已退出：这次写入任务作废，结果不属于当前页面身份
        if (userIdRef.current !== ownerId) return
        setSavedSig({ forUser: ownerId, text: updated.signature })
        // store 里的 `Me.signature` 也同步掉：编辑资料页（pages/profile-edit）的
        // 初值读的是 store，不同步的话它会展示保存前的旧签名
        applyProfile(ownerId, { signature: updated.signature })
        toast('已保存')
      } catch (error) {
        if (userIdRef.current !== ownerId) return
        // 服务端错误信封的 message 可读（如「请求参数不合法」），但未必定位到字段；
        // 其余（网络等）按通用失败提示 —— 都可重试
        toast(isApiError(error) ? error.message : '保存失败，请重试')
      }
    })()
  }

  const toast = (title: string) => {
    void Taro.showToast({ title, icon: 'none' })
  }

  /**
   * 复制 UID（#703）：`setClipboardData` 只写不读（隐私口径见 `features/legal/privacy.ts`）。
   *
   * 微信复制成功时自己会弹「内容已复制」，这里按 Issue #703 定的文案口径再给一次
   * 「UID 已复制」；失败必须说出来 —— 静默失败等于让用户拿着空剪贴板离开。
   */
  const copyUid = async (uid: string) => {
    try {
      await Taro.setClipboardData({ data: uid })
      toast('UID 已复制')
    } catch (error) {
      console.warn('[miniapp] 复制 UID 失败', error)
      toast('复制失败')
    }
  }

  /** 格子 / 行的统一去向：有 url 就跳（区分 tab 页），没有就是页面未落地 */
  const go = (label: string, url?: string, tab?: boolean) => {
    if (!url) {
      toast(`${label}待接入`)
      return
    }
    if (tab) {
      void Taro.switchTab({ url })
      return
    }
    void Taro.navigateTo({ url })
  }

  /** 认证胶囊：进校园认证页（已认证看状态，未认证去认证） */
  const openVerify = () => void Taro.navigateTo({ url: '/pkg-auth/pages/verify/index' })

  /** 头像 / 昵称：进编辑资料页（#86 B） */
  const openEditProfile = () => void Taro.navigateTo({ url: '/pkg-auth/pages/profile-edit/index' })

  /**
   * 「主页」钮（#578）：进**自己的公开主页**，看别人眼里的自己。
   *
   * 与头像 / 昵称那条「编辑资料」（#86 B）**并存、不顶替** —— 那两处仍是编辑资料，
   * 这里只多一枚独立入口，所以放在头部右侧、与扫码钮同一行的动作区，而不是把头像 /
   * 昵称的点击改去主页。
   *
   * 目标是公开页 `pkg-browse/pages/user`（`GET /users/:userId/public` 匿名可读），
   * 页内 `isSelf` 会认出本人并补「这是你的公开主页」提示，因此后端 / 契约零改动。
   * 未登录态不渲染这枚钮：匿名分支连整个头部都不渲染（见下方 `anonymous` 分支）。
   */
  const openMyProfile = () => {
    const uid = user?.id
    if (!uid) return
    void Taro.navigateTo({ url: `/pkg-browse/pages/user/index?id=${encodeURIComponent(uid)}` })
  }

  /** 退出登录：确认后先注销服务端会话、再清本地（顺序说明见文件头） */
  const onLogout = () => {
    if (loggingOut) return
    setLoggingOut(true)
    void (async () => {
      try {
        const confirmed = await Taro.showModal({
          title: '退出登录？',
          content: '退出后需要重新登录才能继续使用鱼小应。',
          cancelText: '取消',
          confirmText: '退出登录',
        })
        if (!confirmed.confirm) return
        const serverRevoked = await revokeServerSession()
        if (!serverRevoked) {
          await Taro.showModal({
            title: '已在本机退出',
            content: '服务器没有响应，登录会话可能仍然有效。联网后建议再退出一次。',
            showCancel: false,
            confirmText: '知道了',
          })
        }
        clearLocalSession()
      } finally {
        setLoggingOut(false)
      }
    })()
  }

  /**
   * 数字栏（Owner 修订：只摆数字不摆图标）。
   *
   * **`null` = 系统不知道 → 显示 `—`**，四格一律同口径：收藏自 #190 起与「我的收藏」
   * 列表同源（`GET /me/favorites` 的全量 total，读不到仍是 `null`）；足迹自本次起与
   * 「历史浏览」列表同源（`GET /me/view-history` 的 `total`，只取 `limit=1`，读不到
   * 仍是 `null`）；关注自 #188 起取 `stats.followingCount`
   * （与「我的关注」列表同表同向）；愿望数来自 `stats.activeWishes`，但
   * **没拿到 profile 时也是 `null` 而不是 0**（`realCounts` 的未知态口径）。
   */
  const STAT_CELLS: StatCell[] = [
    {
      key: 'favorites',
      label: '我的收藏',
      url: '/pkg-browse/pages/favorites/index',
      count: profile?.favoritesCount ?? null,
    },
    {
      key: 'history',
      label: '历史浏览',
      url: '/pkg-browse/pages/history/index',
      count: profile?.historyCount ?? null,
    },
    {
      key: 'follow',
      label: '我的关注',
      url: '/pkg-browse/pages/following/index',
      count: profile?.followCount ?? null,
    },
    {
      key: 'wish',
      label: '我的愿望',
      url: '/pages/wish/index',
      tab: true,
      count: counts.activeWishes,
    },
  ]

  /**
   * 图标栏（Owner 修订：右上角红色小圆点内显数量，纯 --danger）。
   * 圆点等价于原数字角标的「有内容」信号：在售 = activeListings，> 0 才显示。
   * #431 任务二起「卖出」「买入」也挂徽标：各自视角的待面交（PENDING_MEETUP）笔数
   * （与对应订单页的「待面交」筛选同口径）；「评价 / 举报」仍没有数据源，不出点
   * （原「全部订单」格已由「举报」接替，`orderCount` 因此不再有消费者，
   * 见 `features/profile/counts`）。
   *
   * `count` 为 `undefined` = **不知道** → 不出点：点表示「这里有东西」，
   * 未知时既不该凭空出点（假消息），也不该显示 0（那是「确实没有」，同样是假话）。
   * 只有成功拿到 profile 才把真实数字交给圆点去判断。
   */
  const TRADE_CELLS: IconCell[] = [
    {
      key: 'onsale',
      label: '在售',
      icon: PROFILE_PAGE_ICONS.onsale,
      url: '/pkg-browse/pages/mylist/index',
      count: counts.activeListings ?? undefined,
    },
    // 订单页已按视角拆成两页：卖出 / 买入 各落对应那页（原「全部订单」格已由「我的举报」接替，
    // 订单仍可经 卖出 / 买入 两格到达）
    {
      key: 'sold',
      label: '卖出',
      icon: PROFILE_PAGE_ICONS.sold,
      url: '/pkg-trade/pages/orders-sell/index',
      count: counts.pendingMeetupSell ?? undefined,
    },
    {
      key: 'bought',
      label: '买入',
      icon: PROFILE_PAGE_ICONS.bought,
      url: '/pkg-trade/pages/orders-buy/index',
      count: counts.pendingMeetupBuy ?? undefined,
    },
    // 「评价」= 我发过的评论（商品留言 + 交易评价）。该页没有聚合端点：
    // 真实构建下是空态 + 缺口说明，见 pages/comments 的文件头。
    {
      key: 'review',
      label: '评价',
      icon: PROFILE_PAGE_ICONS.review,
      url: '/pkg-browse/pages/comments/index',
    },
    // #252：举报（Owner 2026-09-26：取代「全部订单」格、五列排最后、盾牌图标；
    // 图标与格子家族同一画法（entry-*：品牌蓝加粗描边 + 浅色错位填充）。提交入口在商品详情 / 他人主页；真实构建下列表是缺口空态
    // （举报后端未上线），见 pages/my-reports 的文件头。
    {
      key: 'reports',
      label: '举报',
      icon: PROFILE_PAGE_ICONS.reports,
      url: '/pkg-trade/pages/my-reports/index',
    },
  ]

  /**
   * 帮助与设置。Owner 修订：去掉「编辑个人资料」（头像昵称跟随微信，本页可编辑的
   * 只有个性签名）与「隐私」（入口在设置页里）两行。
   */
  const SETTING_ROWS: Row[] = [
    {
      key: 'settings',
      title: '设置',
      icon: ICONS.settingsMuted,
      url: '/pkg-auth/pages/settings/index',
    },
    {
      key: 'feedback',
      title: '意见反馈',
      icon: ICONS.feedbackMuted,
      url: '/pkg-legal/pages/feedback/index',
    },
    { key: 'service', title: '联系客服', icon: ICONS.headsetMuted },
    {
      key: 'about',
      title: '关于与版本',
      icon: ICONS.infoMuted,
      url: '/pkg-legal/pages/about/index',
    },
  ]

  /** 帮助入口按原顺序保留；退出登录只在登录态出现。 */
  const settingsPanel = (withLogout: boolean) => (
    <View className="profile__settings">
      <View className="profile__sec-label">帮助与设置</View>
      <View className="profile__list">
        {SETTING_ROWS.map((row) => (
          <View key={row.key} className="profile__row-item" onClick={() => go(row.title, row.url)}>
            <Image className="profile__row-ic" src={row.icon} mode="aspectFit" />
            <Text className="profile__row-title">{row.title}</Text>
            <Image className="profile__row-chev" src={ICONS.chevronRightMuted} mode="aspectFit" />
          </View>
        ))}
      </View>
      {withLogout ? (
        <View className="profile__logout" onClick={onLogout}>
          <Text>退出登录</Text>
        </View>
      ) : null}
    </View>
  )

  /** 版权行：在卡片外面（Owner 指定的组合 logo：鱼形标 + 鱼小应 YUXIAOYING） */
  const footer = (
    <View className="profile__footer">
      <Image className="profile__footer-logo" src={BRAND.lockup} mode="aspectFit" />
      <Text className="profile__footer-copy">©2026 鱼小应，版权所有</Text>
    </View>
  )

  /**
   * 未登录：只给登录引导 + 帮助与设置。数字栏 / 图标栏不渲染 —— 这一屏的任务是
   * 把用户送去登录，摆一排大多不可用的入口只会稀释登录引导。
   */
  if (anonymous) {
    return (
      <View className={pageClass}>
        <View className="profile__hero-bg" />
        {profileTitle}
        <View
          className={`profile__body ${tabContentClass}`}
          style={{ paddingTop: `${navHeight + 8}px` }}
        >
          <View className="profile__card profile__guest">
            <View className="profile__guest-av">
              <Image className="profile__guest-ic" src={ICONS.userFg} mode="aspectFit" />
            </View>
            <Text className="profile__guest-title">你还没有登录</Text>
            <Text className="profile__guest-text">
              登录后可以发布闲置、发起交易、查看消息与订单。
            </Text>
            <View
              className="profile__guest-btn"
              onClick={() => void Taro.navigateTo({ url: '/pkg-auth/pages/login/index' })}
            >
              {/* 登录页只剩微信一条路，没有「注册」这个独立动作可点了（#198 审查 P2-2） */}
              <Text>去登录</Text>
            </View>
          </View>
          {settingsPanel(false)}
          {footer}
        </View>
      </View>
    )
  }

  /**
   * 本地有会话、但 `GET /me` 还没回来：给一个最小占位。
   *
   * 不能落到下面的「已登录」布局 —— 那一层的身份在 `authUser` 为空时会退回
   * 演示账号，等于把一个陌生人显示成当前用户。等 store 广播后再渲染。
   */
  if (authStatus === 'unknown') {
    return (
      <View className={pageClass}>
        <View className="profile__hero-bg" />
        {profileTitle}
        <View
          className={`profile__body ${tabContentClass}`}
          style={{ paddingTop: `${navHeight + 8}px` }}
        >
          <View className="profile__card profile__guest">
            <Text className="profile__guest-text">正在恢复登录状态…</Text>
          </View>
        </View>
      </View>
    )
  }

  // 到这一步 `status === 'authed'`（anonymous / unknown 已在上面两个分支返回），
  // `authUser` 必然存在；这里只把类型收窄，并给「已登录但 /me 抖动」兜个底。
  if (!user) return null

  /** 签名展示文本：只取首行；空 = 没设置过（或已清空），渲染占位文案 */
  const sigText = signature ? signatureFirstLine(signature) : ''

  const renderStatCell = (cell: StatCell) => (
    <View
      key={cell.key}
      className="profile__cell"
      onClick={() => go(cell.label, cell.url, cell.tab)}
    >
      {/* `null` = 系统不知道（没有端点 / 还没拿到），显示 `—` 而不是 0 */}
      <Text className="profile__cell-num num">{cell.count ?? '—'}</Text>
      <Text className="profile__cell-label">{cell.label}</Text>
    </View>
  )

  const renderIconCell = (cell: IconCell) => (
    <View
      key={cell.key}
      className="profile__cell"
      onClick={() => go(cell.label, cell.url, cell.tab)}
    >
      <View className="profile__cell-tile">
        <Image className="profile__cell-ic" src={cell.icon} mode="aspectFit" />
        {cell.count && cell.count > 0 ? (
          // 单数字（≤9）= 正圆；两位数与 99+ = 胶囊（#431 任务一），形状类跟着值分档
          <View className={`profile__cell-dot num${cell.count > 9 ? ' is-multi' : ''}`}>
            {cell.count > 99 ? '99+' : cell.count}
          </View>
        ) : null}
      </View>
      <Text className="profile__cell-label">{cell.label}</Text>
    </View>
  )

  return (
    <View className={pageClass}>
      <View className="profile__hero-bg" />
      {profileTitle}

      <View
        className={`profile__body ${tabContentClass}`}
        style={{ paddingTop: `${navHeight + 8}px` }}
      >
        {/* 个人头部：头像 / 昵称 + 认证胶囊 / 签名 / 扫码（与头像同行对齐）。
            头像与昵称都是「编辑资料」入口（#86 B）：微信不开放读取头像昵称，
            只能由用户在编辑页主动选，所以这里既没有单独的「编辑」行也不显示假头像 */}
        <View className="profile__panel profile__identity">
          <View className="profile__head">
            {/* 契约 `MeSchema.avatarUrl` 可为 null：空就画统一默认头像，不拿别人的头像顶上 */}
            <UserAvatar
              className="profile__avatar"
              src={user.avatarUrl}
              onClick={openEditProfile}
            />
            <View className="profile__info">
              <View className="profile__name-row">
                <Text className="profile__name" onClick={openEditProfile}>
                  {user.nickname}
                </Text>
                {/* 昵称可点的提示：与头像同一个入口 */}
                <Image
                  className="profile__name-chev"
                  src={ICONS.chevronRightMuted}
                  mode="aspectFit"
                  onClick={openEditProfile}
                />
              </View>
              {/* 认证状态本身就是入口：已认证进认证页看状态，未认证去认证（#534）。
                Owner 选型：已认证用设计稿的「认证」3D 徽章整图，**放在昵称下方单独一行**
                （`profile__info` 是纵向块布局，所以这里不放进 `profile__name-row`）；
                未认证仍是文字胶囊引导。 */}
              {verified ? (
                <Image
                  className="profile__auth-badge"
                  src={BADGE.verified}
                  mode="aspectFit"
                  onClick={openVerify}
                />
              ) : (
                <View className="profile__auth" onClick={openVerify}>
                  <Text className="profile__auth-txt">未认证，前往认证</Text>
                  <Image
                    className="profile__auth-arrow"
                    src={ICONS.chevronRightMuted}
                    mode="aspectFit"
                  />
                </View>
              )}
              {/* UID（#703）：人类可读标识，格式严格 `UID 1234567890`（前缀 + 一个空格 +
                10 位、不分组），整行可点复制。位置在**昵称 / 认证徽章之后**：#534 定的
                「徽章紧贴昵称下方」不动，与「他人主页」的「昵称（含徽章）→ UID」层级一致。
                数据来自 `Me.uid`（`useAuth()` 的 authUser / `loadProfile()` 同源），
                字号与颜色沿用本页次级文本（同签名行那一档 token）。 */}
              <View
                className="profile__uid"
                aria-role="button"
                aria-label={`UID ${user.uid}，点击复制`}
                onClick={() => void copyUid(user.uid)}
              >
                <Text className="profile__uid-txt">UID {user.uid}</Text>
              </View>
              {/* 签名行（3版稿 .psig）：**点击可编辑**，真值在服务端（`PATCH /profile` 的
                `signature` 字段），本页弹窗保存成功后即时回显。
                只展示**首行** —— 多行输入的其余行不显示，过长由 CSS 省略号收尾；
                没设置过渲染占位文案（`.is-ph`）。
                ⚠️ 他人视角的用户主页（页面尚未落地）要按同一口径只显首行，并额外给一个
                「点击展开全部」的入口；该页后续再改，这里先留提示 —— 本页**不加**展开 */}
              <View className="profile__sig" onClick={editSignature}>
                <Image className="profile__sig-ic" src={ICONS.editBrand} mode="aspectFit" />
                <Text className={`profile__sig-txt${sigText ? '' : ' is-ph'}`}>
                  {sigText || '设置个性签名'}
                </Text>
              </View>
            </View>
            {/* 主页（#578）：进自己的公开主页（`pkg-browse/pages/user?id=<自己>`）。
              与头像 / 昵称的「编辑资料」语义不重叠（那两处仍是 #86 B 的编辑入口），
              所以这里是**并列的一枚独立按钮**；图标用 `userFg`（人形 = 个人主页），
              刻意不用 house 字形 —— TabBar 的「首页」就是这个字形，摆在头部会被读成
              「回首页」。 */}
            <View className="profile__homebtn" onClick={openMyProfile}>
              <Image className="profile__homebtn-ic" src={ICONS.userFg} mode="aspectFit" />
              <Text>主页</Text>
            </View>
            {/* 扫码：与头像同一行对齐（撑满头像高度让图标与头像同心），直通扫码页 */}
            <View
              className="profile__scanbtn"
              onClick={() => void Taro.navigateTo({ url: scanPageUrl('scan') })}
            >
              <Image className="profile__scanbtn-ic" src={ICONS.scanBrand} mode="aspectFit" />
              <Text>扫码</Text>
            </View>
          </View>
          {/* 资料与四项数字同卡；保留原有真实数据和跳转。 */}
          <View className="profile__panel--stats">
            <View className="profile__grid profile__grid--4">{STAT_CELLS.map(renderStatCell)}</View>
          </View>
        </View>

        <View className="profile__sec-label">我的交易</View>
        <View className="profile__panel profile__panel--trade">
          <View className="profile__grid profile__grid--5">{TRADE_CELLS.map(renderIconCell)}</View>
          {RENTAL_ENTRY_ENABLED ? (
            <View
              className="profile__row-item"
              onClick={() => go('我的出租', '/pkg-rental/pages/rental-mine/index')}
            >
              <Image className="profile__row-ic" src={PROFILE_PAGE_ICONS.onsale} mode="aspectFit" />
              <Text className="profile__row-title">我的出租</Text>
              <Image className="profile__row-chev" src={ICONS.chevronRightMuted} mode="aspectFit" />
            </View>
          ) : null}
          <View
            className="profile__row-item"
            onClick={() => go('租赁订单', '/pkg-rental/pages/rental-orders/index')}
          >
            <Image className="profile__row-ic" src={PROFILE_PAGE_ICONS.bought} mode="aspectFit" />
            <Text className="profile__row-title">租赁订单</Text>
            <Image className="profile__row-chev" src={ICONS.chevronRightMuted} mode="aspectFit" />
          </View>
        </View>

        {settingsPanel(true)}

        {footer}
      </View>
    </View>
  )
}
