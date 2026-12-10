import type { TransactionDto } from '@fish/contracts/transactions/schema'
import { Camera, Image, Input, Text, View } from '@tarojs/components'
import Taro, { useDidShow, useRouter } from '@tarojs/taro'
import { useMemo, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import ScanTabs from '@/components/scan-tabs'
import { parseScanEntry, type ScanTabKey } from '@/components/scan-tabs/tabs'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { LOGIN_PAGE } from '@/features/auth/guard'
import { authSnapshot, bootstrapAuth, useAuth } from '@/features/auth/store'
import { loadOrders } from '@/features/fetchers'
import { type FailureKind, failureCopy } from '@/features/load-failure'
import type { OrderCardView } from '@/features/transaction/adapt'
import { confirmTransaction } from '@/features/transaction/api'
import {
  classifyConfirmFailure,
  MEETUP_CONFIRM_ACTION,
  MEETUP_CONFIRM_FAILED,
  meetupCodeInputError,
  meetupRedeemFailure,
  nextConfirmPending,
  normalizeMeetupCode,
} from '@/features/transaction/meetup-code'
import { consumeMeetupCode } from '@/features/transaction/meetup-verify'
import type { PickedPhoto } from '@/features/upload/api'
import { pickPhotoOfSource, readFileSize } from '@/features/upload/api'
import { isChooseMediaCancel } from '@/features/upload/choose-error'
import { visualSearchErrorMessage } from '@/features/visual-search/api'
import { submitVisualQuery } from '@/features/visual-search/start'
import { formatAmount } from '@/lib/money'
import { backButtonGeometry, readNavMetrics } from '@/lib/nav-metrics'
import { isApiError } from '@/lib/request'
import { type ScanFailure, scanBlockedBy, scanBlockedLater, scanOutcome } from './outcome'
import { decodeCanvasSize, decodeQrPixels } from './qr-decode'
import {
  nextTicket,
  type OverlayTicket,
  ordersForViewer,
  overlayReply,
  redeemableOrders,
  TRADE_CODE_CONFIRM_TERMINAL,
  TRADE_CODE_NEEDS_CONFIRM,
  TRADE_CODE_STAGE_TEXT,
  tradeCodeDoneText,
  tradeCodeFailureMessage,
  tradeCodeStage,
} from './trade-code'
import './index.scss'

/**
 * 扫码页（#583）：**一个页面**、底部两段 tab「扫一扫 / 拍图搜」页内切换。
 *
 * ```text
 * ?tab=scan（缺省）  <Camera mode="scanCode">  对准交易码自动识别 / 相册里选一张交易码截图
 *                    → scanOutcome(rawValue)：只认鱼小应的交易码 → 面交页核销
 * ?tab=photo         <Camera mode="normal">    快门 / 相册 / 聊天记录 → 整图上传 → 识图结果页
 * ```
 *
 * 切 tab 换 Camera 的 key 整体重挂：`mode` 在同一个相机实例上切换不保证生效。
 *
 * **实现约定（沿用 #114 / #536）**
 * - `onScanCode` 对准期间会**连续触发**：`processingRef` 做本地锁，发起导航 / 弹失败面板即上锁，
 *   页面重新显示或「重新扫」时解锁。导航失败同样解锁，但把这枚码记入 5s 冷却
 *   （否则「失败 → 解锁 → 再扫同一枚」形成重试风暴）。
 * - `cameraEpoch` 作 key：页面 hide→show（下游页 / 相册 / 设置页回来）与 `onStop` 都换号重挂，
 *   规避部分 iOS 机型回前台后预览黑屏 / 冻结。
 * - 相机不可用（权限被拒 / 无相机 / 被占用）**不弹阻断弹窗**：取景层换成纯黑 + 居中说明 +
 *   「去设置」，底部 tab 与相册等入口照常可用。拒绝的判据优先取 `getSetting` 的确定性结果，
 *   `onError` 只做兜底。
 * - 「输入 6 位码」**始终**在扫一扫的操作条里（相机不可用时也在，不依赖 `from=meetup`）。
 *   6 位码只能在某笔订单的上下文里核销（服务端要 `transactionId`），所以点了先开**页内浮层**：
 *   列本人「待面交」的买入订单 → 选一笔 → 输 6 位码 → 核销（#674，判断逻辑见 `./trade-code`）。
 *   从面交页进来（`from=meetup`）保留旧行为：直接返回那页，那里已经知道是哪一单。
 */

/** 「扫码没成功」面板的两种原因（Owner 拍板：只留这两条） */
const FAILURES: Record<ScanFailure, { title: string; desc: string }> = {
  invalid: {
    title: '这不是鱼小应的交易码',
    desc: '扫到的是其他二维码。请扫对方「交易码」页面上的那个。',
  },
  'no-qr': {
    title: '图里没找到二维码',
    desc: '换一张清晰、完整包含交易码的截图再试。',
  },
}

/** onScanCode 事件 detail（weapp 的识别结果在 result 字段） */
type ScanCodeDetail = { result?: string }

/** 导航失败 / 判无效后，同一枚二维码的自动重试冷却时间 */
const SCAN_RETRY_COOLDOWN_MS = 5000

/**
 * 交易码浮层的 6 个输入格子：位置即身份，模块级生成稳定 id
 * （口径同面交页的 `INPUT_CELLS`，不拿渲染下标当 key）。
 */
const CODE_CELLS = [0, 1, 2, 3, 4, 5].map((index) => ({ id: `scan-code-cell-${index}`, index }))

export default function Scan() {
  const router = useRouter<Record<string, string | undefined>>()
  /** 进页参数：初始 tab 与「是否从面交页进来」。进页时定下，之后不变 */
  const entry = useMemo(
    () => parseScanEntry({ tab: router.params.tab, from: router.params.from }),
    [router.params],
  )

  const [tab, setTab] = useState<ScanTabKey>(entry.tab)
  /** 相机是否可用（不可用时只出说明，不阻断操作） */
  const [cameraOn, setCameraOn] = useState(true)
  /** 相机实例序号：与 tab 一起作 key，换号即整体重挂 */
  const [cameraEpoch, setCameraEpoch] = useState(0)
  /** 「扫码没成功」面板当前的原因；`null` = 取景态 */
  const [failure, setFailure] = useState<ScanFailure | null>(null)
  /** 相册识码 / 拍图上传在途：底部按钮防连点（原生面板是模态的，后续腿不是） */
  const [busy, setBusy] = useState(false)

  /** 登录态：浮层要区分「还没解析完 / 未登录 / 已登录」，订阅 store 而不是自己查一次 */
  const auth = useAuth()

  /** 交易码浮层开没开 */
  const [codeOpen, setCodeOpen] = useState(false)
  /** 可选订单（已按 `isRedeemableOrder` 过滤） */
  const [codeOrders, setCodeOrders] = useState<OrderCardView[]>([])
  /** 这批订单读的是**谁的**：换账号后旧列表不能再显示（审查 1） */
  const [codeOrdersOwner, setCodeOrdersOwner] = useState<string | null>(null)
  const [codeLoading, setCodeLoading] = useState(false)
  /** 订单读取失败的原因（文案复用 `failureCopy`，不在这里造字面量） */
  const [codeFailed, setCodeFailed] = useState<FailureKind | null>(null)
  /**
   * 选中并已（尝试）核销的那笔订单；`null` = 还在选单屏。
   *
   * 存整条而不是 id：核销成功后这笔单就离开「待面交」列表了，重读之后按 id 再也找不回来，
   * 而「待确认 / 已完成」两屏还要靠它说明是哪一单、并向哪个 id 发 confirm（审查 5）。
   */
  const [pickedOrder, setPickedOrder] = useState<OrderCardView | null>(null)
  const [codeDigits, setCodeDigits] = useState('')
  /** 行内错误：格式（本地校验）与后端失败都落这一处 */
  const [codeInputError, setCodeInputError] = useState<string | null>(null)
  const [codeError, setCodeError] = useState<string | null>(null)
  const [codeSubmitting, setCodeSubmitting] = useState(false)
  /** 码已核销、面交确认还没落定（confirm 失败待重试）：浮层切「待确认」屏 */
  const [codeConfirmPending, setCodeConfirmPending] = useState(false)
  /** 核销成功后的交易（`null` = 没成功）；用来定成功屏文案 */
  const [codeDone, setCodeDone] = useState<TransactionDto | null>(null)

  /** 提交锁：状态更新有延迟，连点用 ref 判（口径同 `busyRef`） */
  const codeLockRef = useRef(false)
  /** 浮层异步回包的代次（开 / 关、每次读单、账号各换号，见 `./trade-code` 的 `OverlayTicket`） */
  const codeTicketRef = useRef<OverlayTicket>({ session: 0, load: 0, owner: null })
  /** 相册识码的回调读不到最新 `codeOpen`（发起时的闭包），晚到的闸门要用 ref */
  const codeOpenRef = useRef(false)

  /** 防重复消费锁：onScanCode 从发起导航 / 弹面板到解锁期间为 true */
  const processingRef = useRef(false)
  /** 在途的同步判据（`busy` 是状态，同一帧连点读不到新值） */
  const busyRef = useRef(false)
  /** 上一次没走通的二维码：冷却期内同一枚码不自动重试 */
  const failedScanRef = useRef<{ value: string; at: number } | null>(null)
  /** 首次 didShow 不重挂相机（刚挂上） */
  const shownRef = useRef(false)

  // 返回钮的垂直位置跟微信原生胶囊对齐（设备 px，内联下发，不参与 rpx 缩放）
  const nav = useMemo(() => readNavMetrics(), [])
  const backGeo = backButtonGeometry(nav.capsuleHeight)

  const goBack = () => {
    const pages = Taro.getCurrentPages()
    if (pages.length > 1) void Taro.navigateBack()
    else void Taro.switchTab({ url: '/pages/home/index' })
  }

  /**
   * 复核相机权限（页面显示 / 从设置页回来时走）。
   *
   * `getSetting` 只返回**已请求过**的权限：`false` = 明确拒绝 → 取景层出说明（**不弹窗**）；
   * `true` 或未出现 = 已授权 / 从未询问 → 挂相机（从未询问时微信自己拉授权弹窗）。
   */
  const syncCameraState = () => {
    void Taro.getSetting()
      .then((res) => {
        setCameraOn(res.authSetting['scope.camera'] !== false)
      })
      .catch(() => {
        // getSetting 失败：仍尝试挂相机，授权结果交给 onError 兜底
        setCameraOn(true)
      })
  }

  useDidShow(() => {
    // 页面重新显示 = 上一次扫码消费已结束：解锁；换 key 重挂相机（防预览冻结）；
    // 同时复核权限（设置页可能已改动）。失败面板开着时锁照样由面板守卫挡住扫码。
    processingRef.current = false
    if (shownRef.current) setCameraEpoch((n) => n + 1)
    shownRef.current = true
    syncCameraState()
  })

  const openSetting = () => {
    void Taro.openSetting({})
      .then((res) => {
        if (res.authSetting['scope.camera']) setCameraOn(true)
        // 仍未授权：停在说明，等下次进设置
      })
      .catch(() => undefined)
  }

  const switchTab = (next: ScanTabKey) => {
    if (busyRef.current) return
    processingRef.current = false
    setFailure(null)
    setTab(next)
    // 相机错误可能只出在某一种 mode：换 tab 时重新试一次，真没权限由 getSetting / onError 再收回
    setCameraOn(true)
    syncCameraState()
  }

  /* ------------------------------------------------------------ 扫一扫 */

  /**
   * 扫码结果分派（相机识码与相册识码同一个出口）：交易码 → 面交页；其余 → 失败面板。
   * `rawValue === null` 只来自相册（图里没解出二维码）。
   */
  const dispatchScan = (rawValue: string | null) => {
    const outcome = scanOutcome(rawValue)
    processingRef.current = true
    if (outcome.kind === 'failure') {
      if (rawValue !== null) failedScanRef.current = { value: rawValue, at: Date.now() }
      setFailure(outcome.reason)
      return
    }
    void Taro.navigateTo({ url: outcome.url }).catch(() => {
      // 导航失败（如页面栈满）：解锁留在取景态，同一枚码冷却期内不自动重试
      processingRef.current = false
      if (rawValue !== null) failedScanRef.current = { value: rawValue, at: Date.now() }
      void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
    })
  }

  /** 四条闸的统一判据（浮层开着也在内，见 `scanBlockedBy`） */
  const scanBlocked = () =>
    scanBlockedBy({
      codeOpen,
      processing: processingRef.current,
      busy: busyRef.current,
      failureShown: failure !== null,
    })

  const handleScanCode = (event: { detail?: ScanCodeDetail }) => {
    const rawValue = event.detail?.result ?? ''
    if (scanBlocked() || !rawValue) return
    const failed = failedScanRef.current
    if (failed && failed.value === rawValue && Date.now() - failed.at < SCAN_RETRY_COOLDOWN_MS) {
      return
    }
    dispatchScan(rawValue)
  }

  /** 相册识码：选一张图 → 端上解码（离屏 Canvas + jsQR）→ 同一个分派。 */
  const scanAlbum = async () => {
    // 同上：浮层开着时不进相册识码，免得解出来的码把当前屏换掉
    if (scanBlocked()) return
    busyRef.current = true
    setBusy(true)
    try {
      let path: string | undefined
      try {
        const res = await Taro.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sourceType: ['album'],
          sizeType: ['compressed'],
        })
        path = res.tempFiles[0]?.tempFilePath
      } catch (error) {
        // 只吞「用户取消」；权限被拒 / 平台失败给一句提示
        if (!isChooseMediaCancel(error)) {
          void Taro.showToast({ title: '无法选择图片，请检查相册权限后重试', icon: 'none' })
        }
        return
      }
      if (path === undefined) return
      // 读图 / 画布任何一步失败都当「没解出来」：对用户而言就是这张图里找不到码
      const rawValue = await readQrFromImage(path).catch((error: unknown) => {
        console.warn('[miniapp] 相册识码读图失败', error)
        return null
      })
      // 选图 / 解码都是异步的：回来时浮层可能已经开了。这时解出来的码不能把浮层顶掉
      // （审查 6）。不能复用 `scanBlocked()` —— 此刻的 `busy` 必然是这次相册流程自己置的。
      if (scanBlockedLater({ codeOpen: codeOpenRef.current, processing: processingRef.current })) {
        return
      }
      dispatchScan(rawValue)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  /** 面板「重新扫」/ 点面板外：回取景，解锁 */
  const dismissFailure = () => {
    processingRef.current = false
    setFailure(null)
  }

  /* -------------------------------------------------- 输入交易码（#674） */

  /** 发起一次浮层操作时记下代次；账号现取，别用渲染时的旧值 */
  const codeTicket = (): OverlayTicket => ({
    ...codeTicketRef.current,
    owner: authSnapshot().user?.id ?? null,
  })

  /**
   * 这次回包该不该落地；不该的话顺手把「别人的订单」清掉。
   * 返回 `true` 表示调用点直接收工（`stale-session` / `superseded` 时状态归新的那一次，
   * 什么都不动；`stale-owner` 时这批数据属于上一个账号，必须清（审查 1、4、8）。
   */
  const codeReplyHandled = (started: OverlayTicket, tracksLoad: boolean): boolean => {
    const reply = overlayReply(started, codeTicket(), tracksLoad)
    if (reply === 'stale-owner') {
      setCodeOrders([])
      setCodeOrdersOwner(null)
      setPickedOrder(null)
      setCodeConfirmPending(false)
      setCodeLoading(false)
      return true
    }
    return reply !== 'land'
  }

  /**
   * 读本人「待面交」的订单。复用的就是「我买到的」那一条读取链路
   * （`loadOrders` → `fetchAllTransactions('buyer')`），可选性由 `./trade-code` 判定。
   *
   * 冷启动登录态还没解析完时先等 `bootstrapAuth`，别把「还不知道」当「没登录」；
   * 解析完才记代次（那之前还不知道是谁）。每次读单换一个 `load` 号：关掉重开、提交后刷新
   * 造成两次读单重叠时，只有最后发出的那次落地（审查 8）。
   */
  const loadCodeOrders = async () => {
    setCodeLoading(true)
    setCodeFailed(null)
    const session = codeTicketRef.current.session
    try {
      if (authSnapshot().status === 'unknown') await bootstrapAuth()
    } catch (error) {
      // 登录态解析失败不挡读单：读单自己会失败并给出分类
      console.warn('[miniapp] 登录态解析失败', error)
    }
    // 解析期间浮层可能已经关了：这一轮作废，连请求都别发
    if (codeTicketRef.current.session !== session) return
    codeTicketRef.current = nextTicket(
      codeTicketRef.current,
      'load',
      authSnapshot().user?.id ?? null,
    )
    const started = { ...codeTicketRef.current }
    try {
      // 只要「待面交」：不带状态过滤时，几百笔历史订单会把翻页窗口占满，更早的待面交
      // 订单就选不到了（审查 7）
      const loaded = await loadOrders('buyer', { status: 'PENDING_MEETUP' })
      if (codeReplyHandled(started, true)) return
      setCodeOrders(redeemableOrders(loaded.items))
      setCodeOrdersOwner(started.owner)
      setCodeFailed(loaded.failureKind)
      setCodeLoading(false)
    } catch (error) {
      if (codeReplyHandled(started, true)) return
      setCodeOrders([])
      setCodeOrdersOwner(started.owner)
      setCodeFailed('server')
      setCodeLoading(false)
      console.warn('[miniapp] 读待面交订单失败', error)
    }
  }

  /**
   * 点「输入 6 位码」。从面交页进来（`from=meetup`）保留旧行为：那页已经知道是哪一单，
   * 直接返回更省一步；其余情况就地开浮层（相机不可用时这条钮也在）。
   */
  const openTradeCode = () => {
    if (entry.fromMeetup) {
      void Taro.navigateBack()
      return
    }
    codeTicketRef.current = nextTicket(
      codeTicketRef.current,
      'session',
      authSnapshot().user?.id ?? null,
    )
    codeOpenRef.current = true
    // 只清上一轮的输入与结果；「已核销 · 待确认」留着 —— 关掉再开还得能重试确认（审查 5）
    setCodeDone(null)
    setCodeDigits('')
    setCodeInputError(null)
    setCodeError(null)
    setCodeOpen(true)
    void loadCodeOrders()
  }

  /**
   * 关浮层：换 session 号作废在飞的读单 / 提交 / 确认，清掉本轮的输入与错误，
   * 并把提交锁归位。
   *
   * 锁是 `codeLockRef`（同步）+ `codeSubmitting`（渲染），换 session 号不会动它们：飞着的那次
   * 提交的回包已经判成 `stale-session` 不落地了，如果它同时还是唯一会把这些位置复位的人，
   * 浮层就会带着上一次的「正在核销…」和锁住的手感重新进场（#674 审查：关掉的请求不该影响
   * 重开的浮层）。所以**关的那一刻**就复位，旧回包的 `finally` 见 session 已换号便不再插手。
   */
  const closeTradeCode = () => {
    codeTicketRef.current = nextTicket(
      codeTicketRef.current,
      'session',
      authSnapshot().user?.id ?? null,
    )
    codeOpenRef.current = false
    codeLockRef.current = false
    setCodeSubmitting(false)
    setCodeOpen(false)
    setCodeDigits('')
    setCodeInputError(null)
    setCodeError(null)
  }

  const pickOrder = (order: OrderCardView) => {
    setPickedOrder(order)
    setCodeConfirmPending(false)
    setCodeDigits('')
    setCodeInputError(null)
    setCodeError(null)
  }

  /** 输码屏「换一笔订单」：回选单屏（只在输码屏出现，那时没有待确认会丢） */
  const changeOrder = () => {
    setPickedOrder(null)
    setCodeConfirmPending(false)
    setCodeDigits('')
    setCodeInputError(null)
    setCodeError(null)
  }

  /** 6 位格子：整串归一（去非数字、截 6 位），输入即清错 */
  const onCodeInput = (raw: string) => {
    setCodeDigits(normalizeMeetupCode(raw))
    setCodeInputError(null)
    setCodeError(null)
  }

  /**
   * 核销后「确认面交」这一步失败的落点（#674 审查 P1）。
   *
   * 此刻码已经 CONSUMED，再报「核销失败」会让人拿同一枚死码重试，所以：
   * - 终态冲突（409 `TRANSACTION_NOT_IN_PENDING`，对方刚确认 / 刚取消）→ 撤下确认入口、
   *   退回选单屏并重读订单；
   * - 其余（网络类）→ 留在「已核销 · 待确认」屏，「重试确认」直接再调 `confirmTransaction`。
   *
   * 分类与「入口还留不留」都取 `meetup-code` 的同名判据，面交页用的是同一份。
   */
  const applyConfirmFailure = (apiCode: string | null) => {
    const failure = classifyConfirmFailure(apiCode)
    setCodeConfirmPending(nextConfirmPending({ kind: 'error', failure }))
    if (failure === 'terminal') {
      setPickedOrder(null)
      setCodeError(TRADE_CODE_CONFIRM_TERMINAL)
      void loadCodeOrders()
      return
    }
    setCodeError(MEETUP_CONFIRM_FAILED)
  }

  /**
   * 提交核销。接口与错误分派和面交页同源（`features/transaction/meetup-code`）：
   * verify-code → `nextAction` 收尾都在 `consumeMeetupCode` 里，这里只管落 UI。
   */
  const submitCode = async () => {
    const order = pickedOrder
    if (order === null || codeLockRef.current) return
    if (!guardCampusVerified(auth.user, '确认交易')) return
    const inputError = meetupCodeInputError(codeDigits)
    if (inputError !== null) {
      setCodeInputError(inputError)
      return
    }
    codeLockRef.current = true
    setCodeSubmitting(true)
    setCodeInputError(null)
    setCodeError(null)
    const started = codeTicket()
    try {
      const result = await consumeMeetupCode(order.id, codeDigits)
      if (codeReplyHandled(started, false)) return
      if (result.kind === 'confirmed') {
        setCodeConfirmPending(false)
        setCodeDone(result.transaction)
        return
      }
      if (result.kind === 'needs-confirm') {
        // 码此前已经被自己核销掉了（响应丢了）：再报「已被使用」等于把人堵死在这里，
        // 直接切到「待确认」屏（审查 2）
        setCodeConfirmPending(true)
        setCodeError(TRADE_CODE_NEEDS_CONFIRM)
        return
      }
      // 码已核销，只是 confirm 没成：不能落成核销失败
      applyConfirmFailure(result.apiCode)
    } catch (error) {
      if (codeReplyHandled(started, false)) return
      if (handleCampusVerificationError(error, '确认交易')) return
      // 走到这里是 verify 阶段真的没核销成功（码错 / 已用 / 锁定 / 已在终态）
      const failure = meetupRedeemFailure(isApiError(error) ? error.code : null)
      // 交易已终结：这笔不能再核销，退回选单屏并重读（可能刚被对侧确认 / 取消）
      if (failure.kind === 'terminal') setPickedOrder(null)
      setCodeError(tradeCodeFailureMessage(failure))
      if (failure.kind === 'terminal') void loadCodeOrders()
    } finally {
      // 只归位本会话那次提交的锁：关掉重开 / 换账号都已换号，旧回包不许把新会话的
      // 「正在核销…」和互斥锁清掉，否则新会话的提交会失去互斥（假干净 → 重复消费同一枚码）
      if (codeTicketRef.current.session === started.session) {
        codeLockRef.current = false
        setCodeSubmitting(false)
      }
    }
  }

  /** 「已核销 · 待确认」屏的「重试确认」：码不用再输，直接补 confirm（幂等） */
  const retryConfirm = async () => {
    const order = pickedOrder
    if (order === null || codeLockRef.current) return
    if (!guardCampusVerified(auth.user, '确认交易')) return
    codeLockRef.current = true
    setCodeSubmitting(true)
    setCodeError(null)
    const started = codeTicket()
    try {
      const dto = await confirmTransaction(order.id)
      if (codeReplyHandled(started, false)) return
      setCodeConfirmPending(false)
      setCodeDone(dto)
    } catch (error) {
      if (codeReplyHandled(started, false)) return
      if (handleCampusVerificationError(error, '确认交易')) return
      applyConfirmFailure(isApiError(error) ? error.code : null)
    } finally {
      // 只归位本会话那次提交的锁：关掉重开 / 换账号都已换号，旧回包不许把新会话的
      // 「正在核销…」和互斥锁清掉，否则新会话的提交会失去互斥（假干净 → 重复消费同一枚码）
      if (codeTicketRef.current.session === started.session) {
        codeLockRef.current = false
        setCodeSubmitting(false)
      }
    }
  }

  const goLogin = () => {
    closeTradeCode()
    // 登录页可能在包未就绪 / 栈满时打不开：退化成 relaunch，别让「去登录」点了没反应
    void Taro.navigateTo({ url: LOGIN_PAGE }).catch(() => Taro.reLaunch({ url: LOGIN_PAGE }))
  }

  /* ------------------------------------------------------------ 拍图搜 */

  const shoot = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      let path: string
      try {
        path = await new Promise<string>((resolve, reject) => {
          Taro.createCameraContext().takePhoto({
            // normal：整图直接上传，查询图有 5MB 上限，high 档在部分机型上会超
            quality: 'normal',
            success: (res) => resolve(res.tempImagePath),
            fail: (res) => reject(new Error(res.errMsg)),
          })
        })
      } catch {
        void Taro.showToast({ title: '拍摄失败，请重试', icon: 'none' })
        return
      }
      // 字节数由文件系统读（`takePhoto` 不给 size）；上传前服务端还会按真实字节复核
      const photo: PickedPhoto = { path, mime: 'image/jpeg', sizeBytes: readFileSize(path) }
      await submitVisualQuery(photo)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  /** 从相册 / 聊天记录取图：取到的就是成品图，直接整图上传。 */
  const pickFrom = async (source: 'album' | 'chat') => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      const { photos, rejected } = await pickPhotoOfSource(source)
      const photo = photos[0]
      if (photo === undefined) {
        if (rejected !== null) void Taro.showToast({ title: rejected, icon: 'none' })
        return
      }
      await submitVisualQuery(photo)
    } catch (error) {
      void Taro.showToast({ title: visualSearchErrorMessage(error), icon: 'none' })
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  /* ------------------------------------------------------------ 渲染 */

  const noCamText =
    tab === 'scan'
      ? '可以去「设置」允许使用相机，或从相册选一张交易码截图'
      : '可以去「设置」允许使用相机，或改用相册、聊天记录'

  /** 只看属于当前账号的那批订单：换账号后旧列表不能顶上来（审查 1） */
  const visibleCodeOrders = ordersForViewer(codeOrdersOwner, auth.user?.id ?? null)
    ? codeOrders
    : []

  /** 浮层当前该显示哪一屏（判断全在 `./trade-code`，这里只做一次求值） */
  const codeStage = tradeCodeStage({
    authStatus: auth.status,
    loading: codeLoading,
    failure: codeFailed,
    orders: visibleCodeOrders,
    pickedOrderId: pickedOrder?.id ?? null,
    confirmPending: codeConfirmPending,
    done: codeDone !== null,
  })
  const codeComplete = meetupCodeInputError(codeDigits) === null
  /** 行内错误只有一个位置：格式/本地校验优先，其次是后端失败 */
  const codeMessage = codeInputError ?? codeError
  const codeLoadFailure = codeFailed === null ? null : failureCopy(codeFailed)

  return (
    <View className="scanpage">
      {/* ---------------- 全屏相机 / 相机不可用（纯黑 + 居中说明） ---------------- */}
      {cameraOn ? (
        <Camera
          key={`${tab}-${cameraEpoch}`}
          className="scanpage__camera"
          mode={tab === 'scan' ? 'scanCode' : 'normal'}
          resolution="high"
          devicePosition="back"
          flash="off"
          onScanCode={tab === 'scan' ? handleScanCode : undefined}
          onError={() => setCameraOn(false)}
          onStop={() => {
            // 非正常终止（如退后台）：换 key 重挂，回前台后由微信重新初始化
            setCameraEpoch((n) => n + 1)
          }}
        />
      ) : (
        <View className="scanpage__noCam">
          <Text className="scanpage__noCam-title">相机不可用</Text>
          <Text className="scanpage__noCam-text">{noCamText}</Text>
          <View className="scanpage__noCam-btn" onClick={openSetting}>
            <Text>去设置</Text>
          </View>
        </View>
      )}

      {/* ---------------- 顶部：只有返回钮（垂直对齐右侧微信原生胶囊的中线） ---------------- */}
      <View
        className="scanpage__back"
        style={{
          top: `${nav.statusBarHeight + nav.contentHeight / 2}px`,
          ...backGeo.btnStyle,
        }}
        onClick={goBack}
      >
        <View className="scanpage__back-chevron" style={backGeo.chevronStyle} />
      </View>

      {/* ---------------- 底部自下而上：tab 行 → 操作行 → 一行提示 ---------------- */}
      {cameraOn ? (
        <Text className="scanpage__hint">
          {tab === 'scan' ? '对准对方的交易码，自动识别' : '对准想搜的商品，按下快门'}
        </Text>
      ) : null}

      {tab === 'scan' ? (
        <View className="scanpage__actions">
          <View
            className={`scanpage__act${busy ? ' is-busy' : ''}`}
            onClick={() => void scanAlbum()}
          >
            <Image className="scanpage__act-ic" src={ICONS.imageWhite} mode="aspectFit" />
            <Text className="scanpage__act-label">相册</Text>
          </View>
          <View className="scanpage__act-slot" />
          {/* 始终在：相机不可用、没带 from=meetup 时也要能就地输码（#674） */}
          <View className={`scanpage__act${codeOpen ? ' is-busy' : ''}`} onClick={openTradeCode}>
            <Image className="scanpage__act-ic" src={ICONS.keyWhite} mode="aspectFit" />
            <Text className="scanpage__act-label">输入 6 位码</Text>
          </View>
        </View>
      ) : (
        <View className="scanpage__actions">
          <View
            className={`scanpage__act${busy ? ' is-busy' : ''}`}
            onClick={() => void pickFrom('album')}
          >
            <Image className="scanpage__act-ic" src={ICONS.imageWhite} mode="aspectFit" />
            <Text className="scanpage__act-label">相册</Text>
          </View>
          <View
            className={`scanpage__shutter${busy || !cameraOn ? ' is-busy' : ''}`}
            onClick={() => {
              if (cameraOn) void shoot()
            }}
          >
            <View className="scanpage__shutter-core" />
          </View>
          <View
            className={`scanpage__act${busy ? ' is-busy' : ''}`}
            onClick={() => void pickFrom('chat')}
          >
            <Image className="scanpage__act-ic" src={ICONS.chatWhite} mode="aspectFit" />
            <Text className="scanpage__act-label">聊天记录</Text>
          </View>
        </View>
      )}

      <ScanTabs active={tab} onChange={switchTab} />

      {/* ---------------- 「扫码没成功」白色底部面板：点面板外或「重新扫」回取景 ---------------- */}
      {failure !== null ? (
        <>
          <View className="scanpage__sheet-dismiss" onClick={dismissFailure} />
          <View className="scanpage__sheet">
            <View className="scanpage__grab" />
            <Text className="scanpage__sheet-title">{FAILURES[failure].title}</Text>
            <Text className="scanpage__sheet-sub">{FAILURES[failure].desc}</Text>
            <View className="scanpage__sheet-btn" onClick={dismissFailure}>
              <Text>重新扫</Text>
            </View>
          </View>
        </>
      ) : null}

      {/* ---------------- 输入交易码浮层（#674）：先选订单再输码 ---------------- */}
      {codeOpen ? (
        <>
          <View className="scanpage__sheet-dismiss" onClick={closeTradeCode} />
          <View className="scanpage__sheet scanpage__code">
            <View className="scanpage__grab" />
            <Text className="scanpage__sheet-title">输入交易码</Text>

            {codeStage === 'guest' ? (
              <>
                <Text className="scanpage__sheet-sub">{TRADE_CODE_STAGE_TEXT.guest}</Text>
                <View className="scanpage__sheet-btn" onClick={goLogin}>
                  <Text>去登录</Text>
                </View>
              </>
            ) : null}

            {codeStage === 'loading' ? (
              <Text className="scanpage__sheet-sub">{TRADE_CODE_STAGE_TEXT.loading}</Text>
            ) : null}

            {codeStage === 'failed' && codeLoadFailure !== null ? (
              <>
                <Text className="scanpage__sheet-sub">
                  {`${codeLoadFailure.title}：${codeLoadFailure.text}`}
                </Text>
                <View className="scanpage__sheet-btn" onClick={() => void loadCodeOrders()}>
                  <Text>重试</Text>
                </View>
              </>
            ) : null}

            {codeStage === 'empty' ? (
              <>
                <Text className="scanpage__sheet-sub">{TRADE_CODE_STAGE_TEXT.empty}</Text>
                {/* 终态冲突后重读、恰好没有可核销订单时，得说明白刚才那笔怎么了（审查 11） */}
                {codeError !== null ? (
                  <Text className="scanpage__code-error">{codeError}</Text>
                ) : null}
                <View className="scanpage__sheet-btn" onClick={() => void loadCodeOrders()}>
                  <Text>刷新</Text>
                </View>
              </>
            ) : null}

            {codeStage === 'orders' ? (
              <>
                <Text className="scanpage__sheet-sub">{TRADE_CODE_STAGE_TEXT.orders}</Text>
                {codeError !== null ? (
                  <Text className="scanpage__code-error">{codeError}</Text>
                ) : null}
                <View className="scanpage__code-list">
                  {visibleCodeOrders.map((item) => (
                    <View
                      key={item.id}
                      className="scanpage__code-row"
                      onClick={() => pickOrder(item)}
                    >
                      <View className="scanpage__code-row-main">
                        <Text className="scanpage__code-row-title">{item.listing.title}</Text>
                        <Text className="scanpage__code-row-sub">
                          {`${item.counterpart.nickname} · 待面交 · ${formatAmount(item.amountCents)}`}
                        </Text>
                      </View>
                      <View className="scanpage__code-row-chevron" />
                    </View>
                  ))}
                </View>
              </>
            ) : null}

            {codeStage === 'input' && pickedOrder !== null ? (
              <>
                <View className="scanpage__code-picked">
                  <Text className="scanpage__code-picked-title">{pickedOrder.listing.title}</Text>
                  <Text className="scanpage__code-picked-sub">
                    {`${pickedOrder.counterpart.nickname} · 待面交 · ${formatAmount(
                      pickedOrder.amountCents,
                    )}`}
                  </Text>
                </View>
                <Text className="scanpage__sheet-sub">{TRADE_CODE_STAGE_TEXT.input}</Text>
                <View className="scanpage__code-cells">
                  {CODE_CELLS.map((cell) => (
                    <View key={cell.id} className="scanpage__code-cell">
                      <Text>{codeDigits[cell.index] ?? ''}</Text>
                    </View>
                  ))}
                  {/* 透明原生输入框压在上面：真键盘、粘贴、整串归一都交给它 */}
                  <Input
                    className="scanpage__code-input"
                    type="number"
                    maxlength={6}
                    value={codeDigits}
                    focus
                    onInput={(event) => onCodeInput(event.detail.value)}
                  />
                </View>
                {codeMessage !== null ? (
                  <Text className="scanpage__code-error">{codeMessage}</Text>
                ) : null}
                <View
                  className={`scanpage__sheet-btn${codeComplete && !codeSubmitting ? '' : ' is-disabled'}`}
                  onClick={() => {
                    if (codeComplete && !codeSubmitting) void submitCode()
                  }}
                >
                  <Text>{codeSubmitting ? '核销中…' : '核销'}</Text>
                </View>
                <View className="scanpage__code-alt" onClick={changeOrder}>
                  <Text>换一笔订单</Text>
                </View>
              </>
            ) : null}

            {codeStage === 'done' && codeDone !== null ? (
              <>
                <Text className="scanpage__sheet-sub">{tradeCodeDoneText(codeDone.status)}</Text>
                <View className="scanpage__sheet-btn" onClick={closeTradeCode}>
                  <Text>完成</Text>
                </View>
              </>
            ) : null}

            {/* 码已核销、只差「确认面交」：与面交页同一句提示、同一个出口（#674 审查 P1） */}
            {codeStage === 'confirm' && pickedOrder !== null ? (
              <>
                <View className="scanpage__code-picked">
                  <Text className="scanpage__code-picked-title">{pickedOrder.listing.title}</Text>
                  <Text className="scanpage__code-picked-sub">
                    {`${pickedOrder.counterpart.nickname} · 待面交 · ${formatAmount(
                      pickedOrder.amountCents,
                    )}`}
                  </Text>
                </View>
                <Text className="scanpage__sheet-sub">{TRADE_CODE_STAGE_TEXT.confirm}</Text>
                {codeError !== null ? (
                  <Text className="scanpage__code-error">{codeError}</Text>
                ) : null}
                {/* 确认这一步要登录：会话失效时给登录口，而不是把确认入口藏掉（审查 3、10） */}
                {auth.status === 'authed' ? (
                  <View
                    className={`scanpage__sheet-btn${codeSubmitting ? ' is-disabled' : ''}`}
                    onClick={() => {
                      if (!codeSubmitting) void retryConfirm()
                    }}
                  >
                    <Text>{codeSubmitting ? '确认中…' : MEETUP_CONFIRM_ACTION}</Text>
                  </View>
                ) : (
                  <View className="scanpage__sheet-btn" onClick={goLogin}>
                    <Text>去登录后确认</Text>
                  </View>
                )}
              </>
            ) : null}
          </View>
        </>
      ) : null}
    </View>
  )
}

/**
 * 离屏 2D Canvas 的最小形状。`Taro.OffscreenCanvas.getContext` 的返回类型是空接口
 * `RenderingContext`（Taro 类型只声明了 WebGL 用法），这里只声明用到的两个方法。
 */
type OffscreenContext2D = {
  drawImage: (image: Taro.Image, dx: number, dy: number, dw: number, dh: number) => void
  getImageData: (sx: number, sy: number, sw: number, sh: number) => Taro.ImageData
}

/**
 * 读一张本地图里的二维码：`getImageInfo` 拿原尺寸 → 长边收到 `MAX_DECODE_SIDE` →
 * 离屏 Canvas（基础库 2.16.1+）画上去取像素 → jsQR。没解出来返回 `null`。
 */
async function readQrFromImage(path: string): Promise<string | null> {
  const info = await Taro.getImageInfo({ src: path })
  const size = decodeCanvasSize({ width: info.width, height: info.height })
  const canvas = Taro.createOffscreenCanvas({ type: '2d', width: size.width, height: size.height })
  const ctx = canvas.getContext('2d') as OffscreenContext2D
  const image = canvas.createImage()
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = () => reject(new Error('图片读取失败'))
    image.src = path
  })
  ctx.drawImage(image, 0, 0, size.width, size.height)
  const pixels = ctx.getImageData(0, 0, size.width, size.height)
  return decodeQrPixels(pixels.data, pixels.width, pixels.height)
}
