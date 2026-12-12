import type { MeetupQrPayload } from '@fish/contracts/transactions/meetup-qr'
import { parseMeetupQrPayload } from '@fish/contracts/transactions/meetup-qr'
import type {
  MeetupTokenResponse,
  MeetupVerificationResponse,
  TransactionDto,
} from '@fish/contracts/transactions/schema'
import { Image, Input, Text, View } from '@tarojs/components'
import Taro, { useDidShow, useLoad, useRouter } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import AuthRequired from '@/components/auth-required'
import NavBar from '@/components/nav-bar'
import { scanPageUrl } from '@/components/scan-tabs/tabs'
import {
  CAMPUS_VERIFY_ACTION,
  CAMPUS_VERIFY_PAGE,
  isCampusVerificationRequiredError,
  needsCampusVerify,
} from '@/features/auth/campus-verify'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { findDisputeForTransaction } from '@/features/disputes/load'
import { DISPUTE_STATUS_META } from '@/features/disputes/meta'
import {
  type DisputeEntry,
  disputeEntryCopyOf,
  disputeEntryOf,
  disputeSecondaryOf,
} from '@/features/disputes/view'
import { requestSubscribe } from '@/features/subscribe/request'
import {
  confirmTransaction,
  fetchMeetupTokenStatus,
  fetchTransaction,
  issueMeetupToken,
  redeemMeetupToken,
  verifyMeetupCode,
} from '@/features/transaction/api'
import {
  MEETUP_CONFIRM_ACTION,
  MEETUP_CONFIRM_HINT,
  meetupCodeInputError,
  meetupRedeemFailure,
  normalizeMeetupCode,
} from '@/features/transaction/meetup-code'
import { finishMeetupVerification } from '@/features/transaction/meetup-verify'
import { qrDataUrl } from '@/features/transaction/qr'
import { isApiError } from '@/lib/request'
import { routeParam } from '@/lib/route-param'
import MeetupReviewBlock from './review-block'
import {
  canAcquire,
  classifyConfirmFailure,
  nextConfirmPending,
  nextPendingSync,
  pendingAfterTerminalRefetch,
  playsCompletionFx,
  releaseLock,
  sequenceSuperseded,
  showSync,
  writeLandedSince,
} from './view'
import './index.scss'

/**
 * A2 交易码 / 面交确认（设计稿 `小程序1版transaction-meetup.html`）—— #70 × #114 真实接线。
 *
 * 入口参数（两种，可同时出现）：
 * - `?id=<transactionId>`：从「我的订单」进入。卖家 = 出示方：进页即取码
 *   （#176 起 `POST /meetup-token` 是幂等「确保并读取」——同一笔交易恒为**同一枚**码，
 *   重复取码不换码、不改 `issuedAt`，只清零失败计数与锁定），
 *   展示 6 位码 + 二维码；买家 = 核销方：在本页手动输入对方的 6 位码（6 位码只在
 *   已知 transactionId 的本页输入，全局扫码页不提供无上下文输入），或点「扫码验证」
 *   进扫码页。
 * - `?code=<QR 原文>`：扫码页交付的鱼小应交易码原文，自带 transactionId
 *   （契约 `meetup-qr`），可独立定位交易。扫码页已做形状 gate，此处再解析一次，
 *   解析失败（不该发生）按「无效码」展示。
 *
 * 两个视角（稿 ①）：买家页只有 6 位输入格；卖家页只有 6 位码 + 二维码 + 「请对方用
 * 微信扫码」，没有输入。商品摘要卡两个视角都有，只把对方称谓按视角对调；顶栏标题也
 * 按视角给「输入交易码」/「交易码」。
 *
 * 消费语义（后端 #70 冻结契约）：核销成功 = 买家侧凭证消费 + 卖家面交确认被盖上，
 * 响应 `nextAction: 'CONFIRM_DELIVERY'` —— 本页随后调 confirm；双侧确认齐 →
 * COMPLETED + 商品 SOLD（幂等，重复提交不会重复成交）。
 *
 * 核验态（稿 ③）：点确认后页面进入**只有一个转圈**的核验态，圈里不放任何字。
 * **不照抄稿的 `VERIFY_MS = 1800` 定时器**：真实核验时长 = 网络请求时长。这里由
 * 「请求在飞」驱动，另配一个最短展示时长（`VERIFY_MIN_MS`）避免秒回时闪一下。
 *
 * 恢复口径（审查 P1-2 / 第三轮）：confirm 网络失败后杀进程/离开再进，服务端停在
 * 「sellerConfirmedAt 已盖、buyerConfirmedAt 未盖、token CONSUMED」。注意
 * sellerConfirmedAt 不能单独作为核销证明（Web 端普通 confirm 也会盖它）——
 * 必须再查 GET meetup-token 的 status === CONSUMED 才恢复确认入口；
 * 非 CONSUMED 一律仍要求扫码 / 手输核销。
 *
 * 提交与返回（#147 P2 / #170 D）：`verify` 与 `retryConfirm` 共用一个**代次作用域**的
 * 同步提交锁 —— `submitting` 是 state，同一个 tick 的第二次点击读到的还是上一帧的
 * `false`；锁按代次比较，当场就挡下，且旧账号迟到的 `finally` 放不掉新账号手里的锁。
 * 从扫码页返回本页时 `useDidShow` 重读交易与恢复口径（首次 show 让渡给登录态 effect）；
 * 本代次有写入在飞则挂起，等写链收尾后补一次 —— 不丢刷新，也不打断在途任务。
 * 核销成功后的自动 confirm 拿到 409 `TRANSACTION_NOT_IN_PENDING` 时按终态处理
 * （重读交易 + 撤下确认入口），不能停在「还差最后一步确认」。
 *
 * 错误口径逐一对齐后端错误码：INVALID（码不正确）/
 * CONSUMED（已被使用）/ LOCKED（错误次数过多）/ NOT_FOUND（对方还没出码）/
 * NOT_ALLOWED（不能核销自己出示的码）。
 */

/** 核验态最短展示时长：秒回时不闪一下（见文件头「核验态」） */
const VERIFY_MIN_MS = 420

function formatAmount(cents: number): string {
  const yuan = cents / 100
  const text = Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2)
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 「订单创建 3 小时前」式的相对时间（列表行口径，同 fetchers.ts）。 */
function relativeLabel(iso: string, now: number = Date.now()): string {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return ''
  const hours = Math.max(0, (now - at) / 3600000)
  if (hours < 1) return `${Math.max(1, Math.floor(hours * 60))} 分钟前`
  if (hours < 24) return `${Math.floor(hours)} 小时前`
  return `${Math.floor(hours / 24)} 天前`
}

/**
 * 6 位码的显示槽位 / 输入格子：两处都是「位置即身份」，
 * 在模块级生成一次稳定 id，避免拿渲染下标当 key（`noArrayIndexKey`）。
 */
const CODE_SLOTS = [0, 1, 2, 3, 4, 5].map((index) => ({ id: `meetup-digit-${index}`, index }))
const INPUT_CELLS = [0, 1, 2, 3, 4, 5].map((index) => ({ id: `meetup-cell-${index}`, index }))

/** 完成动效的 26 颗粒子：几何全在 SCSS 的 `@for` 里，这里只要稳定 key 与顺序 */
const FX_PARTICLES = Array.from({ length: 26 }, (_, index) => `meetup-fx-p-${index}`)

/** 卖家视角下凭证的渲染态（NONE/CONSUMED 不落在本页：进页即取码） */
type TokenView =
  | { state: 'ready-to-issue' }
  | { state: 'issuing' }
  | { state: 'ready'; token: MeetupTokenResponse }
  /** 取码失败（网络 / 5xx / 非 404 的 4xx）：必须留下重试入口。旧接线把它落回 `null`，
   * 与「还没开始取码」共用同一屏「交易码加载中…」，卖家只能在那里干等。 */
  | { state: 'failed' }
  /** 凭证暂不在本页展示（如卖家误扫自己的码收到 NOT_ALLOWED）。
   * #176 起取码幂等、**码值不变**：重新进入本页即可取回同一枚码，
   * 不存在「旧码被换掉」这回事；本页不自动重取，免得把一次核销失败静默变成展示动作。 */
  | { state: 'unavailable' }

/** 完成动效的挂载开关：只在「刚完成」那一刻播一次，静态进入终态不重播 */
type FxPhase = 'off' | 'on'

export default function TransactionMeetup() {
  const authStatus = useAuthGuard()
  const { user } = useAuth()
  /** 身份驱动 bootstrap（#89 审查收口）：冷启动 `unknown` 时绝不发请求 */
  const userId = user?.id ?? null
  const router = useRouter<{ id?: string; code?: string }>()
  const routeTxId = router.params.id ?? ''
  // 扫码页用 `encodeURIComponent` 拼 code，而微信 navigateTo 不会替调用方解码
  // （`lib/route-param.ts` 的仓库约定，#252 端上实测）——这里必须解一次再交给解析器，
  // 否则拿到的是 `fish%3A%2F%2F…`，会被判成「无效码」（#536 审查 high）。
  const routeCode = routeParam(router.params.code)

  const [tx, setTx] = useState<TransactionDto | null>(null)
  /** 交易加载失败：notFound = 不存在或非参与者（404，不泄漏）；failed = 网络/服务器 */
  const [loadError, setLoadError] = useState<'notFound' | 'failed' | null>(null)
  /**
   * 争议入口（#497）：这笔交易已有我可见的争议 → 查看；窗口内 → 发起；
   * 窗口外或读不到争议列表 → 不展示（宁缺勿给出错报的入口）。
   */
  const [disputeEntry, setDisputeEntry] = useState<DisputeEntry | null>(null)
  const [token, setToken] = useState<TokenView | null>(null)
  const [campusVerifyRequiredFor, setCampusVerifyRequiredFor] = useState<typeof user>(null)
  const needsVerification =
    needsCampusVerify(user) || (user !== null && campusVerifyRequiredFor === user)
  const [scannedInvalid, setScannedInvalid] = useState(false)
  /** 手动输入：6 位数字的字符数组，索引即格子位置 */
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', ''])
  /** 手动输入的错误提示（码错误 / 已被使用 / 次数过多），空串表示无错误 */
  const [inputError, setInputError] = useState('')
  /** 提交中的**渲染态**（按钮文案与 is-off）；真正的防重入在 `submitLock` ref 上 */
  const [submitting, setSubmitting] = useState(false)
  /**
   * 核验态（稿 ③）：买家提交交易码后的「只有一个转圈」阶段。
   * **只覆盖核销那一段**，不覆盖 `confirmPending` 的「确认完成面交」重试 ——
   * 后者有自己的按钮与文案（审查 P1-2 的分支），不该被转圈顶掉。
   */
  const [verifying, setVerifying] = useState(false)
  /** 核销成功但 confirm 尚未落定（可重试确认） */
  const [confirmPending, setConfirmPending] = useState(false)
  /** 完成动效只播一次（本会话内刚完成），见 FxPhase */
  const [fxPhase, setFxPhase] = useState<FxPhase>('off')
  /**
   * 返回本页的 show 代次：`useDidShow` 每次真实返回自增（首次 show 不算）。
   * 驱动「交易评价」块重读 —— 评价落库**不 touch** `transactions.updated_at`，
   * 交易快照刷不刷都看不出「对方刚评了」，只能用显式的代次信号（审查 P1-3）。
   */
  const [showTick, setShowTick] = useState(0)
  /** 扫到的 QR 凭证在 useLoad 里解释一次，命令式流程经 scanRef 读取 */
  const scanRef = useRef<MeetupQrPayload | null>(null)
  /** bootstrap 代次：身份切换 / 重试后，旧账号或旧一轮的迟到响应一律作废 */
  const bootEpoch = useRef(0)
  /**
   * 同步提交锁（#147 P2）：存的是「持锁那条操作链所属的账号代次」，`null` = 空闲。
   * `verify` 与 `retryConfirm` 共用 —— 两条链的按钮在同一个 tick 里都可能被连点，
   * 只用 `submitting` state 判重入时第二下读到的仍是上一帧的 `false`。
   * 释放只认持锁代次（`releaseLock`）：换账号后旧链迟到的 `finally` 放不掉新账号的锁。
   */
  const submitLock = useRef<number | null>(null)
  /**
   * 写入**尝试**序号（#147 返回刷新 / #170 D）：每取到一次提交锁就自增。
   *
   * 返回刷新只用「此刻有没有人持锁」判不安全：一次写入可能在这份快照发出后、响应回来
   * 前就完成并放掉了锁 —— 那时锁是空的，却会拿写入前的旧快照把刚写成的结果盖回去
   * （`COMPLETED` 被倒回 `PENDING_MEETUP`）。
   *
   * 它只说明「试过」，不说明「写过」—— 落没落地看 `landedSeq`（#296 发现 1）。
   */
  const writeSeq = useRef(0)
  /**
   * 最后一次**落定页面**的写入尝试序号（#296 发现 1）：写链改过页面（写回交易快照、换成
   * 「确认完成面交」重试入口、落到「加载失败」态）时跟上 `writeSeq`，与它同一个序号空间。
   *
   * 为什么不能拿「尝试过」当「写过」：一条写链可能以网络失败收尾（confirm 超时、核销被
   * 后端拒、终态重读也失败），页面状态一次都没被写过。按尝试序号丢弃返回刷新，用户从
   * 扫码页回来看到的还是写入前的旧快照 —— 返回刷新等于没有。
   */
  const landedSeq = useRef(0)
  /**
   * 返回刷新（#170 D）的挂起标记：本代次有写入在飞时到达的 `useDidShow` 不立刻重读
   * （会把页面拉回写入前的快照），挂到这里，由写链的 `finally` 补一次。
   */
  const pendingSync = useRef(false)
  /**
   * 返回读取的任务序号（审查 R6）：每次 `syncOnShow` 发请求前自增，每个 await 之后对不上
   * 就整份丢弃。
   *
   * 为什么账号代次和写入序号都不够：同一账号内连续两次返回会让两次读取重叠，先发的那次
   * 可能后到 —— 期间只有**对方**动了这笔交易，本页一次写入都没有。两个守卫都会放行，
   * 于是「第一次读取时还是 PENDING_MEETUP」的旧快照会把第二次读到的 CANCELLED 盖回去。
   */
  const showReadSeq = useRef(0)

  /**
   * 代次守卫（#168 审查 P1）：只有 `bootstrap` 自己判代次还不够 —— 它通过后启动的
   * 取码 / 核销 / confirm 同样是异步的，换账号后迟到返回会把上一账号的 token、
   * 交易、`confirmPending`、完成动效写回新账号页面；`finally` 里的 loading 复位更
   * 隐蔽：旧请求会把新账号正在进行的操作直接「停止转圈」。
   *
   * 约定：操作链开始时取一次 `epoch = bootEpoch.current` 一路透传，
   * **每个 await 之后、任何 setState 之前**（含 finally）先过这里。
   */
  const isStale = (epoch: number) => epoch !== bootEpoch.current

  /**
   * 写链**落定页面**（#296 发现 1）：记下「这一次尝试真的改过页面」的序号。
   *
   * 与 `writeSeq`（取锁时自增的**尝试**序号）分开：试过不等于写过。返回刷新的丢弃判据比的
   * 是这个序号（判据本体见 `view.ts:writeLandedSince`）。写链每一种改过页面的收尾都必须调它
   * 一次：写回交易快照走 `landWrite`，失败态走 `landFailed`，其余恢复态直接调本函数。
   */
  const landPage = () => {
    landedSeq.current = writeSeq.current
  }

  /**
   * 写链落地交易快照：把最新 DTO 写回页面，并记下这次尝试真的落了地（#296 发现 1）。
   *
   * 两个动作必须成对，所以做成一个函数：只 `setTx` 不记序号，返回刷新会把这份刚写成的
   * 结果盖回去（#147 审查 F2）；只记序号不 `setTx`，页面停在旧快照而返回刷新被丢弃
   * （正是 #296 发现 1 那条）。
   */
  const landWrite = (dto: TransactionDto) => {
    setTx(dto)
    landPage()
  }

  /**
   * 写链落地**失败态**：丢掉不可信的旧快照，落到既有「加载失败」卡（#147 审查 F1/F2、
   * #296 发现 3）。同样要记序号：写入前的读取快照迟到时会用 `setTx(dto) + setLoadError(null)`
   * 把这张卡整张撤销，页面又回到那份不可信的旧渲染 —— 与 `landWrite` 是同一条不变量。
   */
  const landFailed = () => {
    setTx(null)
    setLoadError('failed')
    landPage()
  }

  /* ------------------------------------------------------------------ 加载 */

  useLoad(() => {
    if (routeCode) {
      // 解析兜底（#536）：解析异常按无效码展示，不让页面在 useLoad 里直接崩掉。
      let parsed: MeetupQrPayload | null = null
      try {
        parsed = parseMeetupQrPayload(routeCode)
      } catch {
        parsed = null
      }
      if (parsed) {
        scanRef.current = parsed
      } else {
        // 扫码页已做形状 gate，这里理论不可达；防御性按无效码展示
        setScannedInvalid(true)
      }
    }
  })

  /**
   * 定位交易：扫码 QR 自带的 transactionId **优先**于 URL id —— 凭证是当面出示的
   * 那一枚；买家从订单 A 进入却扫了订单 B 的码时，核销必须落在 B（且 participant
   * 校验会拦下与本单无关的人）。再按角色进入出示/核销分支。
   *
   * 由**登录态与身份驱动**（下方 effect），不在 `useLoad` 里抢跑：冷启动
   * `authStatus` 还是 `unknown` 时就发 `fetchTransaction`，会先以未登录身份失败
   * （401），随后恢复 `authed` 也不会自动重试 —— 页面停在「加载失败」且没有出口。
   * `authed` 后才发，`unknown → authed` 自然触发首次定位。
   */
  const bootstrap = async (epoch: number) => {
    const qrTxId = scanRef.current?.transactionId ?? ''
    const targetId = qrTxId || routeTxId
    if (!targetId) {
      setLoadError('notFound') // 无任何上下文（不该发生：入口都带 id）
      return
    }
    try {
      const dto = await fetchTransaction(targetId)
      // 迟到的响应（重试期间又换了账号 / 又点了一次）不能写回页面
      if (epoch !== bootEpoch.current) return
      setTx(dto)
      setLoadError(null)
      if (dto.status !== 'PENDING_MEETUP') return // 终态直接渲染对应状态卡
      if (dto.role === 'buyer') {
        // 恢复口径（审查第三轮 P1）：sellerConfirmedAt **不能**等同「凭证已核销」
        // ——卖家可能从 Web 订单页走了普通 confirm。必须查凭证真实状态：
        // 仅 status === CONSUMED（确经本页凭证核销、上次会话 confirm 失败）才恢复
        // 确认入口；NONE/ISSUED 一律仍要求扫码 / 手输核销。
        if (dto.sellerConfirmedAt !== null && dto.buyerConfirmedAt === null) {
          const tokenStatus = await fetchMeetupTokenStatus(targetId).catch(() => null)
          if (epoch !== bootEpoch.current) return
          if (tokenStatus?.status === 'CONSUMED') {
            setConfirmPending(true)
            return
          }
        }
      }
      // 扫码路由优先（审查 P1-1 补充）：带 ?code= 进入时按扫码语义让后端裁决
      // （卖家扫自己的码会如实收到 403 NOT_ALLOWED，而不是被静默换成一次展示）；
      // 无扫码产物时，卖家进页才自动取码（#176 幂等：同一笔交易恒为同一枚码）。
      if (scanRef.current) {
        void consumeQr(scanRef.current.transactionId, scanRef.current.token, epoch)
      } else if (dto.role === 'seller') {
        void ensureToken(dto.id, epoch)
      }
    } catch (error) {
      if (epoch !== bootEpoch.current) return
      setLoadError(isApiError(error) && error.status === 404 ? 'notFound' : 'failed')
    }
  }

  /** bootstrap 的触发与身份切换清场（#89 审查收口）： */
  const identityRef = useRef<string | null>(null)
  if (identityRef.current !== userId) {
    identityRef.current = userId
    // 渲染期同步自增代次：上一个账号在飞的响应在微任务窗口里就被判过期
    bootEpoch.current += 1
    // 换账号回到这页时，上一账号的交易、凭证、输入与错误全部作废
    setTx(null)
    setToken(null)
    setLoadError(null)
    setConfirmPending(false)
    setDigits(['', '', '', '', '', ''])
    setInputError('')
    // 上面自增代次后，上一账号在飞的操作链连 `finally` 都不会再落地 ——
    // 这些 loading / 动效开关必须在这里一并清掉：否则新账号页面会停在核验态
    // 的全屏转圈上，或替上一账号重播一次完成动效。
    setVerifying(false)
    setSubmitting(false)
    setFxPhase('off')
    // 上一账号挂起的返回刷新随之作废（新账号由自己的 bootstrap 负责首屏）。
    // 提交锁**不在这里清**：旧链的 `finally` 可能还在飞，靠 `releaseLock` 的代次比较
    // 保证它放不掉新账号手里的锁（#147 P2）。
    pendingSync.current = false
  }

  /**
   * `authed` 且身份已知才定位交易；`unknown → authed` 自动补跑，失败后重试也走这里。
   *
   * `bootstrap` 不进依赖表：它是每次渲染重建的普通函数，读的只有路由参数（页面参数
   * 不会在存活期变化）与 ref，把它加进依赖等于每次渲染都重跑 effect —— 这不是触发
   * 口径想要的（触发只由登录态与身份决定），stale closure 在这里并不成立。
   */
  const bootstrapRef = useRef(bootstrap)
  bootstrapRef.current = bootstrap
  useEffect(() => {
    if (authStatus !== 'authed' || userId === null) return
    const epoch = bootEpoch.current
    void bootstrapRef.current(epoch)
  }, [authStatus, userId])

  /* --------------------------------------- 争议入口（#497） */
  /**
   * 交易读回来之后再决定「发起争议 / 查看争议」：判定矩阵在 `features/disputes/view.ts`
   * 的 `disputeEntryOf` 里（唯一实现，页面不重复 30 天窗口算法）。争议列表读不到（网络）
   * 就不展示 —— 宁缺，也不要给出一个点进去必然 404 或重复发起的入口。
   *
   * 依赖：交易**快照串**（id + 状态 + 终态时间）+ 登录用户 + 返回本页的代次 `showTick`。
   * 只放 `loadedTxId` 会让「页面在后台被别的端改成了 COMPLETED/CANCELLED」的过期快照继续按
   * PENDING_MEETUP 判定（窗口判定就会错）；而直接放整个 `tx` 对象又会在每次 `setTx` 换引用时
   * 多扫一遍列表。所以用一个只含判定相关字段的串。
   */
  const txRef = useRef<TransactionDto | null>(null)
  txRef.current = tx
  const disputeEpoch = useRef(0)
  const disputeSnapshotKey =
    tx === null ? null : `${tx.id}|${tx.status}|${tx.completedAt ?? ''}|${tx.cancelledAt ?? ''}`
  // biome-ignore lint/correctness/useExhaustiveDependencies: showTick 是刻意的重读信号（从争议页返回时自增），不是体内读到的值
  useEffect(() => {
    const snapshot = txRef.current
    if (disputeSnapshotKey === null || snapshot === null) {
      setDisputeEntry(null)
      return
    }
    const epoch = ++disputeEpoch.current
    void findDisputeForTransaction(snapshot.id, userId)
      .then((result) => {
        if (epoch !== disputeEpoch.current) return
        if (result.failed) {
          setDisputeEntry(null)
          return
        }
        setDisputeEntry(
          disputeEntryOf(snapshot, { mine: result.mine, other: result.other }, Date.now()),
        )
      })
      .catch(() => {
        if (epoch === disputeEpoch.current) setDisputeEntry(null)
      })
  }, [disputeSnapshotKey, userId, showTick])

  /* --------------------------------------- 卖家：取码（幂等 ensure/read） */

  const ensureToken = async (txId: string, epoch: number, notify = false) => {
    // 参数化 transactionId（审查 P1-1）：bootstrap 里 setTx 后闭包的 tx 仍是 null，
    // 自动取码绝不能读 React state，否则首次进入直接 no-op、页面卡在「加载中…」。
    // 语义（#176）：这是「确保并读取」而非签发 —— 同一笔交易恒返回同一枚码，
    // 重复取码不换码、不改 issuedAt，只清零失败计数与锁定（卖家专属解锁路径）。
    // `notify`：由用户手动点「重新取码」时置 true —— 码不会变，必须给一句回执，
    // 否则卖家点了以后看不出发生过什么（进页那次自动取码不提示，避免噪音）。
    if (needsVerification) {
      setToken({ state: 'ready-to-issue' })
      return
    }
    setToken({ state: 'issuing' })
    setInputError('')
    try {
      const next = await issueMeetupToken(txId)
      if (isStale(epoch)) return
      setToken({ state: 'ready', token: next })
      if (notify) void Taro.showToast({ title: '已重新取码；交易码不变', icon: 'none' })
    } catch (error) {
      if (isStale(epoch)) return
      if (isCampusVerificationRequiredError(error)) {
        setToken({ state: 'ready-to-issue' })
        setCampusVerifyRequiredFor(user)
        return
      }
      // 取码失败要有落点：落到 failed 而不是 null，页面才渲染得出「重新取码」入口
      // （终态那条分支下面会把 tx 刷成终态卡，token 取什么值都已不参与渲染）。
      setToken({ state: 'failed' })
      if (isApiError(error)) {
        if (error.code === 'TRANSACTION_NOT_IN_PENDING') {
          // 终态（已取消/已完成）：刷新交易视图让页面落到对应状态卡
          const dto = await fetchTransaction(txId).catch(() => null)
          if (isStale(epoch)) return
          if (dto) setTx(dto)
          return
        }
        if (error.status === 404) {
          setLoadError('notFound')
          return
        }
      }
      void Taro.showToast({ title: '交易码加载失败，请重试', icon: 'none' })
    }
  }

  /* ------------------------------------------------- 买家：核销 */

  const consumeQr = async (targetId: string, qrToken: string, epoch: number) => {
    await verify(targetId, () => redeemMeetupToken(targetId, qrToken), epoch)
  }

  const consumeCode = async (targetId: string, code: string, epoch: number) => {
    await verify(targetId, () => verifyMeetupCode(targetId, code), epoch)
  }

  /**
   * 核销统一入口：先消费凭证，成功后按 nextAction 收尾（幂等）。
   * 双侧确认齐时交易直接 COMPLETED + listing SOLD；confirm 网络失败时保留
   * 「确认完成」重试按钮，不假装已完成。
   *
   * `nextAction` 的解释只有一处（`features/transaction/meetup-verify` 的
   * `finishMeetupVerification`），与相机页浮层的 `consumeMeetupCode` 同源 —— 本页不再自己
   * 串 `verify → confirmTransaction`（#674 审查 13）。
   *
   * 核验态的时长 = 请求在飞（`submitting`），另配最短展示 `VERIFY_MIN_MS`：
   * 请求秒回时也把转圈留够一瞬，避免闪一下。
   */
  const verify = async (
    targetId: string,
    consume: () => Promise<MeetupVerificationResponse>,
    epoch: number,
  ) => {
    // 同步取锁（#147 P2）：同一个 tick 的第二次点击在这里当场被挡下 ——
    // 此刻 `submitting` 那一帧还没刷过来。
    if (!canAcquire(submitLock.current, epoch)) return
    if (!guardCampusVerified(user, '确认交易')) return
    submitLock.current = epoch
    writeSeq.current += 1
    // #462：确认交易（核销后自动 confirm）时请求 TX 订阅授权；不 await，失败不影响确认。
    void requestSubscribe(['TX'])
    setSubmitting(true)
    setInputError('')
    // 核验态：核销请求在飞期间页面只显示一个转圈（稿 ③）
    setVerifying(true)
    const startedAt = Date.now()
    /** 请求结束后补齐最短展示时长；只在「还没完成」时等，避免拖慢完成页 */
    const settle = async () => {
      const rest = VERIFY_MIN_MS - (Date.now() - startedAt)
      if (rest > 0) await new Promise((resolve) => setTimeout(resolve, rest))
    }
    try {
      const verified = await consume()
      if (isStale(epoch)) return
      try {
        const dto = await finishMeetupVerification(targetId, verified)
        if (isStale(epoch)) return
        await settle()
        if (isStale(epoch)) return
        landWrite(dto)
        setConfirmPending(nextConfirmPending({ kind: 'ok', status: dto.status }))
        if (playsCompletionFx(dto.status)) setFxPhase('on')
      } catch (error) {
        if (isStale(epoch)) return
        // 自动 confirm 的失败要分类（#147 P2）：409 TRANSACTION_NOT_IN_PENDING 说明
        // 核销那一瞬交易已到终态（对方取消 / 另一侧确认），必须重读交易并撤下确认入口
        // —— 一律保留确认入口会让 CANCELLED 的单子继续显示「还差最后一步确认」，
        // COMPLETED 也会停在待确认。
        const failure = classifyConfirmFailure(isApiError(error) ? error.code : null)
        if (failure === 'terminal') {
          const dto = await fetchTransaction(targetId).catch(() => null)
          if (isStale(epoch)) return
          await settle()
          if (isStale(epoch)) return
          if (dto) {
            landWrite(dto)
          } else {
            // 重读失败：409 已确证交易离开 PENDING_MEETUP，但拿不到是哪一种终态，而本地
            // 快照还停在 PENDING_MEETUP。留着入口会让已取消的单子继续显示「还差最后一步
            // 确认」，照旧快照渲染又会把已经 CONSUMED 的凭证丢回 6 位码输入态（再输、再扫
            // 都只会被拒）—— 两种渲染都不可信。丢掉这份旧快照，落到既有的「加载失败」态：
            // 「重试」走 bootstrap 重读后落到正确的终态卡（#147 验收 1 / 审查 F1、F2）。
            landFailed()
          }
          setConfirmPending(pendingAfterTerminalRefetch(dto))
          // 冲突正是「对方刚确认」：读到的若是 COMPLETED，这笔面交是在用户眼前结束的，
          // 补一次完成动效（产品口径见 view.ts:playsCompletionFx；静态进页读到终态不播）。
          if (dto && playsCompletionFx(dto.status)) setFxPhase('on')
          return
        }
        await settle()
        if (isStale(epoch)) return
        setConfirmPending(nextConfirmPending({ kind: 'error', failure }))
        handleCampusVerificationError(error, '确认交易')
        // 走到这里说明 `consume()` 成功过（凭证已被核销）、只有 confirm 失败：页面换成
        // 「确认完成面交」重试入口，这是写链建立的恢复态。迟到的写入前快照若放行，会撤下
        // 入口、把人打回 6 位码输入态（码已 CONSUMED，再输只会被拒）—— 这次尝试同样算
        // 「落定过页面」（#296 发现 1）。
        landPage()
      }
    } catch (error) {
      if (isStale(epoch)) return
      await settle()
      if (isStale(epoch)) return
      if (handleCampusVerificationError(error, '确认交易')) return
      // 错误码 → 落点与文案统一走 `features/transaction/meetup-code`：
      // 相机页的交易码浮层核销的是同一枚码，两处不再各写一份字面量（#674）。
      const failure = meetupRedeemFailure(isApiError(error) ? error.code : null)
      if (failure.kind === 'terminal') {
        // 已取消 / 已完成：刷新交易视图落到对应状态卡，确认入口同样必须撤下
        // —— 与自动 confirm 那条终态路径同一口径（#147 P2），终态没有「还差一步」。
        const dto = await fetchTransaction(targetId).catch(() => null)
        if (isStale(epoch)) return
        if (dto) {
          landWrite(dto)
        } else {
          // 重读失败（#296 发现 3）：409 已确证交易离开 PENDING_MEETUP，但拿不到是哪一种
          // 终态，而本地快照还停在 PENDING_MEETUP（核销被拒 = 6 位码输入态还在）。与
          // `verify` 内层 / `retryConfirm` 同款回退：丢掉这份不可信的旧快照，落到既有的
          // 「加载失败」态，「重试」走 bootstrap 重读后落到正确的终态卡。
          landFailed()
        }
        setConfirmPending(false)
        // 同一口径：在途核销撞上「已经完成」时也补播一次完成动效（CANCELLED 不播）
        if (dto && playsCompletionFx(dto.status)) setFxPhase('on')
        return
      }
      if (failure.kind === 'not-allowed') {
        // 只有出示方（卖家）会拿到 403：扫码语义已如实到达后端。
        // 不顺手自动重取（#176 取码幂等、码值不变，重取不会作废任何东西）——
        // 静默把一次核销失败变成展示动作会掩盖失败本身；落到「暂不展示」态，
        // 卖家重新进入本页即可取回同一枚码。
        setToken({ state: 'unavailable' })
        return
      }
      setInputError(failure.message)
    } finally {
      // 换账号后旧链的收尾不能落地：它会把新账号正在进行的核销 loading 关掉
      if (!isStale(epoch)) {
        setVerifying(false)
        setSubmitting(false)
      }
      // 先放锁再补刷新：放锁只认持锁代次，旧链放不掉新账号手里的锁（#147 P2）
      submitLock.current = releaseLock(submitLock.current, epoch)
      flushPendingSync(epoch)
    }
  }

  /** 核销成功但 confirm 尚未落定（网络失败）时的重试入口 */
  const retryConfirm = async (epoch: number) => {
    // 与 `verify` 共用同一把锁：两个入口的按钮在同一 tick 里都可能被连点
    if (!tx || !canAcquire(submitLock.current, epoch)) return
    if (!guardCampusVerified(user, '确认交易')) return
    submitLock.current = epoch
    writeSeq.current += 1
    // #462：重试确认同样是「确认交易」这个动作，也要一个 TX 授权（不 await）。
    void requestSubscribe(['TX'])
    setSubmitting(true)
    try {
      const dto = await confirmTransaction(tx.id)
      if (isStale(epoch)) return
      landWrite(dto)
      setConfirmPending(nextConfirmPending({ kind: 'ok', status: dto.status }))
      if (playsCompletionFx(dto.status)) setFxPhase('on')
    } catch (error) {
      if (isStale(epoch)) return
      if (handleCampusVerificationError(error, '确认交易')) return
      const failure = classifyConfirmFailure(isApiError(error) ? error.code : null)
      if (failure === 'terminal') {
        // 等待期间交易被取消/完成：落到对应状态卡，确认入口随之消失
        const dto = await fetchTransaction(tx.id).catch(() => null)
        if (isStale(epoch)) return
        if (dto) {
          landWrite(dto)
        } else {
          // 同 `verify` 内层：读不到是哪一种终态时，这份旧快照也不能再拿来渲染
          landFailed()
        }
        setConfirmPending(pendingAfterTerminalRefetch(dto))
        if (dto && playsCompletionFx(dto.status)) setFxPhase('on')
        return
      }
      void Taro.showToast({ title: '确认失败，请稍后重试', icon: 'none' })
      // 重试失败但入口保持（页面仍是写链建立的恢复态）：迟到的写入前快照同样不许把它
      // 撤销 —— 与 `verify` 那条是同一条不变量（#296 发现 1）。
      landPage()
    } finally {
      if (!isStale(epoch)) setSubmitting(false)
      submitLock.current = releaseLock(submitLock.current, epoch)
      flushPendingSync(epoch)
    }
  }

  /* --------------------------------------- 返回本页：与服务端重同步（#170 D） */

  /**
   * 重读服务端状态（#147 返回刷新 / #170 D）。
   *
   * 只做两件事：把交易刷到最新，以及重算买家的恢复口径 —— 与 `bootstrap` 同一判据
   * （`sellerConfirmedAt` 已盖**且**凭证真为 CONSUMED 才恢复确认入口；前者单独不能
   * 当核销证明，Web 端普通 confirm 也会盖它）。终态一律撤下确认入口。
   *
   * **不自动重取凭证**：卖家侧「重新取码」是显式动作（见 `TokenView` 的 unavailable
   * 说明），自动重取会把一次核销失败静默变成展示动作。
   *
   * 尽力而为：失败不改动页面（不弹错、不打到错误态），旧快照仍可操作，下次返回再补。
   *
   * 三道守卫各管一段，缺一不可（审查 R6）：账号代次管换账号、**落地过**的写入管本页
   * 写入、读取序号管同一账号内两次返回的响应反序。交易读取之后的凭证状态读取是**第二个
   * 异步窗口**，也必须按同一次读取任务校验。
   */
  const syncOnShow = async (epoch: number) => {
    const targetId = scanRef.current?.transactionId ?? routeTxId
    if (!targetId) return
    /**
     * 本次返回读取的任务序号（审查 R6）。发请求**之前**同步取，两段 await 之后各校验
     * 一次：期间只要又发生了一次返回读取，这份结果就已经旧了，由新的那次负责落地。
     * 这里**不置** `pendingSync` —— 接手的是另一次真实读取，不是一次写入。
     */
    const readId = showReadSeq.current + 1
    showReadSeq.current = readId
    /** 本代次有写入在飞：此刻落地会覆盖写入结果，改为挂起，等写链收尾再补 */
    const writeInFlight = () => submitLock.current === epoch
    /** 这份快照发出时的写入**尝试**序号：回来时若有落地过的写入超越它，这份快照就旧了 */
    const seenWrites = writeSeq.current
    try {
      const dto = await fetchTransaction(targetId)
      if (isStale(epoch)) return
      if (sequenceSuperseded(readId, showReadSeq.current)) return
      if (writeInFlight()) {
        pendingSync.current = true
        return
      }
      // 写入已经飞完并落下最新 DTO：这份写入前的快照只会把它盖回去（#147 审查 F2）
      if (writeLandedSince(seenWrites, landedSeq.current)) return
      setTx(dto)
      setLoadError(null)
      if (dto.status !== 'PENDING_MEETUP') {
        setConfirmPending(false) // 终态：确认入口必须撤下（同 #147 P2 的口径）
        return
      }
      if (dto.role !== 'buyer') {
        // 非买家没有「还差最后一步确认」这个入口，顺带把不变量收干净
        setConfirmPending(false)
        return
      }
      if (dto.sellerConfirmedAt === null || dto.buyerConfirmedAt !== null) {
        setConfirmPending(false)
        return
      }
      const tokenStatus = await fetchMeetupTokenStatus(targetId).catch(() => null)
      if (isStale(epoch)) return
      // 第二个异步窗口同样属于**这一次**读取：交易那段通过之后又返回过一次，这份凭证
      // 状态就不能再拿去改确认入口
      if (sequenceSuperseded(readId, showReadSeq.current)) return
      if (writeInFlight()) {
        pendingSync.current = true
        return
      }
      // 同上：这一步之前若有写入落定，入口该由写链说了算，别用旧快照覆盖
      if (writeLandedSince(seenWrites, landedSeq.current)) return
      // 读不到凭证状态就别动这个标记：失败是「不知道」，不是「没核销」。
      // 当成 false 会把买家从恢复好的确认入口打回 6 位码输入态，而码已 CONSUMED，
      // 手输只会被后端以「已被使用」拒掉 —— 双方都完不成，只能退出重进。
      // （`bootstrap` 那边同样是 `.catch(() => null)`，但那里失败只是「不置位」，安全。）
      if (tokenStatus) setConfirmPending(tokenStatus.status === 'CONSUMED')
    } catch {
      // 重同步失败不动页面：不把可操作的页面打到错误态
    }
  }

  /**
   * 写链收尾时补做被挂起的返回刷新。
   * 旧账号的写链收尾只**原样返回** —— 既不补同步，也不动新账号的挂起标记：
   * 清了它就等于把新账号那次刷新丢了（与放锁同一条代次规则）。标记只有一个来源，
   * 就是当前代次的 `useDidShow` 或 `syncOnShow`，所以留着一定有人接手。
   */
  const flushPendingSync = (epoch: number) => {
    const next = nextPendingSync(pendingSync.current, epoch, bootEpoch.current)
    pendingSync.current = next.pending
    if (next.sync) void syncOnShow(epoch)
  }

  /**
   * 从扫码页返回时重同步。首次 show **跳过**：那一次由登录态 effect 负责
   * （冷启动时 `authStatus` 可能还是 `unknown`，交给它时点才准），不跳过就会一进页双发。
   * 回调里读 `authStatus` / `userId` 走 ref（与 `pages/orders-buy`、`pages/match` 同款）。
   */
  const skipFirstShow = useRef(true)
  const authedRef = useRef(false)
  authedRef.current = authStatus === 'authed'
  const userIdRef = useRef<string | null>(null)
  userIdRef.current = userId
  useDidShow(() => {
    const decision = showSync({
      firstShow: skipFirstShow.current,
      authed: authedRef.current,
      userId: userIdRef.current,
      // 在途写入 = 持锁代次就是当前代次；旧代次的锁不算在途（那条链早已被判过期）
      submitInFlight: submitLock.current === bootEpoch.current,
    })
    skipFirstShow.current = false
    if (decision === 'skip') return
    // 真实返回（含在飞写入被挂起的那次）：评价对账块随之重读（见 showTick 的说明）
    setShowTick((tick) => tick + 1)
    if (decision === 'defer') {
      pendingSync.current = true
      return
    }
    void syncOnShow(bootEpoch.current)
  })

  const goHome = () => {
    void Taro.switchTab({ url: '/pages/home/index' })
  }

  /**
   * 「返回我的订单」：订单页拆成了「我买到的 / 我卖出的」两页，按**本单里我的角色**
   * 回到对应那页。`tx` 还没加载出来时退到「我买到的」—— 那页至少有「去首页看看」的出口。
   */
  const goOrders = () => {
    const url =
      tx?.role === 'seller'
        ? '/pkg-trade/pages/orders-sell/index'
        : '/pkg-trade/pages/orders-buy/index'
    void Taro.navigateTo({ url })
  }

  const openScanner = () => {
    // 带 from=meetup：扫码页据此给出「输入 6 位码」（点了返回本页输入）
    void Taro.navigateTo({ url: scanPageUrl('scan', { fromMeetup: true }) })
  }

  /**
   * 手动输入 6 格。
   *
   * 支持整串粘贴：输入框 maxlength=6，一次粘进来的多位会在 `onInput` 里逐格分配，
   * 与设计稿「6 个独立格子」的观感一致，又不必依赖六个真实输入框。
   */
  const onDigitsInput = (raw: string) => {
    // 归一规则与相机页浮层同源（去非数字、截 6 位）：见 `normalizeMeetupCode`
    const clean = normalizeMeetupCode(raw)
    const next = ['', '', '', '', '', '']
    clean.split('').forEach((ch, i) => {
      next[i] = ch
    })
    setDigits(next)
    setInputError('')
  }

  const joined = digits.join('')
  /**
   * 格式校验与相机页的交易码浮层同源（#674）：位数不足的文案只有 `meetup-code` 一份。
   * 不足 6 位时按钮仍是「关」的样子，但点下去要给一句为什么（光按钮不响应等于没校验）。
   */
  const formatError = meetupCodeInputError(joined)
  const canSubmit = formatError === null && !submitting

  const submit = () => {
    if (!tx) return
    if (formatError !== null) {
      setInputError(formatError)
      return
    }
    if (!canSubmit) return
    void consumeCode(tx.id, joined, bootEpoch.current)
  }

  /* ------------------------------------------------- 派生视图状态 */

  const isSeller = tx?.role === 'seller'
  const done = tx?.status === 'COMPLETED'
  const cancelled = tx?.status === 'CANCELLED'
  const unavailable = token?.state === 'unavailable'
  const readyToken = token?.state === 'ready' ? token.token : null
  const qrImage = readyToken ? qrDataUrl(readyToken.qrPayload) : ''

  /** 核验态只在买家侧出现（卖家不提交交易码） */
  const showVerify = verifying && !isSeller && !done && !cancelled

  const statusPill = done
    ? { label: '已完成', cls: 'is-done', note: '本单已归档 · 交易码已失效' }
    : cancelled
      ? { label: '已取消', cls: 'is-cancel', note: '本单已取消 · 交易码已失效' }
      : {
          label: '待面交',
          cls: 'is-pending',
          // 稿的 mono 备注行：买家「扫码进入本单」/ 卖家「本单一次性凭证 · 面交后失效」
          note: isSeller ? '本单一次性凭证 · 面交后失效' : '扫码进入本单',
        }

  /** 完成页文案按视角分（稿 ⑤：双方同构，只有文字不同） */
  const doneText = isSeller
    ? '本次面交已确认，对方已确认收到本单商品，本单已归档。感谢你在鱼小应完成当面交易。'
    : '本次面交已确认，你已收到本单商品，本单已归档。感谢你在鱼小应完成当面交易。'

  /**
   * 完成动效的光爆原点：必须量 `.meetup__suc-stage`（不带动画的定位盒），
   * 不能量徽章本身 —— 徽章正在跑 `meetup-burst-flip`（0% 就是 rotateY(-720deg)
   * scale(.12)），量它等于量一个正在缩放的盒子。
   *
   * **量到之前不挂特效层**（渲染处判 `fxTop > 0`）：这个 effect 与「首次挂载
   * `.meetup__suc-stage`」是同一次提交，而 Taro 的 `setData` 是异步刷的
   * （`@tarojs/runtime` 的 `scheduleTask` 走 `setTimeout`）。若照常挂层，原点在
   * 量到之前是 0，闪光与冲击环会先从**屏幕顶边**炸开再瞬移到徽章。
   */
  const [fxTop, setFxTop] = useState(0)

  useEffect(() => {
    if (fxPhase !== 'on') return
    let cancelled = false

    const measure = () => {
      Taro.nextTick(() => {
        Taro.createSelectorQuery()
          .select('.meetup__suc-stage')
          .boundingClientRect()
          .exec((res) => {
            if (cancelled) return
            const rect = res?.[0] as { top?: number; height?: number } | undefined
            if (typeof rect?.top === 'number' && typeof rect.height === 'number') {
              // 光爆层是 `position: fixed` 铺满视口，原点直接用视口坐标即可
              setFxTop(Math.round(rect.top + rect.height / 2))
              return
            }
            // 量不到（节点还没上屏）：按布局算一遍兜底 —— 完成后徽章中心 =
            // 168(页头) + 24 + 46(状态行) + 252(成功区上留白) + 82(徽章半径) = 572rpx，
            // rpx → px 用 windowWidth / 750 换算（不能用 statusBarHeight 相加，
            // 那 168rpx 里已经含了状态栏）。绝不把原点留在 0。
            try {
              const info = Taro.getWindowInfo()
              const width = info.windowWidth || 390
              setFxTop(Math.round((572 * width) / 750))
            } catch {
              setFxTop(280)
            }
          })
      })
    }

    // 先在页首（稿也是先回页首再播）。pageScrollTo 是异步的，必须等它落定再量，
    // 否则读到的可能是滚动前的坐标。失败也要继续量，不能把动效卡掉。
    Taro.pageScrollTo({ scrollTop: 0, duration: 0 }).then(
      () => {
        if (!cancelled) measure()
      },
      () => {
        if (!cancelled) measure()
      },
    )

    return () => {
      cancelled = true
    }
  }, [fxPhase])

  /**
   * 未登录 / 登录态未就绪：守卫在跳转，这里同时**拦住渲染**。
   * 本页全部数据来自真实 API，不拦的话跳转落地前会先画一帧空数据。
   */
  if (authStatus !== 'authed') return <AuthRequired restoring={authStatus === 'unknown'} />

  const dealCard = tx ? (
    <View className="meetup__deal">
      <View className="meetup__deal-thumb">
        <Image className="meetup__deal-img" src={tx.listing.coverUrl ?? ''} mode="aspectFill" />
      </View>
      <View className="meetup__deal-info">
        <Text className="meetup__deal-title">{tx.listing.title}</Text>
        <Text className="meetup__deal-sub num">
          {`${tx.role === 'buyer' ? '卖家' : '买家'} ${tx.counterpart.nickname} · 订单创建 ${relativeLabel(tx.createdAt)}`}
        </Text>
      </View>
      <Text className="meetup__deal-amount num">¥{formatAmount(tx.amountCents)}</Text>
    </View>
  ) : null

  const openDisputeDetail = (disputeId: string) => {
    void Taro.navigateTo({
      url: `/pkg-trade/pages/dispute-detail/index?id=${encodeURIComponent(disputeId)}`,
    })
  }

  const openDispute = () => {
    const entry = disputeEntry
    if (entry === null || tx === null) return
    if (entry.kind === 'view') {
      openDisputeDetail(entry.dispute.id)
      return
    }
    if (entry.kind === 'file') {
      void Taro.navigateTo({
        url: `/pkg-trade/pages/dispute-create/index?transactionId=${encodeURIComponent(tx.id)}`,
      })
      return
    }
    // closed（窗口外）：只读提示，没有落点
  }

  /**
   * 入口卡文案（纯函数在 `features/disputes/view.ts`，三种形态都已穷尽）。
   * 窗口判定只在 `disputeEntryOf` 里做一次 —— 页面不重复实现 30 天算法。
   */
  const disputeEntryCopy = disputeEntry === null ? null : disputeEntryCopyOf(disputeEntry)
  const disputeEntrySub =
    disputeEntry !== null && disputeEntry.kind === 'view'
      ? `${DISPUTE_STATUS_META[disputeEntry.dispute.status].label} · ${disputeEntryCopy?.sub ?? ''}`
      : disputeEntryCopy?.sub
  /**
   * 「发起」与「查看已有争议」可以同时存在，但次要入口**只给一条**（纯函数
   * `disputeSecondaryOf`）：本人终态争议优先，否则对方那条；两条同时摆会分不清点哪个。
   */
  const disputeSecondary = disputeEntry === null ? null : disputeSecondaryOf(disputeEntry)

  return (
    <View className="meetup">
      <View className="meetup__bg" />

      {/* 顶栏标题按视角不同（稿 ①）：买家「输入交易码」/ 卖家「交易码」。
          交易还没读回来时**不给标题** —— 按 `isSeller` 猜会把卖家的页面临时显示成
          「输入交易码」（isSeller 在 tx 为 null 时是 false）；报错态也不该有标题。 */}
      <NavBar
        title={tx ? (isSeller ? '交易码' : '输入交易码') : undefined}
        titleAlign="center"
        glass
      />

      {/* 完成动效的全屏特效层：铺满视口、按屏缘裁切（稿 `.fx` 挂在 `.screen` 直下）。
          必须等原点量到再挂（`fxTop > 0`），否则闪光/冲击环会先从屏幕顶边炸开再瞬移。 */}
      {fxPhase === 'on' && done && fxTop > 0 ? (
        <View className="meetup__fx">
          <View className="meetup__fx-flash" />
          <View className="meetup__fx-origin" style={{ top: `${fxTop}px` }}>
            <View className="meetup__fx-glow" />
            <View className="meetup__fx-wave" />
            <View className="meetup__fx-wave meetup__fx-wave--2" />
            <View className="meetup__fx-wave meetup__fx-wave--3" />
            <View className="meetup__fx-particles">
              {FX_PARTICLES.map((id) => (
                <View key={id} className="meetup__fx-p" />
              ))}
            </View>
          </View>
        </View>
      ) : null}

      <View className="meetup__head">
        <View className="meetup__statusrow">
          {tx ? <Text className={`meetup__st ${statusPill.cls}`}>{statusPill.label}</Text> : null}
          {tx ? <Text className="meetup__statusnote num">{statusPill.note}</Text> : null}
        </View>
        {/* 完成页由摘要卡承担商品信息，其余状态都挂商品卡（稿：完成态摘掉页头商品卡） */}
        {done ? null : dealCard}
      </View>

      {/* ---------- 交易争议入口（#497）：本人未决优先「查看」，窗口内都可发起（含撤回/驳回后
          重新发起），窗口外只给只读提示（不给点不动的入口） ---------- */}
      {loadError === null && disputeEntryCopy !== null ? (
        <>
          <View
            className={`meetup__dispute${disputeEntryCopy.off ? ' is-off' : ''}`}
            onClick={disputeEntryCopy.off ? undefined : openDispute}
          >
            <View className="meetup__dispute-ic">
              <Image className="meetup__dispute-ic-img" src={ICONS.shieldFg} mode="aspectFit" />
            </View>
            <View className="meetup__dispute-main">
              <Text className="meetup__dispute-title">{disputeEntryCopy.title}</Text>
              <Text className="meetup__dispute-sub">{disputeEntrySub}</Text>
            </View>
            <Text className="meetup__dispute-act">{disputeEntryCopy.act}</Text>
          </View>
          {disputeSecondary !== null ? (
            <Text
              className="meetup__dispute-sec"
              onClick={() => openDisputeDetail(disputeSecondary.dispute.id)}
            >
              {disputeSecondary.label}
            </Text>
          ) : null}
        </>
      ) : null}

      {/* ---------- 交易不存在 / 非参与者：404 不泄漏存在性 ---------- */}
      {loadError === 'notFound' ? (
        <View className="meetup__varcard">
          <View className="meetup__vdisc meetup__vdisc--danger">
            <Image className="meetup__vdisc-ic" src={ICONS.warnFg} mode="aspectFit" />
          </View>
          <Text className="meetup__varcard-title">找不到这笔交易</Text>
          <Text className="meetup__varcard-text">
            交易码仅本单的买家与卖家本人可查看或输入，请从自己的「我的订单」进入本单。
          </Text>
          <View className="meetup__varcard-acts">
            <View className="meetup__btn meetup__btn--sec" onClick={goOrders}>
              <Text>返回我的订单</Text>
            </View>
          </View>
        </View>
      ) : null}

      {/* ---------- 加载失败（网络 / 服务器） ---------- */}
      {loadError === 'failed' ? (
        <View className="meetup__varcard">
          <View className="meetup__vdisc meetup__vdisc--warn">
            <Image className="meetup__vdisc-ic" src={ICONS.warnDanger} mode="aspectFit" />
          </View>
          <Text className="meetup__varcard-title">加载失败</Text>
          <Text className="meetup__varcard-text">网络不给力，请稍后重试。</Text>
          <View className="meetup__varcard-acts">
            {/* 冷启动认证恢复后的那次定位也可能撞上网络失败 —— 没有「重试」的话
                页面就停在死局（#168 审查阻塞点 2）。重试与首次定位同走 bootstrap。 */}
            <View
              className="meetup__btn meetup__btn--sec"
              onClick={() => void bootstrap(bootEpoch.current)}
            >
              <Text>重试</Text>
            </View>
          </View>
        </View>
      ) : null}

      {/* ---------- 扫到的不是本应用的交易码 ---------- */}
      {scannedInvalid ? (
        <View className="meetup__varcard">
          <View className="meetup__vdisc meetup__vdisc--danger">
            <Image className="meetup__vdisc-ic" src={ICONS.warnFg} mode="aspectFit" />
          </View>
          <Text className="meetup__varcard-title">这不是鱼小应的交易码</Text>
          <Text className="meetup__varcard-text">
            请扫对方「交易码」页面上的二维码，或输入对方展示的 6 位数字。
          </Text>
        </View>
      ) : null}

      {/* ---------- 核验态（稿 ③）：只有一个转圈，圈里不放任何字 ---------- */}
      {showVerify ? (
        <View className="meetup__verify">
          <View className="meetup__vspin">
            <View className="meetup__vspin-ring" />
          </View>
        </View>
      ) : null}

      {/* ---------- 已完成 / 已取消：终态卡 ---------- */}
      {tx && (done || cancelled) ? (
        done ? (
          <>
            {/*
              震屏只包内容，**不能包吸底操作栏**：`.meetup__hit` 的
              `animation: meetup-hit … both` 会永久保留末帧的 `transform`，
              而「保留的 transform（哪怕单位矩阵）会让该元素成为 position:fixed
              后代的包含块」—— 包住的话吸底栏就不再相对视口定位，会跟着内容滚走。
              稿里 `is-hit` 也只挂在 `.content` 上、`.actionbar` 是兄弟节点。
            */}
            <View className={fxPhase === 'on' ? 'meetup__hit' : undefined}>
              <View className="meetup__success">
                <View className="meetup__suc-stage">
                  <View className="meetup__suc-halo" />
                  <View className="meetup__suc-ring" />
                  <View className="meetup__suc-ring meetup__suc-ring--2" />
                  <View className="meetup__suc-ring meetup__suc-ring--3" />
                  <View className="meetup__suc-disc">
                    {/* 对勾自绘：`<View>` + 两条边框（稿要求内联 path 才能做 dash，
                        小程序无内联 SVG，改用量出尺寸的 CSS 勾，见 index.scss） */}
                    <View className="meetup__suc-check" />
                  </View>
                </View>
                <Text className="meetup__suc-title">交易已完成</Text>
                <Text className="meetup__suc-text">{doneText}</Text>
              </View>

              <View className="meetup__sumcard">
                <View className="meetup__sum-thumb">
                  <Image
                    className="meetup__sum-img"
                    src={tx.listing.coverUrl ?? ''}
                    mode="aspectFill"
                  />
                </View>
                <View className="meetup__sum-info">
                  <Text className="meetup__sum-title">{tx.listing.title}</Text>
                  {/* 完成页摘要卡的称谓按视角对调（稿 ⑤） */}
                  <Text className="meetup__sum-sub num">
                    {`与 ${tx.role === 'buyer' ? '卖家' : '买家'} ${tx.counterpart.nickname} · 已完成面交`}
                  </Text>
                </View>
                <Text className="meetup__sum-amount num">¥{formatAmount(tx.amountCents)}</Text>
              </View>

              {/* 终态后凭证行已随交易同事务删除（#147），取码接口也只会拿到 409：
                  这里如实展示「已失效」。明文只由卖家的取码响应给出，买家侧没有任何接口能回显数字。 */}
              <Text className="meetup__dead num">
                本单交易码 <Text className="meetup__dead-code">已失效</Text>
              </Text>
            </View>

            {/* 交易评价（#195 两方读路径 + #475 写入口）：完成态的对账块。
                与吸底栏一样放在震屏包裹层**之外**：`.meetup__hit` 永久保留末帧
                transform，会把内部元素的 position:fixed 弹层拽成相对内容列定位
                （见上面关于包含块的说明），而本块的「写评价」要弹共享评价弹层。
                `reloadSignal` 是返回本页时自增的 show 代次 —— 评价落库不 touch
                transactions.updated_at，离页期间对方刚评的情况只能靠它触发重读。 */}
            <MeetupReviewBlock
              transactionId={tx.id}
              myRole={tx.role}
              listingTitle={tx.listing.title}
              reloadSignal={showTick}
            />

            {/* 吸底栏在震屏包裹层**之外**：见上面关于 `position: fixed` 包含块的说明 */}
            <View className={`meetup__bar${fxPhase === 'on' ? ' is-enter' : ''}`}>
              <View className="meetup__bar-btn meetup__btn--sec" onClick={goHome}>
                <Image className="meetup__bar-ic" src={ICONS.homeMuted} mode="aspectFit" />
                <Text>返回主页</Text>
              </View>
              {/* 主按钮（品牌渐变底 + 白字）不带图标：图标库是固定色 PNG，
                  没有白色的首页/订单图标，灰色图标压在蓝底上是缺陷（稿里的 SVG
                  继承 currentColor 才有白图标）。 */}
              <View className="meetup__bar-btn meetup__btn--main" onClick={goOrders}>
                <Text>查看订单</Text>
              </View>
            </View>
          </>
        ) : (
          <View className="meetup__varcard">
            <View className="meetup__vdisc meetup__vdisc--warn">
              <Image className="meetup__vdisc-ic" src={ICONS.warnDanger} mode="aspectFit" />
            </View>
            <Text className="meetup__varcard-title">交易已取消</Text>
            <Text className="meetup__varcard-text">本单已被取消，交易码随之失效。</Text>
            <View className="meetup__varcard-acts">
              <View className="meetup__btn meetup__btn--sec" onClick={goOrders}>
                <Text>返回我的订单</Text>
              </View>
            </View>
          </View>
        )
      ) : null}

      {/* ---------- 待面交：卖家出示 / 买家核销 ---------- */}
      {tx && !done && !cancelled && !showVerify ? (
        needsVerification ? (
          <View className="meetup__bar">
            <View
              className="meetup__bar-btn meetup__btn--main"
              onClick={() => void Taro.navigateTo({ url: CAMPUS_VERIFY_PAGE })}
            >
              <Text>{CAMPUS_VERIFY_ACTION}</Text>
            </View>
          </View>
        ) : isSeller ? (
          <>
            <View className="meetup__sec">
              <Text className="meetup__sec-title">我的交易码</Text>
              <Text className="meetup__sec-note num">6 位数字</Text>
            </View>

            {token?.state === 'ready-to-issue' ? (
              <View className="meetup__bar">
                <View
                  className="meetup__bar-btn meetup__btn--main"
                  onClick={() => void ensureToken(tx.id, bootEpoch.current)}
                >
                  <Text>出示交易码</Text>
                </View>
              </View>
            ) : unavailable ? (
              <View className="meetup__varcard">
                <View className="meetup__vdisc meetup__vdisc--warn">
                  <Image className="meetup__vdisc-ic" src={ICONS.warnDanger} mode="aspectFit" />
                </View>
                <Text className="meetup__varcard-title">这是你出示的交易码</Text>
                <Text className="meetup__varcard-text">
                  交易码不能由你本人核销。点「重新取码」即可取回本单的同一枚码 ——
                  交易码不会变，也不存在「旧码作废」。
                </Text>
                <View className="meetup__varcard-acts">
                  {/* #176 起取码幂等（确保并读取）：这里重新取到的是**同一枚**码，
                      既不会换码、也不会作废对方手里的那枚；取码同时清零失败计数与锁定。 */}
                  <View
                    className="meetup__btn meetup__btn--sec"
                    onClick={() => void ensureToken(tx.id, bootEpoch.current, true)}
                  >
                    <Text>重新取码</Text>
                  </View>
                </View>
              </View>
            ) : readyToken ? (
              <>
                <View className="meetup__codecard">
                  <View className="meetup__digits">
                    {CODE_SLOTS.map((slot) => (
                      <Text key={slot.id} className="meetup__digit num">
                        {readyToken.code[slot.index] ?? ''}
                      </Text>
                    ))}
                  </View>
                  <Text className="meetup__code-ttl num">本单交易码 · 面交完成后自动失效</Text>

                  <View className="meetup__hair" />

                  <View className="meetup__qr">
                    <View className="meetup__qr-box">
                      <Image className="meetup__qr-ic" src={qrImage} mode="aspectFit" />
                    </View>
                    <Text className="meetup__qr-cap">请对方在鱼小应内扫码</Text>
                  </View>
                </View>

                <View className="meetup__notice">
                  <Image className="meetup__notice-ic" src={ICONS.lockFg} mode="aspectFit" />
                  <Text className="meetup__notice-tx">
                    交易码一次性有效，面交完成后自动失效；请勿截图或转发，仅当面出示。
                  </Text>
                </View>

                {/* 卖家等待条：稿 ④ 的双机联动在小程序里无数据来源，改成如实语义 */}
                <View className="meetup__waitline">
                  <View className="meetup__wait-dot" />
                  <Text>等待对方扫码或输入交易码</Text>
                </View>

                {/* 取码幂等（#176）：重复取回**同一枚**码，同时清零 failed_attempts /
                    locked_until —— 对方连续输错被锁后，卖家在这里点一下即可解锁，
                    码值不变、买家手里的码也不会作废。 */}
                <View className="meetup__codeact">
                  <View
                    className="meetup__btn meetup__btn--sec"
                    onClick={() => void ensureToken(tx.id, bootEpoch.current, true)}
                  >
                    <Text>重新取码</Text>
                  </View>
                </View>
                <Text className="meetup__hint">
                  对方连续输错被锁定后，点「重新取码」即可解锁；交易码不会变。
                </Text>
              </>
            ) : token === null || token.state === 'issuing' ? (
              <View className="meetup__codecard">
                <View className="meetup__digits">
                  {CODE_SLOTS.map((slot) => (
                    <Text key={slot.id} className="meetup__digit num">
                      ·
                    </Text>
                  ))}
                </View>
                <Text className="meetup__code-ttl num">交易码加载中…</Text>
              </View>
            ) : (
              /* 兜底：凡是「不是加载中、不是就绪、也不是暂不展示」的凭证态都落到这张卡，
                 而这张卡必定带「重新取码」入口。取码失败原本落回 `null`、与「还没开始取码」
                 共用加载屏，卖家只能干等 —— 把重试入口放在兜底分支，以后新增凭证状态
                 也不可能再卡在「加载中…」上。 */
              <View className="meetup__varcard">
                <View className="meetup__vdisc meetup__vdisc--warn">
                  <Image className="meetup__vdisc-ic" src={ICONS.warnDanger} mode="aspectFit" />
                </View>
                <Text className="meetup__varcard-title">交易码没能取回来</Text>
                <Text className="meetup__varcard-text">
                  网络或服务异常，本单交易码暂时取不到。点「重新取码」重试即可 ——
                  交易码不会变，取回的仍是同一枚。
                </Text>
                <View className="meetup__varcard-acts">
                  {/* 与 unavailable 那条同一枚按钮、同一份幂等语义（#176）：
                      重试取回的是**同一枚**码，不换码、不作废，同时清零失败计数与锁定。 */}
                  <View
                    className="meetup__btn meetup__btn--sec"
                    onClick={() => void ensureToken(tx.id, bootEpoch.current, true)}
                  >
                    <Text>重新取码</Text>
                  </View>
                </View>
              </View>
            )}
          </>
        ) : confirmPending ? (
          <>
            {/* 凭证已核销（含跨页面/重启后从服务端状态恢复，审查 P1-2）：
                一次性 token 已 CONSUMED，再输入只会得到 CONSUMED —— 只给确认出口。 */}
            <Text className="meetup__hint">{MEETUP_CONFIRM_HINT}</Text>
            <Text className="meetup__flash">等待你确认完成面交。</Text>
            <View className="meetup__bar">
              <View
                className={`meetup__bar-btn meetup__btn--main${submitting ? ' is-off' : ''}`}
                onClick={() => void retryConfirm(bootEpoch.current)}
              >
                {submitting ? <View className="meetup__spin" /> : null}
                <Text>{submitting ? '确认中…' : MEETUP_CONFIRM_ACTION}</Text>
              </View>
            </View>
          </>
        ) : (
          <>
            <View className="meetup__sec">
              <Text className="meetup__sec-title">输入对方的交易码</Text>
              <Text className="meetup__sec-note num">6 位数字</Text>
            </View>
            <Text className="meetup__hint">
              请对方在 TA 的「交易码」页面出示二维码或 6 位数字，扫码或输入后即可完成核销。
            </Text>

            {/*
                六个格子视觉上是独立的，但只挂一个透明输入框：
                六个真实 Input 在小程序里会各自弹键盘、光标乱跳，且整串粘贴无法分配。
                这里用一个覆盖整行、字号透明的 Input 承接输入与粘贴，下面画格子。
              */}
            <View className="meetup__cells">
              {INPUT_CELLS.map((cell) => {
                const ch = digits[cell.index] ?? ''
                return (
                  <View
                    key={cell.id}
                    className={`meetup__cell${ch ? ' is-filled' : ''}${
                      inputError && ch ? ' is-bad' : ''
                    }${cell.index === joined.length && !inputError ? ' is-focus' : ''}`}
                  >
                    <Text className="meetup__cell-tx num">{ch}</Text>
                  </View>
                )
              })}
              <Input
                className="meetup__cells-input"
                type="number"
                maxlength={6}
                value={joined}
                onInput={(event) => onDigitsInput(event.detail.value)}
              />
            </View>

            {inputError ? (
              <View className="meetup__errbox">
                <Image className="meetup__err-ic" src={ICONS.warnDanger} mode="aspectFit" />
                <Text className="meetup__err-tx">{inputError}</Text>
              </View>
            ) : null}

            <View className="meetup__bar">
              <View className="meetup__bar-btn meetup__btn--sec" onClick={openScanner}>
                <Image className="meetup__bar-ic" src={ICONS.qrFg} mode="aspectFit" />
                <Text>扫码验证</Text>
              </View>
              <View
                className={`meetup__bar-btn meetup__btn--main${canSubmit ? '' : ' is-off'}`}
                onClick={submit}
              >
                <Text>确认</Text>
              </View>
            </View>

            <View className="meetup__notice">
              <Image className="meetup__notice-ic" src={ICONS.lockFg} mode="aspectFit" />
              <Text className="meetup__notice-tx">
                交易码一次性有效，核销成功即完成面交确认；重复提交不会重复成交。
              </Text>
            </View>
          </>
        )
      ) : null}
    </View>
  )
}
