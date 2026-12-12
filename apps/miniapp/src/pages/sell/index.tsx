import { AI_LISTING_DRAFT_PRICE_MAX_CENTS } from '@fish/contracts/ai/schema'
import {
  type ListingCategory,
  type ListingDetail,
  MAX_LISTING_IMAGES,
} from '@fish/contracts/listings/schema'
import { Image, Input, Text, Textarea, View } from '@tarojs/components'
import Taro, { useDidShow, useRouter } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import AuthRequired from '@/components/auth-required'
import EmptyState from '@/components/empty-state'
import LoadError from '@/components/load-error'
import PhoneBindSheet from '@/components/phone-bind-sheet'
import TopBar from '@/components/top-bar'
import { fetchListingDraft, fetchPolishCandidates } from '@/features/ai/api'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { useAuthGuard } from '@/features/auth/guard'
import { isPhoneRequiredError, needsPhoneBeforePublish } from '@/features/auth/phone'
import { useAuth } from '@/features/auth/store'
import { usePhoneBind } from '@/features/auth/use-phone-bind'
import { createListing, fetchListingDetail, updateListing } from '@/features/listing/api'
import { takeSellHandoff } from '@/features/listing/edit-target'
import { requestSubscribe } from '@/features/subscribe/request'
import { pickPhotos, uploadListingImage } from '@/features/upload/api'
import { cancellable } from '@/lib/cancellable'
import { categoryLabel } from '@/lib/listing-labels'
import { goBackOrHome } from '@/lib/nav-back'
import { isApiError } from '@/lib/request'
import { routeParam } from '@/lib/route-param'

import {
  applyDraft,
  decideModelPrice,
  draftButtonState,
  draftFailureMessage,
  mergeAiFields,
} from './draft'
import {
  parsePriceToCents,
  type SellFieldErrors,
  sellBlockMessage,
  sellBusyText,
  sellFieldErrorsFromDetails,
  sellSubmitOutcome,
  validateSellForm,
} from './form'
import {
  nextPolishIndex,
  POLISH_FIELD_ERROR_TOAST,
  POLISH_REDACT_NOTE,
  type PolishCooldown,
  polishButtonText,
  polishCooldownFrom,
  polishFailureRoute,
  polishFailureView,
  polishPreconditionError,
  tickPolishCooldown,
} from './polish'
import {
  beginTask,
  canLoadEditTarget,
  clearedSellScope,
  type DraftFieldKey,
  type DraftState,
  type EditLoadState,
  type ExistingPhoto,
  isTaskCurrent,
  ownerChanged,
  type PolishState,
  type SelectedPhoto,
  type SellCondition,
  type SellTask,
  shouldDropPendingTarget,
} from './view'
import './index.scss'

const aria = (label: string) =>
  ({ 'aria-role': 'button', 'aria-label': label }) as Record<string, string>

/**
 * 「出物」页（设计稿 D1）。**本轮从「只能演示」改为真实写后端**（#89 sell 行 / #74）。
 *
 * 表单字段与 `listings` 写契约的 `ListingCreateInput` 一一对应
 * （title / description / priceCents / category / condition / urgent / negotiable / free / objectKeys）。
 *
 * **本轮改动**
 * 1. 图片：`Taro.chooseMedia` 选图 → 本地按契约白名单与 5MB 预校验 →
 *    presign → 直传对象存储 → confirm（`features/upload/api.ts`）。**选中即上传**：
 *    每张图带自己的「上传中 / 重传」状态，发布那一刻只剩一次 create 请求。
 * 2. 提交：`POST /listings`；编辑态走 `PATCH /listings/:id`。
 *    编辑态图片**可增删换**（Owner 2026-09-28）：详情响应在本人视角给回 `objectKey`
 *    （`ListingImageSchema.objectKey`），提交时 `objectKeys` 全量替换 —— 原有键与新上传的键
 *    一起回传。服务端对"本来就在库里的键"豁免确认记录校验，所以原样回传是安全的。
 *    编辑目标由 `features/listing/edit-target.ts` 一次性交接，
 *    在 `useDidShow` 里消费；也兼容 `?id=`（开发者工具演示 / 带参进入）。
 * 3. 分类：契约必填而设计稿原先没有这一栏，按既有 chips 样式补了一行。
 * 4. 审核反馈：BLOCK（422 `LISTING_CONTENT_BLOCKED`）的 `details` 按字段贴到对应输入框，
 *    页头提示条说明有几处要改；**前端不再保留任何敏感词表**，判定只在服务端。
 * 5. REVIEW：商品已受理但 `status = OFFLINE`、不在公开列表 —— 留在本页显示
 *    「已提交，正在审核」，不跳详情、不显示「发布成功」。
 * 6. AI 润色接真实接口（`POST /ai/polish-candidates`，#142）：状态机补失败态、
 *    非 idle 不可点、429 按 `retryAfterSeconds` 倒计时、`provider='stub'` 显示演示角标、
 *    `redacted` 说明脱敏。判定全在 `./polish`（可测），页面只做接线。
 *
 * 明确不做（等后续单）：web 端润色入口；编辑态换图。
 *
 * **#629：本页已从「Tab 页」改为二级页**（`app.config.ts` 的 `tabBar.list` 里没有它）：
 * 由底栏中间那颗发布钮 / 我的发布 / 商品详情 `navigateTo` 压栈进来，左上返回钮与系统左滑
 * 都回到打开它的那一页（栈深 1 时兜底回首页，见 `lib/nav-back`）。因此本页不再需要
 * 「隐藏底栏」那套机制 —— 非 Tab 页本来就不渲染自定义底栏。
 */

const CONDITIONS: { key: SellCondition; label: string }[] = [
  { key: 'NEW', label: '全新' },
  { key: 'LIKE_NEW', label: '九成新' },
  { key: 'GOOD', label: '八成新' },
  { key: 'FAIR', label: '七成新' },
]

/** 分类顺序与首页横滑一致（去掉「推荐」）。契约要求必填，所以这里没有默认值。 */
const CATEGORIES: ListingCategory[] = [
  'BOOKS',
  'DIGITAL',
  'TRANSPORT',
  'DAILY',
  'SPORTS',
  'APPAREL',
  'BEAUTY',
  'OTHER',
]

/** 自动识别首次点击的一次性轻提示（#735）；只存「提示过」这件事，不存任何图片/识别结果。 */
const AI_DRAFT_HINT_KEY = 'fish:sell:ai-draft-hint'

/**
 * 已选图片、编辑态加载结果与润色状态机的定义随账号作用域模型搬到了 `./view`
 * （`clearedSellScope()` 要连同它们一起清场，定义留在本文件会形成循环依赖）。
 */

/** 分 → 价格输入框的字符串（整数不带小数位，避免回填出 160.00）。 */
function priceToInput(priceCents: number): string {
  if (priceCents % 100 === 0) return String(priceCents / 100)
  return (priceCents / 100).toFixed(2)
}

export default function Sell() {
  // 本页是二级页（#629）：未登录时由守卫 `redirectTo` 登录页，与其它二级页同一口径
  const authStatus = useAuthGuard()
  const router = useRouter()
  /** URL 上的 `?id=`（开发者工具演示 / reLaunch 等带参进入）；我的发布页走 `edit-target` 交接 */
  const routeId = router.params.id ?? null
  const [editId, setEditId] = useState<string | null>(routeId)
  const editing = editId !== null
  /**
   * 当前页面实例处于哪种模式：`null` = 新建。用它判断「这次回到出物页是不是该清掉编辑态」。
   *
   * 用 ref 而不是读 `editId` state：渲染期清场块与 `syncEditTarget` 都要同步读写这个标记
   * （一个在渲染期、一个在 `useDidShow` 回调里），ref 不触发重渲染，也不会读到待提交的旧值。
   * 注：Taro 4.2.1 的 `useDidShow` 每帧刷新回调引用，闭包本身不是过期的。
   */
  const modeRef = useRef<string | null>(routeId)

  const { user } = useAuth()
  const userId = user?.id ?? null
  /**
   * 账号作用域（#170 判据 C）。
   *
   * 换号会发生在**本页还被压住的时候**：表单填到一半出去了（详情 / 消息），在别处退出登录或
   * 换号，回来这一帧就跨了账号（`authed(A) → authed(B)`，或掉成匿名）。页面级 state 与四条
   * 异步链（编辑目标 / 图片上传 / 提交 / AI 润色）的结果都属于**发起的那个账号**。这里给每条
   * 链发一个「任务」，落地前必须仍然属于当前账号、且没被换号或卸载作废（判据在 `./view`）。
   *
   * 只比对 `ownerId` 不够：`A → B → A` 时当前账号又变回 A，A 的旧响应会被写进 A 的**新**
   * 会话，所以还要叠一个只在换号 / 卸载时前进的代次。
   */
  const [prevUserId, setPrevUserId] = useState<string | null>(userId)
  const epochRef = useRef(0)
  const ownerRef = useRef<string | null>(userId)
  ownerRef.current = userId
  /** 身份未就绪时先记下的编辑目标，等 `authStatus` 就绪后补一次交接（判据 A） */
  const pendingEditRef = useRef<string | null>(null)

  const [title, setTitle] = useState(() => (editing ? '' : routeParam(router.params.title)))
  const [description, setDescription] = useState('')
  const [price, setPrice] = useState('')
  const [category, setCategory] = useState<ListingCategory | null>(() =>
    editing ? null : (CATEGORIES.find((key) => key === router.params.category) ?? null),
  )
  const awaitingPrefillAuth = useRef(!editing && authStatus === 'unknown')
  const [condition, setCondition] = useState<SellCondition>('LIKE_NEW')
  /** 成色是否被用户手动选过：只用「空白字段」判断不了默认值，这里显式记一下。 */
  const [conditionTouched, setConditionTouched] = useState(false)
  /** 原价（选填，仅用于 AI 估价参考，不提交、不落库）。 */
  const [originalPrice, setOriginalPrice] = useState('')
  /** 模型估价给出的折价理由（一句话），仅在价格由 AI 填入时展示。 */
  const [aiPriceNote, setAiPriceNote] = useState('')
  const [free, setFree] = useState(false)
  const [urgent, setUrgent] = useState(false)
  const [negotiable, setNegotiable] = useState(true)
  const [photos, setPhotos] = useState<SelectedPhoto[]>([])
  /**
   * 编辑态商品原有的图片（可增删）：服务端在**本人视角**给回 `objectKey`，所以编辑态与新建态
   * 一样能换图 —— 提交时这些键原样回传（`objectKeys` 是全量替换），不需要重新上传。
   * `objectKey` 为 null 的那几张（服务端拒了保留，例如被判 BLOCK 的图）要提示卖家换掉。
   */
  const [existingPhotos, setExistingPhotos] = useState<ExistingPhoto[]>([])
  const [editState, setEditState] = useState<EditLoadState>(routeId ? 'loading' : 'idle')
  const [polish, setPolish] = useState<PolishState>({ phase: 'idle' })
  /**
   * 429 冷却：`short` 逐秒恢复；`coarse`（>60s）与 `unknown`（服务端没给秒数）都不逐秒，
   * 在本次页面生命周期内保持置灰（见 `./polish`）
   */
  const [cooldown, setCooldown] = useState<PolishCooldown | null>(null)
  /** 飞行中的润色请求：关 sheet = 放弃，迟到响应按 `cancellable` 丢弃 */
  const polishCancelRef = useRef<(() => void) | null>(null)
  /** 图片识别草稿（#735）：只区分正在识别 / 识别过一次，失败走 toast 与共享冷却 */
  const [draft, setDraft] = useState<DraftState>({ phase: 'idle' })
  /** 本次自动识别写入的字段；用户手动编辑某一项后移除（「AI 生成」角标随之消失） */
  const [aiFields, setAiFields] = useState<DraftFieldKey[]>([])
  /** 飞行中的识别请求：取消与换号作废，口径与润色一致 */
  const draftCancelRef = useRef<(() => void) | null>(null)
  /** 服务端的字段级错误（BLOCK / 422），键与输入区对应；空对象 = 没有 */
  const [fieldErrors, setFieldErrors] = useState<SellFieldErrors>({})
  /** 页头提示条：只在服务端明确拒绝时出现 */
  const [blockMessage, setBlockMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  /** 审核中的商品 id：非 null 时整页换成结果视图 */
  const [pendingReviewId, setPendingReviewId] = useState<string | null>(null)
  /**
   * 已成功发布 / 保存、但跳详情页失败的那件商品 id：非 null 时整页换成「发布成功」结果视图。
   *
   * 只在**跳转失败**时落地（跳成功时本页被 `redirectTo` / `reLaunch` 换掉，这行 state 也不会再被看见）：
   * 商品已经建出来了，入口不能跟着跳转一起消失，更不能让用户重填一遍再发一次（重复发布）。
   */
  const [publishedId, setPublishedId] = useState<string | null>(null)
  /** 发布前绑定手机号的 sheet（#514）；声明在换号清场之前，换号时一并关掉。 */
  const [phoneSheetOpen, setPhoneSheetOpen] = useState(false)

  /**
   * 换账号（含退出到匿名）时**在渲染期**同步清场（#170 判据 C）。
   *
   * 为什么是渲染期而不是 effect：effect 要等这一帧提交之后才跑，中间那一帧新账号的界面会
   * 带着上一个账号的表单、图片（`photos` 里还挂着上个账号上传得到的 `objectKey`）、编辑
   * 目标与润色候选。判据要求「A 在途切 B 的同一渲染周期内清干净」，所以这里直接 setState
   * （React 会在提交前就地重渲染本组件，不产生额外一帧）。
   *
   * 代次 +1 让四条在途链的迟到响应全部作废。
   */
  if (ownerChanged(prevUserId, userId)) {
    // A cold start can restore the first account after the route has initialized its public hints.
    const keepPrefill =
      awaitingPrefillAuth.current && prevUserId === null && pendingEditRef.current === null
    awaitingPrefillAuth.current = false
    setPrevUserId(userId)
    setPhoneSheetOpen(false)
    epochRef.current += 1
    // 冷启动把身份从 unknown 解析出来不算换号：那之前记下的编辑目标要留给新身份交接
    if (shouldDropPendingTarget(prevUserId)) pendingEditRef.current = null
    modeRef.current = null
    // 润色请求在这里直接作废而不调 `dropPolishRequest()`：后者定义在本行之下，
    // 渲染期调用会撞上 TDZ。两行等价。
    polishCancelRef.current?.()
    polishCancelRef.current = null
    draftCancelRef.current?.()
    draftCancelRef.current = null
    const cleared = clearedSellScope()
    setEditId(cleared.editId)
    if (!keepPrefill) setTitle(cleared.title)
    setDescription(cleared.description)
    setPrice(cleared.price)
    if (!keepPrefill) setCategory(cleared.category)
    setCondition(cleared.condition)
    setConditionTouched(cleared.conditionTouched)
    setOriginalPrice(cleared.originalPrice)
    setAiPriceNote(cleared.aiPriceNote)
    setFree(cleared.free)
    setUrgent(cleared.urgent)
    setNegotiable(cleared.negotiable)
    setPhotos(cleared.photos)
    setExistingPhotos(cleared.existingPhotos)
    setEditState(cleared.editState)
    setPolish(cleared.polish)
    setDraft(cleared.draft)
    setAiFields(cleared.aiFields)
    setCooldown(cleared.cooldown)
    setFieldErrors(cleared.fieldErrors)
    setBlockMessage(cleared.blockMessage)
    setSubmitting(cleared.submitting)
    setPendingReviewId(cleared.pendingReviewId)
    // 「发布成功」留下的商品 id 同样是账号作用域的：A 的商品不能挂在 B 的页面上
    setPublishedId(null)
  }

  /**
   * 这个任务是否仍然「活着」——可以写页面、可以解锁自己那一次 loading。
   *
   * 成功、失败与 `finally` 解锁都走它：A 的 `finally` 不能解开 B 已经点下的那一次，
   * 否则 B 会重复发出请求。
   */
  const taskAlive = (task: SellTask): boolean =>
    isTaskCurrent(task, epochRef.current, ownerRef.current)

  useEffect(() => {
    // 卸载：作废在途任务，并放开飞行中的润色请求（否则回调会在卸载后 setState）
    return () => {
      epochRef.current += 1
      polishCancelRef.current?.()
      polishCancelRef.current = null
      draftCancelRef.current?.()
      draftCancelRef.current = null
    }
  }, [])

  const toast = (text: string) => {
    void Taro.showToast({ title: text, icon: 'none' })
  }

  /** 用户手动改了某一项：撤掉它的「AI 生成」角标（值已经是用户自己的了） */
  const clearAiField = (field: DraftFieldKey) => {
    setAiFields((prev) => (prev.includes(field) ? prev.filter((item) => item !== field) : prev))
  }

  /** 换图 / 重传 / 识别成功后，上一次「图片不可用」的字段错误就已经过期了。 */
  const clearImagesError = () => {
    setFieldErrors((prev) => {
      if (prev.images === undefined) return prev
      const next = { ...prev }
      delete next.images
      return next
    })
  }

  /**
   * 发布前绑定手机号（#514）。绑好只关 sheet + 提示再点一次，**不**自动重发：表单 / 图片原样
   * 保留（`applyPhoneBinding` 不换 `user.id`，上面的换号清场不会触发），由用户自己确认发布。
   */
  const phoneBind = usePhoneBind({
    onBound: () => setPhoneSheetOpen(false),
    boundToast: '手机号已绑定，请再次点击发布',
  })

  /** 0 元送时价格与议价都锁定（稿子第 04 帧的 is-locked 行） */
  const toggleFree = () => {
    setFree((prev) => {
      const next = !prev
      if (next) {
        setPrice('')
        setAiPriceNote('')
        setNegotiable(false)
      }
      return next
    })
  }

  const applyDetail = (detail: ListingDetail) => {
    // 从「发布」切到「编辑」时同一页面实例会复用：上一份表单的 AI 角标/演示标记不能带过来。
    draftCancelRef.current?.()
    draftCancelRef.current = null
    setDraft({ phase: 'idle' })
    setAiFields([])
    setTitle(detail.title)
    setDescription(detail.description)
    setFree(detail.free)
    setPrice(priceToInput(detail.priceCents))
    setCategory(detail.category)
    setCondition(detail.condition)
    // 编辑态已有成色属于用户既有内容，AI 识别不得覆盖；原价也不从旧商品推断。
    setConditionTouched(true)
    setOriginalPrice('')
    setAiPriceNote('')
    setUrgent(detail.urgent)
    setNegotiable(detail.negotiable)
    setExistingPhotos(
      detail.images
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((image) => ({
          objectKey: image.objectKey ?? null,
          url: image.url,
          moderationStatus: image.moderationStatus ?? null,
        })),
    )
  }

  const resetForm = () => {
    setTitle('')
    setDescription('')
    setPrice('')
    setCategory(null)
    setCondition('LIKE_NEW')
    setConditionTouched(false)
    setOriginalPrice('')
    setAiPriceNote('')
    setFree(false)
    setUrgent(false)
    setNegotiable(true)
    setPhotos([])
    setExistingPhotos([])
    // 润色候选也属于「这一份表单」：不清的话发布成功后回到本页，新表单里还挂着上一件的候选。
    // 飞行中的请求一并作废 —— 它回来时对应的已经不是这份表单了。
    dropPolishRequest()
    setPolish({ phase: 'idle' })
    // 识别结果也属于「这一份表单」：不清的话新表单里会带着上一件的标题与「AI 生成」角标
    draftCancelRef.current?.()
    draftCancelRef.current = null
    setDraft({ phase: 'idle' })
    setAiFields([])
    setFieldErrors({})
    setBlockMessage('')
    setPendingReviewId(null)
    setPublishedId(null)
  }

  /** 编辑态取回原商品；404 / 非本人一律走「无法编辑」空态，不静默降级成一张空表单 */
  const loadForEdit = (id: string) => {
    const ownerId = ownerRef.current
    if (!ownerId) return
    const task = beginTask(epochRef.current, ownerId)
    setEditState('loading')
    void (async () => {
      try {
        const detail = await fetchListingDetail(id)
        // 换号：A 的商品详情不能填进 B 的表单（B 看着别人的商品点「发布」会发错东西）
        if (!taskAlive(task)) return
        if (!detail?.isOwner) {
          setEditState('notfound')
          return
        }
        applyDetail(detail)
        setEditState('idle')
      } catch {
        if (!taskAlive(task)) return
        setEditState('failed')
      }
    })()
  }

  /**
   * 供下面的交接 effect 调用。
   *
   * `loadForEdit` 每次渲染都是新函数，直接进依赖会让 effect 每帧重跑（`useExhaustiveDependencies`
   * 也会判错）；用 ref 拿最新的一份。
   */
  const loadForEditRef = useRef(loadForEdit)
  loadForEditRef.current = loadForEdit

  /**
   * 每次显示本页时决定「新建还是改某一件」。
   *
   * 用 `useDidShow` 而不是 `useLoad`：`navigateTo` 进来后本页可能被详情页压住再显示回来
   * （`openPublishedDetail` / 「继续发布」），`useLoad` 只在首次创建时跑一次，那一次就漏了。
   * `takeSellHandoff()` 取一次即失效（见该模块说明）。
   *
   * 没有待取目标时若本页还停在编辑态，必须清空回新建：否则再次显示时会把上一件商品的
   * 标题/价格当成新发布的内容。#629 之后本页是二级页、每次进入都是新实例，这段清空因此
   * 变成**纯防御**（同一实例被重复显示的场景），但代价为零、也堵住「带 `?id=` 的实例
   * 显示第二遍」这条路。
   *
   * **交接优先于 `routeId`**：交接是「用户刚刚按下的那一下」，`routeId` 却是本页实例
   * 创建时抓到的 `?id=`（正常入口走交接、不带参，只有开发者工具演示 / 分享直入才有）。
   *
   * **尾页只保留一次**：`pendingReviewId` 的整页「已提交，正在审核」与 `publishedId` 的
   * 「发布成功」（只在跳详情页失败时出现）都只在提交后、
   * 用户没离开过本页的这段停留里可见；本页被详情页压住再显示回来时不清的话
   * 会「从哪里打开都在尾页」。所以 onShow 先把它们重置回初始表单。
   * 已知例外：实例带 `?id=` 创建的演示兼容路径（生产导航不带参进出物页，见上），
   * routeId 是创建时的旧值，reset 后下一次 show 仍会按它重进编辑态；要关掉这个
   * 口子得让 routeId 消费一次即弃，超出本次范围。
   */
  const syncEditTarget = () => {
    if (pendingReviewId !== null || publishedId !== null) resetForm()

    const handoff = takeSellHandoff()
    const target = handoff?.listingId ?? routeId
    if (target === null) {
      pendingEditRef.current = null
      if (modeRef.current !== null) {
        modeRef.current = null
        setEditId(null)
        setEditState('idle')
        resetForm()
      }
      return
    }
    // 判据 A：身份没就绪（冷启动恢复会话中 / 未登录）不发受限请求 —— `GET /listings/:id`
    // 挂 `requireAuth`，早发必然 401。先记下目标，等身份就绪再补一次（见下面的 effect）。
    if (!canLoadEditTarget(authStatus === 'authed', ownerRef.current)) {
      pendingEditRef.current = target
      return
    }
    pendingEditRef.current = null
    modeRef.current = target
    setEditId(target)
    loadForEdit(target)
  }

  useDidShow(syncEditTarget)

  /**
   * 身份就绪后补一次编辑目标交接。
   *
   * `useDidShow` 可能在 `authStatus === 'unknown'`（冷启动恢复会话中）时先跑：那时按判据 A
   * 不发请求，只把目标记在 `pendingEditRef` 里。这里补上，否则带 `?id=` 进入出物页会静默
   * 丢掉编辑目标，只看到一张空表单。
   */
  useEffect(() => {
    if (authStatus !== 'authed' || !userId) return
    const target = pendingEditRef.current
    if (target === null) return
    pendingEditRef.current = null
    modeRef.current = target
    setEditId(target)
    loadForEditRef.current(target)
  }, [authStatus, userId])

  /**
   * 发布 / 编辑成功 → 商品详情。
   *
   * 用 `redirectTo`（而不是 `navigateTo`）把本页**从栈里换掉**（#562）：用户不会返回一张
   * 被 `resetForm()` 清空、看不出刚才发生了什么的空表单，详情页的返回直接落到打开出物页的
   * 那一页（#629 之后本页在栈里有父级，不再是 Tab 页那种「栈深恒 1」）。
   *
   * 平台对 `redirectTo` 的限制是**目标**页不能是 tabBar 页（两侧都不是 tabBar 页，合法）；
   * 万一某端拒绝这条跳转，退化到 `reLaunch`（栈同样只剩详情页，代价是整栈重开）。
   * **两条都失败**时不再把用户丢在一张空表单上：记下这件商品的 id（`publishedId`），
   * 由「发布成功」结果视图接住 —— 商品已经建出来了，它的入口不能跟着跳转一起消失；
   * 也绝不能让用户以为没发出去而重填一遍再发一次。
   *
   * `resetForm()` **不在跳转之前**调：清空当下就生效，而跳转是不是真的离开本页要等回调；
   * 失败分支若面对一张已经空掉、连商品名都想不起来的表单，用户根本无从判断刚才发生了什么。
   * 清空改由结果视图的「继续发布」与下一次 onShow（上面的 `syncEditTarget`）负责。
   */
  const goDetail = (id: string, task: SellTask) => {
    if (!taskAlive(task)) return
    // 保存已经成功；跳转等待期间也不能重新提交同一件商品。
    setPublishedId(id)
    const url = `/pkg-browse/pages/listing-detail/index?id=${id}`
    void Taro.redirectTo({ url })
      .catch(() => {
        if (!taskAlive(task)) return
        return Taro.reLaunch({ url })
      })
      .catch(() => {
        if (taskAlive(task)) toast('已保存，可稍后查看商品')
      })
  }

  /**
   * 「发布成功」结果视图里的「查看商品」：普通进入详情页（不换栈，用户还能返回本页）。
   * 失败只说一句，不把结果视图换掉 —— 商品入口要留在原地，别让一次失败的跳转把唯一的线索也弄丢。
   */
  const openPublishedDetail = () => {
    if (publishedId === null) return
    const url = `/pkg-browse/pages/listing-detail/index?id=${publishedId}`
    void Taro.navigateTo({ url }).catch(() => toast('打不开商品详情，请稍后再试'))
  }

  /**
   * 上传一张图并回写它自己的状态。
   *
   * **选中即上传**（而不是等点发布）：发布那一刻只剩一次 create 请求，
   * 失败也早暴露在图上去重传，而不是等用户填完表单才说图片传不上去。
   * 用户在飞行途中删掉这张时，`setPhotos` 里已经找不到它 —— 更新自然变成 no-op
   * （对象存储里会留下一个没人引用的对象，可接受）。
   *
   * `() => taskAlive(task)` 一路交给上传适配器：presign / 直传 PUT / confirm 三步各自在
   * **发请求之前**再问一遍归属，换号 / 卸载后剩下的步骤不再发出（#170 复查 #208）。
   * 中止时抛的是 `UploadAbortedError`，而此刻 `taskAlive(task)` 必为假 —— 下面的 catch
   * 会原样返回，既不写状态也不提示。
   */
  const startUpload = (photo: SelectedPhoto, task: SellTask) => {
    void (async () => {
      try {
        const objectKey = await uploadListingImage(
          {
            path: photo.path,
            mime: photo.mime,
            sizeBytes: photo.sizeBytes,
          },
          () => taskAlive(task),
        )
        // 换号：A 上传得到的 objectKey 不能留在 B 的表单里（B 发布时会把 A 的图带上）
        if (!taskAlive(task)) return
        setPhotos((prev) =>
          prev.map((item) =>
            item.id === photo.id ? { ...item, status: 'done', objectKey, error: null } : item,
          ),
        )
      } catch (error) {
        if (!taskAlive(task)) return
        setPhotos((prev) =>
          prev.map((item) =>
            item.id === photo.id
              ? {
                  ...item,
                  status: 'failed',
                  error: error instanceof Error ? error.message : '上传失败，请重试',
                }
              : item,
          ),
        )
      }
    })()
  }

  const pickImage = () => {
    if (!guardCampusVerified(user, '上传商品图片')) return
    const remaining = MAX_LISTING_IMAGES - photos.length
    if (remaining <= 0) {
      toast(`最多上传 ${MAX_LISTING_IMAGES} 张图片`)
      return
    }
    const ownerId = ownerRef.current
    if (!ownerId) return
    // 任务必须在**选图之前**铸好：`pickPhotos` 会 await 原生选图 UI，等它回来再读 ref 就等于
    // 拿新账号的身份给这批图签发通行证，选图期间换号时守卫会整个失效。
    const task = beginTask(epochRef.current, ownerId)
    void (async () => {
      try {
        const { photos: picked, rejected } = await pickPhotos(remaining)
        // 选图期间换号 / 卸载：这批图属于上一个账号，整批丢掉（连提示也一并吞掉）
        if (!taskAlive(task)) return
        if (rejected) toast(rejected)
        if (picked.length === 0) return
        clearImagesError()
        const added: SelectedPhoto[] = picked.map((photo, index) => ({
          ...photo,
          id: `pick-${Date.now()}-${index}`,
          url: photo.path,
          status: 'uploading',
          objectKey: null,
          error: null,
        }))
        setPhotos((prev) => [...prev, ...added])
        // 逐张独立上传、并行推进：任何一张失败不影响其余张
        for (const photo of added) startUpload(photo, task)
      } catch (error) {
        if (!taskAlive(task)) return
        // 只有「用户取消」被 pickPhotos 吞掉；走到这里的是权限被拒 / 相机异常等真失败
        toast(error instanceof Error ? error.message : '选择图片失败，请重试')
      }
    })()
  }

  const retryUpload = (photo: SelectedPhoto) => {
    if (!guardCampusVerified(user, '上传商品图片')) return
    const ownerId = ownerRef.current
    if (!ownerId) return
    clearImagesError()
    const task = beginTask(epochRef.current, ownerId)
    setPhotos((prev) =>
      prev.map((item) => (item.id === photo.id ? { ...item, status: 'uploading' } : item)),
    )
    startUpload(photo, task)
  }

  /** 服务端拒绝 → 字段级错误落位；认不出的字段不猜，退到整块提示条 */
  const handleSubmitError = (error: unknown) => {
    if (handleCampusVerificationError(error, editing ? '修改商品' : '发布闲置')) return
    // 端上 `phoneBound` 可能过期（别的设备上解绑 / 会话里的 me 是旧的）：以服务端 403 为准
    if (isPhoneRequiredError(error)) {
      setPhoneSheetOpen(true)
      return
    }
    if (isApiError(error) && error.details && error.details.length > 0) {
      const errors = sellFieldErrorsFromDetails(error.details)
      setFieldErrors(errors)
      // 内容审核点名字段（「描述中有违规内容」）；非审核类校验退到通用文案
      setBlockMessage(
        error.code === 'LISTING_CONTENT_BLOCKED'
          ? sellBlockMessage(errors)
          : '有字段未通过校验，请检查后重试',
      )
      return
    }
    if (isApiError(error)) {
      toast(error.message || '提交失败，请稍后重试')
      return
    }
    toast(error instanceof Error ? error.message : '提交失败，请稍后重试')
  }

  const submit = () => {
    if (submitting) return
    if (!guardCampusVerified(user, editing ? '修改商品' : '发布闲置')) return
    // 选中即上传：还有没传完 / 传失败的图就先别提交，否则 create / 编辑都会缺图
    if (photos.some((photo) => photo.status === 'failed')) {
      toast('有图片上传失败，点缩略图上的「重传」')
      return
    }
    if (photos.some((photo) => photo.status === 'uploading')) {
      toast('图片还在上传，稍等一下')
      return
    }
    // 服务端标了「保留不了」的原有图（被判 BLOCK）：带着它提交必然 422，先让卖家换掉
    if (hasStaleImage) {
      toast('有图片不能再使用，请删掉后重新选一张')
      return
    }
    const priceCents = parsePriceToCents(price, free)
    const localError = validateSellForm({
      title,
      description,
      priceCents,
      category,
      imageCount: totalImages,
    })
    if (localError) {
      toast(localError)
      return
    }
    // 类型收窄：validateSellForm 已经挡下这两个分支
    if (priceCents === null || category === null) return
    // #514：新建前没绑手机号就先弹绑定 sheet，不发 create（编辑已有商品服务端不挡，这里也不挡）
    if (needsPhoneBeforePublish({ phoneBound: user?.phoneBound, editing })) {
      setPhoneSheetOpen(true)
      return
    }

    const ownerId = ownerRef.current
    if (!ownerId) return
    const task = beginTask(epochRef.current, ownerId)
    // #462：发布 / 编辑商品提交时请求 REVIEW 订阅授权（审核结果站外可达）。不 await：
    // 用户拒绝授权照样能把商品发出去，审核结果仍在站内通知里。
    void requestSubscribe(['REVIEW'])
    setSubmitting(true)
    setFieldErrors({})
    setBlockMessage('')
    void (async () => {
      try {
        const input = {
          title: title.trim(),
          description: description.trim(),
          priceCents,
          category,
          condition,
          urgent,
          negotiable: free ? false : negotiable,
          free,
        }
        /*
         * 图片组**总是显式提交**（`objectKeys` 是全量替换）：原有键在前、本次新上传的在后，
         * 与屏幕上看到的顺序一致（第一张即封面）。
         *
         * 编辑态不再「省略 = 保持原图」：那条路径没有表达力（删一张、换一张都做不到），
         * 而卖家被拒后最需要的恰恰是换图。服务端对"本来就在库里的键"豁免确认记录校验
         * （`storedKeys`，见 `assertUsableObjectKeys`），所以原样回传是安全的。
         *
         * 上面已挡下「有图没传完 / 传失败 / 原有图不可保留」，这里的 key 必然齐全。
         */
        const objectKeys = [
          ...existingPhotos.map((photo) => photo.objectKey),
          ...photos.map((photo) => photo.objectKey),
        ].filter((key): key is string => key !== null)

        const detail =
          editing && editId !== null
            ? await updateListing(editId, { ...input, objectKeys })
            : await createListing({ ...input, objectKeys })

        // 换号：A 的提交结果不能把 B 送去 A 的详情页、也不能给 B 挂上「审核中」结果视图
        if (!taskAlive(task)) return
        if (sellSubmitOutcome(detail) === 'pending-review') {
          setPendingReviewId(detail.id)
          return
        }
        goDetail(detail.id, task)
      } catch (error) {
        // A 的字段级错误 / 提示条同样不能落到 B 的表单上
        if (!taskAlive(task)) return
        handleSubmitError(error)
      } finally {
        // 旧任务不解锁：B 可能已经点下自己那一次提交
        if (taskAlive(task)) setSubmitting(false)
      }
    })()
  }

  /**
   * 冷却倒计时。
   *
   * 只在 `short` 上挂定时器：`coarse`（>60s）的真实等待可能上万秒，挂一个长定时器只为把
   * 按钮从灰变亮并不划算，重进页面即复位（见 `./polish` 的 `tickPolishCooldown`）。
   * 依赖取 `kind` 而不是整个对象：后者每秒变化会让定时器每秒重建。
   */
  const cooldownKind = cooldown?.kind ?? null
  useEffect(() => {
    if (cooldownKind !== 'short') return
    const timer = setInterval(() => {
      setCooldown((prev) => (prev === null ? null : tickPolishCooldown(prev)))
    }, 1000)
    return () => clearInterval(timer)
  }, [cooldownKind])

  /** 作废飞行中的请求：关 sheet（scrim / 放弃 / 采用）都算放弃本次润色 */
  const dropPolishRequest = () => {
    polishCancelRef.current?.()
    polishCancelRef.current = null
  }

  /**
   * 失败分流（判据在 `./polish`，页面只负责落地）：
   * 401 静默交守卫、422 落字段级错误、其余进 sheet 的失败态。
   * 429 额外把入口按钮置灰倒计时 —— 不置灰的话用户会一直点，每次都吃一次拒绝。
   */
  const handlePolishFailure = (error: unknown) => {
    if (handleCampusVerificationError(error, '使用 AI 润色')) {
      setPolish({ phase: 'idle' })
      return
    }
    if (!isApiError(error)) {
      // 传输层失败 / 契约漂移。演示构建的传输层失败已在 `features/ai/api.ts` 换成 mock 响应，
      // 所以走到这里的都是「真失败」，必须显式报错。
      setPolish({ phase: 'failed', code: '' })
      return
    }
    const route = polishFailureRoute(error)
    if (route === 'unauthenticated') {
      // 会话已失效：`apiRequest` 清了本地会话，`useAuthGuard` 会跳登录页。
      // 这里再弹一句失败提示只会与跳转打架。
      setPolish({ phase: 'idle' })
      return
    }
    if (route === 'field-errors') {
      const errors = sellFieldErrorsFromDetails(error.details)
      if (Object.keys(errors).length === 0) {
        // 一个字段都认不出来（信封没带 details / 字段名不在映射里）：关掉 sheet 就只剩一句
        // 指向空的 toast（说你有错，却满屏找不到标红的地方），所以留在 sheet 里说清楚。
        setPolish({ phase: 'failed', code: error.code })
        return
      }
      setFieldErrors(errors)
      setPolish({ phase: 'idle' })
      toast(POLISH_FIELD_ERROR_TOAST)
      return
    }
    if (error.code === 'AI_POLISH_QUOTA') setCooldown(polishCooldownFrom(error.retryAfterSeconds))
    setPolish({ phase: 'failed', code: error.code, retryAfterSeconds: error.retryAfterSeconds })
  }

  /**
   * 识别失败的落地（#735）：429 复用与润色共享的冷却，422 落字段级错误，其余 toast。
   * **失败不清空任何已填内容** —— 识别没有成功，就等于什么都没发生。
   */
  const handleDraftFailure = (error: unknown) => {
    if (handleCampusVerificationError(error, '自动识别商品图片')) return
    if (!isApiError(error)) {
      toast('识别失败，请稍后再试')
      return
    }
    if (polishFailureRoute(error) === 'unauthenticated') return
    if (error.code === 'AI_POLISH_QUOTA') {
      setCooldown(polishCooldownFrom(error.retryAfterSeconds))
      toast(draftFailureMessage(error.code, error.retryAfterSeconds))
      return
    }
    if (error.code === 'VALIDATION_FAILED') {
      const errors = sellFieldErrorsFromDetails(error.details)
      if (Object.keys(errors).length > 0) setFieldErrors(errors)
      toast('图片不可用，请更换后再试')
      return
    }
    toast(draftFailureMessage(error.code, error.retryAfterSeconds))
  }

  /**
   * 点「自动识别」（#735）。
   *
   * 只把**第一张已固化的图**送给服务端（Owner 口径：识图按第一张来，后面不用识图）；
   * 编辑态与新建态同一套取键顺序：原有图在前、本次新上传的在后，跳过没有键的图。
   */
  /**
   * 识别请求起飞后用户仍可继续输入；落地时以**最新**表单值为准，
   * 避免用「点击瞬间」的旧闭包快照把用户刚填的内容覆盖掉（只填空字段要按最新值判断）。
   */
  const latestFormRef = useRef({
    title,
    description,
    price,
    category,
    condition,
    free,
    originalPrice,
    conditionTouched,
  })
  latestFormRef.current = {
    title,
    description,
    price,
    category,
    condition,
    free,
    originalPrice,
    conditionTouched,
  }

  const openDraft = () => {
    if (!guardCampusVerified(user, '自动识别商品图片')) return
    if (
      draft.phase === 'loading' ||
      cooldown !== null ||
      submitting ||
      photos.some((photo) => photo.status === 'uploading')
    ) {
      return
    }
    const objectKey = [
      ...existingPhotos.map((photo) => photo.objectKey),
      ...photos.filter((photo) => photo.status === 'done').map((photo) => photo.objectKey),
    ].find((key): key is string => key !== null)
    if (!objectKey) {
      toast('先上传一张图片')
      return
    }
    const ownerId = ownerRef.current
    if (!ownerId) return

    // 首次点击前的一次性轻提示（非阻塞）：图片会发给 AI 服务生成商品信息草稿。
    // key 带用户 id：同一台设备换号后，新账号仍需被单独告知一次。
    const hintKey = `${AI_DRAFT_HINT_KEY}:${ownerId}`
    try {
      if (Taro.getStorageSync(hintKey) !== '1') {
        toast('识别时会把第一张图片发送给 AI 生成商品信息草稿')
        Taro.setStorageSync(hintKey, '1')
      }
    } catch {
      toast('识别时会把第一张图片发送给 AI 生成商品信息草稿')
    }

    const task = beginTask(epochRef.current, ownerId)
    draftCancelRef.current?.()
    setDraft({ phase: 'loading' })
    // 原价只在 >0 且不超上限时才发：0/超限会被契约判 422，且用户会看到误导性的“图片不可用”。
    const originalCents = parsePriceToCents(latestFormRef.current.originalPrice, false)
    const originalPriceCents =
      originalCents !== null &&
      originalCents > 0 &&
      originalCents <= AI_LISTING_DRAFT_PRICE_MAX_CENTS
        ? originalCents
        : undefined
    const load = cancellable(
      () => fetchListingDraft({ objectKeys: [objectKey], originalPriceCents }),
      () => true,
    )
    draftCancelRef.current = load.cancel
    void load.promise
      .then((response) => {
        if (!response || load.isCancelled() || !taskAlive(task)) return
        draftCancelRef.current = null
        const latest = latestFormRef.current
        const applied = applyDraft(
          {
            title: latest.title,
            description: latest.description,
            category: latest.category,
            condition: latest.condition,
          },
          response.fields,
          { conditionTouched: latest.conditionTouched },
        )
        // 只写回真正为空的字段：已有内容（含识别期间新填的）一律不覆盖。
        if (applied.aiFields.includes('title')) setTitle(applied.state.title)
        if (applied.aiFields.includes('description')) setDescription(applied.state.description)
        if (applied.aiFields.includes('category')) setCategory(applied.state.category)
        if (applied.aiFields.includes('condition')) {
          setCondition(applied.state.condition)
          setConditionTouched(false)
        }
        // 价格：**模型估价**（契约 suggestedPriceCents）；仅在价格为空且非「0 元送」时填入，
        // 并展示模型给出的一句折价理由。
        const suggestedPrice = decideModelPrice({
          suggestedPriceCents: response.fields.suggestedPriceCents,
          priceEmpty: latest.price.trim() === '',
          free: latest.free,
        })
        let priceFilled = false
        if (suggestedPrice !== null) {
          // 识别期间若用户把原价改低，落地时再按最新原价夹一次（不提交原价，仅影响建议值）。
          const latestOriginal = parsePriceToCents(latest.originalPrice, false)
          const capped =
            latestOriginal !== null && latestOriginal > 0
              ? Math.min(suggestedPrice, latestOriginal)
              : suggestedPrice
          setPrice(priceToInput(capped))
          setAiPriceNote(response.fields.suggestedPriceReason ?? '')
          priceFilled = true
        } else if (latest.price.trim() === '') {
          setAiPriceNote('')
        }
        // 第二次识别可能只返回部分字段：旧字段的角标仍需保留。
        setAiFields((prev) => mergeAiFields(prev, applied.aiFields))
        // 识别成功即证明第一张图可用；同时清掉被本次写入的字段错误（没写入的字段保留）
        setFieldErrors((prev) => {
          const next = { ...prev }
          delete next.images
          for (const field of applied.aiFields) {
            if (field === 'title' || field === 'description' || field === 'category') {
              delete next[field]
            }
          }
          // 价格被本次 AI 估价写入时，上一次提交失败留下的价格错误也已过期。
          if (priceFilled) delete next.price
          return next
        })
        setDraft({ phase: 'done', provider: response.provider })
        toast(
          priceFilled
            ? '已填入识别结果与 AI 估价'
            : applied.aiFields.length > 0
              ? '已填入识别结果'
              : '已保留你已填写的内容',
        )
      })
      .catch((error: unknown) => {
        if (load.isCancelled() || !taskAlive(task)) return
        draftCancelRef.current = null
        setDraft({ phase: 'idle' })
        handleDraftFailure(error)
      })
      .finally(() => {
        // 迟到的取消/旧请求不能把新一次识别从「识别中」按回 idle
        if (draftCancelRef.current !== load.cancel) return
        if (!taskAlive(task)) return
        draftCancelRef.current = null
        setDraft((prev) => (prev.phase === 'loading' ? { phase: 'idle' } : prev))
      })
  }

  /** 真正发请求。前置校验与守卫在 `openPolish`，失败态的「重试」直接进这里。 */
  const requestPolish = (selectedCategory: ListingCategory) => {
    if (!guardCampusVerified(user, '使用 AI 润色')) return
    dropPolishRequest()
    const ownerId = ownerRef.current
    if (!ownerId) return
    const task = beginTask(epochRef.current, ownerId)
    setPolish({ phase: 'loading' })
    // 关 sheet 即 `cancel()`；`accept` 恒真 —— 这次的结果只要没被取消就该用，不按内容过滤
    const load = cancellable(
      () =>
        fetchPolishCandidates({
          title: title.trim(),
          description: description.trim(),
          category: selectedCategory,
        }),
      () => true,
    )
    polishCancelRef.current = load.cancel
    void load.promise
      .then((response) => {
        // `null` = 已被取消（用户关了 sheet / 换了账号）：迟到的候选不再把弹层拉回来，
        // 更不能把上一个账号的候选写进新账号的弹层（#170 判据 C）
        if (!response || load.isCancelled() || !taskAlive(task)) return
        polishCancelRef.current = null
        setPolish({
          phase: 'ready',
          candidates: response.candidates,
          index: 0,
          provider: response.provider,
          redacted: response.redacted,
        })
      })
      .catch((error: unknown) => {
        // 同上：A 的失败（含 429 冷却、字段级错误）不能落到 B 的弹层与按钮上
        if (load.isCancelled() || !taskAlive(task)) return
        polishCancelRef.current = null
        handlePolishFailure(error)
      })
  }

  /** 关 sheet：作废飞行中的请求并复位状态机（采用 / 放弃 / 点遮罩都走它） */
  const closeSheet = () => {
    dropPolishRequest()
    setPolish({ phase: 'idle' })
  }

  /**
   * 开润色。
   *
   * 两道前置：**非 idle 不可点**（接真接口后每次点击都吃一次 5s 配额，连点必 429），
   * 以及本地先拦不齐的入参（标题 / 分类 / 描述都会被服务端独立拒掉，这里只是少打一次
   * 注定 422 的请求）。冷却中同样不可点。
   */
  const openPolish = () => {
    if (!guardCampusVerified(user, '使用 AI 润色')) return
    if (polish.phase !== 'idle' || cooldown !== null) return
    const localError = polishPreconditionError({ title, description, category })
    if (localError) {
      toast(localError)
      return
    }
    if (!category) return
    requestPolish(category)
  }

  const retryPolish = () => {
    if (!category) return
    requestPolish(category)
  }

  const nextCandidate = () => {
    setPolish((prev) => {
      if (prev.phase !== 'ready') return prev
      return { ...prev, index: nextPolishIndex(prev.index, prev.candidates.length) }
    })
  }

  /**
   * 采用：**这一步才**写进描述框（采用前原文一直原样保留）。
   *
   * 不推断审核结论：采用后的真实语义是保存时服务端重跑 moderation（`PATCH /listings/:id`）。
   * 也不去清上一次提交留下的字段级错误 / 页头提示条 —— 手动改描述框同样不会清，
   * 那是「改完再提交一次」的既有口径，不是本单引入的。
   */
  const adopt = () => {
    if (polish.phase !== 'ready') return
    const text = polish.candidates[polish.index]?.text
    if (text) setDescription(text)
    closeSheet()
    toast('已采用润色文案')
  }

  const candidate = polish.phase === 'ready' ? (polish.candidates[polish.index]?.text ?? '') : ''

  /**
   * 失败态的内容。
   *
   * 抽成函数而不是在 JSX 里读一个 `failureView` 变量：变量之间收窄不了，
   * 而这里要按 `polish.phase === 'failed'` 让 TS 认下 `code` / `retryAfterSeconds`。
   */
  const renderPolishFailure = (state: { code: string; retryAfterSeconds?: number }) => {
    const view = polishFailureView(state.code, state.retryAfterSeconds)
    return (
      <>
        <Text className="sell__sheet-sub">{view.message}</Text>
        {view.detail ? <Text className="sell__sheet-fail-detail">{view.detail}</Text> : null}

        <View className="sell__sheet-acts">
          {/* 429 不给「重试」：冷却中再点只会再吃一次拒绝（见 ./polish 的 canRetry） */}
          {view.canRetry ? (
            <View className="sell__btn-ghost sell__btn-ghost--pill" onClick={retryPolish}>
              <Text>重试</Text>
            </View>
          ) : null}
          <View className="sell__btn-ghost sell__btn-ghost--pill" onClick={closeSheet}>
            <Text>关闭</Text>
          </View>
        </View>
      </>
    )
  }

  const titleError = fieldErrors.title
  const descriptionError = fieldErrors.description
  const priceError = fieldErrors.price
  const imagesError = fieldErrors.images
  const categoryError = fieldErrors.category
  /** 有图没传上去：提交会被挡下，所以这里要给出可操作的提示 */
  const hasUploadFailure = photos.some((photo) => photo.status === 'failed')
  /** 当前表单里的图片总数（原有 + 本次新选）：上限按它算，封面是第一张 */
  const totalImages = existingPhotos.length + photos.length
  /** 编辑态里服务端不给键的图（保留不了）：提交前必须让卖家换掉，否则必然 422 */
  const hasStaleImage = existingPhotos.some((photo) => photo.objectKey === null)
  /** 可识别的前提：至少一张已经固化成功的图（原有图给键即算，新图要 status==='done'） */
  const donePhotoCount =
    existingPhotos.filter((photo) => photo.objectKey !== null).length +
    photos.filter((photo) => photo.status === 'done').length
  const draftUi = draftButtonState({
    donePhotoCount,
    pendingPhoto: photos.some((photo) => photo.status === 'uploading'),
    submitting,
    loading: draft.phase === 'loading',
    cooldown,
  })

  /**
   * 未登录 / 登录态未就绪：守卫在跳转，这里同时**拦住渲染**。
   * 本页写操作必须带会话，不拦的话跳转落地前会先画一帧空表单。
   */
  if (authStatus !== 'authed') return <AuthRequired restoring={authStatus === 'unknown'} />

  /** 审核中：已受理但不在公开列表，留在本页把话说清楚（不跳详情、不说「发布成功」） */
  if (pendingReviewId !== null) {
    return (
      <View className="sell">
        <View className="sell__hero-bg" />
        <TopBar back variant="glass" spacer title="发" titleEm="闲置" />
        <View className="sell__body">
          <View className="sell__result">
            <View className="sell__result-badge">
              <Image className="sell__result-ic" src={ICONS.warnFg} mode="aspectFit" />
            </View>
            <Text className="sell__result-title">已提交，正在审核</Text>
            <Text className="sell__result-text">
              这件闲置需要人工复核，通过后才会出现在首页与搜索里。审核期间它停在「我的发布 ·
              审核」里；新发布的通过后自动上架，编辑过的回到它原来的状态。
            </Text>
            <View
              className="sell__submit"
              onClick={() => {
                void Taro.navigateTo({ url: '/pkg-browse/pages/mylist/index' })
              }}
            >
              <Text className="sell__submit-text">去「我的发布」看看</Text>
            </View>
            <View className="sell__btn-line" onClick={resetForm}>
              <Text>继续发布</Text>
            </View>
          </View>
        </View>
      </View>
    )
  }

  /**
   * 发布 / 保存成功，但详情页没打开（`redirectTo` 与 `reLaunch` 都被平台拒绝）。
   *
   * 这时候商品**已经存在**：把这件事说出来，并守住它唯一的入口。本视图里没有任何提交按钮，
   * 表单也没渲染 —— 用户不可能在「以为没发出去」的情况下再发一次。
   */
  if (publishedId !== null) {
    return (
      <View className="sell">
        <View className="sell__hero-bg" />
        <TopBar back variant="glass" spacer title={editing ? '编' : '发'} titleEm="闲置" />
        <View className="sell__body">
          <View className="sell__result">
            <View className="sell__result-badge">
              <Image className="sell__result-ic" src={ICONS.checkCircleBrand} mode="aspectFit" />
            </View>
            <Text className="sell__result-title">{editing ? '已保存' : '发布成功'}</Text>
            <Text className="sell__result-text">
              {editing
                ? '这件闲置已经保存好了，只是详情页没能打开。'
                : '这件闲置已经发布出去了，只是详情页没能打开。'}
              可以去商品详情或「我的发布」里找到它，不用重新发布。
            </Text>
            <View className="sell__submit" onClick={openPublishedDetail}>
              <Text className="sell__submit-text">查看商品</Text>
            </View>
            <View
              className="sell__btn-line"
              onClick={() => {
                void Taro.navigateTo({ url: '/pkg-browse/pages/mylist/index' })
              }}
            >
              <Text>去「我的发布」看看</Text>
            </View>
            <View className="sell__btn-line" onClick={resetForm}>
              <Text>继续发布</Text>
            </View>
          </View>
        </View>
      </View>
    )
  }

  if (editing && editState !== 'idle') {
    return (
      <View className="sell">
        <View className="sell__hero-bg" />
        <TopBar back variant="glass" spacer title="编" titleEm="闲置" />
        <View className="sell__body">
          {editState === 'loading' ? (
            <View className="sell__head">
              <Text className="sell__kicker num">闲置出手</Text>
              <Text className="sell__title">正在加载商品…</Text>
            </View>
          ) : editState === 'notfound' ? (
            <EmptyState
              actionText="返回"
              onAction={goBackOrHome}
              text="找不到这件闲置,可能已被下架或删除"
              title="无法编辑"
            />
          ) : (
            <LoadError
              onRetry={() => {
                if (editId !== null) loadForEdit(editId)
              }}
              text="商品加载失败,请重试"
            />
          )}
        </View>
      </View>
    )
  }

  return (
    <View className="sell">
      <View className="sell__hero-bg" />
      {/* 本页是二级页（#629）：左上返回钮 + 系统左滑都回上一页，栈深 1 时兜底回首页 */}
      {/* 页名大字跟其它页面顶栏同款：前段黑 + 尾段品牌蓝，跟在返回钮右边不居中 */}
      <TopBar back variant="glass" spacer title={editing ? '编' : '发'} titleEm="闲置" />

      <View className="sell__body">
        <View className="sell__head">
          <Text className="sell__kicker num">{editing ? '编辑闲置' : '闲置出手'}</Text>
          <Text className="sell__title">{editing ? '修改这件闲置' : '发布一件闲置'}</Text>
          <Text className="sell__sub">
            {blockMessage
              ? '修改标红的字段后可以重新提交，已上传的图片不会丢'
              : '只在本校范围内交易 · 面交时用交易码确认'}
          </Text>
        </View>

        {/* 服务端拒绝的整块提示：字段细节贴在各输入框下方，这里只说有几处要改 */}
        {blockMessage ? (
          <View className="sell__alert">
            <Image className="sell__alert-ic" src={ICONS.warnFg} mode="aspectFit" />
            <View className="sell__alert-main">
              <Text className="sell__alert-title">{blockMessage}</Text>
              <Text className="sell__alert-desc">
                按标红字段修改后可直接重新提交，已上传的图片不会丢。
              </Text>
            </View>
          </View>
        ) : null}

        <View className="sell__card">
          <View className="sell__field">
            <View className="sell__frow">
              <Text className="sell__label">商品图片</Text>
              <Text className="sell__fhint num">
                {`${totalImages} / ${MAX_LISTING_IMAGES} · 第一张为封面`}
              </Text>
            </View>
            {/*
              编辑态与新建态**同一套图片区**（Owner 2026-09-28）：详情响应在本人视角给回
              `objectKey`，所以原有的图可以直接沿用、也可以删掉换新的 —— 提交时 `objectKeys`
              是全量替换，原有键与本次新上传的键一起回传。

              原有图放在前面（它们就是当前封面顺序），新选的接在后面；封面永远是第一张。
            */}
            <View className="sell__photos">
              {existingPhotos.map((photo, index) => (
                <View key={photo.url} className="sell__photo">
                  <Image className="sell__photo-img" src={photo.url} mode="aspectFill" />
                  {index === 0 ? <Text className="sell__photo-cover">封面</Text> : null}
                  {/*
                    服务端没给键 = 这张图保留不了（被判 BLOCK / 台账异常）：标出来并要求换掉。
                    不标的话卖家会原样提交，然后收到一条看不懂的 422。
                  */}
                  {photo.objectKey === null ? (
                    <Text className="sell__photo-flag is-err">需重选</Text>
                  ) : null}
                  <View
                    className="sell__photo-del"
                    onClick={() =>
                      setExistingPhotos((prev) => prev.filter((item) => item.url !== photo.url))
                    }
                  >
                    <Image
                      className="sell__photo-del-img"
                      src={ICONS.trashWhite}
                      mode="aspectFit"
                    />
                  </View>
                </View>
              ))}
              {photos.map((photo, index) => (
                <View key={photo.id} className="sell__photo">
                  <Image className="sell__photo-img" src={photo.url} mode="aspectFill" />
                  {existingPhotos.length === 0 && index === 0 ? (
                    <Text className="sell__photo-cover">封面</Text>
                  ) : null}
                  {photo.status === 'done' ? null : (
                    <Text
                      className={`sell__photo-flag${photo.status === 'failed' ? ' is-err' : ''}`}
                      onClick={photo.status === 'failed' ? () => retryUpload(photo) : undefined}
                    >
                      {photo.status === 'failed' ? '重传' : '上传中'}
                    </Text>
                  )}
                  <View
                    className="sell__photo-del"
                    onClick={() => setPhotos((prev) => prev.filter((item) => item.id !== photo.id))}
                  >
                    <Image
                      className="sell__photo-del-img"
                      src={ICONS.trashWhite}
                      mode="aspectFit"
                    />
                  </View>
                </View>
              ))}
              {totalImages < MAX_LISTING_IMAGES ? (
                <View className="sell__photo sell__photo--add" onClick={pickImage}>
                  <Image className="sell__photo-add-img" src={ICONS.plusBrand} mode="aspectFit" />
                </View>
              ) : null}
            </View>
            {imagesError ? (
              <View className="sell__err">
                <Image className="sell__err-ic" src={ICONS.warnFg} mode="aspectFit" />
                <Text className="sell__err-tx">{imagesError}</Text>
              </View>
            ) : hasUploadFailure ? (
              <View className="sell__err">
                <Image className="sell__err-ic" src={ICONS.warnFg} mode="aspectFit" />
                <Text className="sell__err-tx">有图片上传失败，点缩略图上的「重传」再提交。</Text>
              </View>
            ) : hasStaleImage ? (
              <View className="sell__err">
                <Image className="sell__err-ic" src={ICONS.warnFg} mode="aspectFit" />
                <Text className="sell__err-tx">
                  标着「需重选」的图片不能再使用，请删掉后重新选一张。
                </Text>
              </View>
            ) : (
              <Text className="sell__pnote num">
                {editing
                  ? '支持增删与换图，第一张为封面 · JPG / PNG / WebP，单张不超过 5MB'
                  : '支持 JPG / PNG / WebP，单张不超过 5MB'}
              </Text>
            )}
          </View>

          {/* ---------------- 标题（必填，带服务端字段级错误块） ---------------- */}
          <View className="sell__field">
            <View className="sell__frow">
              <View className="sell__label-row">
                <Text className="sell__label">标题</Text>
                {aiFields.includes('title') ? (
                  <Text className="sell__ai-badge">AI 生成</Text>
                ) : null}
              </View>
              <View className="sell__frow-actions">
                <Text className={`sell__freq num${title.trim().length === 0 ? ' is-req' : ''}`}>
                  {`必填 · ${title.length} / 30`}
                </Text>
                <View
                  className={`sell__draft${draftUi.disabled ? ' is-off' : ''}${
                    draft.phase === 'loading' ? ' is-busy' : ''
                  }`}
                  onClick={draftUi.disabled ? undefined : openDraft}
                  {...aria('AI 识别图片填充商品信息')}
                >
                  <Image className="sell__draft-ic" src={ICONS.sparkleBrand} mode="aspectFit" />
                  <Text>{draftUi.text}</Text>
                </View>
                {draft.phase === 'done' && draft.provider === 'stub' ? (
                  <Text className="sell__ai-stub">演示</Text>
                ) : null}
              </View>
            </View>
            <Text className="sell__draft-note">
              {donePhotoCount === 0
                ? '先上传 1 张图片，上传完成后点「自动识别」（会填标题/描述/成色/分类，并给出建议价）'
                : 'AI 生成内容仅供参考，请核对后发布'}
            </Text>
            <Input
              className={`sell__input${titleError ? ' is-err' : ''}`}
              value={title}
              maxlength={30}
              placeholder="例如：罗技 K380 无线键盘 白色"
              onInput={(event) => {
                setTitle(event.detail.value)
                clearAiField('title')
              }}
            />
            {titleError ? (
              <View className="sell__err">
                <Image className="sell__err-ic" src={ICONS.warnFg} mode="aspectFit" />
                <Text className="sell__err-tx">{`${titleError}，请修改后再发布。`}</Text>
              </View>
            ) : null}
          </View>

          {/* ---------------- 描述（AI 润色入口 + 服务端字段级错误块） ---------------- */}
          <View className="sell__field">
            <View className="sell__frow">
              <View className="sell__label-row">
                <Text className="sell__label">描述</Text>
                {aiFields.includes('description') ? (
                  <Text className="sell__ai-badge">AI 生成</Text>
                ) : null}
              </View>
              <Text className="sell__fhint num">{`${description.length} / 500`}</Text>
            </View>
            <View className="sell__desc-wrap">
              {/* Textarea（不是 Input）：多行输入贴左上排，超框自动换行；Input 是单行、居中且横向滚 */}
              <Textarea
                className={`sell__input sell__input--area${descriptionError ? ' is-err' : ''}`}
                value={description}
                maxlength={500}
                disableDefaultPadding
                placeholder="买入时间、使用情况、有无磕碰、能否自提…"
                onInput={(event) => {
                  setDescription(event.detail.value)
                  clearAiField('description')
                }}
              />
              <View
                className={`sell__polish${polish.phase === 'idle' ? '' : ' is-busy'}${
                  cooldown === null ? '' : ' is-off'
                }`}
                onClick={openPolish}
              >
                <Image className="sell__polish-ic" src={ICONS.sparkleBrand} mode="aspectFit" />
                <Text>{polishButtonText({ loading: polish.phase === 'loading', cooldown })}</Text>
              </View>
            </View>
            {descriptionError ? (
              <View className="sell__err">
                <Image className="sell__err-ic" src={ICONS.warnFg} mode="aspectFit" />
                <Text className="sell__err-tx">{`${descriptionError}，请修改后再发布。`}</Text>
              </View>
            ) : null}
          </View>

          {/* ---------------- 原价（选填，供 AI 估价参考） ---------------- */}
          <View className="sell__field">
            <View className="sell__frow">
              <Text className="sell__label">原价（选填）</Text>
              <Text className="sell__fhint num">
                {originalPrice.trim().length > 0 ? 'AI 估价参考' : '供 AI 估价参考'}
              </Text>
            </View>
            <View className="sell__price-row sell__price-row--muted">
              <Text className="sell__price-cur">¥</Text>
              <Input
                className="sell__price-input"
                type="digit"
                value={originalPrice}
                placeholder="0.00"
                aria-label="原价，选填，供 AI 估价参考"
                onInput={(event) => setOriginalPrice(event.detail.value)}
              />
            </View>
            <Text className="sell__draft-note">
              点「自动识别」前填写原价，AI 会结合图片与品类给出参考价（仅在价格为空时填入）
            </Text>
          </View>

          {/* ---------------- 价格 ---------------- */}
          <View className="sell__field">
            <View className="sell__frow">
              <View className="sell__label-row">
                <Text className="sell__label">价格</Text>
                {aiPriceNote.length > 0 ? <Text className="sell__ai-badge">AI 建议价</Text> : null}
              </View>
              <Text className="sell__fhint num">{free ? '0 元送 · 已锁定' : '可议价'}</Text>
            </View>
            <View className={`sell__price-row${free ? ' is-off' : ''}`}>
              <Text className="sell__price-cur">¥</Text>
              <Input
                className="sell__price-input"
                type="digit"
                value={free ? '0' : price}
                disabled={free}
                placeholder="0.00"
                aria-label="价格"
                onInput={(event) => {
                  setPrice(event.detail.value)
                  setAiPriceNote('')
                }}
              />
            </View>
            {aiPriceNote.length > 0 ? (
              <Text className="sell__ai-price-note">{`AI 建议价（可修改）：${aiPriceNote}`}</Text>
            ) : null}
            {priceError ? (
              <View className="sell__err">
                <Image className="sell__err-ic" src={ICONS.warnFg} mode="aspectFit" />
                <Text className="sell__err-tx">{priceError}</Text>
              </View>
            ) : null}
            {free ? (
              <Text className="sell__pnote num">
                0 元送商品不能设置价格，领取时仍需对方扫码确认
              </Text>
            ) : null}
          </View>

          <View className="sell__field">
            <View className="sell__frow">
              <View className="sell__label-row">
                <Text className="sell__label">成色</Text>
                {aiFields.includes('condition') ? (
                  <Text className="sell__ai-badge">AI 生成</Text>
                ) : null}
              </View>
              <Text className="sell__fhint">必选</Text>
            </View>
            <View className="sell__chips">
              {CONDITIONS.map((item) => (
                <View
                  key={item.key}
                  className={`sell__chip${item.key === condition ? ' is-on' : ''}`}
                  onClick={() => {
                    setCondition(item.key)
                    setConditionTouched(true)
                    clearAiField('condition')
                  }}
                >
                  <Text>{item.label}</Text>
                </View>
              ))}
            </View>
          </View>

          {/* 分类是契约的必填字段（首页分类筛选与匹配都靠它），设计稿原先没有这一栏 */}
          <View className="sell__field">
            <View className="sell__frow">
              <View className="sell__label-row">
                <Text className="sell__label">分类</Text>
                {aiFields.includes('category') ? (
                  <Text className="sell__ai-badge">AI 生成</Text>
                ) : null}
              </View>
              <Text className={`sell__freq${category === null ? ' is-req' : ''}`}>
                {category === null ? '必选' : categoryLabel(category)}
              </Text>
            </View>
            <View className="sell__chips">
              {CATEGORIES.map((item) => (
                <View
                  key={item}
                  className={`sell__chip${item === category ? ' is-on' : ''}`}
                  onClick={() => {
                    setCategory(item)
                    clearAiField('category')
                  }}
                >
                  <Text>{categoryLabel(item)}</Text>
                </View>
              ))}
            </View>
            {categoryError ? (
              <View className="sell__err">
                <Image className="sell__err-ic" src={ICONS.warnFg} mode="aspectFit" />
                <Text className="sell__err-tx">{categoryError}</Text>
              </View>
            ) : null}
          </View>
        </View>

        {/* ---------------- 两个角标开关：与首页卡片共用同一套角标样式 ---------------- */}
        <View className="sell__card sell__card--flags">
          <View className="sell__swrow">
            <View className="sell__swmain">
              <Text className="sell__swlab">急出</Text>
              <Text className="sell__swdesc">卡片左上角展示「急出」角标，会优先进入需求匹配</Text>
            </View>
            <View
              className={`sell__sw${urgent ? ' is-on' : ''}`}
              onClick={() => setUrgent((p) => !p)}
            >
              <View className="sell__sw-knob" />
            </View>
          </View>

          <View className="sell__swrow">
            <View className="sell__swmain">
              <Text className="sell__swlab">0 元送</Text>
              <Text className="sell__swdesc">价格按 ¥0 展示，同学可免费领取</Text>
            </View>
            <View className={`sell__sw${free ? ' is-on' : ''}`} onClick={toggleFree}>
              <View className="sell__sw-knob" />
            </View>
          </View>

          {/* 0 元送开启后议价被锁定：这是稿子第 04 帧明确画出的联动 */}
          <View className={`sell__swrow${free ? ' is-locked' : ''}`}>
            <View className="sell__swmain">
              <Text className="sell__swlab">议价</Text>
              <Text className="sell__swdesc">
                {free ? '0 元送开启后不可议价，开关已锁定' : '允许买家在会话里还价'}
              </Text>
            </View>
            <View
              className={`sell__sw${negotiable && !free ? ' is-on' : ''}`}
              onClick={() => {
                if (free) return
                setNegotiable((p) => !p)
              }}
            >
              <View className="sell__sw-knob" />
            </View>
          </View>

          {/* 角标落位预览：让「开关」与「卡片上的样子」在同一屏可见 */}
          {urgent || free ? (
            <View className="sell__badge-preview">
              <Text className="sell__badge-preview-k num">卡片角标预览</Text>
              <View className="sell__badge-thumb">
                {photos[0]?.url ? (
                  <Image className="sell__badge-thumb-img" src={photos[0].url} mode="aspectFill" />
                ) : (
                  // 没有图就画中性占位（渐变底 + 相机图标），不拿 mock 的产品图冒充用户的第一张图
                  <View className="sell__badge-thumb-ph">
                    <Image
                      className="sell__badge-thumb-ph-ic"
                      src={ICONS.cameraMuted}
                      mode="aspectFit"
                    />
                  </View>
                )}
                {/* 两个角标同时存在时上下堆叠（稿子明确要求），用一列 flex 自然实现 */}
                <View className="sell__badge-stack">
                  {urgent ? <Text className="sell__corner sell__corner--hot">急出</Text> : null}
                  {free ? <Text className="sell__corner sell__corner--free">0 元送</Text> : null}
                </View>
              </View>
              <View className="sell__badge-main">
                <Text className="sell__badge-title">{title || '标题会显示在这里'}</Text>
                <Text className="sell__badge-price num">
                  {free ? '免费领取' : `¥${price || '0.00'}`}
                </Text>
              </View>
            </View>
          ) : null}
        </View>

        <View className="sell__hint">
          <Text className="sell__hint-text">
            发布即表示你已阅读校内交易规范；违规商品会被下架，审核结果会在「我的发布」里显示。
          </Text>
          {needsPhoneBeforePublish({ phoneBound: user?.phoneBound, editing }) ? (
            <Text className="sell__hint-text sell__hint-text--phone">
              未绑定手机号，发布前需先绑定
            </Text>
          ) : null}
        </View>

        <View className="sell__submit" onClick={submit}>
          {submitting ? null : (
            <Image className="sell__submit-icon" src={ICONS.plusWhite} mode="aspectFit" />
          )}
          <Text className="sell__submit-text">
            {submitting
              ? editing
                ? '保存中…'
                : '发布中…'
              : blockMessage
                ? '修改后重新提交'
                : editing
                  ? '保存修改'
                  : '发布闲置'}
          </Text>
        </View>
      </View>

      {/*
        提交（create / PATCH）期间盖住整页：`submit` 在点击那一刻就捕获了表单快照，
        飞行途中若还能改价改文案，提交上去的内容与屏幕上看到的就不是一回事。
        图片是**选中即上传**的，这里的等待通常只有一次请求那么短。
      */}
      {submitting ? (
        <View className="sell__busy">
          <View className="sell__busy-card">
            <View className="sell__spin" />
            <Text className="sell__busy-text">{sellBusyText({ editing })}</Text>
          </View>
        </View>
      ) : null}

      {/* ---------------- AI 润色候选卡（稿子第 02 帧） ---------------- */}
      {polish.phase !== 'idle' ? (
        <>
          <View className="sell__scrim" onClick={closeSheet} />
          <View className="sell__sheet">
            <View className="sell__sheet-h">
              <Image className="sell__sheet-h-ic" src={ICONS.sparkleBrand} mode="aspectFit" />
              <Text className="sell__sheet-h-tx">AI 润色建议</Text>
            </View>

            {/* 上游是假模型（stub 传输 / 演示构建的兜底）：不能让候选被当成真实润色结果 */}
            {polish.phase === 'ready' && polish.provider === 'stub' ? (
              <View className="sell__sheet-stub">
                <Text className="sell__sheet-stub-tx">演示文案·非真实模型</Text>
              </View>
            ) : null}

            {polish.phase === 'loading' ? (
              <View className="sell__sheet-loading">
                <View className="sell__spin" />
                <Text className="sell__sheet-sub num">正在生成候选文案…</Text>
              </View>
            ) : polish.phase === 'failed' ? (
              renderPolishFailure(polish)
            ) : (
              <>
                <Text className="sell__sheet-sub num">
                  {`第 ${polish.index + 1} / ${polish.candidates.length} 条 · 采用前不会覆盖你写的内容`}
                </Text>

                {/* 送上游前命中过脱敏规则。文案只说「发送前处理过」，不说「最终没有联系方式」——
                    回填会把用户原文还原，候选里照样可能有他写过的号码 */}
                {polish.redacted ? (
                  <Text className="sell__sheet-redact">{POLISH_REDACT_NOTE}</Text>
                ) : null}

                <View className="sell__cand">
                  <Text className="sell__cand-flag num">{`候选 ${polish.index + 1}`}</Text>
                  <Text className="sell__cand-tx">{candidate}</Text>
                </View>

                <View className="sell__origin">
                  <Text className="sell__origin-k num">你写的原文 · 采用后才会替换</Text>
                  <Text className="sell__origin-t">{description}</Text>
                </View>

                <View className="sell__sheet-acts">
                  {/* dot 按真实条数渲染：服务端会过滤候选，不足 3 条时不为凑数造假 */}
                  <View className="sell__dots">
                    {polish.candidates.map((item, i) => (
                      <View
                        key={item.id}
                        className={`sell__dot${i === polish.index ? ' is-on' : ''}`}
                      />
                    ))}
                  </View>
                  <View className="sell__btn-ghost sell__btn-ghost--pill" onClick={nextCandidate}>
                    <Text>换一条</Text>
                  </View>
                  <View className="sell__btn-solid" onClick={adopt}>
                    <Text>采用</Text>
                  </View>
                </View>

                <View className="sell__sheet-acts">
                  <View className="sell__btn-ghost sell__btn-ghost--pill" onClick={closeSheet}>
                    <Text>放弃润色</Text>
                  </View>
                </View>
              </>
            )}
          </View>
        </>
      ) : null}

      <PhoneBindSheet
        open={phoneSheetOpen}
        phoneBind={phoneBind}
        onClose={() => setPhoneSheetOpen(false)}
      />
    </View>
  )
}
