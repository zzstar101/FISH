import type {
  ListingCard,
  ListingDetail,
  ListingModerationStatus,
} from '@fish/contracts/listings/schema'
import { Image, Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePageScroll, usePullDownRefresh, useRouter } from '@tarojs/taro'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import { EMPTY_ICONS } from '@/assets/page-illustrations/empty'
import AuthRequired from '@/components/auth-required'
import BackTop, { BACK_TOP_THRESHOLD } from '@/components/back-top'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { fetchConversationPage, fetchMessagePage } from '@/features/chat/api'
import { toMockListing } from '@/features/listing/adapt'
import {
  deleteListing,
  fetchMyListings,
  offlineListing,
  relistListing,
} from '@/features/listing/api'
import { requestSellEdit } from '@/features/listing/edit-target'
import { rejectionNote } from '@/features/listing/moderation-reason'
import { requestSubscribe } from '@/features/subscribe/request'
import { acceptTransaction, rejectProposal } from '@/features/transaction/api'
import { formatAmount } from '@/lib/money'
import { readNavMetrics } from '@/lib/nav-metrics'
import { isApiError } from '@/lib/request'
import { relativeTimeOf } from '@/lib/time'
import type { MockListing } from '@/mock/types'
import {
  canDelete,
  canEdit,
  canOffline,
  cardLabel,
  countBySegment,
  emptyText,
  emptyTitle,
  initialSegmentOf,
  lockNote,
  type MyListSegment,
  pillClassOf,
  SEGMENTS,
  segmentLabel,
  segmentOf,
} from './list'
import { loadPendingIndex, type PendingIndex, type PendingProposal } from './pending'
import './index.scss'

/**
 * C4 我的发布（1版稿 `小程序1版mylist.html`，真实读写见 #89 mylist 行 / #74）。
 *
 * 数据源两路，合起来才是这一页：
 *
 * 1. `GET /listings?sellerId=自己` —— 本人视角的**全部状态**商品（只有本人视角才会把
 *    `status` 过滤打开，所以 OFFLINE / SOLD 也拿得到）。分段计数由本地按卡片算
 *    （服务端 feed 不返回分档计数）。
 * 2. 卖家自己的会话 —— 「谁在等我点头」这一半事实**只在会话里**（见下）。
 *
 * ## 顶栏（1版稿 ②③：两级顶栏一起钉在屏顶）
 *
 * 稿把「返回钮 + 居中标题」并进小程序导航条，第二级「状态分段」紧贴其下，两栏**都不参与
 * 滚动**，列表在它们下面滚；原稿那条「全部 7 件 · 在售 3 · …」统计行整段删掉（分段自己
 * 带计数，统计行只是把同一组数字再说一遍），27pt 大标题也随标题进栏一起删掉。
 *
 * 落地方式与同族的「收藏 / 历史 / 关注」三页**同一套**：`components/top-bar` 的 glass
 * 变体（`fixed` + 磨砂底 + 与原生胶囊的运行时避让 + 主行等高占位），分段控件进它的
 * `below` 槽与主行连成**同一块玻璃**。不用二级页那个漂浮的 `nav-bar` —— 它是
 * `position: absolute`、只有返回钮是实体，钉不住、也放不下副行。副行的占位由页面自补
 * （`.ml__header-gap`，组件不知道 `below` 多高）。
 *
 * 标题走**中槽 + 绝对定位到整栏中线**，而不是 `title` / `titleEm` 两个 prop（同
 * `pages/following`）：`components/top-bar` 的 `.topbar__row` 是普通 flex，`title` 渲染出来的
 * 标题**紧随返回钮左对齐**，而稿的 `.mp-title{left:50%;translate(-50%,-50%)}` 要求屏幕水平居中；
 * 中槽本身也不够（它只占「返回钮右侧 → 胶囊避让区左侧」那一段，在其中居中会偏左）。详见
 * JSX 处注释。
 *
 * ## 「待确认」段：稿的语义，但一半事实长在会话域
 *
 * 稿 ⑥ 把第二段从「已预订（成交前锁定）」改成**待确认**，并给出一张卡片该有的两样东西：
 * ① 谁在等（买家名字 + 等了多久）、② 能做什么（查看会话 / 拒绝 / 同意）。落地时这两样都
 * 有了着落，但**来源**与稿的演示数据不同：
 *
 * - 买家点「我想要」在后端不是商品状态，它只往会话写一条 `tx.proposal` SYSTEM 消息
 *   （`POST /transactions/proposals`），商品仍是 `ACTIVE`；只有**卖家接受**
 *   （`POST /transactions`，唯一创建交易行的端点）才会把商品置 `RESERVED`。
 *   所以「有买家在等」这件事必须从**卖家侧会话 + 会话内最后一个交易事件**推导，
 *   即 `./pending.ts` 的 `loadPendingIndex`。
 * - 因此本段装的是**两种**东西：`ACTIVE` + 未回应的提案（等卖家点头），以及 `RESERVED`
 *   （已同意、待面交）。后者是 `status` 本身就有的，卡片没有提案行。
 * - 「拒绝」= `POST /transactions/proposals/reject`（写 `tx.rejected`，商品留在在售）；
 *   「同意」= `POST /transactions`，金额取提案消息里的值（提案不落库，服务端无处可读）。
 *   同意之后这一件从「待确认」变成「已同意 · 等面交」，**交易码与面交流程长在订单页**，
 *   本页不重复实现 —— 所以本页给的是结果（`RESERVED`）与去处的提示，不做二维码那套。
 * - 「查看会话」对「待确认」是**精确**的一条（会话 id 来自提案所在的会话），对「已售出」
 *   落到消息 Tab 的会话列表 —— 商品读模型不带 `conversationId`，成交的会话 id 只
 *   存在于交易域（`TransactionDto.conversationId`），订单页拿得到、本页拿不到。
 *   这一条是**行为约束，不只是说明**：本页手里那条会话 id 是「最新一条卖家侧会话」，
 *   对已售出商品可能是另一个还在还价的买家，所以 `rows` 里只为「待确认」段带上它
 *   （见该处注释）。**不要**图省事给已售出也塞一个 id —— 那是把错的会话当成交记录。
 * - 「待确认」与「已售出」两段**不渲染编辑按钮**（稿 ⑥：等卖家点头前不可编辑；成交记录锁定）。
 *   「待确认」的「先别改」由卡片上那行「谁在等」与旁边的决策按钮表达，所以**不挂锁图标**
 *   （稿 ⑥ 也写了「待确认的『先别改』由买家那一行 + 决策按钮表达，不再挂锁图标」）。
 *
 * ## 与稿的**偏离**（不是漏做，是今天做不到 / 不做）
 *
 * 1. **「同意」不跳订单页**：稿里那一跳是演示外壳（订单页当时也只认 `view`）。真实链路上
 *    同意之后先要知道这笔交易确实建成了，本页重拉列表即可看到它进「待确认 · 等面交」；
 *    订单页就在「我的 → 我卖出的」里，不替用户跳过去。
 *
 * 稿里那句「重新上架 / 再次上架 · 浏览与想要数保留」兑现不了：这两个按钮**都是新建一条**
 * （Owner 2026-09-24 拍板），原条会留在原处 —— 新条有自己的浏览 / 想要数，不从原条继承。
 * 相关 toast 与弹层提示因此改成了能兑现的说法。
 *
 * **卡片上的计数行**：两个数今天都来自契约 —— `wants`（= 该商品已建会话的买家数，
 * Owner 2026-10-04 接线）与 `views`（= 近 30 天去重浏览人数，#192，Owner 2026-10-10 口径，
 * 裁决记录见 issue #192 的评论）。契约把两者都定成**必填非空**，真实接口下这里恒拿到真数；
 * 渲染层的 `?? 0` 只是 `MockListing.views` 类型可空（手写字面量构造）留下的安全网 ——
 * 已核对：演示 fixture 的 `SPECS.views`（`mock/catalog.ts`）是必填、`fetchers` 的详情分支
 * 不覆盖这两个键，所以**没有运行期路径会走到它**。
 *
 * **「再次上架」（已售出）与「重新上架」（已下架）都走服务端 `POST /listings/:id/relist`**：
 * 服务端在事务内复制原商品的文案字段与图片键，生成一条新的 `ACTIVE` 商品，原条保留在原处。
 * 这样就不需要用户重新选图；按钮只负责调用接口、刷新列表，并按错误码给提示。
 * 原商品仍可继续处理（删除等），不会因为重新上架而被改写。
 *
 * ## 其余保留的口径
 *
 * - **「审核」段（Owner 2026-09-28 拍板，取代 2026-09-24「审核态不参与这一页」的旧口径）**：
 *   发布后的审核阶段要有自己的分段，排在「在售」之后，装两种子状态 ——
 *   `REVIEW`（审核中）与 `BLOCKED`（不过审），两者在库里都是 `status = OFFLINE`，
 *   所以分段要同时读 `status` 与 `moderationStatus`（`./list.ts` 的 `segmentOf`）。
 *   子状态的动作按拍板收口：**审核中不给编辑 / 下架**（等结论），**不过审只给编辑 / 删除** ——
 *   编辑同样进出物页编辑态（提交后重审，`APPROVED` 会落回它原来的状态再走重新上架）；
 *   删除走 `DELETE /listings/:id` 的**物理删除**（二次确认后清除，只有不过审且无交易记录的商品
 *   能删，口径见 `features/listing/api.ts` 的 `deleteListing`）。
 *   审核通过的状态翻转在服务端（`moderation/store.ts` 的 `decideWithin`）：
 *   新发布放行后 `ACTIVE`（自动上架），编辑再审的恢复原状态 —— 卡片上的锁定说明因此
 *   只说「审核期间暂不可修改」，不承诺通过后去哪。
 * - **治理下架（平台下架）本段之外**：管理员下架在库里与「不过审」同形
 *   （`OFFLINE` + `BLOCKED`），只能靠契约新给的 `governanceDelisted` 分开（`list.ts` 文件头）。
 *   它落在**「已下架」**段、胶囊写「平台下架」，且不给编辑 / 重新上架 / 删除 ——
 *   那三个动作在服务端分别是 `LISTING_GOVERNANCE_BLOCKED` 与 `LISTING_NOT_DELETABLE`，
 *   摆出来就是死路。三个动作的判据一律走 `list.ts` 的 `canEdit` / `canOffline` / `canDelete`。
 * - **编辑入口只给在售 / 已下架 / 不过审**：`RESERVED` / `SOLD` 被交易锁定（与服务端
 *   `LOCKED_LISTING_STATUSES` 同一口径，违者 409），「待确认」按稿 ⑥ 也不给，
 *   「审核中」按 09-28 拍板不给。
 * - **下架要二次确认**（稿 ⑤ 的真状态机）：遮罩 + 居中确认卡，确认按钮有「默认可点 /
 *   下架中 / 失败重试」三态；成功与失败都以服务端响应为准，不本地假装成功。
 * - **删除也要二次确认**（Owner 2026-09-28 拍板），与下架共用同一套弹层形态。
 *   文案只说能兑现的：**商品行消失、图片记录 / 评论 / 收藏 / 相关会话（含聊天记录）被清除**
 *   —— 不写「不留痕迹」（审核审计行仍在，只是 `listing_id` 置空；见 `store.deleteListingAtomic`）。
 *   成功后本地直接移除这张卡（没有「挪到某个段」的过渡态），计数随 `cards` 自动重算。
 * - **「同意」以服务端结论为准**：商品置 `RESERVED` 是接受那一步的服务端行为，本地不假改；
 *   契约冻结的重试口径说 409 `LISTING_NOT_ACTIVE` 表示「商品已不是 ACTIVE」（并发买家赢了，
 *   或上一次其实已经成功），所以 409 一律**重拉列表**而不是直译成「同意失败」。
 * - **编辑入口**：交接走 `features/listing/edit-target.ts` 的一次性模块级变量，
 *   再用 `navigateTo` 把出物页压到本页之上（#629 之后出物页是二级页，返回即回本页）。
 * - **下拉刷新用微信原生**（`index.config.ts` + `usePullDownRefresh`，先例 `pages/orders-buy`）：
 *   稿里那套 pointer 事件的假 refresher 是小程序外的演示外壳，不实现。
 *
 * **账号作用域（correctness）**：`cards` / `confirming` / `segment` / `loading` / 待确认索引
 * 全都属于「当前登录用户」。换账号时必须在**渲染期同步**清空，并用加载代次丢弃迟到响应 ——
 * 否则会出现「B 的身份已经渲染、画的却是 A 的商品」，甚至拿着 A 的 listing id 去发下架请求。
 * 详见 `prevUserId` / `loadEpoch` 处的注释。
 */
type SubmitState = 'idle' | 'busy' | 'failed'

/** 一行的渲染视图：契约卡片投影成页面既有的 `MockListing`（`adapt.ts` 负责「不编造字段」） */
type Row = {
  listing: MockListing
  segment: MyListSegment
  statusLabel: string
  /** 胶囊配色：由分段 + 审核子状态 + 治理标记决定（见 `list.ts` 的 `pillClassOf`） */
  pillClass: string
  /** 审核子状态（只有「审核」段非 null）：`REVIEW` = 审核中，`BLOCKED` = 不过审 */
  moderation: ListingModerationStatus | null
  /** 平台（治理）下架：与「不过审」在库里同形，但出路是找平台（见 `list.ts` 文件头） */
  governanceDelisted: boolean
  /** 这一行能做什么 —— 三个动作的判据都由 `list.ts` 的纯函数给（见那三个函数的说明） */
  canEdit: boolean
  canOffline: boolean
  canDelete: boolean
  /**
   * 不过审的原因（已翻成人话并截断），只有「不过审」这一种子状态非 null。
   *
   * Owner 2026-09-28 拍板：红字标在**编辑区上方**，卖家才知道该改哪里。
   * 判据与文案在 `features/listing/moderation-reason.ts`（可测）。
   */
  rejection: string | null
  /**
   * 能不能点进商品详情页。
   *
   * **审核段的商品没有详情页**（Owner 2026-09-28 拍板）：未过审的商品在公开读模型里就是不可见的，
   * 卖家点进去只会看到「商品不存在或已下架」的空态 —— 既然这一页已经给出了状态与原因，
   * 就不该再给一个通向空态的入口。审核中与不过审都不给。
   */
  canOpenDetail: boolean
  /** 这一行对应的会话；**只有「待确认」段带值**（已售出拿不到成交那条，见 `rows` 处注释） */
  conversationId: string
  /** 待确认段在等的那条提案；已同意（`RESERVED`）与其它段为 null */
  /**
   * 在等的提案（#813：**同一商品可以有多个人先后下单**）。
   * 空数组 = 没有人在等（`待确认` 段的「已同意 · 等面交」那一档）。
   */
  proposals: PendingProposal[]
}

/**
 * 操作区贴右收口的段（1版稿 ⑪）：在售（编辑 / 下架）、已下架（编辑 / 重新上架）与
 * 不过审（编辑 / 删除）都只有两个按钮，左起排会在那一行里空掉右半条，看着跟上面的
 * 缩略图 / 文案脱开。
 *
 * 待确认（三按钮，行首是「查看会话」）、已售出（锁定说明 + 两按钮）与**平台下架**仍左起排：
 * 稿 ⑪ 的口径是「它们行首要么是主操作、要么是说明文字，左起才是阅读顺序」。
 * 审核中与平台下架同理 —— 行首是锁定说明，没有任何按钮。
 */
const END_ALIGNED: MyListSegment[] = ['sale', 'off', 'review']

/**
 * 二次确认弹层要确认的对象：下架 / 删除 / 同意某位买家的申请。
 *
 * 「同意」也走同一套弹层（#813 之后的 A 方案）：同意是不可逆的 —— 同意了一位，
 * 其他申请会被服务端 `tx.closed` 关闭。所以点「同意」先弹这一层，而不是直接发请求。
 */
type ConfirmTarget =
  | { row: Row; kind: 'offline' }
  | { row: Row; kind: 'delete' }
  | { row: Row; kind: 'accept'; proposal: PendingProposal }

/**
 * 等待时长文案（稿 A「周叙 等了 6 分钟」）：复用 relativeTimeOf，去掉「前」再前置「等了」。
 * relativeTimeOf 的其它档位（刚刚 / 昨天）照原样翻成等待语气。
 */
function waitedTextOf(iso: string, nowMs: number): string {
  const text = relativeTimeOf(iso, nowMs)
  if (!text) return ''
  if (text === '刚刚') return '刚刚申请'
  if (text === '昨天') return '等了 1 天'
  return `等了 ${text.replace(/前$/, '')}`
}

export default function MyList() {
  const authStatus = useAuthGuard()
  const auth = useAuth()
  const userId = auth.user?.id ?? null
  /**
   * 订阅消息 / 通知的入口参数（#520）：TX `PROPOSED` 带 `?segment=pending` 直落待确认段。
   * 只在首挂载读一次（useState initializer）；参数缺失或非法回落「在售」（`initialSegmentOf`）。
   */
  const router = useRouter<{ segment?: string }>()
  /**
   * 顶栏栅格（状态栏高 / 内容行高）。**必须来自 `lib/nav-metrics` 的运行时反推**，
   * 不能照抄稿里的固定值：稿的胶囊是画出来的假胶囊，真机上那个位置由微信原生绘制，
   * 每台机器都不同。这些值只用于行内 style（见 JSX）。
   */
  const metrics = useMemo(() => readNavMetrics(), [])

  const [cards, setCards] = useState<ListingCard[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  /**
   * 手里这份 `cards` 是不是**全部**（翻页翻到了底）。
   *
   * `fetchMyListings` 封顶 5 页（250 件），到顶还有下一页时它是 false。这个标记只影响
   * 两处对「这份列表」下的结论：分段计数与「已经到底了 · N 件」。列表不完整时它们就是错的
   * —— 与 `components/order-list` 的 `truncated` 同一口径。
   */
  const [truncated, setTruncated] = useState(false)
  /** 待确认索引（从卖家侧会话推导，见 `./pending.ts`）。`complete` / `failed` 都参与收口 */
  const [pending, setPending] = useState<PendingIndex>(() => ({
    proposals: new Map(),
    conversationIds: new Map(),
    complete: true,
    failed: false,
  }))
  /** 待确认索引正在读：这期间**不知道**谁在等，所以分段计数与逐段结论都要收着（见 showCounts） */
  const [pendingLoading, setPendingLoading] = useState(true)
  /** 正在处理的提案所在会话 id（拒绝 / 同意期间两个按钮都禁用，避免重复提交） */
  const [pendingBusy, setPendingBusy] = useState<string | null>(null)
  /**
   * 正在「再次上架」的那件商品 id：调用 relist 期间按钮置灰，避免连点；
   * 服务端另有 5 秒幂等窗口兜底。
   */
  const [relistBusy, setRelistBusy] = useState<string | null>(null)
  const [segment, setSegment] = useState<MyListSegment>(() =>
    initialSegmentOf(router.params.segment),
  )
  const [showTop, setShowTop] = useState(false)
  /**
   * 二次确认弹层：null = 关闭；否则是「对哪一行做哪件事」。
   *
   * 下架与删除共用一个弹层状态（两种语义的弹层形态一致，且不可能同时开）：
   * 一起放在这里，账号切换时的清场就只有一处，不会漏掉新加的那种。
   */
  const [confirming, setConfirming] = useState<ConfirmTarget | null>(null)
  const [submit, setSubmit] = useState<SubmitState>('idle')
  /**
   * 每次显示本页 +1，驱动重新拉取。
   *
   * 初值是 `null`（还没显示过）而不是 0：`useDidShow` 会在首次显示时置 1，
   * 这样「已登录时进入本页」只会请求一次，而不是 effect 与 didShow 各拉一遍。
   */
  const [showToken, setShowToken] = useState<number | null>(null)
  /**
   * 本页数据**属于哪个账号**。
   *
   * 渲染期就能拿到上一帧的 `userId`，所以在**同一帧内**把账号作用域状态清干净，
   * 不会出现「B 的身份已经渲染出来了，画的却还是 A 的商品」那一帧。
   * 换成 `useEffect(() => setCards([]), [userId])` 不行：effect 在 commit 之后才跑，
   * 泄漏帧照样存在。
   */
  const [prevUserId, setPrevUserId] = useState<string | null>(userId)
  /** 加载代次：切换账号、重新拉取都会 +1，用来丢弃迟到响应（见下） */
  const loadEpoch = useRef(0)
  /**
   * 下拉刷新的一次性标记（原生指示器已经拉出来了，见 `usePullDownRefresh`）：
   *
   * - `keepList`：本次加载**不要**把列表换回骨架屏 —— 用户已经读过一段，换成骨架屏等于
   *   把阅读位置弄丢（与 `pages/orders-buy` 的刷新口径同一取舍）；
   * - `stopPull`：本次加载结束后收掉原生指示器。收尾照旧放在 effect 的 `finally` 里 ——
   *   那才是「这一次请求真的结束了」（成功与失败都算）的唯一位置。
   */
  const keepList = useRef(false)
  const stopPull = useRef(false)
  /**
   * 屏幕上这份卡片集合的指纹（id 顺序拼接）。用来判断「新拉到的列表与手上这份是否同一批」：
   * 下拉刷新时若商品没变，旧索引仍然配得上，计数不必收；变了才要收（见加载 effect）。
   */
  const cardSetRef = useRef('')

  if (prevUserId !== userId) {
    setPrevUserId(userId)
    // 旧账号所有在飞的请求立即作废
    loadEpoch.current += 1
    // 账号作用域的界面状态一律重置：卡片、完整度、待确认索引、加载态、分段、二次确认弹层
    setCards([])
    cardSetRef.current = ''
    setTruncated(false)
    setPending({ proposals: new Map(), conversationIds: new Map(), complete: true, failed: false })
    setPendingLoading(true)
    setPendingBusy(null)
    setRelistBusy(null)
    setLoading(true)
    setFailed(false)
    /**
     * 只有**真换号**才把分段打回「在售」。登录态水合（null → 有值）不是换号：
     * 订阅消息 / 通知带来的 `?segment=pending` 初值（#520）不能被这次「伪换号」冲掉
     * —— 水合前一帧它还是 null，路由初值就会被打回「在售」，落点段丢失。
     * 旧流程里初值恒为「在售」，这一档清场本来就是 no-op，所以加这个守卫对既有行为零变化；
     * 登出（seller → null）仍走清场，登出后再登录的 null → user 档分段已是「在售」。
     */
    if (prevUserId !== null) setSegment('sale')
    setConfirming(null)
    setSubmit('idle')
    /*
     * 换账号时若有下拉刷新正卡在收尾等待上，它那一次的 `finally` 会被代次守卫拦下
     * （`epoch === loadEpoch.current` 已不成立），原生指示器就再没人收。
     * 这里补一刀，别让圈一直转着。
     */
    if (stopPull.current) {
      stopPull.current = false
      void Taro.stopPullDownRefresh()
    }
  }

  useDidShow(() => {
    setShowToken((token) => (token ?? 0) + 1)
  })

  /**
   * 待确认索引的读取（会话列表 → 逐会话消息页）。
   *
   * 它**不阻塞**商品列表：两路各拉各的，谁先到先画。`epoch` 由调用方给，
   * 迟到响应一律丢弃（与商品列表同一把尺子，避免换账号后旧索引落到新账号的列表上）。
   *
   * 用 `useCallback` 固定引用，好让下面的加载 effect 把它列进依赖而不反复触发。
   */
  const loadPending = useCallback(async (listingIds: string[], epoch: number) => {
    const index = await loadPendingIndex(
      new Set(listingIds),
      (cursor) => fetchConversationPage(cursor, 'SALE'),
      (conversationId) => fetchMessagePage(conversationId),
    )
    if (epoch !== loadEpoch.current) return
    setPending(index)
    setPendingLoading(false)
  }, [])

  useEffect(() => {
    if (showToken === null || authStatus !== 'authed' || userId === null) return

    // 本次请求的代次：返回时若已不是最新一次，整批结果（含失败态）全部丢弃
    const epoch = ++loadEpoch.current
    // 读完立刻复位：这是「本次加载」的标记，读到就必须清掉
    const keep = keepList.current
    keepList.current = false

    setLoading(!keep)
    setFailed(false)

    void (async () => {
      try {
        const next = await fetchMyListings(userId)
        if (epoch !== loadEpoch.current) return
        /*
         * 商品列表一换（重进本页 / 换账号），待确认索引必须跟着重算：它是按商品 id 取的交集，
         * 拿着旧卡片算出来的索引会缺项（新发布的商品永远进不了「待确认」）。
         *
         * **下拉刷新且商品没变时不置「加载中」**：`keepList` 的意义就是「让用户手上的这一屏
         * 继续成立」，而 `pendingLoading` 一旦为真，`showCounts` 立刻把整排分段计数收掉、
         * 底部还多挂一句「正在读取待确认…」—— 用户只是想刷新一下，却眼看整排数字消失。
         * 商品一模一样时旧索引仍然配得上（同一次成功加载的产物），照旧显示即可。
         *
         * ⚠️ **商品变了就必须收**：`setCards` 是同步生效的，而索引要等下面 `loadPending`
         * 那一串请求回来才更新。中间这段时间是「新卡片 + 旧索引」—— 恰好是这个判据要防的
         * 「计数是猜的」（刚发布、已经有人点了我想要的商品会被算进在售）。
         */
        const fingerprint = next.items.map((card) => card.id).join(',')
        setCards(next.items)
        setTruncated(next.truncated)
        if (fingerprint !== cardSetRef.current) {
          cardSetRef.current = fingerprint
          setPendingLoading(true)
        }
        // 商品列表到手才开始推待确认：要拿它筛会话（别人商品的会话与本页无关）
        void loadPending(
          next.items.map((card) => card.id),
          epoch,
        )
      } catch {
        if (epoch !== loadEpoch.current) return
        /*
         * 失败时**不动** `cards` / `truncated`：失败一律给空结果，直接写进去就等于
         * 「把用户已经读到的商品清空」—— 下拉刷新失败时尤其糟（阅读位置白丢）。
         * 换账号的清空由上面渲染期重置负责，迟到响应的作废由代次负责，都不靠这里。
         * 与 `features/transaction/useOrderList` 同一取舍。
         */
        setFailed(true)
        /*
         * 待确认索引同理：**下拉刷新失败时不动它**。旧卡片配旧索引是自洽的（同一次成功
         * 加载的产物），屏幕上那份列表也还在；这时候把它标成 failed，只会让「在售 / 待确认」
         * 的分段计数跟着消失 —— 而用户本来只是想刷新一下。
         * 只有首屏（或换账号后）真的一件都没读到，才把这一路标成「没读到」。
         */
        if (!keep) {
          setPendingLoading(false)
          setPending({
            proposals: new Map(),
            conversationIds: new Map(),
            complete: false,
            failed: true,
          })
        }
      } finally {
        // 不能写成 `if (…) return`：`noUnsafeFinally`（finally 里的 return 会吞异常）
        if (epoch === loadEpoch.current) {
          setLoading(false)
          if (stopPull.current) {
            stopPull.current = false
            void Taro.stopPullDownRefresh()
          }
        }
      }
    })()
  }, [showToken, authStatus, userId, loadPending])

  /**
   * 原生下拉刷新：只重新拉一遍（`keepList`，见 ref 注释）。刷新完**不弹提示** ——
   * 有没有新数据看列表本身，弹一句「已刷新」是在声称一件看不见的事。
   */
  usePullDownRefresh(() => {
    if (authStatus !== 'authed' || userId === null) {
      void Taro.stopPullDownRefresh()
      return
    }
    keepList.current = true
    stopPull.current = true
    setShowToken((token) => (token ?? 0) + 1)
  })

  usePageScroll(({ scrollTop }) => setShowTop(scrollTop > BACK_TOP_THRESHOLD))

  const awaitingIds = useMemo(() => new Set(pending.proposals.keys()), [pending])
  const counts = useMemo(() => countBySegment(cards, awaitingIds), [cards, awaitingIds])
  /**
   * 首屏（还没有任何卡片）的加载中：稿 ④ 帧的骨架态不给分段计数。
   * 刷新失败但列表还在时照常给数字 —— 它们描述的正是屏幕上这份列表。
   */
  const firstLoading = loading && cards.length === 0
  /**
   * 计数只在「这份列表确实是全部」时才有意义：
   *
   * - 首屏骨架态不给数字（稿 ④ 帧同口径）；
   * - 翻页到上限（`truncated`）时每段都会少算，显示出来就是把不完整的数据当结论；
   * - **待确认索引还没读到 / 只读到一部分**（`pendingLoading` / `!pending.complete` /
   *   `pending.failed`）时，「在售」与「待确认」两段的边界本身就是猜的 —— 一件有买家在等的
   *   商品会被计进在售。这两段恰好是本页最要命的两个数字，所以整排计数一起收起来；
   * - 一条都没加载出来（首次加载 / 重试失败）时全是 0，那是**假零** —— 用户以为自己没有商品。
   *
   * 前三个判据与 `components/order-list` 的 `showCounts` 同源，第四条是本页特有的。
   */
  const countsReliable = pending.complete && !pending.failed && !pendingLoading
  const showCounts =
    !firstLoading && !truncated && countsReliable && !(failed && cards.length === 0)

  const rows: Row[] = useMemo(
    () =>
      cards.map((card) => {
        /*
         * `awaiting` **只对 `ACTIVE` 成立**：买家提案只检查商品是 `ACTIVE`
         * （`transactions/service.ts` 的 `propose`），所以两个买家能同时对同一件商品提案。
         * 卖家同意其中一个之后商品变 `RESERVED`，**输的那个买家的 `tx.proposal` 还留在会话里**
         * —— 它仍是那条会话的最后一个交易事件。
         *
         * 若不加这个条件，那件已同意的商品会被读成「还有人在等」：胶囊翻回「待确认」、
         * 卡片上摆着输家的名字与 同意 / 拒绝 两个按下去必然 409（商品已非 `ACTIVE`）的按钮，
         * 而真正的事实「已同意 · 等面交」被顶掉。
         */
        const awaiting = card.status === 'ACTIVE' && awaitingIds.has(card.id)
        const key = segmentOf(card, awaiting)
        // 只有「待确认」段可能带提案：`RESERVED`（已同意）有会话但没有在等的提案。
        // #813：一件商品可能有多个买家在等 —— 全部列出，卖家逐个决定，而不是只看见最后一个。
        const proposals = key === 'pending' ? (pending.proposals.get(card.id) ?? []) : []
        /*
         * 审核子状态**只在「审核」段带值**（`segmentOf` 只在 `REVIEW` / `BLOCKED` 时给出这一段，
         * 所以这里不会出现「review 段却是 null」）。其它段一律 null —— 让「审核」这个事实
         * 只从一个地方流出来，卡片胶囊、锁定说明、动作按钮三处都读它，不会各判各的。
         */
        const moderation =
          key === 'review' ? (card.moderationStatus === 'BLOCKED' ? 'BLOCKED' : 'REVIEW') : null
        /*
         * 治理下架与「不过审」在库里同形（`OFFLINE` + `BLOCKED`），只能靠契约的
         * `governanceDelisted` 分开 —— 两者的出路不同（找平台 vs 改内容重审），
         * 而且治理下架的编辑 / 重新上架 / 删除在服务端一律 409，不给它任何按钮。
         */
        const governanceDelisted = card.governanceDelisted === true
        return {
          listing: toMockListing(card),
          segment: key,
          // 多人在等时把人数写进状态词：卡片上「待确认」不止一个人按过，得让卖家看出来
          statusLabel:
            proposals.length > 1
              ? `待确认·${proposals.length}`
              : cardLabel(key, awaiting, moderation, governanceDelisted),
          pillClass: pillClassOf(key, moderation, governanceDelisted),
          moderation,
          governanceDelisted,
          // 三个动作的判据都来自 `list.ts` 的纯函数（可测），不在这里各写一份条件
          canEdit: canEdit(key, moderation, governanceDelisted),
          canOffline: canOffline(key, governanceDelisted),
          canDelete: canDelete(key, moderation, governanceDelisted),
          /*
           * 未通过原因：只在「不过审」这一种子状态给。`REVIEW` 是"还没结论"，摆一条原因会让卖家
           * 以为已经判了、跑去改一个没问题的字段；平台下架的原因归平台说（卡片上是锁定说明）。
           */
          rejection: moderation === 'BLOCKED' ? rejectionNote(card.moderationReason) : null,
          // 审核段（审核中 / 不过审）没有详情页可看（见 Row.canOpenDetail）
          canOpenDetail: key !== 'review',
          /*
           * 会话 id **只给「待确认」段**（见下）：
           *
           * - 有提案 → 提案所在的那条会话（精确，就是卖家要点头的那条）；
           * - 没提案（`RESERVED`，已同意待面交）→ 退到「这件商品最新的一条卖家侧会话」，
           *   它是手里最接近成交那条的候选；
           * - **已售出不给**：成交的会话 id 只存在于交易域（`TransactionDto.conversationId`，
           *   订单页拿得到、本页拿不到）。`conversationIds` 给的是「最新一条卖家侧会话」，
           *   对一件已成交商品来说那可能是**另一个还在还价的买家** —— 跳过去就是把错的会话
           *   当成成交记录摆给卖家看。所以这一段的「查看会话」落到消息 Tab 的会话列表。
           */
          conversationId:
            key === 'pending'
              ? (proposals[0]?.conversationId ?? pending.conversationIds.get(card.id) ?? '')
              : '',
          proposals,
        }
      }),
    [cards, awaitingIds, pending],
  )
  const shown = useMemo(() => rows.filter((row) => row.segment === segment), [rows, segment])

  /**
   * 本屏的「现在」取一次，逐行复用。
   *
   * `lib/time.ts` 的约定（`relativeTimeOf` / `dayLabelOf` 的 `nowMs` 参数）：
   * 每行各取一次 `Date.now()` 会算出互相矛盾的相对时间 —— 同一屏里一张卡写「2 小时前」、
   * 下一张因为多跑了几毫秒而写「3 小时前」。`pages/chat` 的会话列表同一做法。
   */
  const now = Date.now()

  const toast = (text: string) => {
    void Taro.showToast({ title: text, icon: 'none' })
  }

  const reload = () => {
    setShowToken((token) => (token ?? 0) + 1)
  }

  const backToTop = () => {
    void Taro.pageScrollTo({ scrollTop: 0, duration: 300 })
  }

  /** 切分段：关掉可能开着的确认弹层，避免弹层停在错的商品上；并回到列表顶部 */
  const pickSegment = (key: MyListSegment) => {
    setSegment(key)
    setConfirming(null)
    setSubmit('idle')
    // 换段等于换了一份列表，停在上一段的滚动位置会落在列表中间
    backToTop()
  }

  /**
   * 点缩略图 / 标题进商品详情。
   *
   * **审核段不给这个入口**（Owner 2026-09-28 拍板：未过审的商品没有详情页）：
   * 它在公开读模型里不可见，点进去只会看到「商品不存在或已下架」的空态。
   * 这里显式挡住而不是让用户撞空态 —— 卡片上的状态与原因已经是这一页能给的全部信息。
   */
  const openListing = (row: Row) => {
    if (!row.canOpenDetail) return
    void Taro.navigateTo({ url: `/pkg-browse/pages/listing-detail/index?id=${row.listing.id}` })
  }

  /**
   * 「想要 N」→ 想要的人页（C5）。
   *
   * **点区只挂「想要」二字，不挂整行 `.ml__rstats`**：这一行里还有「浏览 N」，两个数字
   * 共用一个容器，而通往想要的人页的入口只有其中一个 —— 点浏览量跳进「想要的人」是语义
   * 不通的一跳。所以入口收在「想要」那一格上，别图省事挂到行上。
   *
   * **入口与计数是否为 0 无关**：`想要 N` 已是真数（见 `.ml__rstats` 处说明），但入口
   * **不**依赖它 —— 历史上这个入口被删过两次，两次都是写成「计数为 `null` 就不画入口」，
   * 把「没有计数」误当成「没有想要的人」，顺手把唯一一条通往想要的人页的路也删了。
   * 所以这里无条件渲染，不拿 `item.listing.wants` 做任何判断。
   *
   * URL 只带 `listingId`：watchers 页自己按 id 拉详情与名单（`pages/watchers/index.tsx`
   * 只读这一个参数），标题不进 URL 也就没有中文编码问题。
   */
  const openWatchers = (row: Row) => {
    void Taro.navigateTo({ url: `/pkg-browse/pages/watchers/index?listingId=${row.listing.id}` })
  }

  /**
   * 编辑：把 id 交给出物页并压栈进去（交接走模块级变量，见 `edit-target` 说明）。
   *
   * #629 之后出物页是**二级页**：`navigateTo` 压栈，出物页的返回钮 / 左滑回本页。
   *
   * **只给「在售」/「已下架」/「不过审」三段用**（调用处就是那个渲染条件）：
   * 「待确认」按稿 ⑥ 不给编辑入口（等卖家点头前先别改，那一段的说明由卡片上的
   * 「谁在等」一行与决策按钮承担），「已售出」的成交记录锁定、压根不渲染这个按钮，
   * 「审核中」按 Owner 2026-09-28 拍板也不给（等审核结论）—— 所以这里不必再分支。
   *
   * 不过审走这条路径与「已下架」**完全同一条**：出物页只认「改这一条」（`PATCH /listings/:id`），
   * 提交后服务端重新审核；`APPROVED` 的商品编辑后落回它**原来的**状态（`priorListingStatus`），
   * 不过审商品的原始状态是 `OFFLINE`，所以改完通过也是「已下架」，再由用户点「重新上架」。
   * 这一条不在这里替服务端假设，页头与本函数的注释都只描述这条路走出来的事实。
   */
  const edit = (row: Row) => {
    requestSellEdit(row.listing.id)
    void Taro.navigateTo({ url: '/pages/sell/index' })
  }

  /**
   * 「再次上架」（已售出）/「重新上架」（已下架）：#733 起直接调服务端 relist，由服务端
   * 复制文案与图片、生成一条新的 `ACTIVE` 商品；页面只负责成功后刷新列表。
   *
   * 不再预填出物页，也不再把详情里的 `objectKey` 暴露给客户端：图片字节与对象键都留在
   * 服务端，客户端拿到的只是新商品的读模型。连点由 `relistBusy` + 服务端 5 秒窗口双重兜底。
   */
  const relist = (row: Row) => {
    if (relistBusy || !guardCampusVerified(auth.user, '重新上架商品')) return
    setRelistBusy(row.listing.id)
    void (async () => {
      const epoch = loadEpoch.current
      try {
        await relistListing(row.listing.id)
        if (epoch !== loadEpoch.current) return
        setSegment('sale')
        toast('已重新上架')
        reload()
      } catch (error) {
        if (epoch !== loadEpoch.current) return
        if (handleCampusVerificationError(error, '重新上架商品')) return
        toast(relistErrorText(error))
      } finally {
        setRelistBusy((current) => (current === row.listing.id ? null : current))
      }
    })()
  }

  /**
   * 上下架成功后只改这两个字段：其余字段服务器没动，本地不重造整张卡。
   * 两个字段都要同步，是因为**分段是它们一起决定的**（`segmentOf` 读 `status` +
   * `moderationStatus`，见 `./list.ts`）—— 只改一个会让卡片落在错的段里。
   */
  const applyTransition = (detail: ListingDetail) => {
    setCards((prev) =>
      prev.map((card) =>
        card.id === detail.id
          ? {
              ...card,
              status: detail.status,
              moderationStatus: detail.moderationStatus,
              // 治理标记一并同步：服务端不会在上下架里改它，但保持与服务端真值一致，
              // 不给以后读它的人留下陈旧值（与 `moderationStatus` 同一取舍）
              governanceDelisted: detail.governanceDelisted ?? null,
            }
          : card,
      ),
    )
  }

  const errorText = (error: unknown, fallback: string): string =>
    isApiError(error) ? error.message || fallback : fallback

  /** 再次上架按服务端错误码给文案：#733 的 404/409 都有明确语义。 */
  const relistErrorText = (error: unknown): string => {
    if (!isApiError(error)) return '重新上架失败，请重试'
    switch (error.code) {
      case 'PHONE_REQUIRED':
        return '发布前请先绑定手机号'
      case 'LISTING_NOT_FOUND':
        return '商品不存在或已删除'
      case 'LISTING_NOT_EDITABLE':
        return '商品当前状态不支持重新上架'
      case 'LISTING_GOVERNANCE_BLOCKED':
        return '商品已被平台下架，暂不能重新上架'
      default:
        return error.message || '重新上架失败，请重试'
    }
  }

  /**
   * 下架 / 删除两条链的**账号代次收口**（与 `relist` 同一把尺子，见 `loadEpoch`）。
   *
   * 两条链都会在 await 之后改界面（摘卡 / 切段 / 弹 toast）。换号发生在请求在飞期间时，
   * 那些改动与提示会落到**新账号**的界面上 —— B 会看到一句「已删除」，而他什么都没删。
   * 页面自持的状态（`cards` / `segment`）在换号时已被渲染期清场重置，所以这里只要
   * 「不再往下走」即可：不 toast、不 setState，旧结果直接作废。
   */
  const withEpoch = (run: (epoch: number) => Promise<void>) => {
    const epoch = loadEpoch.current
    void (async () => {
      await run(epoch)
    })()
  }

  const confirmOffline = () => {
    if (confirming?.kind !== 'offline' || submit === 'busy') return
    const target = confirming.row
    setSubmit('busy')
    withEpoch(async (epoch) => {
      try {
        const detail = await offlineListing(target.listing.id)
        if (epoch !== loadEpoch.current) return
        applyTransition(detail)
        setSubmit('idle')
        setConfirming(null)
        setSegment('off')
        toast('已下架')
      } catch (error) {
        if (epoch !== loadEpoch.current) return
        // 失败就停在弹层里给「重试」，不关弹层、也不本地改状态
        setSubmit('failed')
        toast(errorText(error, '下架失败，请重试'))
      }
    })
  }

  /**
   * 删除（不过审的商品，Owner 2026-09-28 拍板）：`DELETE /listings/:id` 是**物理删除**，
   * 成功后本地把这张卡从 `cards` 里摘掉 —— 没有「挪到某个段」的过渡态，分段计数与
   * 「已经到底了 · N 件」跟着重算。
   *
   * 摘卡时**连 `pending` 索引里那一条一起清**：索引是按商品 id 取的，留着一条已经不存在的
   * 商品 id 虽不影响今天的渲染（`rows` 只遍历 `cards`），但下一次有人从索引直接派生结论时
   * 就会读到幽灵数据。
   *
   * 失败：409（`LISTING_NOT_DELETABLE` 已有交易记录 / 状态变了；`LISTING_GOVERNANCE_BLOCKED`
   * 平台下架）一律**重拉列表** —— 本地那张卡是旧的，继续摆在弹层底下只会让用户反复点；
   * 重拉之后它落在真正该在的段里、按钮也跟着对。其余错误留在弹层里给「重试」。
   */
  const confirmDelete = () => {
    if (confirming?.kind !== 'delete' || submit === 'busy') return
    const target = confirming.row
    setSubmit('busy')
    withEpoch(async (epoch) => {
      try {
        await deleteListing(target.listing.id)
        if (epoch !== loadEpoch.current) return
        setCards((prev) => prev.filter((card) => card.id !== target.listing.id))
        setPending((prev) => {
          const proposals = new Map(prev.proposals)
          const conversationIds = new Map(prev.conversationIds)
          proposals.delete(target.listing.id)
          conversationIds.delete(target.listing.id)
          return { ...prev, proposals, conversationIds }
        })
        setSubmit('idle')
        setConfirming(null)
        toast('已删除')
      } catch (error) {
        if (epoch !== loadEpoch.current) return
        if (isApiError(error) && error.status === 409) {
          setSubmit('idle')
          setConfirming(null)
          toast('这件商品已不能删除 · 已刷新')
          reload()
          return
        }
        setSubmit('failed')
        toast(errorText(error, '删除失败，请重试'))
      }
    })
  }

  /** 「查看会话」：有会话 id 就精确跳那一条，否则退回消息 Tab 的会话列表 */
  const openConversation = (row: Row) => {
    if (row.conversationId) {
      void Taro.navigateTo({ url: `/pkg-social/pages/conversation/index?id=${row.conversationId}` })
      return
    }
    void Taro.switchTab({ url: '/pages/chat/index' })
  }

  /**
   * 某位候选人的「查看会话」：会话 id 就是**发起这条提案**的那条会话。
   *
   * 不走 `row.conversationId`（那是「最新一条提案」的会话）：多人在等时点它只能进其中
   * 一个人的会话，另一个人的入口就没了 —— 会话入口因此跟着人（`proposal.conversationId`）走。
   */
  const openProposalConversation = (proposal: PendingProposal) => {
    void Taro.navigateTo({
      url: `/pkg-social/pages/conversation/index?id=${proposal.conversationId}`,
    })
  }

  /**
   * 拒绝提案：`POST /transactions/proposals/reject` 只写一条 `tx.rejected` SYSTEM 消息，
   * **商品仍在售**（提案阶段商品一直是 `ACTIVE`）。所以本地不假改状态，重拉列表为准。
   */
  const declineProposal = (_row: Row, proposal: PendingProposal) => {
    if (pendingBusy !== null) return
    // 拒绝**不请求** TX 授权（#511 审查 high）：拒绝之后没有交易，也就没有「订单状态更新」
    // 可推 —— 在这里弹授权框是把一次永远不会兑现的允许卖给用户。
    setPendingBusy(proposal.conversationId)
    void (async () => {
      try {
        await rejectProposal(proposal.conversationId)
        toast('已拒绝 · 商品留在在售')
        reload()
      } catch (error) {
        toast(errorText(error, '拒绝失败，请重试'))
      } finally {
        setPendingBusy(null)
      }
    })()
  }

  /**
   * 同意提案：`POST /transactions` 建交易行并把商品置 `RESERVED`，商品随之进「待面交」。
   *
   * 点「同意」**先弹二次确认**（`confirming.kind === 'accept'`）—— 同意不可逆：同意了一位，
   * 其他申请会被服务端 `tx.closed` 自动关闭。真正的请求在 `confirmAccept` 里发。
   *
   * 面交流程（取交易码 / 出示 / 核验）长在订单页，本页不重复实现，也**不替用户跳过去** ——
   * 同意之后先要确认这笔交易确实建成了，本页重拉列表即可看到它变成「已同意 · 等面交」。
   */
  const acceptProposal = (row: Row, proposal: PendingProposal) => {
    if (pendingBusy !== null) return
    setSubmit('idle')
    setConfirming({ row, kind: 'accept', proposal })
  }

  /**
   * 二次确认里的「确认同意」：真正发 `POST /transactions` 的地方。
   *
   * 面交流程（取交易码 / 出示 / 核验）长在订单页，本页不重复实现，也**不替用户跳过去** ——
   * 同意之后先要确认这笔交易确实建成了，本页重拉列表即可看到它变成「已同意 · 等面交」。
   *
   * **409 `LISTING_NOT_ACTIVE` 不当作失败**：契约冻结的重试口径说它表示「商品已不是 ACTIVE」
   * （并发买家赢了，或上一次其实已经成功），所以重拉列表让用户看到真实状态，而不是弹一句
   * 「同意失败」把人推去重复点击。
   */
  const confirmAccept = () => {
    if (confirming?.kind !== 'accept' || submit === 'busy') return
    const { proposal } = confirming
    // #462：**同意**提案时请求 TX 订阅授权（Owner 冻结的授权入口）。必须放在用户手势的
    // 同步阶段、且不 await：授权被拒或失败都不影响这次同意，站内通知照旧。
    void requestSubscribe(['TX'])
    setSubmit('busy')
    setPendingBusy(proposal.conversationId)
    void (async () => {
      try {
        await acceptTransaction(proposal.conversationId, proposal.amountCents)
        setSubmit('idle')
        setConfirming(null)
        toast('已同意 · 在「我卖出的」里约面交')
        reload()
      } catch (error) {
        if (isApiError(error) && error.status === 409) {
          setSubmit('idle')
          setConfirming(null)
          toast('这件商品已经不在了 · 已刷新')
          reload()
        } else {
          setSubmit('failed')
          toast(errorText(error, '同意失败，请重试'))
        }
      } finally {
        setPendingBusy(null)
      }
    })()
  }

  const goPublish = () => {
    void Taro.navigateTo({ url: '/pages/sell/index' })
  }

  /**
   * 未登录 / 登录态未就绪：守卫在跳转，这里同时**拦住渲染**。
   * 本页写操作必须带会话，不拦的话跳转落地前会先画一帧别人的数据。
   */
  if (authStatus !== 'authed') return <AuthRequired restoring={authStatus === 'unknown'} />
  return (
    <View className="ml">
      <View className="ml__bg" />

      {/*
        两级顶栏合一（1版稿 ②③）：一级栏 = 返回 + 居中标题（「发布」走品牌色）+ 微信胶囊，
        二级栏 = 状态分段控件；两栏一起钉在屏顶、都不参与滚动。

        分段进 `below` 槽而不是另起一块 sticky：它与主行共用同一块玻璃、描边落在整块底边，
        与消息页的筛选行 / 收藏页的分段胶囊是同一个形态。右侧避让（原生胶囊）由组件按
        运行时读到的胶囊位置下发，页面不管。
      */}
      <TopBar
        variant="glass"
        spacer
        back
        center={
          /*
            标题走**中槽 + 绝对定位到整栏中线**，而不是 `title` / `titleEm` 两个 prop
            （与 `pages/following` 同一做法）：

            - 那两个 prop 渲染出的标题是**紧随返回钮左对齐**的（`.topbar__row` 是普通 flex），
              而稿 `.mp-title{position:absolute;left:50%;top:50%;translate(-50%,-50%)}` 要求
              **屏幕水平居中**；
            - 中槽本身也不够：`.topbar__center` 是 `flex: 1 1 auto`，可用区间是「返回钮右侧 →
              胶囊避让区左侧」，在其中居中会落在偏左的位置。

            所以这里把它绝对定位到整条栏的中线（`.topbar` 是 `position: fixed`，天然是绝对
            定位后代的包含块），`top` / `height` 由组件同一套运行时栅格给出：`top` = 状态栏高、
            `height` = 内容行高，于是标题在**胶囊那一行**垂直居中（与返回钮同一水平中线），
            不会跟着整条栏变高一起下偏。

            这两个是设备 px，必须走行内（pxtransform 只处理样式表；内联 px 原样下发）——
            与 `lib/nav-metrics` 的口径一致。
          */
          <View
            className="ml__navtitle"
            style={{
              top: `${metrics.statusBarHeight}px`,
              height: `${metrics.contentHeight}px`,
            }}
          >
            <Text>我的</Text>
            {/* 稿 `.mp-title .hl{color:var(--brand)}`：尾段走品牌色 */}
            <Text className="ml__navtitle-em">发布</Text>
          </View>
        }
        below={
          <View className="ml__segwrap">
            <View className="ml__seg">
              {SEGMENTS.map((seg) => (
                <View
                  key={seg.key}
                  // `--${key}` 修饰类供端上自动化定位（automator 选择器不支持 :nth-child）
                  className={`ml__seg-item ml__seg-item--${seg.key}${
                    seg.key === segment ? ' is-on' : ''
                  }`}
                  onClick={() => pickSegment(seg.key)}
                >
                  <Text>{seg.label}</Text>
                  {/* 计数由本地卡片算；首屏骨架态、列表不完整、待确认没读到时都不给数字（见 showCounts） */}
                  {showCounts ? <Text className="ml__seg-n num">{counts[seg.key]}</Text> : null}
                </View>
              ))}
            </View>
          </View>
        }
      />
      {/* 副行占位：组件的 `spacer` 只含主行，分段这一截要页面自己补（见 index.scss） */}
      <View className="ml__header-gap" />

      <View className="ml__body">
        {firstLoading ? (
          <>
            {[0, 1, 2].map((i) => (
              <View key={`sk-${i}`} className="ml__skel">
                <View className="ml__skel-row">
                  <View className="ml__skel-sq" />
                  <View className="ml__skel-col">
                    <View className="ml__skel-bar" style={{ width: '82%' }} />
                    <View className="ml__skel-bar ml__skel-bar--price" style={{ width: '34%' }} />
                    <View className="ml__skel-bar ml__skel-bar--meta" style={{ width: '52%' }} />
                  </View>
                </View>
                {/* 按钮行贴右：骨架态先摆出真卡片在售 / 已下架的收口（稿 `.skel-foot` / ⑪） */}
                <View className="ml__skel-foot">
                  <View className="ml__skel-btn" />
                  <View className="ml__skel-btn ml__skel-btn--sm" />
                </View>
              </View>
            ))}
            <View className="ml__skel-hint">
              <View className="ml__skel-spin" />
              <Text>正在读取发布记录…</Text>
            </View>
          </>
        ) : (
          <>
            {/*
              接口失败：一条都没有时用它顶替列表（这时它是「没加载出来」，不是「恰好没有」）；
              手里还有上一次成功的结果时放在列表上方当一条提示 —— 已经读到的列表不该因为
              一次刷新失败整片消失（下拉刷新失败尤其糟），与 `components/order-list` 同一取舍。
            */}
            {failed ? (
              <LoadError
                onRetry={reload}
                text={cards.length > 0 ? '以下为上次加载的发布记录' : '我的发布加载失败,请重试'}
              />
            ) : null}

            {/*
              两件「这份列表不是全部」的实话，各自一行：
              - 商品翻页到上限（`truncated`）：段计数与「已经到底了」都不成立；
              - 待确认索引没读到 / 只读到一部分（`pendingLoading` / `!complete` / `failed`）：
                「在售」与「待确认」的边界是猜的。这一行必须说出来 —— 否则用户会以为
                一件有买家在等的商品就是在售。
            */}
            {!loading && truncated ? (
              <Text className="ml__partial num">{`发布较多 · 仅显示最近 ${cards.length} 件`}</Text>
            ) : null}
            {!firstLoading && (pendingLoading || !countsReliable) ? (
              <Text className="ml__partial num">
                {pending.failed
                  ? '待确认读取失败 · 下拉可重试'
                  : pendingLoading
                    ? '正在读取待确认…'
                    : '待确认可能不全 · 仅显示读到的部分'}
              </Text>
            ) : null}

            {!failed && shown.length === 0 ? (
              <View className="ml__empty">
                <View className="ml__empty-disc">
                  <Image className="ml__empty-ic" src={EMPTY_ICONS.box} mode="aspectFit" />
                </View>
                {/*
                  列表不完整时不能说「这个状态下还没有东西」—— 那是拿一份已知不完整的数据
                  下结论。这时只说手里这份里没有（与 `components/order-list` 的空态同一口径）。
                */}
                <Text className="ml__empty-title">
                  {truncated ? '已加载的发布里没有这一状态' : emptyTitle(segment)}
                </Text>
                <Text className="ml__empty-text">{emptyText(segment)}</Text>
                {/*
                  稿的口径：只有「已下架」这一段的出路是回在售看，其余各段都是「去发布一件」
                  （在售空着时再让人回在售看，是把他推进另一个空态）。
                */}
                <View
                  className="ml__empty-act"
                  onClick={() => (segment === 'off' ? pickSegment('sale') : goPublish())}
                >
                  <Text>{segment === 'off' ? '回「在售」看看' : '去发布一件'}</Text>
                </View>
              </View>
            ) : null}

            {shown.length > 0 ? (
              <>
                <View className="ml__list">
                  {shown.map((item) => (
                    <View key={item.listing.id} className="ml__item">
                      <View className="ml__row">
                        <View className="ml__thumb" onClick={() => openListing(item)}>
                          <Image
                            className="ml__thumb-img"
                            src={item.listing.coverUrl}
                            mode="aspectFill"
                          />
                        </View>

                        <View className="ml__main">
                          <View className="ml__rtop">
                            <Text className="ml__rtitle" onClick={() => openListing(item)}>
                              {item.listing.title}
                            </Text>
                            <Text className={`ml__pill ${item.pillClass}`}>{item.statusLabel}</Text>
                          </View>

                          <View className="ml__price">
                            <Text className="ml__price-amt num">
                              ¥{formatAmount(item.listing.priceCents)}
                            </Text>
                          </View>
                          {/*
                            市场计数行（稿 `.rstats`）：`浏览 N · 想要 N`。
                            两个数今天都来自契约（`ListingCardSchema.views` = 近 30 天去重浏览人数、
                            `.wants` = 该商品已建会话的买家数），与点进去那页同源。
                            已核：**没有任何运行期路径会产出 `null`** —— 演示 fixture 的
                            `SPECS.views` 是必填（`mock/catalog.ts`），真实接口由
                            `toMockListing` 透传契约的必填值，`fetchers` 的详情分支只覆盖
                            描述 / 图集 / 卖家，不碰这两个键。`?? 0` 只是 `MockListing.views`
                            类型可空（手写字面量构造）留下的安全网，不是真实数据的呈现。
                          */}
                          <View className="ml__rstats">
                            <Text className="ml__rstat num">
                              {`浏览 ${item.listing.views ?? 0}`}
                            </Text>
                            <View className="ml__dot" />
                            {/*
                              点区挂在「想要」这一格上（不是整行 `.ml__rstats`），理由与
                              「入口与计数 0 无关」见 `openWatchers` 处说明。
                            */}
                            <Text className="ml__rstat num" onClick={() => openWatchers(item)}>
                              {`想要 ${item.listing.wants ?? 0}`}
                            </Text>
                          </View>
                        </View>
                      </View>

                      {/*
                        待确认卡片多一行（稿 `.rreq`）：谁在等、等了多久 —— 卖家点
                        「同意 / 拒绝」的依据。没有提案的待确认（已同意、待面交）不画这一行，
                        换成一句说明，否则那张卡上会出现一行空白，看起来像少渲染了东西。
                        放在 `.ml__row` 外面、`.ml__item` 下面，才能占满卡片宽度 ——
                        留在 `.ml__main` 里时会缩在缩略图右侧，左边空出一块（稿里是通栏的）。
                      */}
                      {item.segment === 'pending' ? (
                        item.proposals.length > 0 ? (
                          /*
                           * #813：一行一个人。先后下单的两个买家都在这里，卖家逐个决定。
                           *
                           * A 方案（用户 2026-12-14 定稿）：
                           * - 每行右侧并排「拒绝（描边）」「同意（蓝色主钮）」两个按钮（与旧版
                           *   单人待确认卡片一致）；不再用「···」把拒绝藏进 ActionSheet；
                           * - 「查看会话」跟着人走（点开的是 proposal 自己那条会话），
                           *   卡片底部不再有那个「到底进谁会话」说不清的全局入口；
                           * - 「同意」先弹二次确认（`confirming.kind === 'accept'`）。
                           */
                          <View className="ml__rreqs">
                            {item.proposals.map((proposal, index) => (
                              <View className="ml__rreq-row" key={proposal.conversationId}>
                                <View
                                  className={`ml__rreq-ava${index % 2 === 1 ? ' ml__rreq-ava--alt' : ''}`}
                                >
                                  <Text>{proposal.buyerName.slice(0, 1)}</Text>
                                </View>
                                <View className="ml__rreq-main">
                                  <View className="ml__rreq-top">
                                    <Text className="ml__rreq-b">{proposal.buyerName}</Text>
                                    <Text className="ml__rreq-wait">
                                      {waitedTextOf(proposal.createdAt, now)}
                                    </Text>
                                  </View>
                                  <View className="ml__rreq-sub">
                                    <Text>{`出价 ¥${formatAmount(proposal.amountCents)}`}</Text>
                                    <Text
                                      className="ml__rreq-link"
                                      onClick={() => openProposalConversation(proposal)}
                                    >
                                      查看会话
                                    </Text>
                                  </View>
                                </View>
                                <View className="ml__rreq-acts">
                                  <View
                                    className={`ml__rreq-act${pendingBusy !== null ? ' is-busy' : ''}`}
                                    onClick={() => declineProposal(item, proposal)}
                                  >
                                    <Text>拒绝</Text>
                                  </View>
                                  <View
                                    className={`ml__rreq-act ml__rreq-act--primary${pendingBusy !== null ? ' is-busy' : ''}`}
                                    onClick={() => acceptProposal(item, proposal)}
                                  >
                                    <Text>同意</Text>
                                  </View>
                                </View>
                              </View>
                            ))}
                          </View>
                        ) : (
                          <Text className="ml__rreq">已同意 · 等面交（去订单页取交易码）</Text>
                        )
                      ) : null}

                      {/*
                        「不过审」的原因（Owner 2026-09-28 拍板：红字标在**编辑区上方**）。
                        它是独立一行、不塞进 `.ml__acts` 的横排里 —— 那句话可能是管理员写的
                        一整句（上限 500 字），跟「编辑 / 删除」挤在一行会把按钮推出屏幕。
                        没有原因（机器没给码 / 老数据）时整块不渲染，不留空行。
                      */}
                      {item.rejection ? (
                        <View className="ml__reject">
                          <Image className="ml__reject-ic" src={ICONS.warnFg} mode="aspectFit" />
                          <Text className="ml__reject-tx">{item.rejection}</Text>
                        </View>
                      ) : null}

                      <View
                        className={`ml__acts${END_ALIGNED.includes(item.segment) ? ' ml__acts--end' : ''}`}
                      >
                        {/* 锁定说明（稿 ⑥ 的 LOCK 表）：「已售出」「审核中」「平台下架」各一句。
                            「待确认」的「先别改」由上面那行「谁在等」加决策按钮表达，不挂锁图标 */}
                        {lockNote(item.segment, item.moderation, item.governanceDelisted) ? (
                          <View className="ml__locks">
                            <View className="ml__lock-ic" />
                            <Text>
                              {lockNote(item.segment, item.moderation, item.governanceDelisted)}
                            </Text>
                          </View>
                        ) : null}

                        {/* 编辑只给在售 / 已下架 / 不过审（改文案与价格）。
                            审核中按拍板不给（等结论）；平台下架服务端一律拒（`LISTING_GOVERNANCE_BLOCKED`）；
                            待确认与已售出不可编辑。判据见 `list.ts` 的 `canEdit`。 */}
                        {item.canEdit ? (
                          <View className="ml__act" onClick={() => edit(item)}>
                            <Text>编辑</Text>
                          </View>
                        ) : null}

                        {/*
                          「待确认」的「查看会话」入口只有**没有提案**那一档还留在这里
                          （已同意 · 等面交，走 `row.conversationId`）。
                          有提案时每个买家的「查看会话」在各自那一行里 —— 多人在等时卡片底部
                          这个是「最新一条提案」的会话，点它只会进其中一个人的会话（歧义已删）。
                        */}
                        {item.segment === 'pending' && item.proposals.length === 0 ? (
                          <View
                            className="ml__act ml__act--first"
                            onClick={() => openConversation(item)}
                          >
                            <Text>查看会话</Text>
                          </View>
                        ) : null}

                        {item.segment === 'pending' && item.proposals.length > 0 ? (
                          <Text className="ml__rreq-hint">
                            {item.proposals.length > 1
                              ? '同意一位后，其他申请会自动关闭'
                              : '同意后商品转为「已预订」'}
                          </Text>
                        ) : null}

                        {item.segment === 'sold' ? (
                          <>
                            <View className="ml__act" onClick={() => openConversation(item)}>
                              <Text>查看会话</Text>
                            </View>
                            <View
                              className={`ml__act ml__act--primary${
                                relistBusy === item.listing.id ? ' is-busy' : ''
                              }`}
                              onClick={() => relist(item)}
                            >
                              <Text>再次上架</Text>
                            </View>
                          </>
                        ) : null}

                        {/* 「重新上架」不给平台下架的商品：那一条落在本段（商品确实不在架上了），
                            但服务端会以 `LISTING_GOVERNANCE_BLOCKED` 拒绝上架，按钮摆着就是死路 */}
                        {item.segment === 'off' && !item.governanceDelisted ? (
                          <View
                            className={`ml__act ml__act--primary${
                              relistBusy === item.listing.id ? ' is-busy' : ''
                            }`}
                            onClick={() => relist(item)}
                          >
                            <Text>重新上架</Text>
                          </View>
                        ) : null}

                        {item.canOffline ? (
                          <View
                            className="ml__act ml__act--danger"
                            onClick={() => setConfirming({ row: item, kind: 'offline' })}
                          >
                            <Text>下架</Text>
                          </View>
                        ) : null}

                        {/* 删除只给「不过审」（Owner 2026-09-28 拍板）：审核中的出路是等结论 + 编辑重审，
                            已下架 / 已售出另有去处，平台下架是治理证据（服务端同样拒）。
                            判据见 `list.ts` 的 `canDelete`。 */}
                        {item.canDelete ? (
                          <View
                            className="ml__act ml__act--danger"
                            onClick={() => setConfirming({ row: item, kind: 'delete' })}
                          >
                            <Text>删除</Text>
                          </View>
                        ) : null}
                      </View>
                    </View>
                  ))}
                </View>

                {/*
                  到底提示（1版稿 `.list-end`）：小程序「加载完毕」语义，N 是**当前这一段**的件数。
                  只在「这份列表确实是全部」时才有意义 —— 列表不完整时它是一句假话（见 truncated），
                  待确认没读到时同理（那一句会数错待确认段）。
                */}
                {!loading && !truncated && countsReliable ? (
                  <View className="ml__end">
                    <View className="ml__end-line" />
                    <Text className="ml__end-tx num">{`已经到底了 · ${shown.length} 件${segmentLabel(segment)}`}</Text>
                    <View className="ml__end-line" />
                  </View>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </View>

      <View className="ml__fab" onClick={goPublish}>
        <Image className="ml__fab-ic" src={ICONS.plusWhite} mode="aspectFit" />
        <Text>发布</Text>
      </View>

      {/* 本页不是 Tab 页（底栏不含 mylist），右下是**本页自己的**悬浮发布钮：
          回顶钮按 `.ml__fab` 的几何定位 —— 44（fab 距底）+ 96（fab 高，S/L 阶梯的 L 档）+ 40（20pt 缝）= 180rpx。
          别照 Tab 页的 170rpx 抄，那个值推的是底栏顶边、与本页无关。 */}
      <BackTop show={showTop} onTop={backToTop} bottom="180rpx" />

      {/*
        ---------------- 二次确认（居中卡，稿 ⑤ 的真状态机） ----------------

        下架 / 删除 / 同意申请共用这一套形态（同一个 `confirming`，用 `kind` 分语义）：稿 ⑤ 的确认按钮
        本来就是深红底（`.ml__dlg-ok`），两个动作都落在「危险」这一档，所以按钮样式不分叉，
        差别全在文案上 —— 下架可恢复、说清「之后怎么回来」；删除是**物理删除、不可恢复**，
        所以把「会一并清掉什么」说在前面。同意（`kind === 'accept'`）同样不可逆 ——
        同意一位，其他申请会被服务端自动关闭（`tx.closed`），所以也走这层确认。
      */}
      {confirming ? (
        <>
          {/*
            蒙层关闭（点空白处）与「取消」同义：`submit` 一并复位，否则上一次失败的
            「重试」态会串到下一次打开的弹层上（两种动作共用一个 `submit`）。
          */}
          <View
            className="ml__scrim"
            onClick={() => {
              setConfirming(null)
              setSubmit('idle')
            }}
          />
          <View className="ml__dialog">
            <Text className="ml__dialog-title">
              {confirming.kind === 'delete'
                ? '确认删除这件商品？'
                : confirming.kind === 'offline'
                  ? '确认下架这件商品？'
                  : `确认同意「${confirming.proposal.buyerName}」的申请？`}
            </Text>
            <Text className="ml__dialog-sub">
              {confirming.kind === 'delete'
                ? '删除后无法恢复，商品会从「我的发布」里彻底消失。'
                : confirming.kind === 'offline'
                  ? '下架后买家在首页与搜索里都看不到它，已有的会话不受影响。'
                  : confirming.row.proposals.length > 1
                    ? `同意后，其他 ${confirming.row.proposals.length - 1} 位买家的申请会自动关闭，商品转为「已预订」，不能撤回。`
                    : '同意后商品转为「已预订」，请和买家在「我卖出的」里约面交。'}
            </Text>

            <View className="ml__dlg-item">
              <View className="ml__dlg-thumb">
                <Image
                  className="ml__dlg-thumb-img"
                  src={confirming.row.listing.coverUrl}
                  mode="aspectFill"
                />
              </View>
              <View className="ml__dlg-main">
                <Text className="ml__dlg-title">{confirming.row.listing.title}</Text>
                <Text className="ml__dlg-price num">
                  ¥{formatAmount(confirming.row.listing.priceCents)}
                </Text>
              </View>
            </View>

            <View className="ml__dlg-tip">
              {confirming.kind === 'delete' ? (
                <Text>
                  删除后无法恢复：商品会从「我的发布」里消失，图片记录、它名下的评论、收藏与相关会话
                  （含聊天记录）都会一并清除。
                </Text>
              ) : confirming.kind === 'offline' ? (
                <Text>
                  下架是可恢复操作：之后在「已下架」里点「重新上架」，即可生成一条新的在售商品，
                  文案与图片会自动复制。已有的会话不受影响。
                </Text>
              ) : (
                <Text>
                  同意 {confirming.proposal.buyerName} 的申请后，商品转为「已预订」并进入面交流程；
                  其他申请会由系统自动关闭并通知对方。该操作不能撤回。
                </Text>
              )}
            </View>

            <View className="ml__dlg-acts">
              <View
                className="ml__dlg-cancel"
                onClick={() => {
                  setConfirming(null)
                  setSubmit('idle')
                }}
              >
                <Text>取消</Text>
              </View>
              <View
                className={`ml__dlg-ok${submit === 'busy' ? ' is-busy' : ''}${
                  submit === 'failed' ? ' is-failed' : ''
                }`}
                onClick={
                  confirming.kind === 'delete'
                    ? confirmDelete
                    : confirming.kind === 'offline'
                      ? confirmOffline
                      : confirmAccept
                }
              >
                {submit === 'busy' ? <View className="ml__spin" /> : null}
                <Text>
                  {confirming.kind === 'delete'
                    ? submit === 'busy'
                      ? '删除中'
                      : submit === 'failed'
                        ? '重试'
                        : '确认删除'
                    : confirming.kind === 'offline'
                      ? submit === 'busy'
                        ? '下架中'
                        : submit === 'failed'
                          ? '重试'
                          : '确认下架'
                      : submit === 'busy'
                        ? '同意中'
                        : submit === 'failed'
                          ? '重试'
                          : '确认同意'}
                </Text>
              </View>
            </View>
          </View>
        </>
      ) : null}
    </View>
  )
}
