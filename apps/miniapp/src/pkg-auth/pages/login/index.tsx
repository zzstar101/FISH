import { Image, Text, View } from '@tarojs/components'
import Taro, { useDidShow, useRouter } from '@tarojs/taro'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BRAND } from '@/assets/brand'
import { ICONS } from '@/assets/lib-icons'
import NavBar from '@/components/nav-bar'
import { DEMO_AUTH_ENABLED } from '@/features/auth/demo'
import { confirmBackTicket, rentalBookingAfterLogin } from '@/features/auth/login-continue'
import { wechatLoginFailureMessage } from '@/features/auth/login-messages'
import { signInWithWechat, useAuth } from '@/features/auth/store'
import { applyConsent, takeConsent } from '@/features/legal/entry'
import { readNavMetrics } from '@/lib/nav-metrics'
import { isApiError } from '@/lib/request'
import './index.scss'

/**
 * 登录（设计稿 `小程序1版login.html`，按 Owner 决定改为**仅微信登录**）。
 *
 * **契约口径**：只有一条路径 —— 微信 `code` → 会话
 * （`packages/contracts/src/auth/wechat.ts`，#86 A 节的主身份）。
 * 学号 + 密码入口已在 #703 连同后端 `POST /auth/login` / `/auth/register` 与凭据列
 * 一起删除；两端现在都只有微信登录。
 *
 * 与旧版的差异，都按新稿走：
 * - 品牌区 = mark / wordmark 两张图 + 一句 tagline；
 * - **Owner 2026-11-07 调整**：微信一键登录按钮在上、同意条款在下，两者不再包在任何
 *   可视化容器里（原 `.login__card` 玻璃卡与 `.login__form` 已删除，见 `index.scss`）；
 * - 「我已阅读并同意」勾选保留且**默认不勾选**：**未勾选不允许登录**（协议同意必须由用户
 *   主动作出，默认勾选会被微信审核判为「默认强制用户同意」而驳回）；
 * - 学号 / 密码字段、`.login__or` 分隔行、去注册入口整段删除。
 *
 * 数据：`POST /auth/wechat/session`。成功后 `features/auth/store` 广播登录态、
 * `@/lib/request` 落盘会话 cookie，本页据此跳首页。
 *
 * **带回跳（#197 扫码登录续接）**：扫码确认页在未登录时带
 * `back=pages/login-confirm/index&ticket=<票据>` 跳到本页；登录成功后原路回确认页
 * 把票据续上，而不是回首页（票据印在二维码里是公开的，放进页内参数不扩大暴露面）。
 */

export default function Login() {
  const router = useRouter<{
    back?: string
    ticket?: string
    rentalId?: string
    startDate?: string
    endDateExclusive?: string
  }>()
  /** 微信登录的忙碌位：防连点（成功跳转期间保持 loading），同时驱动按钮的 loading 态 */
  const [wechatBusy, setWechatBusy] = useState(false)
  /**
   * 防连点的**同步**闸门（#198 对抗审查 P3-2）。
   *
   * `wechatBusy` 是 state：`setState` 要等下一次渲染才可见，同一帧里的第二次点击读到的仍是
   * 旧值 `false`，两次点击都会把整个登录流程跑完（两次 `Taro.login()` + 两次换会话）。
   * ref 是同步写入的，所以**判它**，state 只负责 UI。
   */
  const wechatBusyRef = useRef(false)
  /** busy 的唯一写入口：ref 与 state 必须一起动，否则闸门和按钮会分家。 */
  const setBusy = useCallback((busy: boolean) => {
    wechatBusyRef.current = busy
    setWechatBusy(busy)
  }, [])
  /**
   * 协议勾选。**默认不勾选**：微信审核要求用户自主阅读后自行选择是否同意，
   * 默认勾上等于默认强制同意（2026-11-19 提审被驳回的直接原因）。
   * 勾选是登录的前置条件，未勾选时 CTA 置灰、点击只给提示。
   */
  const [agreed, setAgreed] = useState(false)

  /**
   * 从法务页返回时兑现同意条上的决定（见 `features/legal/entry.ts`）。
   *
   * 协议链带 `?from=login` 进法务页，那边点「同意并继续」/「不同意」会 `markConsent(...)`
   * 再返回；不在这里消费的话两个方向都会说谎：
   * - 点「不同意」回来勾选仍是进去之前的样子（用户先勾过就是勾上的）、照样能一键登录 →
   *   那句「未同意，无法继续使用」是假的；
   * - 先取消勾选、再进协议页点「同意并继续」，回来勾选仍是空的、CTA 仍禁用 → 用户刚按过
   *   「同意」，界面却否认。
   *
   * `takeConsent()` 取走即清，所以之后每次正常返回本页不会反复改动用户的勾选。
   */
  useDidShow(() => {
    // 决定在**事件回调里**先取出来，不放进 setState 的 updater：
    // updater 必须是纯函数（StrictMode 下会被调用两次），在里面消费一次性信号会取不到第二次
    const decision = takeConsent()
    setAgreed((prev) => applyConsent(decision, prev))
  })

  const { status } = useAuth()

  /** 顶部留白：登录页是入口页，没有标题与返回钮，只需按微信胶囊栅格把内容顶下去 */
  const navHeight = useMemo(() => readNavMetrics().totalHeight, [])

  /**
   * 已登录不该停在登录页。
   * 登录成功那一刻也走这条（store 广播 `authed`），所以 `wechatLogin()` 里不自己跳转
   * —— 两处都跳会连发两次 `switchTab`。
   *
   * **必须确认登录页是最上层页面**：登录页 `navigateTo` 出去后仍在页面栈里
   * （Taro 的 `onHide` 不卸载组件），store 订阅也还在 —— 别处成功的 `emit(authed)`
   * 会触发这条 effect，把刚 `redirectTo` 出来的页面顶掉（实测：落到首页）。
   */
  useEffect(() => {
    // 演示构建（`TARO_APP_MOCK=1`）里不弹走：那套构建的目的就是每一页都能直接打开，
    // 而演示账号初值即已登录，弹走等于登录页永远看不到（见 `features/auth/demo.ts`）
    if (DEMO_AUTH_ENABLED) return
    if (status !== 'authed') return
    const pages = Taro.getCurrentPages()
    const top = (pages[pages.length - 1] as { route?: string } | undefined)?.route ?? ''
    if (top !== 'pkg-auth/pages/login/index') return
    // #197 续接：确认页带来的 `back` + `ticket` 在场 → 原路回确认页（判定与解码在
    // `features/auth/login-continue.ts`，有单测；票据不合法时确认页自己的形状门禁会落
    // 「无效登录码」，这里不做二次校验，规则只有一份）。
    const backTicket = confirmBackTicket(router.params.back, router.params.ticket)
    if (backTicket !== null) {
      void Taro.redirectTo({
        url: `/pkg-auth/pages/login-confirm/index?ticket=${encodeURIComponent(backTicket)}`,
      }).catch(() => {
        // 跳转失败必须给出口：否则按钮会永远停在「登录中…」的禁用态上
        setBusy(false)
        void Taro.showToast({ title: '已登录，请手动返回扫码确认页', icon: 'none' })
      })
      return
    }
    const rentalBooking = rentalBookingAfterLogin(router.params)
    if (rentalBooking) {
      void Taro.redirectTo({ url: rentalBooking }).catch(() => {
        setBusy(false)
        void Taro.showToast({ title: '已登录，请返回商品页继续预约', icon: 'none' })
      })
      return
    }
    void Taro.switchTab({ url: '/pages/home/index' }).catch(() => {
      // 跳转失败必须给出口：否则按钮会永远停在「登录中…」的禁用态上
      setBusy(false)
      void Taro.showToast({ title: '已登录，请手动返回首页', icon: 'none' })
    })
  }, [status, setBusy, router.params])

  const canWechat = agreed && !wechatBusy

  const toast = (title: string) => void Taro.showToast({ title, icon: 'none' })

  /**
   * 微信一键登录（#86 A 节）。
   *
   * `Taro.login()` 拿到的是**一次性** code（微信侧 5 分钟有效、用后即废），
   * 只上报给后端换 FISH 会话；openid / session_key 既不经过客户端存储，也不在响应里。
   * 首次登录后端自动建号，同一微信用户重复登录落到同一账号（契约见 `auth/wechat.ts`）。
   * 微信这个接口是**静默**的：没有授权弹窗，用户点一下即登录 —— 这是微信的产品设计。
   */
  const wechatLogin = () => {
    // 判 ref 而不是 state：见 `wechatBusyRef` 的注释（同一帧的第二次点击）
    if (wechatBusyRef.current) return
    if (!agreed) {
      toast('请先阅读并同意《用户协议》与《隐私政策》')
      return
    }
    setBusy(true)
    void (async () => {
      try {
        const { code } = await Taro.login()
        if (!code) throw new Error('wx.login 未返回 code')
        await signInWithWechat(code)
        // 成功后**不**复位 busy：跳转期间按钮停在 loading，防连点重复登录
        void Taro.showToast({ title: '登录成功', icon: 'success' })
      } catch (error) {
        setBusy(false)
        // 错误码 → 用户提示的映射在 `features/auth/login-messages.ts`（Taro-free，有单测）。
        // 这里只负责把 `ApiError` 收窄成纯数据。
        toast(
          wechatLoginFailureMessage(
            isApiError(error) ? { code: error.code, message: error.message } : null,
          ),
        )
      }
    })()
  }

  return (
    <View className="login">
      <View className="login__bg" />

      {/* 左上角返回钮（#386 批次 2，Owner 2026-10-01 拍板）：漂浮玻璃圆钮，
          与 settings 等二级页同款；登录页没有页栈时可退到首页（组件内置兜底）。 */}
      <NavBar />

      <View className="login__body" style={{ paddingTop: `${navHeight}px` }}>
        {/* ---- 品牌区（稿：mark / wordmark 两张图 + tagline） ---- */}
        <View className="login__brand">
          <Image className="login__mark" src={BRAND.mark} mode="aspectFit" />
          <Image className="login__wordmark" src={BRAND.wordmark} mode="aspectFit" />
          <Text className="login__tagline">同校面交 · 让闲置在校园里流动起来</Text>
        </View>

        {/* ---- 主操作区（Owner 2026-11-07：按钮在上、条款在下；不再包玻璃卡） ----
            一层 `.login__actions` 只做纵向排布与间距，不画边框/底/阴影 —— 它不可见。 */}
        <View className="login__actions">
          {/* 唯一 CTA：微信一键登录 */}
          <View
            className={`login__cta login__cta--wechat${canWechat ? '' : ' is-off'}`}
            onClick={wechatLogin}
          >
            {wechatBusy ? <View className="login__spin" /> : null}
            <Text>{wechatBusy ? '微信登录中…' : '微信一键登录'}</Text>
          </View>

          {/* 协议勾选：未勾选不允许登录 */}
          <View
            className={`login__agree${agreed ? ' is-on' : ''}`}
            onClick={() => setAgreed((prev) => !prev)}
          >
            <View className="login__checkbox">
              <Image className="login__checkbox-ic" src={ICONS.checkWhite} mode="aspectFit" />
            </View>
            <Text className="login__agree-tx">
              我已阅读并同意
              {/*
                链接必须吃掉冒泡：父级是「勾选框」的 onClick，不拦截的话点协议会顺手
                把用户的勾选翻成未勾（然后点登录只得到「请先阅读并同意」的提示）。

                带 `?from=login`：法务页据此显示吸底同意条（稿状态 02）——
                从设置页进来是纯阅读，不该再点一次「同意」（稿取舍 ⑦）。
              */}
              <Text
                className="login__lk"
                onClick={(event) => {
                  event.stopPropagation()
                  void Taro.navigateTo({ url: '/pkg-legal/pages/terms/index?from=login' })
                }}
              >
                《用户协议》
              </Text>
              和
              <Text
                className="login__lk"
                onClick={(event) => {
                  event.stopPropagation()
                  void Taro.navigateTo({ url: '/pkg-legal/pages/privacy/index?from=login' })
                }}
              >
                《隐私政策》
              </Text>
            </Text>
          </View>
        </View>
      </View>
    </View>
  )
}
