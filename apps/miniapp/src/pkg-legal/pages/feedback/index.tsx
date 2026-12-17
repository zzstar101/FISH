import {
  FEEDBACK_CONTACT_MAX,
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_CONTENT_MIN,
  type FeedbackType,
  FeedbackTypeSchema,
} from '@fish/contracts/feedback/schema'
import { Image, Input, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { ICONS, type IconName } from '@/assets/lib-icons'
import AuthRequired from '@/components/auth-required'
import { CaseActions, CaseFields } from '@/components/case-form'
import TopBar from '@/components/top-bar'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { submitFeedback } from '@/features/feedback/api'
import {
  DEMO_SUBMITTED_FEEDBACK_ID,
  type FeedbackRecord,
  rememberDemoFeedback,
} from '@/features/feedback/demo'
import { DEMO_FEEDBACK_ENABLED } from '@/features/feedback/load'
import { feedbackToRecord, shortFeedbackId } from '@/features/feedback/map'
import {
  FEEDBACK_TYPE_COPY,
  type FeedbackSubmitOutcome,
  submitFailureText,
  submitOutcome,
  submitResultCopy,
} from '@/features/feedback/meta'
import { isApiError } from '@/lib/request'
import { useFormErrors } from '@/lib/use-form-errors'
import { randomUuidV4 } from '@/lib/uuid'
import { acceptDraft, FEEDBACK_DRAFT_KEY, type FeedbackDraft, parseFeedbackDraft } from './draft'
import './index.scss'

/**
 * 意见反馈（稿 `小程序1版意见反馈.html`；入口：我的 → 帮助与设置「意见反馈」、设置 → 关于）。
 *
 * ## 提交是真的（#463）
 *
 * 页面把填好的内容 `POST /feedback` 交给后端（契约 `@fish/contracts/feedback/*`）：
 * - 成功 / 同一 `clientRequestId` 的重放 → 结果弹层说「已提交」，并给「查看我的反馈」；
 * - 失败 → **表单原样保留**（草稿也在本机），只给一行错误文案，重试沿用同一个
 *   `clientRequestId` —— 网络抖动时不会在服务端落两条（后端按它做幂等）。
 *
 * 这里不再有「客服邮箱 / 待接入」兜底弹层：那是后端不存在时的权宜方案，`SUPPORT_MAIL`
 * 与 `sheet.ts` 一并删除（`POST /feedback` 早已上线，PR #488）。
 *
 * ## 反馈类型来自契约，不是稿里的占位
 *
 * 6 个类型的枚举值、label、hint 分别来自契约 `FeedbackTypeSchema` 与 `features/feedback/meta.ts`：
 * 契约是唯一真源（后端与 PC 端都按它落地）。本页只负责把枚举映射成稿里的 6 枚胶囊与图标。
 *
 * ## 草稿按账号隔离
 *
 * 草稿 key 仍是 `fish:feedback:draft`（隐私政策的数据清单照旧），但记录里带 `ownerId`：
 * 同一台手机上换账号后，上一个账号未提交的内容不会被下一个账号看到（`./draft` 的 `acceptDraft`）。
 * 记录里还带 `submitId`（上次提交的幂等键）：请求超时 / 响应落地前离开页面时，恢复草稿后
 * 沿用旧键重试，服务端不会把同一份内容落成两条。提交成功后立即删除草稿。
 *
 * ## 演示构建
 *
 * `TARO_APP_MOCK=1` 的演示构建里没有真会话（`features/auth/demo.ts`），真实提交必然 401；
 * 这时按「请求没到过后端」的同一判据模拟成功并把记录放进进程内存（`features/feedback/demo.ts`），
 * 让演示动线「提交 → 我的反馈」走得通。真实构建永远不模拟 —— 失败就是失败。
 *
 * ## 行为口径（照稿）
 *
 * - 6 个类型胶囊：选中后**描述框 placeholder 与副标题文案跟着变**
 *   （交易纠纷 / 违规举报换成「需要能核对的信息」那一段）—— 稿注释 ②。
 * - 描述框 `maxlength=600`（多留 100 让用户写完再看到超限），**上限判 500 字**、
 *   计数 `n / 500`、少于 5 字算不合格；超限时计数变警示色并拦住提交（稿注释 ⑦）。
 * - 内容本机暂存 `fish:feedback:draft`，恢复时顶部给一行「已恢复上次未提交的内容 · 清空」；
 *   存储失败静默、不崩页面（稿注释 ⑥）。
 */

/** 反馈类型 → 稿内联图标的语义映射（图标只从 `ICONS` 取） */
const TYPE_ICON: Record<FeedbackType, IconName> = {
  BUG: 'warnFg',
  UX: 'editBrand',
  DISPUTE: 'chatFg',
  REPORT: 'shieldCheckBrand',
  ACCOUNT: 'headsetMuted',
  OTHER: 'mailFg',
}

const DEFAULT_HINT = FEEDBACK_TYPE_COPY.OTHER.hint
const FEEDBACK_FIELDS = ['type', 'detail'] as const
const FEEDBACK_OPTIONS = FeedbackTypeSchema.options.map((key) => ({
  key,
  label: FEEDBACK_TYPE_COPY[key].label,
  icon: ICONS[TYPE_ICON[key]],
}))
const DESC_SUB_CHECKABLE = '这一类需要能核对的信息：请写清商品名称、对方昵称与大致时间。'
const ERR_TYPE = '请先选择反馈类型'
const DESC_ERR_SHORT = '请至少填写 5 个字，便于我们定位问题'
const DESC_ERR_LONG = `描述不能超过 ${FEEDBACK_CONTENT_MAX} 字，请精简后再提交`

/** 上限判 500（计数与拦截都用它）；输入框多留 100，让用户写完再看到超限（稿注释 ⑦） */
const DESC_MAX = FEEDBACK_CONTENT_MAX
const DESC_MIN = FEEDBACK_CONTENT_MIN
const DESC_MAXLENGTH = FEEDBACK_CONTENT_MAX + 100
/**
 * 联系方式输入框的 UI 上限 40 字。契约 `FEEDBACK_CONTACT_MAX` 是 100，
 * 这里按稿收紧（微信号 / 手机号 / 邮箱都远小于 40），超长内容没有实际用途。
 */
const CONTACT_MAXLENGTH = Math.min(40, FEEDBACK_CONTACT_MAX)

function hintOf(type: FeedbackType | ''): string {
  return type === '' ? DEFAULT_HINT : FEEDBACK_TYPE_COPY[type].hint
}

/**
 * 读本机暂存。**存储不可用 / 内容为空 / 不属于当前账号都当作「没有草稿」**。
 *
 * 草稿记录里带 `ownerId`（换账号后不能看到上一个账号未提交的内容）；
 * 解析本身（两种存储形态、字段级容错、空草稿判据）在 `./draft`，是纯函数、有单测。
 */
function readStoredDraft(ownerId: string): FeedbackDraft | null {
  let parsed: FeedbackDraft | null
  try {
    parsed = parseFeedbackDraft(Taro.getStorageSync(FEEDBACK_DRAFT_KEY))
  } catch {
    return null
  }
  const accepted = acceptDraft(parsed, ownerId)
  if (accepted === null && parsed !== null) {
    // 上一个账号留下的草稿 / 旧格式（无 ownerId）：内容对当前账号是别人的隐私，顺手清掉
    try {
      Taro.removeStorageSync(FEEDBACK_DRAFT_KEY)
    } catch {
      // 清不掉也不展示；下次进来还会走到这里
    }
  }
  return accepted
}

/** 这次提交失败能不能按演示口径模拟成功（判据与 `pages/report-listing` 相同） */
function canSimulateSubmit(error: unknown): boolean {
  if (!DEMO_FEEDBACK_ENABLED) return false
  // 只有「请求根本没到过后端」才可以：网络层失败、契约解析失败，以及演示构建里
  // 假会话必然拿到的 UNAUTHENTICATED。服务端给了业务错误码就说明请求真的到达了后端。
  return !isApiError(error) || error.code === 'UNAUTHENTICATED'
}

/** 提交结果弹层的数据 */
type SubmitResult = {
  outcome: FeedbackSubmitOutcome
  /** 服务端返回的那条（重放时是此前已存在的那条；演示构建是本地模拟的那条） */
  record: FeedbackRecord
  /** 记录来自本地模拟，而不是服务端 */
  simulated: boolean
}

export default function Feedback() {
  const authStatus = useAuthGuard()
  const { user } = useAuth()

  // 未登录 / 登录态未就绪：先不渲染表单（守卫的跳转是异步的，渲染一帧别人的草稿不合适）
  if (authStatus !== 'authed' || user === null) {
    return (
      <View className="fb">
        <TopBar back spacer title="意见" titleEm="反馈" />
        <AuthRequired restoring={authStatus === 'unknown'} />
      </View>
    )
  }

  // key=账号：换账号时整页重挂，草稿 / 在飞请求 / 成功态都不跨账号
  return <FeedbackForm key={user.id} userId={user.id} />
}

function FeedbackForm({ userId }: { userId: string }) {
  /** 冷启动读一次本机暂存（只认属于当前账号的）；`null` = 没有可恢复的内容 */
  const [draft] = useState(() => readStoredDraft(userId))
  const [type, setType] = useState<FeedbackType | ''>(draft?.type ?? '')
  const [desc, setDesc] = useState(draft?.desc ?? '')
  const [contact, setContact] = useState(draft?.contact ?? '')
  /** 顶部「已恢复上次未提交的内容」提示条（稿注释 ⑥） */
  const [restored, setRestored] = useState(draft !== null)

  const { fieldErrors, showErrors, clearError, setFieldErrors } = useFormErrors(FEEDBACK_FIELDS)
  const [contactFocus, setContactFocus] = useState(false)
  /** 提交在飞：防重复提交，按钮显示「提交中…」 */
  const [busy, setBusy] = useState(false)
  /** 失败文案（服务端错误码映射，或网络层失败）；`null` = 没有错误 */
  const [submitError, setSubmitError] = useState<string | null>(null)
  /** 提交结果弹层；`null` = 关闭 */
  const [result, setResult] = useState<SubmitResult | null>(null)
  /**
   * 幂等键：失败重试沿用同一个；每次拿到响应（成功 / 重放）后换新。
   * 换新必须发生在新一轮提交之前，否则下一次提交会被服务端当成同一请求的重放。
   *
   * 初始值优先取草稿里持久化的那个：请求超时 / 响应落地前离开页面时，服务端可能已经落库，
   * 恢复草稿后用旧键重放才会命中同一行，而不是再插一条（见 `./draft` 的 `submitId`）。
   */
  const [clientRequestId, setClientRequestId] = useState(() => draft?.submitId ?? randomUuidV4())

  /** 提交在飞的**同步**闸门（`busy` 只负责 UI，同 `pages/login` 的 `wechatBusyRef`） */
  const submitBusyRef = useRef(false)
  /** 页面是否还活着：提交响应落地时页面可能已被卸载（换号 / 返回） */
  const aliveRef = useRef(true)
  useEffect(
    () => () => {
      aliveRef.current = false
    },
    [],
  )

  const toast = (title: string) => {
    void Taro.showToast({ title, icon: 'none' })
  }

  /**
   * 写本机暂存。**失败不抛**（存储失败不致命），也**不再把成败回报给调用方** ——
   * 新的结果弹层只说服务端真的发生了什么，不再承诺「内容已暂存在本机」。
   *
   * **必须显式传整份草稿**，不能在回调里读 state：`setState` 要下一轮渲染才生效，
   * 事件回调里读到的是**改动前**的值，那样刚输入的字不会进暂存。
   *
   * 每次都把当前 `clientRequestId` 一起写进去：跨页面 / 跨冷启动重试要沿用同一个幂等键。
   */
  const writeStoredDraft = (
    next: { type: FeedbackType | ''; desc: string; contact: string },
    submitId: string,
  ) => {
    try {
      Taro.setStorageSync(FEEDBACK_DRAFT_KEY, { ownerId: userId, submitId, ...next })
    } catch {
      // 存储失败不影响页面交互
    }
  }

  const persistDraft = (next: { type: FeedbackType | ''; desc: string; contact: string }) => {
    writeStoredDraft(next, clientRequestId)
  }

  const removeStoredDraft = () => {
    try {
      Taro.removeStorageSync(FEEDBACK_DRAFT_KEY)
    } catch {
      // 忽略：清不掉也只是留着一份草稿，不该让页面崩
    }
  }

  /** 清空草稿并复位表单（提示条的「清空」与提交成功后共用） */
  const clearDraftAndForm = () => {
    removeStoredDraft()
    setType('')
    setDesc('')
    setContact('')
    setFieldErrors({})
    setRestored(false)
    setSubmitError(null)
  }

  const selectType = (next: FeedbackType) => {
    // 提交在飞时不允许改：`sent` 快照已取，成功后清空表单，这些改动会被无提示抹掉
    if (busy) return
    setType(next)
    clearError('type')
    setSubmitError(null)
    persistDraft({ type: next, desc, contact })
  }

  const onDescInput = (value: string) => {
    if (busy) return
    setDesc(value)
    // 够 5 个字就撤掉行内错误（同稿 desc 的 input 处理）
    if (value.trim().length >= DESC_MIN && value.length <= DESC_MAX) clearError('detail')
    setSubmitError(null)
    persistDraft({ type, desc: value, contact })
  }

  const onContactInput = (value: string) => {
    if (busy) return
    setContact(value)
    setSubmitError(null)
    persistDraft({ type, desc, contact: value })
  }

  const submit = () => {
    // 判 ref 而不是 state：`setState` 要下一轮渲染才可见，同一帧里的第二次点击读到的仍是
    // 旧值，会起两个请求
    if (submitBusyRef.current) return
    const missingType = type === ''
    const descTooLong = desc.length > DESC_MAX
    const descTooShort = desc.trim().length < DESC_MIN
    if (missingType || descTooShort || descTooLong) {
      showErrors({
        ...(missingType ? { type: ERR_TYPE } : {}),
        ...(descTooShort || descTooLong
          ? { detail: descTooLong ? DESC_ERR_LONG : DESC_ERR_SHORT }
          : {}),
      })
      return
    }
    submitBusyRef.current = true
    setBusy(true)
    setSubmitError(null)
    // 发出去的内容取当前表单的裁剪值；成功后展示服务端返回的那条，不拿本次输入拼
    const content = desc.trim()
    const contactText = contact.trim()
    // 重放判定要连联系方式一起比：只改了联系方式的话，服务端交回的是旧联系方式，
    // 这次修改并没有送达，不能清空草稿当成已提交（见 `features/feedback/meta`）
    const sent = { type, content, contact: contactText === '' ? null : contactText }
    void (async () => {
      try {
        const res = await submitFeedback({
          clientRequestId,
          type,
          content,
          contact: contactText === '' ? undefined : contactText,
        })
        if (!aliveRef.current) return
        const outcome = submitOutcome(sent, res)
        const record = feedbackToRecord(res.feedback, Date.now())
        // 拿到响应就换新键：万一这次是重放，下一次提交不能被继续当成同一条
        const nextId = randomUuidV4()
        setClientRequestId(nextId)
        if (outcome === 'submitted') {
          // 本次真的送达：草稿与幂等键一起清掉
          clearDraftAndForm()
        } else {
          // 重放：草稿要留着，并把**新键**写回去 —— 留着旧键的话，下次重试会再次命中
          // 同一条旧记录（内容永远对不上），用户会卡在「此前已提交」出不去
          writeStoredDraft({ type, desc, contact }, nextId)
        }
        setResult({ outcome, record, simulated: false })
      } catch (error) {
        if (!aliveRef.current) return
        if (canSimulateSubmit(error)) {
          // 演示「落库」：放进进程内存，让「我的反馈」列表能看到它（见 features/feedback/demo.ts）
          const demoRecord: FeedbackRecord = {
            id: DEMO_SUBMITTED_FEEDBACK_ID,
            type,
            content,
            reply: null,
            status: 'PENDING',
            timeLabel: '刚刚',
          }
          rememberDemoFeedback(demoRecord)
          clearDraftAndForm()
          setClientRequestId(randomUuidV4())
          setResult({ outcome: 'submitted', record: demoRecord, simulated: true })
        } else {
          // 失败时表单与草稿都保留，重试沿用同一个 clientRequestId（服务端据此幂等）
          setSubmitError(submitFailureText(isApiError(error) ? error.code : null))
        }
      } finally {
        if (aliveRef.current) {
          submitBusyRef.current = false
          setBusy(false)
        }
      }
    })()
  }

  const goPrivacy = () => {
    void Taro.navigateTo({ url: '/pkg-legal/pages/privacy/index' })
  }

  const goMyFeedback = () => {
    // redirectTo：把表单页换成列表页，返回键回到入口页，栈不加深
    void Taro.redirectTo({ url: '/pkg-legal/pages/my-feedback/index' })
  }

  const descSub = type === 'DISPUTE' || type === 'REPORT' ? DESC_SUB_CHECKABLE : undefined
  const resultCopy = result === null ? null : submitResultCopy(result.outcome)

  return (
    <View className="fb">
      <TopBar back spacer title="意见" titleEm="反馈" />
      <View className="fb__form">
        {restored ? (
          <View className="fb__draft">
            <Image className="fb__draft-ic" src={ICONS.clockMuted} mode="aspectFit" />
            <Text className="fb__draft-tx">已恢复上次未提交的内容。提交成功后它会从本机删除。</Text>
            <View
              className="fb__draft-clear"
              onClick={() => {
                if (busy) return
                clearDraftAndForm()
                toast('已清空')
              }}
            >
              <Text>清空</Text>
            </View>
          </View>
        ) : null}

        <CaseFields<FeedbackType>
          label="反馈类型"
          choices={FEEDBACK_OPTIONS}
          selected={type || null}
          onSelect={selectType}
          detailLabel="问题描述"
          detail={desc}
          placeholder={hintOf(type)}
          hint={descSub}
          minimum={DESC_MIN}
          maximum={DESC_MAX}
          inputLimit={DESC_MAXLENGTH}
          onInput={onDescInput}
          errors={fieldErrors}
          busy={busy}
        />
        <View className="fb__card">
          <View className="fb__row">
            <Text className="fb__title">联系方式</Text>
            <Text className="fb__optional">选填</Text>
          </View>
          <View className={`fb__inputwrap${contactFocus ? ' is-focus' : ''}`}>
            <Image className="fb__input-ic" src={ICONS.headsetMuted} mode="aspectFit" />
            <Input
              className="fb__input"
              value={contact}
              disabled={busy}
              maxlength={CONTACT_MAXLENGTH}
              cursorSpacing={110}
              aria-label="联系方式（选填）"
              placeholder="微信号 / 手机号 / 邮箱"
              onInput={(event) => onContactInput(event.detail.value)}
              onFocus={() => setContactFocus(true)}
              onBlur={() => setContactFocus(false)}
            />
          </View>
        </View>

        {/* ══ 隐私提示 + 提交（表单末尾，不吸底：键盘会顶起页面） ══ */}
        <View className="fb__privacy">
          <Image className="fb__privacy-ic" src={ICONS.shieldCheckBrand} mode="aspectFit" />
          <Text className="fb__privacy-tx">
            仅你和管理员可见。提交即同意我们为处理本次反馈使用上述信息，详见
            <Text className="fb__link" onClick={goPrivacy}>
              《隐私政策》
            </Text>
            。
          </Text>
        </View>

        {submitError === null ? null : (
          <View className="fb__submiterr">
            <Image className="fb__submiterr-ic" src={ICONS.warnFg} mode="aspectFit" />
            <Text className="fb__submiterr-tx">{submitError}</Text>
          </View>
        )}
      </View>
      <CaseActions
        label="提交反馈"
        busy={busy}
        onSubmit={submit}
        history={{ label: '我的反馈', open: goMyFeedback }}
      />
      {result !== null && resultCopy !== null ? (
        <>
          <View className="fb__scrim" onClick={() => setResult(null)} />
          <View className="fb__sheet">
            <View className="fb__sheet-grip" />
            <View
              className={`fb__sheet-ic${result.outcome === 'submitted' ? ' is-ok' : ' is-warn'}`}
            >
              <Image
                className="fb__sheet-ic-img"
                src={result.outcome === 'submitted' ? ICONS.checkBrand : ICONS.clockMuted}
                mode="aspectFit"
              />
            </View>
            <Text className="fb__sheet-title">{resultCopy.title}</Text>
            <Text className="fb__sheet-text">{resultCopy.text}</Text>

            <View className="fb__result-meta">
              <Text className="fb__result-k">反馈编号</Text>
              <Text className="fb__result-v num">{shortFeedbackId(result.record.id)}</Text>
            </View>

            {result.simulated ? (
              <Text className="fb__result-demo">
                当前是演示构建，这条反馈只存在于本机内存，不会上传。
              </Text>
            ) : null}

            <View className="fb__sheet-acts">
              <View className="fb__btn-primary" onClick={goMyFeedback}>
                <Text>查看我的反馈</Text>
              </View>
              <View
                className="fb__btn-link"
                onClick={() => {
                  setResult(null)
                  // 重放时草稿还在，用户确认后可改内容重新提交（已换新 clientRequestId）
                }}
              >
                <Text>{result.outcome === 'submitted' ? '知道了' : '继续修改'}</Text>
              </View>
            </View>
          </View>
        </>
      ) : null}
    </View>
  )
}
