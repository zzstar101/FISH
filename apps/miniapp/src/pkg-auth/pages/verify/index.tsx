import type { VerificationStatus } from '@fish/contracts/auth/verification'
import { Image, Input, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { BADGE } from '@/assets/badge'
import { ICONS } from '@/assets/lib-icons'
import { CAMPUS_ASSETS } from '@/assets/page-illustrations/campus'
import AuthRequired from '@/components/auth-required'
import NavBar from '@/components/nav-bar'
import UserAvatar from '@/components/user-avatar'
import { useAuthGuard } from '@/features/auth/guard'
import { applyVerification, useAuth } from '@/features/auth/store'
import { requestSubscribe } from '@/features/subscribe/request'
import {
  CAMPUS_EMAIL_DOMAIN,
  fetchVerificationStatus,
  isCampusEmail,
  sendVerificationCode,
  verifyCampusCode,
} from '@/features/verify/api'
import {
  sendErrorMessage,
  VERIFY_FOOTNOTE,
  VERIFY_INTRO_DESC,
  VERIFY_PRIVACY_EMPHASIS,
  VERIFY_PRIVACY_LEAD,
  VERIFY_PRIVACY_TAIL,
  verifyErrorMessage,
  verifyNeedsResend,
} from '@/features/verify/messages'
import { isApiError } from '@/lib/request'
import {
  beginTask,
  canLoadStatus,
  clearedScope,
  isTaskCurrent,
  ownerChanged,
  type VerifyStage,
  type VerifyTask,
} from './view'
import './index.scss'

/**
 * B3 校园认证（设计稿 `1改/校园认证页面（包括注册跳转页面）.html` 01–03 帧）。
 *
 * 四种状态全覆盖：未认证（填邮箱）→ 已发码（6 格输入 + 60 秒重发倒计时）
 * → 已认证（成功态 + 徽章一致性说明）→ 异常文案（码错误 / 已过期 / 过于频繁 / 域名不符）。
 *
 * **真实接线（#89）**：发码 / 校验 / 状态三个端点都在 `#68` 落地，本页不再有任何
 * mock 分支 —— 生产构建失败即显式报错，不回退 fixture。域名规则经契约的
 * `CampusEmailSchema` 校验（`isCampusEmail`），页面不写死教育邮箱域名；错误码到
 * 文案的映射在 `features/verify/messages.ts`。
 *
 * 登录态边界：三个端点都挂 `requireAuth`。会话失效时 `lib/request` 对 401
 * `UNAUTHENTICATED` 就地清会话 → `features/auth/store` 广播 `anonymous` →
 * 本页在守卫跳转落地前先渲染 `AuthRequired`，不会画一帧假数据。
 *
 * **账号作用域（#170 判据 C）**：`stage` / `email` / `code` / `left` / 错误与加载态
 * 全属于「当前登录用户」。换账号时在**渲染期同步**清场并让写任务代次前进；发码与
 * 验码的成功、失败、`finally` 解锁都先确认任务仍属于当前账号，旧响应不覆盖新账号。
 * 详见 `prevUserId` / `epochRef` / `taskAlive` 处的注释，判据在 `./view.ts`。
 */

/** 重发倒计时秒数（设计稿：60 秒） */
const RESEND_SECONDS = 60
const CODE_LEN = 6

/**
 * 6 个码位的稳定 id：这里「位置即身份」，所以在模块级生成一次，
 * 而不是拿渲染下标当 key（`noArrayIndexKey`）。
 */
const CODE_SLOTS = Array.from({ length: CODE_LEN }, (_, index) => ({
  id: `verify-cell-${index}`,
  index,
}))

type Stage = VerifyStage

/** `2026-05-06T…Z` → `2026-05-06`；拿不到就显示 `—`，不编造时间 */
function formatVerifiedAt(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  // 不用 `padStart`：Babel 目标是 iOS 9 / Android 5，项目未装 core-js（`useBuiltIns`
  // 为 false），而 `check:es5` 只做 acorn 语法解析、不检查 ES2017 内建是否存在
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n))
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export default function Verify() {
  const authStatus = useAuthGuard()
  const { user } = useAuth()
  const userId = user?.id ?? null

  /**
   * 认证状态的**权威来源**是 `GET /verification/status`（脱敏邮箱 + 认证时间），
   * 请求未回来之前先用 `GET /me` 的 `authStatus` 顶着 —— 两者都是真实数据，
   * 不存在「先画一帧演示账号」的问题，也不会让已认证用户看到一帧「未认证」。
   */
  const [status, setStatus] = useState<VerificationStatus | null>(null)

  const verified = status ? status.authStatus === 'VERIFIED' : user?.authStatus === 'VERIFIED'
  const nickname = user?.nickname ?? ''
  const [stage, setStage] = useState<Stage>('email')

  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState('')
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState('')
  const [left, setLeft] = useState(0)
  const [sending, setSending] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  /**
   * 与 state 并行的**同 tick 守卫**：`setSending(true)` 要下一次渲染才可见，
   * 两次点击落在同一渲染里时 state 守卫会双双放行，于是真的发两次码 ——
   * 后端每日额度（邮箱 5 / 用户 10）会被白白消耗一次。
   */
  const sendingRef = useRef(false)
  const submittingRef = useRef(false)

  /**
   * 本页账号作用域状态**属于哪个账号**。渲染期就能拿到上一帧的 `userId`，所以在
   * **同一帧内**把表单 / 倒计时 / 阶段 / 错误与加载态清干净，不会出现「B 的身份已经
   * 渲染、画的却是 A 的打码邮箱与输码阶段」那一帧（与 match / mylist 同一理由）。
   */
  const [prevUserId, setPrevUserId] = useState<string | null>(userId)
  /**
   * 写任务代次：只在**换账号**与**页面卸载**时前进，用来作废在途的发码 / 验码响应。
   *
   * 不随每次请求前进：发码与验码由上面的 ref 锁串行，同账号内互相作废只会把结果丢掉。
   * 而只比对 `ownerId` 挡不住 `A → B → A` —— 那时当前账号又变回 A，A 的旧响应会被
   * 放进 A 的新会话。
   */
  const epochRef = useRef(0)
  /** 当前账号：异步回调里要读**最新**值，不能读发请求那个闭包里的 `userId` */
  const ownerRef = useRef<string | null>(userId)
  ownerRef.current = userId

  if (ownerChanged(prevUserId, userId)) {
    setPrevUserId(userId)
    // 上一个账号所有在途的写任务立即作废（见 `taskAlive`）
    epochRef.current += 1
    const cleared = clearedScope()
    setStage(cleared.stage)
    setStatus(cleared.status)
    setEmail(cleared.email)
    setEmailError(cleared.emailError)
    setCode(cleared.code)
    setCodeError(cleared.codeError)
    setLeft(cleared.left)
    setSending(cleared.sending)
    setSubmitting(cleared.submitting)
    // ref 锁也要清：否则 B 会继承 A 的「正在发码 / 正在认证」而被自己的点击挡回去
    sendingRef.current = false
    submittingRef.current = false
  }

  useEffect(() => {
    if (left <= 0) return
    const timer = setTimeout(() => setLeft((n) => n - 1), 1000)
    return () => clearTimeout(timer)
  }, [left])

  /**
   * 卸载作废在途任务：发码 / 验码由点击发起，不在 effect 里，没有现成的 cleanup。
   * 不作废的话，卸载后迟到响应照样 `setState`（页面状态已无意义），而 `finally`
   * 还会去动一个已经不存在的页面的锁。
   */
  useEffect(() => {
    return () => {
      epochRef.current += 1
    }
  }, [])

  /**
   * 拉一次真实认证状态（成功态的教育邮箱 / 认证时间用它）。
   *
   * 依赖 `userId` 而不是整个 `authUser` 对象：换账号必须丢掉上一个账号的状态
   * （与 `pages/profile` 防串号同一理由），而同一账号的普通广播不该触发重拉。
   * 换号那一帧的 `status` 已由上面的渲染期清场置空，这里不再清（effect 晚一帧）。
   */
  useEffect(() => {
    if (userId === null || !canLoadStatus(authStatus === 'authed', userId)) return
    const task = beginTask(epochRef.current, userId)
    let alive = true
    void fetchVerificationStatus()
      .then((next) => {
        // 绝不把已认证降级：本请求可能比用户刚完成的 verify 响应更晚回来
        if (!alive || !isTaskCurrent(task, epochRef.current, ownerRef.current)) return
        setStatus((prev) => (prev?.authStatus === 'VERIFIED' ? prev : next))
        if (next.authStatus === 'VERIFIED') applyVerification(task.ownerId, next)
      })
      .catch(() => {
        // 失败不编造：成功态的教育邮箱 / 认证时间留 `—`，未认证分支照常可用
      })
    return () => {
      alive = false
    }
  }, [authStatus, userId])

  /** 邮箱打码：z***@gzasc.edu.cn（仅用于展示刚输入、尚未绑定的地址） */
  const maskEmail = (raw: string): string => {
    const [name = '', domain = ''] = raw.trim().split('@')
    if (!domain) return raw.trim()
    return `${name.slice(0, 1)}***@${domain}`
  }

  /** 发码失败落在当前可见的字段上：填邮箱阶段看邮箱行，输码阶段（重发）看码位下方的错误框 */
  const showSendError = (message: string) => {
    if (stage === 'code') setCodeError(message)
    else setEmailError(message)
  }

  /**
   * 认证响应只属于**发起请求的那个账号**，而且必须仍是**当前这一轮**。
   *
   * 请求可以飞行十几秒（`lib/request` 超时上限 15s），期间用户完全可能退出、换号登录。
   * 只判断「现在登录的是谁」不够：`A → B → A` 时当前账号又变回 A，A 的旧响应会被写进
   * A 的**新**会话；代次 + 账号一起比对才挡得住（`view.ts` 的 `isTaskCurrent`）。
   * 成功、失败与 `finally` 解锁都走它 —— 旧的 finally 不能解开新账号的锁。
   */
  const taskAlive = (task: VerifyTask): boolean =>
    isTaskCurrent(task, epochRef.current, ownerRef.current)

  /** 后端说「已认证」时，把页面与 store 都收敛到已认证态；状态拿不到则返回 false，由调用方如实报错 */
  const convergeVerified = async (task: VerifyTask): Promise<boolean> => {
    const next = await fetchVerificationStatus().catch(() => null)
    if (!next || !taskAlive(task)) return false
    setStatus(next)
    applyVerification(task.ownerId, next)
    return true
  }

  /** 发送验证码：本地按契约校验域名 → 真调后端 → 起 60 秒倒计时 */
  const send = async () => {
    if (sendingRef.current || left > 0) return
    const trimmed = email.trim()
    if (!trimmed) {
      showSendError('请输入教育邮箱')
      return
    }
    if (!isCampusEmail(trimmed)) {
      showSendError(`请使用校园教育邮箱（如 ${CAMPUS_EMAIL_DOMAIN}）`)
      return
    }
    const ownerId = ownerRef.current
    if (!ownerId) return
    const task = beginTask(epochRef.current, ownerId)
    sendingRef.current = true
    setEmailError('')
    setCodeError('')
    setSending(true)
    try {
      await sendVerificationCode(trimmed)
      // 换号后 A 的「已发送」不能把 B 推进输码阶段、也不能给 B 起 A 的倒计时
      if (!taskAlive(task)) return
      setStage('code')
      setLeft(RESEND_SECONDS)
      setCode('')
      void Taro.showToast({ title: '验证码已发送', icon: 'none' })
    } catch (error) {
      // 失败文案（含 429 的「还有几秒」）同样是账号作用域的，不能落在 B 的页面上
      if (!taskAlive(task)) return
      if (isApiError(error)) {
        // 服务端已认证（例如另一端刚认证完）：不是发码失败，收敛到已认证态
        if (error.code === 'ALREADY_VERIFIED') {
          // 收敛本身要再拉一次状态，多出一个在途窗口 —— 只有任务仍有效才报错，
          // 否则这句失败文案会落在换号后 B 的页面上
          if (!(await convergeVerified(task)) && taskAlive(task)) {
            showSendError('该账号已完成认证，但状态还没同步，请稍后重试')
          }
          return
        }
        showSendError(sendErrorMessage(error.code, error.message))
        return
      }
      showSendError('发送失败，请检查网络后重试')
    } finally {
      // 旧任务不解锁：B 可能已经点下了自己那一次发码，被 A 的 finally 放开就会重复发码
      if (taskAlive(task)) {
        sendingRef.current = false
        setSending(false)
      }
    }
  }

  /**
   * 校验验证码。
   *
   * 成功后用 verify 的响应**就地**更新 store：该响应已经是权威的认证状态，
   * 「我的」页取数 effect 依赖 `[authStatus, authUser]`，换出新的 `user` 即会重拉
   * （见 `features/auth/store.ts` 的 `applyVerification`）。
   */
  const submit = async () => {
    if (submittingRef.current) return
    if (code.length !== CODE_LEN) {
      setCodeError(`请输入 ${CODE_LEN} 位验证码`)
      return
    }
    const ownerId = ownerRef.current
    if (!ownerId) return
    const task = beginTask(epochRef.current, ownerId)
    submittingRef.current = true
    // #462：提交校园认证时请求 REVIEW 订阅授权（认证结果站外可达）。不 await，
    // 授权被拒不影响这次校验。
    void requestSubscribe(['REVIEW'])
    setSubmitting(true)
    setCodeError('')
    try {
      const next = await verifyCampusCode(email, code)
      if (!taskAlive(task)) return
      setStatus(next)
      applyVerification(ownerId, next)
    } catch (error) {
      // 同上：A 的码错 / 过期 / 次数过多不能写进 B 的错误框，也不能解开 B 的重发倒计时
      if (!taskAlive(task)) return
      if (isApiError(error)) {
        // 另一端 / 上一次已完成：不是错误，按已认证态收敛
        if (error.code === 'ALREADY_VERIFIED') {
          // 同上：收敛的在途窗口里换号的话，这句不能写进 B 的错误框
          if (!(await convergeVerified(task)) && taskAlive(task)) {
            setCodeError('该账号已完成认证，但状态还没同步，请稍后重试')
          }
          return
        }
        if (verifyNeedsResend(error.code)) setLeft(0)
        setCodeError(verifyErrorMessage(error.code, error.message))
        return
      }
      setCodeError('认证失败，请检查网络后重试')
    } finally {
      if (taskAlive(task)) {
        submittingRef.current = false
        setSubmitting(false)
      }
    }
  }

  /**
   * 登录门禁**排在所有分支之前**：会话失效（401 清会话 → 广播 anonymous）时，
   * 即便 `status` 还留着刚拿到的 VERIFIED，也不能先画一帧 `user=null` 的成功页
   * （头像首字与昵称都会是空的），必须等守卫把页面跳去登录。
   */
  if (authStatus !== 'authed') return <AuthRequired restoring={authStatus === 'unknown'} />

  /* ---------------------------------------------------- 已认证态 */

  if (verified) {
    /** 「返回我的主页」：`pages/profile` 是 Tab 页，只能用 `switchTab` */
    const goHome = () =>
      void Taro.switchTab({ url: '/pages/profile/index' }).catch(
        () => void Taro.showToast({ title: '打开失败，请重试', icon: 'none' }),
      )

    return (
      <View className="verify">
        <View className="verify__bg" />
        <NavBar fixed />

        <View className="verify__content">
          {/* 第一层：成功头（薄荷光晕外盘 + 广应科立体校徽瓷釉印章 + 右下认证绿勾） */}
          <View className="verify__okwrap">
            <View className="verify__okdisc">
              <View className="verify__okring">
                <Image className="verify__okcrest" src={CAMPUS_ASSETS.crest} mode="aspectFit" />
              </View>
              <View className="verify__okbadge">
                <View className="verify__okcheck" />
              </View>
            </View>
            <Text className="verify__oktitle">教育邮箱已验证</Text>
            <Text className="verify__oktext">你现在可以发布闲置、接受交易，并获得认证徽章。</Text>
          </View>

          {/* 第二层：徽章卡（整页唯一带投影的主卡，徽章是这张的结论物） */}
          <View className="verify__card">
            <Text className="verify__card-title">徽章展示位置</Text>
            <Text className="verify__card-sub">个人页 / 卖家页 · 同一徽章</Text>

            <View className="verify__badgerow">
              <UserAvatar className="verify__av" src={user?.avatarUrl} />
              <View className="verify__badgeinfo">
                <View className="verify__nameRow">
                  <Text className="verify__name">{nickname}</Text>
                </View>
                {/* 个人页示例沿用通行证右上角徽章尺寸 */}
                <Image className="verify__badge" src={BADGE.verified} mode="aspectFit" />
                <Text className="verify__badge-sub">我的 · 个人页</Text>
              </View>
              <Text className="verify__badge-tag">已认证</Text>
            </View>

            <View className="verify__badgerow">
              <UserAvatar className="verify__av" src={user?.avatarUrl} />
              <View className="verify__badgeinfo">
                <View className="verify__nameRow">
                  <Text className="verify__name">{nickname}</Text>
                  {/* 卖家页的实际渲染：徽章内联在昵称右侧（61×24） */}
                  <Image className="verify__badge-inline" src={BADGE.verified} mode="aspectFit" />
                </View>
                <Text className="verify__badge-sub">商品详情 · 卖家页</Text>
              </View>
              <Text className="verify__badge-tag">已认证</Text>
            </View>
          </View>

          {/* 第三层：认证信息（去投影的淡蓝说明卡，与徽章卡分主次）。
              数据来自 `GET /verification/status`（邮箱只给脱敏形式）；拿不到就显示 `—` */}
          <View className="verify__info">
            <View className="verify__prow">
              <Text className="verify__pname">教育邮箱</Text>
              <Text className="verify__ptag num">{status?.maskedEmail ?? '—'}</Text>
            </View>
            <View className="verify__prow">
              <Text className="verify__pname">认证时间</Text>
              <Text className="verify__ptag num">{formatVerifiedAt(status?.verifiedAt)}</Text>
            </View>
          </View>

          <View className="verify__privacy">
            <Text className="verify__privacy-tx">
              {VERIFY_PRIVACY_LEAD}
              <Text className="verify__privacy-b">{VERIFY_PRIVACY_EMPHASIS}</Text>
              {VERIFY_PRIVACY_TAIL}
            </Text>
          </View>

          <View className="verify__btn-main verify__btn-home" onClick={goHome}>
            <Text>返回我的主页</Text>
          </View>
        </View>
      </View>
    )
  }

  /* ---------------------------------------------------- 未认证：填邮箱 / 输码 */

  return (
    <View className="verify">
      <View className="verify__bg" />
      <NavBar fixed />

      <View className="verify__head">
        <Text className="verify__title">
          教育邮箱<Text className="verify__title-hl">验证</Text>
        </Text>
        <Text className="verify__meta num">认证后解锁发布 / 交易 · 当前 UNVERIFIED</Text>
      </View>

      <View className="verify__content">
        {/* ---- 两步进度（纯版式，跟着 `stage` 走，不参与任何判据） ---- */}
        <View className="verify__steps">
          <View className={`verify__step ${stage === 'code' ? 'is-done' : 'is-on'}`}>
            <View className="verify__step-dot">
              <Text className="verify__step-no num">1</Text>
            </View>
            <Text className="verify__step-tx">填邮箱</Text>
          </View>
          <View className={`verify__step-bar${stage === 'code' ? ' is-done' : ''}`} />
          <View className={`verify__step ${stage === 'code' ? 'is-on' : ''}`}>
            <View className="verify__step-dot">
              <Text className="verify__step-no num">2</Text>
            </View>
            <Text className="verify__step-tx">输验证码</Text>
          </View>
        </View>

        {stage === 'email' ? (
          <>
            {/* ---- 未认证状态条（暖色档）。已发码换成品牌色回执条、已认证换成薄荷色成功头：
                    三态三种色调，不再共用「白卡 + 左圆盘 + 右黄胶囊」同一骨架 ---- */}
            <View className="verify__state">
              <View className="verify__state-disc">
                <Image className="verify__state-ic" src={ICONS.shieldBrand} mode="aspectFit" />
              </View>
              <View className="verify__state-txt">
                <View className="verify__state-row">
                  <Text className="verify__state-title">未认证</Text>
                  <Text className="verify__state-pill">待填写</Text>
                </View>
                <Text className="verify__state-desc">{VERIFY_INTRO_DESC}</Text>
              </View>
            </View>

            {/* ---- 邮箱（发码后由下面的回执条接管，不再留只读行） ---- */}
            <View className="verify__field">
              <View className="verify__flabel">
                <Text>教育邮箱</Text>
              </View>
              <View className={`verify__input${emailError ? ' is-error' : ''}`}>
                <Image className="verify__input-ic" src={ICONS.mailFg} mode="aspectFit" />
                <Input
                  className="verify__val"
                  type="text"
                  value={email}
                  placeholder={`yourname${CAMPUS_EMAIL_DOMAIN}`}
                  placeholderClass="verify__ph"
                  onInput={(event) => {
                    setEmail(event.detail.value)
                    setEmailError('')
                  }}
                />
              </View>
              {emailError ? (
                // 行内错误行：与下面的辅助说明同一行位，出现/消失只换内容不换版式骨位
                <View className="verify__ferr">
                  <Image className="verify__ferr-ic" src={ICONS.warnDanger} mode="aspectFit" />
                  <Text className="verify__ferr-tx">{emailError}</Text>
                </View>
              ) : (
                // 5 分钟与后端 `CODE_TTL_MINUTES`（apps/api/src/modules/auth/verification-store.ts，
                // 邮件正文同源）一致；该常量未进契约，后端改了要同步这里
                <Text className="verify__fhelp">仅支持校园教育邮箱，验证码 5 分钟内有效。</Text>
              )}

              <View
                className={`verify__btn-main${sending ? ' is-off' : ''}`}
                onClick={() => void send()}
              >
                {sending ? <View className="verify__spin" /> : null}
                <Text>{sending ? '发送中…' : '发送验证码'}</Text>
              </View>
            </View>
            {/* ---- 邮箱获取途径：主 CTA 下方留白里的纯文字，与上面的辅助说明同一档，
                    不做卡片 / 按钮 / 图标容器 ---- */}
            <View className="verify__where">
              <Text className="verify__where-lead">教育邮箱在哪儿看</Text>
              <Text className="verify__where-line">企业微信 → 设置 → 账号与安全</Text>
              <Text className="verify__where-line">企业微信 → 邮件 → 收件箱</Text>
            </View>
          </>
        ) : (
          <>
            {/* ---- 已发码：品牌色回执条突出「验证码已发到 who@…」；「改邮箱」入口仍可点，
                    点击行为与原只读行的「修改」完全一致 ---- */}
            <View className="verify__sent">
              <View className="verify__sent-head">
                <Image className="verify__sent-ic" src={ICONS.mailFg} mode="aspectFit" />
                <Text className="verify__sent-lead">验证码已发到</Text>
              </View>
              <View className="verify__sent-row">
                <Text className="verify__sent-mail num">{maskEmail(email)}</Text>
                <Text
                  className="verify__edit"
                  onClick={() => {
                    setStage('email')
                    setLeft(0)
                    setCodeError('')
                  }}
                >
                  改邮箱
                </Text>
              </View>
              <Text className="verify__sent-note">
                验证码 5 分钟内有效，没收到可在下方重新发送。
              </Text>
            </View>

            {/* ---- 验证码 6 格 ---- */}
            {stage === 'code' ? (
              <View className="verify__field">
                <View className="verify__flabel">
                  <Text>6 位验证码</Text>
                  <Text className="verify__opt num">6 位数字</Text>
                </View>

                <View className="verify__cells">
                  {CODE_SLOTS.map((slot) => {
                    const ch = code[slot.index] ?? ''
                    return (
                      <View
                        key={slot.id}
                        className={`verify__cell${ch ? ' is-filled' : ''}${
                          codeError ? ' is-bad' : ''
                        }${slot.index === code.length && !codeError ? ' is-focus' : ''}`}
                      >
                        <Text className="verify__cell-tx num">{ch}</Text>
                      </View>
                    )
                  })}
                  <Input
                    className="verify__cells-input"
                    type="number"
                    maxlength={CODE_LEN}
                    value={code}
                    onInput={(event) => {
                      setCode(event.detail.value.replace(/\D/g, '').slice(0, CODE_LEN))
                      setCodeError('')
                    }}
                  />
                </View>

                {/* 错误行紧随 6 格下方，按内容自然撑高（Owner 2026-11-07 拍板：不留常驻空白槽）。
                单行错误约 67px、长文案会换行 —— 固定槽对两行错误本来就兜不住，索性把空白还回去 */}
                <View className="verify__errslot">
                  {codeError ? (
                    <View className="verify__err">
                      <Image className="verify__err-ic" src={ICONS.warnDanger} mode="aspectFit" />
                      <Text className="verify__err-tx">{codeError}</Text>
                    </View>
                  ) : null}
                </View>

                {/* 稿 02 帧 `.resend` 是**两个都在**：左侧说明 + 右侧胶囊钮，倒计时期间按钮置灰
                （`.rb.is-off`）而不是把按钮换成一行字 —— 后者会让这一行在倒计时结束时
                左右跳一次。按钮的点击在 `send()` 里已有 `left > 0` 守卫，置灰只是外观。 */}
                <View className="verify__resend">
                  <Text className="verify__resend-tx num">
                    {left > 0 ? `没收到？${left}s 后可重新发送` : '没收到？可以重新发送验证码'}
                  </Text>
                  <View
                    className={`verify__resend-btn${left > 0 ? ' is-off' : ''}`}
                    onClick={() => void send()}
                  >
                    <Image className="verify__resend-ic" src={ICONS.clockMuted} mode="aspectFit" />
                    <Text>重新发送</Text>
                  </View>
                </View>

                <View
                  className={`verify__btn-main${
                    code.length === CODE_LEN && !submitting ? '' : ' is-off'
                  }`}
                  onClick={() => void submit()}
                >
                  {submitting ? <View className="verify__spin" /> : null}
                  <Text>{submitting ? '认证中…' : '确认认证'}</Text>
                </View>
              </View>
            ) : null}
          </>
        )}

        {/* 稿 01 帧把这条说明做成了居中脚注（.fnote 居中变体） */}
        <Text className="verify__fnote">{VERIFY_FOOTNOTE}</Text>
      </View>
    </View>
  )
}
