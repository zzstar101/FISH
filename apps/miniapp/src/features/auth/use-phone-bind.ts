import Taro, { useDidHide, useDidShow, useUnload } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DEFAULT_PRIVACY_CONTRACT_NAME,
  openPrivacyContract,
  readPrivacySetting,
  requestPrivacyAuthorize,
} from '@/lib/privacy'
import { isApiError } from '@/lib/request'
import { sessionEpoch } from '@/lib/session'
import { bindPhone } from './api'
import {
  INITIAL_PHONE_PRIVACY_STATE,
  nextPhonePrivacyState,
  type PhoneAuthDetail,
  type PhonePrivacyAction,
  type PhonePrivacyStep,
  phoneAuthHint,
  phoneBindFailureMessage,
  privacyAuthorizeHint,
  readPhoneAuthResult,
  runPhoneBind,
  shouldRequestPrivacyAuthorize,
} from './phone'
import { applyPhoneBinding, authSnapshot } from './store'

/**
 * 手机号绑定的页面编排（#204 设置页 → #514 抽出，出物页 / 许愿页 / 设置页共用）。
 *
 * 纯判定（授权回调分类、失败文案、会话票据、隐私状态机）在 `./phone`，这里只负责把它们
 * 接到**页面实例**上：防连点、页面存活、页面可见性、隐私同意弹层、写 store、提示。
 * 必须在**页面组件**里调用（依赖页面生命周期 `useDidShow` / `useDidHide` / `useUnload`）。
 */

/**
 * `onGetPhoneNumber` 的事件收窄：Taro 的类型按「成功」声明（`encryptedData` / `iv` 是
 * required），但用户拒绝授权时 detail 只有 `errMsg` / `errno`、没有 code，所以只声明
 * 真正会读的字段（同 `pkg-auth/pages/profile-edit` 里 `ChooseAvatarEvent` 的做法）。
 */
export type PhoneNumberEvent = { detail: PhoneAuthDetail }

export type UsePhoneBindOptions = {
  /**
   * 绑定成功、store 已写入之后调用（页面已卸载 / 会话已变时不调用）。
   * 出物页 / 许愿页用它关掉绑定 sheet。
   */
  onBound?: () => void
  /** 绑定成功的提示文案（只在页面可见时弹），默认「手机号已绑定」 */
  boundToast?: string
  /**
   * 同意微信《用户隐私保护指引》后，是否在同一弹层里切到「继续绑定手机号」确认步：
   * - 设置页行内按钮较小，传 `true` 让用户拇指原地继续点击授权绑定；
   * - `PhoneBindSheet`（出物 / 许愿）自身就是绑定弹层，传 `false`（默认）回到原绑定步即可。
   */
  confirmStepAfterPrivacy?: boolean
}

export type PhoneBind = {
  /** 绑定请求飞行中：按钮画成「绑定中…」并禁用 */
  binding: boolean
  /** 当前是否需先完成微信《用户隐私保护指引》同意 */
  needPrivacyAuth: boolean
  /** 隐私同意弹层当前阶段（`closed` / `consent` / `ready-to-bind`） */
  privacyStep: PhonePrivacyStep
  /** 微信《用户隐私保护指引》展示名称 */
  privacyContractName: string
  /** 未同意隐私时由绑定按钮主动拉起隐私同意弹层 */
  openPrivacyConsent: () => void
  /** 点击隐私指引链接：优先打开官方指引页，失败兜底应用内隐私页 */
  openPrivacyGuide: () => void
  /** 挂到 `<Button openType="agreePrivacyAuthorization">` 的同意回调 */
  onAgreePrivacy: () => void
  /** 点击「暂不同意」：关闭隐私弹层并提示原因 */
  declinePrivacy: () => void
  /** 静默关闭隐私弹层（绑定飞行中忽略） */
  closePrivacySheet: () => void
  /** 挂到原生 `<Button openType="getPhoneNumber">` 的 `onGetPhoneNumber` 上 */
  onGetPhoneNumber: (event: PhoneNumberEvent) => void
}

export function usePhoneBind(options: UsePhoneBindOptions = {}): PhoneBind {
  /** 读**最新**一次渲染的回调：绑定可能飞行十几秒，闭包里那份可能已经过期 */
  const optionsRef = useRef(options)
  optionsRef.current = options

  const toast = useCallback((title: string) => {
    void Taro.showToast({ title, icon: 'none' })
  }, [])

  /**
   * 手机号绑定（#204）的渲染态。
   *
   * `binding` 负责把按钮画成「绑定中…」，`bindingRef` 才是真正的防连点闸门：
   * `setState` 是异步的，同一帧里两次点击都会读到旧的 `binding`，于是同一份 code 被提交
   * 两次 —— 微信 code 一次性，第二次必然 422，用户会看到一个多余的报错。ref 是同步的。
   */
  const [binding, setBinding] = useState(false)
  const bindingRef = useRef(false)
  /**
   * 隐私同意弹层状态机：不依赖微信「官方默认隐私弹窗」（实测在 `getPhoneNumber` 与
   * 10 秒拒绝冷却期内经常不弹），始终由我们自己的弹层展示官方《隐私保护指引》链接与
   * `<Button openType="agreePrivacyAuthorization">`。
   */
  const [privacyState, setPrivacyState] = useState(INITIAL_PHONE_PRIVACY_STATE)
  const privacyStepRef = useRef<PhonePrivacyStep>(INITIAL_PHONE_PRIVACY_STATE.step)
  privacyStepRef.current = privacyState.step
  const [privacyContractName, setPrivacyContractName] = useState(DEFAULT_PRIVACY_CONTRACT_NAME)
  const dispatchPrivacy = useCallback((action: PhonePrivacyAction) => {
    setPrivacyState((prev) => {
      const next = nextPhonePrivacyState(prev, action)
      privacyStepRef.current = next.step
      return next
    })
  }, [])
  /** 本页面会话里用户是否已经点过「同意并继续」：用于防止异常客户端下无限重开同意弹层。 */
  const agreedOnceRef = useRef(false)
  /** 二次兜底调用 `requestPrivacyAuthorize()` 的并发防抖闸门。 */
  const privacyPromptRef = useRef(false)
  /** 过滤乱序 `readPrivacySetting` 回执的单调序号。 */
  const privacySettingSeqRef = useRef(0)
  /**
   * 本页面实例是否还活着。#204 审查 P2：会话代次挡不住「返回设置页 → 再进来 → 新页面绑好 →
   * 旧页面的响应迟到」这一档 —— 同一个账号、同一个会话代次，旧响应的 `{ownerId, epoch}`
   * 与新任务**完全一样**，于是它会覆盖新掩码、再弹一次 toast、解开已作废页面的按钮态。
   * 唯一可靠的作废信号是页面生命周期本身，所以卸载即置 `false`。
   */
  const pageAliveRef = useRef(true)
  /**
   * 本页面实例是否**可见**。#204 审查 C 轮：`useUnload` 只在页面被销毁时跑，用户从这里
   * `navigateTo` 进别的页面时本页只是被隐藏（`onHide`），实例仍然存活 —— 于是绑定的成功 /
   * 失败 toast 会盖在那个无关页面上，看起来像那边操作的结果。所以提示另走一层可见性判断；
   * **store 更新不受影响**（号码确实绑到了这个账号，回来时该看到新掩码）。
   */
  const pageVisibleRef = useRef(true)

  const refreshPrivacySetting = useCallback(() => {
    if (bindingRef.current) return
    const seq = ++privacySettingSeqRef.current
    void readPrivacySetting().then((snapshot) => {
      if (!pageAliveRef.current || seq !== privacySettingSeqRef.current || snapshot === null) return
      setPrivacyContractName(snapshot.privacyContractName)
      if (privacyStepRef.current === 'closed' && snapshot.needAuthorization) {
        agreedOnceRef.current = false
      }
      dispatchPrivacy({ type: 'setting-loaded', needAuthorization: snapshot.needAuthorization })
    })
  }, [dispatchPrivacy])

  useEffect(() => {
    refreshPrivacySetting()
  }, [refreshPrivacySetting])

  useDidShow(() => {
    pageVisibleRef.current = true
    refreshPrivacySetting()
  })
  useDidHide(() => {
    pageVisibleRef.current = false
  })
  useUnload(() => {
    pageAliveRef.current = false
  })

  /**
   * 只在页面**可见**时提示。
   *
   * 绑定请求飞行中用户可能已经进了别的页面（`navigateTo` 只隐藏本页、不销毁），此时的成功 /
   * 失败 toast 会盖在那个无关页面上。store 更新照做（号码确实绑到了这个账号，回来就该看到
   * 新掩码），只有提示按可见性过滤。
   */
  const toastIfVisible = useCallback(
    (title: string) => {
      if (pageVisibleRef.current) toast(title)
    },
    [toast],
  )

  const openPrivacyConsent = useCallback(() => {
    if (bindingRef.current) return
    dispatchPrivacy({ type: 'open-consent' })
    refreshPrivacySetting()
  }, [dispatchPrivacy, refreshPrivacySetting])

  const openPrivacyGuide = useCallback(() => {
    openPrivacyContract(() => {
      void Taro.navigateTo({ url: '/pkg-legal/pages/privacy/index' })
    })
  }, [])

  const onAgreePrivacy = useCallback(() => {
    agreedOnceRef.current = true
    const confirmStepAfterPrivacy = optionsRef.current.confirmStepAfterPrivacy === true
    dispatchPrivacy({ type: 'agreed', confirmStepAfterPrivacy })
    if (!confirmStepAfterPrivacy) {
      toast('已同意隐私保护指引，请点击绑定手机号')
    }
  }, [dispatchPrivacy, toast])

  const declinePrivacy = useCallback(() => {
    if (bindingRef.current) return
    dispatchPrivacy({ type: 'dismiss' })
    toast(phoneAuthHint({ kind: 'privacy-denied' }))
  }, [dispatchPrivacy, toast])

  const closePrivacySheet = useCallback(() => {
    if (bindingRef.current) return
    dispatchPrivacy({ type: 'dismiss' })
  }, [dispatchPrivacy])

  /**
   * 手机号授权回调。
   *
   * 只把 `detail.code` 交给后端：`encryptedData` / `iv` / 明文号码既不读也不上报
   * （契约 `packages/contracts/src/auth/phone.ts`）。用户拒绝授权时回调里没有 code，
   * 只带 `errMsg` —— 那时轻提示一句就行，不当成错误（后端一次都没被调用）。
   *
   * 隐私：`open-type="getPhoneNumber"` 未同意《用户隐私保护指引》时会被微信直接拦下
   * （回 errno 104 / privacy 错误、没有 code，且经常不自动弹官方弹窗）。首次命中
   * `privacy-denied` 直接弹出我们的合规同意弹层（内含官方指引链接与原生
   * `agreePrivacyAuthorization` 按钮）；若用户在同意后仍被拦，则补走一次
   * `requestPrivacyAuthorize()` 兜底，避免陷入死循环。
   */
  const onGetPhoneNumber = (event: PhoneNumberEvent) => {
    const auth = readPhoneAuthResult(event.detail)
    if (shouldRequestPrivacyAuthorize(auth)) {
      if (!agreedOnceRef.current) {
        dispatchPrivacy({ type: 'privacy-denied' })
        refreshPrivacySetting()
        return
      }
      // 已点过弹层同意仍被平台报 104：补走一次官方 requirePrivacyAuthorize，防止无限重弹
      if (privacyPromptRef.current) return
      privacyPromptRef.current = true
      void requestPrivacyAuthorize()
        .then((authorized) => {
          privacyPromptRef.current = false
          if (!pageAliveRef.current) return
          if (!authorized) {
            agreedOnceRef.current = false
            dispatchPrivacy({ type: 'privacy-denied' })
          }
          toastIfVisible(privacyAuthorizeHint(authorized))
        })
        .catch(() => {
          privacyPromptRef.current = false
        })
      return
    }
    if (auth.kind !== 'code') {
      if (auth.kind === 'privacy-undeclared') {
        console.warn('[phone-bind] 隐私指引未声明手机号或接口受限', event.detail)
      }
      dispatchPrivacy({ type: 'phone-settled' })
      toast(phoneAuthHint(auth))
      return
    }
    // 没有登录账号就没有「把手机号绑给谁」，不发请求（守卫会把页面跳去登录页）
    const ownerId = authSnapshot().user?.id ?? null
    if (ownerId === null) {
      dispatchPrivacy({ type: 'phone-settled' })
      return
    }
    if (bindingRef.current) return
    bindingRef.current = true
    setBinding(true)
    const ticket = { ownerId, epoch: sessionEpoch() }
    void (async () => {
      try {
        const outcome = await runPhoneBind(
          { ticket, code: auth.code },
          {
            bindPhone,
            // 读**当前**会话（不是发起时那份）：请求飞行途中用户可能已退出 / 换号
            session: () => ({ ownerId: authSnapshot().user?.id ?? null, epoch: sessionEpoch() }),
            // 读**当前**页面存活：返回（页面卸载）后迟到的结果一律作废
            pageAlive: () => pageAliveRef.current,
          },
        )
        // 会话已变 / 页面已卸载：这趟结果不属于任何人，既不写 store 也不提示
        // （例外：把当前会话清掉的 401 会以 `failed` 回来，走下面那条分支告诉用户「登录已失效」）
        if (outcome.kind === 'aborted') return
        if (outcome.kind === 'failed') {
          dispatchPrivacy({ type: 'phone-settled' })
          toastIfVisible(
            phoneBindFailureMessage(
              isApiError(outcome.error)
                ? { code: outcome.error.code, message: outcome.error.message }
                : null,
            ),
          )
          return
        }
        applyPhoneBinding(outcome.ownerId, {
          phoneBound: true,
          maskedPhone: outcome.maskedPhone,
        })
        dispatchPrivacy({ type: 'phone-settled' })
        optionsRef.current.onBound?.()
        toastIfVisible(optionsRef.current.boundToast ?? '手机号已绑定')
      } finally {
        // 页面已卸载就别再动它：新页面实例自己有一份 `binding` / `bindingRef`，往作废实例上写
        // 只会污染一个已经没人看的 state（且 `finally` 是这一段里唯一还会碰到组件状态的地方）
        if (pageAliveRef.current) {
          bindingRef.current = false
          setBinding(false)
        }
      }
    })()
  }

  return {
    binding,
    needPrivacyAuth: privacyState.needPrivacyAuth,
    privacyStep: privacyState.step,
    privacyContractName,
    openPrivacyConsent,
    openPrivacyGuide,
    onAgreePrivacy,
    declinePrivacy,
    closePrivacySheet,
    onGetPhoneNumber,
  }
}
