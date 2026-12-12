/**
 * 手机号绑定（#204）的端上逻辑：授权回调分类 / 失败文案 / 会话绑定，**不 import Taro**
 * （所以能在 bun 里直接测，同 `./login-messages` 与 `features/profile/save.ts` 的拆分理由）。
 *
 * 为什么需要这三段独立成模块：它们是「用户看到什么、写进哪个账号」的唯一决定处，
 * 而设置页的 JSX 与 `catch` 拉不起 Taro runtime，测不了。
 *
 * 契约边界（`packages/contracts/src/auth/phone.ts`）：端上只交 `getPhoneNumber` 给的一次性
 * `code`；`encryptedData` / `iv` / 明文号码**既不上报也不读取**。
 */

/** `onGetPhoneNumber` 的 `detail` 收窄：Taro 类型按「成功」声明（含 required 的加密字段），
 *  实际拒绝授权时只有 `errMsg`，所以这里只声明真正会读的两个字段。 */
export type PhoneAuthDetail = {
  /** 回调状态：成功形如 `getPhoneNumber:ok`，拒绝形如 `getPhoneNumber:fail user deny` */
  errMsg?: string
  /** 微信平台错误码（如 104 = 未同意隐私指引，112 = MP 后台未声明手机号采集项） */
  errno?: number
  /** 一次性动态令牌（成功才有） */
  code?: string
}

/**
 * 一次授权的归类结果。
 *
 * `denied` / `privacy-denied` / `privacy-undeclared` / `incomplete` 都不会调用后端：
 * - `privacy-denied`（104）：用户未同意微信《用户隐私保护指引》，应拉起显式隐私同意弹层；
 * - `privacy-undeclared`（112 / api banned）：MP 后台未声明手机号采集项或平台禁用，弹同意框
 *   也无法放行，必须与 104 区分开，避免把用户困在「同意→再点→又拦」死循环里。
 */
export type PhoneAuthResult =
  | { kind: 'code'; code: string }
  /** 用户在弹窗里点了拒绝 / 取消 */
  | { kind: 'denied' }
  /** 用户没同意《用户隐私保护指引》，微信在隐私接口处直接拦下（errno 104） */
  | { kind: 'privacy-denied' }
  /** 小程序后台《用户隐私保护指引》未声明手机号采集项或隐私接口被平台禁用（errno 112） */
  | { kind: 'privacy-undeclared' }
  /** 没有 code 也不像拒绝（低版本基础库、开发者工具未登录等） */
  | { kind: 'incomplete' }

/**
 * 把 `onGetPhoneNumber` 的 `detail` 归类。
 *
 * 只有 `code` 存在才允许发请求：`encryptedData` / `iv` 是老解密链路，本项目不用
 * （服务端拿 code 调微信 `getuserphonenumber`），读它们只会多一份明文风险面。
 */
export function readPhoneAuthResult(detail: PhoneAuthDetail | null | undefined): PhoneAuthResult {
  const code = typeof detail?.code === 'string' ? detail.code.trim() : ''
  if (code.length > 0) return { kind: 'code', code }
  const errMsg = (detail?.errMsg ?? '').toLowerCase()
  const errno = detail?.errno
  if (errno === 112 || errMsg.includes('not declared') || errMsg.includes('privacy api banned')) {
    return { kind: 'privacy-undeclared' }
  }
  if (errno === 104 || errMsg.includes('privacy')) return { kind: 'privacy-denied' }
  if (errMsg.includes('deny') || errMsg.includes('cancel')) return { kind: 'denied' }
  return { kind: 'incomplete' }
}

/** 没拿到 code 时的轻提示（`readPhoneAuthResult` 的非 code 分支）。 */
export function phoneAuthHint(result: Exclude<PhoneAuthResult, { kind: 'code' }>): string {
  if (result.kind === 'denied') return '已取消手机号授权'
  if (result.kind === 'privacy-denied') return '需同意隐私保护指引后才能绑定手机号'
  if (result.kind === 'privacy-undeclared') return '手机号隐私配置异常，请稍后再试或联系客服'
  return '手机号授权未完成，请重试'
}

/** 拉起官方隐私授权弹窗并同意后，提示用户再点一次绑定用的文案。 */
export function phonePrivacyRetryHint(): string {
  return '已同意隐私保护指引，请再点一次绑定按钮'
}

/**
 * 没能拉到 / 没通过官方隐私授权时的可执行提示（用户拒绝、基础库无 API、超时都走这条出口）。
 * 真正可行的是**再点一次绑定按钮重新触发隐私同意** —— 不要把用户往「微信 ···→设置」指：
 * 那个菜单是关闭授权用的（见 `features/legal/privacy.ts`），不是重新同意隐私指引。
 */
export function phonePrivacyManualHint(): string {
  return '未完成隐私授权，请再点一次绑定按钮重新授权'
}

/**
 * 官方隐私授权结果 → 给用户的提示（纯函数，便于「同意/未完成」三态回归，防止写反）。
 * `true`：已同意，再点一次即可绑定；`false`：未完成，引导重试。
 */
export function privacyAuthorizeHint(authorized: boolean): string {
  return authorized ? phonePrivacyRetryHint() : phonePrivacyManualHint()
}

/**
 * 隐私未授权（`privacy-denied`）需要主动引导用户同意微信《用户隐私保护指引》，
 * 而不是只 toast 一句。`privacy-undeclared`（112）属于后台配置问题，不走用户同意弹层。
 */
export function shouldRequestPrivacyAuthorize(result: PhoneAuthResult): boolean {
  return result.kind === 'privacy-denied'
}

/**
 * 手机号绑定隐私同意弹层的状态机（纯数据，便于单测锁住全部跃迁）。
 *
 * - `closed`：隐私弹层未展开；
 * - `consent`：展示《用户隐私保护指引》链接 + `<Button openType="agreePrivacyAuthorization">`；
 * - `ready-to-bind`：设置页场景在同意后停留在同一弹层里直接提供 `<Button openType="getPhoneNumber">`，
 *   用户拇指无需离开主按钮即可继续完成绑定；`PhoneBindSheet` 自身就是绑定弹层，因此同意后回到 `closed`
 *   即可直接点其「绑定手机号」按钮。
 */
export type PhonePrivacyStep = 'closed' | 'consent' | 'ready-to-bind'

export type PhonePrivacyState = {
  /** 当前是否需要用户先同意微信隐私保护指引（来自 `getPrivacySetting` 或 104 拦截） */
  needPrivacyAuth: boolean
  step: PhonePrivacyStep
}

export const INITIAL_PHONE_PRIVACY_STATE: PhonePrivacyState = {
  needPrivacyAuth: false,
  step: 'closed',
}

export type PhonePrivacyAction =
  | { type: 'setting-loaded'; needAuthorization: boolean }
  | { type: 'open-consent' }
  | { type: 'privacy-denied' }
  | { type: 'agreed'; confirmStepAfterPrivacy: boolean }
  | { type: 'dismiss' }
  | { type: 'phone-settled' }

export function nextPhonePrivacyState(
  state: PhonePrivacyState,
  action: PhonePrivacyAction,
): PhonePrivacyState {
  switch (action.type) {
    case 'setting-loaded':
      // 弹层正在展示时绝不因异步查询回执把弹层从用户面前抽走（尤其防 104 触发弹层后
      // `getPrivacySetting` 缓存短暂返回 false 导致弹层闪关）。
      if (state.step !== 'closed') return state
      return {
        needPrivacyAuth: action.needAuthorization,
        step: 'closed',
      }
    case 'open-consent':
    case 'privacy-denied':
      return {
        needPrivacyAuth: true,
        step: 'consent',
      }
    case 'agreed':
      return {
        needPrivacyAuth: false,
        step: action.confirmStepAfterPrivacy ? 'ready-to-bind' : 'closed',
      }
    case 'dismiss':
    case 'phone-settled':
      return {
        ...state,
        step: 'closed',
      }
  }
}

/** `POST /auth/phone/bind` 的契约错误（`ApiError` 里这里用得上的两个字段）。 */
export interface PhoneBindFailure {
  code: string
  message: string
}

/**
 * 绑定失败 → 用户可见文案。
 *
 * 三档失败面（后端 #204 的冻结口径）在端上是**三种不同的引导**，不能混成一句
 * 「绑定失败」：授权失效要重点一次授权按钮，号码不支持要换号，上游故障只要稍后再试。
 *
 * @param failure `isApiError(error)` 为真时传 `{ code, message }`，否则传 `null`
 *   （请求没到后端：断网 / 超时）。
 */
export function phoneBindFailureMessage(failure: PhoneBindFailure | null): string {
  if (failure === null) return '网络异常，请稍后重试'
  // 422：code 无效 / 过期 / 已用过。重点一次授权即可拿到新 code，与账号无关。
  if (failure.code === 'PHONE_CODE_INVALID') return '手机号授权已失效，请重新授权'
  // 422：号码不是 11 位大陆号。用户可纠正（换号），重试同一个号没有意义。
  if (failure.code === 'PHONE_NUMBER_UNSUPPORTED') {
    return '暂不支持该手机号，请使用中国大陆手机号'
  }
  // 502：微信上游不可达 / 超时。会话不受影响，等一会儿再试。
  if (failure.code === 'PHONE_UPSTREAM_FAILED') return '手机号服务暂不可用，请稍后重试'
  // 409：这个号已经绑在**别的**账号上。换号，或先解绑原账号（本产品暂无解绑通路）。
  if (failure.code === 'PHONE_ALREADY_BOUND') return '该手机号已被其他账号绑定'
  // 503：后端没开手机号绑定（`WECHAT_TRANSPORT=off`）。
  if (failure.code === 'WECHAT_DISABLED') return '手机号绑定暂未开通'
  // 401：会话已失效。`lib/request` 已就地清会话、守卫会把页面踢回登录页，这里只补一句。
  if (failure.code === 'UNAUTHENTICATED') return '登录已失效，请重新登录'
  // 其余契约错误（校验类等）透传后端文案，不吞成通用句子
  return failure.message.length > 0 ? failure.message : '绑定失败，请稍后重试'
}

/**
 * 会话标识：`ownerId` + **代次**（同 `features/profile/save.ts` 的 `SessionKey`）。
 *
 * 只看 `ownerId` 不够：退出再登回**同一个**账号时 `ownerId` 没变，但旧请求用的凭据已经不是现在这份。
 * `ownerId` 为 `null` 表示「现在没有登录账号」（store 读不到人），任何任务都不再属于当前会话。
 */
export type PhoneBindSession = {
  ownerId: string | null
  /** `lib/session` 的会话代次（`clearSession()` 自增） */
  epoch: number
}

/** 一次绑定任务绑定的会话：发起时一定有账号，所以 `ownerId` 非空 */
export type PhoneBindTicket = PhoneBindSession & { ownerId: string }

/** 这个绑定任务还属于当前会话吗 —— 发请求前与响应回来后各问一次。 */
export function isPhoneBindCurrent(ticket: PhoneBindTicket, session: PhoneBindSession): boolean {
  return ticket.ownerId === session.ownerId && ticket.epoch === session.epoch
}

/**
 * 401 `UNAUTHENTICATED`（会话已失效）的形状判定。
 *
 * 只看字段、不 `import` `lib/request` 的 `isUnauthenticatedError`：那个模块带 Taro，
 * 引用它会把本文件拖成测不了的文件。按**形状**而不是 `instanceof` 判也和小程序的分包
 * chunk 一致——同一个类在不同 chunk 里可能不是同一个构造函数。
 */
function isUnauthenticatedError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const shaped = error as { code?: unknown; status?: unknown }
  return shaped.code === 'UNAUTHENTICATED' && shaped.status === 401
}

export type PhoneBindOutcome =
  /** 绑定成功；`ownerId` 是**发起任务那个**账号，页面据此广播 */
  | { kind: 'bound'; ownerId: string; maskedPhone: string }
  /**
   * 会话已变 / 已退出 / **页面已卸载**：不写 store、不弹提示（唯一例外见 `runPhoneBind` 的
   * 401 说明）
   */
  | { kind: 'aborted' }
  /** 请求抛错，交页面翻译成文案（`phoneBindFailureMessage`）；含把当前会话清掉的 401 */
  | { kind: 'failed'; error: unknown }

export type PhoneBindDeps = {
  /** `POST /auth/phone/bind`，只交一次性 code */
  bindPhone(code: string): Promise<{ maskedPhone: string }>
  /** 读**当前**会话（不是开任务时那个） */
  session(): PhoneBindSession
  /**
   * 发起这次绑定的**页面实例**是否还活着（设置页 `useUnload` 之后为 `false`）。
   *
   * 会话判据挡不住这一档：用户从设置页返回（页面卸载）→ 再进设置页 → 在新页面上绑定成功，
   * 旧页面的响应迟到时 `ownerId` + 代次**全都一样**（同一个账号、同一个会话），于是旧响应
   * 会覆盖新掩码、再弹一次 toast、并把已作废页面的 `binding` 解开。作废判据只能来自页面生命周期。
   */
  pageAlive(): boolean
}

/**
 * 跑一次绑定。
 *
 * 单次请求，但「换号」与「换页」仍然必须防：请求飞行途中用户可能退出并登进另一个账号，
 * 也可能离开设置页再回来。那时迟到的结果属于**上一个**账号 / **上一张**页面：
 * - 写进 store 会让新账号长期显示别人的掩码号（store 是全局单例，`GET /me` 不会自我纠正）；
 * - 在新页面上弹 toast 会把旧任务的结果说成新任务的；旧页面迟到的 200 还可能盖掉新页面
 *   刚绑好的掩码。
 *
 * 所以响应回来（成功或失败）后都要重新问一次会话与页面存活，返回 `aborted` 时页面必须什么都
 * 不做（不写 store、不提示、不解锁）。
 */
export async function runPhoneBind(
  input: { ticket: PhoneBindTicket; code: string },
  deps: PhoneBindDeps,
): Promise<PhoneBindOutcome> {
  const alive = () => deps.pageAlive() && isPhoneBindCurrent(input.ticket, deps.session())
  // 换号 / 换页后绝不发这个请求：它带的是新账号的凭据，却承诺的是旧账号的授权结果
  if (!alive()) return { kind: 'aborted' }

  try {
    const bound = await deps.bindPhone(input.code)
    if (!alive()) return { kind: 'aborted' }
    return { kind: 'bound', ownerId: input.ticket.ownerId, maskedPhone: bound.maskedPhone }
  } catch (error) {
    // 页面已卸载：此刻没有任何 UI 应该被更新（401 的特别处理也只为让**活着的**页面提示）
    if (!deps.pageAlive()) return { kind: 'aborted' }
    const current = deps.session()
    // 迟到的失败也不该给新账号弹旧账号的错误
    if (!isPhoneBindCurrent(input.ticket, current)) {
      // 唯一例外：**401 把当前会话清掉了**。`lib/request` 收到 401 `UNAUTHENTICATED` 时
      // 就地 `clearSession()`（代次随之前进），所以它天然长得像「旧任务」—— 但那正是
      // 「登录已失效」的原因本身。一刀切吞掉的话，用户被守卫静默踢回登录页、看不到任何说明，
      // 而 `phoneBindFailureMessage` 的 `UNAUTHENTICATED` 分支永远走不到（死代码）。
      // 只在「现在确实没人登录」时交回页面：用户若已登进另一个账号，就不该收到旧账号的报错。
      if (current.ownerId === null && isUnauthenticatedError(error)) {
        return { kind: 'failed', error }
      }
      return { kind: 'aborted' }
    }
    return { kind: 'failed', error }
  }
}

/**
 * 发布前置门禁（#514）：这一次点「发布」之前要不要先弹绑定手机号的 sheet。
 *
 * 只挡**新建**（出物新建 / 许愿）：服务端的 `PHONE_REQUIRED` 挂在 `POST /listings`、
 * `POST /listings/:id/online`、`POST /wishes` 上，`PATCH /listings/:id`（编辑已有商品）不挡，
 * 端上也就不能在编辑态拦人 —— 否则历史未绑定卖家连改价都改不了。
 *
 * `phoneBound` 只认严格的 `true`：`GET /me` 还没回来 / 字段缺失都按「未绑定」处理，
 * 宁可多弹一次 sheet，也不让一次注定 403 的创建请求发出去。客户端判据可能过期
 * （换设备登录过），所以服务端的 403 仍要另走 `isPhoneRequiredError` 兜底。
 */
export function needsPhoneBeforePublish(input: {
  phoneBound: boolean | undefined
  editing: boolean
}): boolean {
  if (input.editing) return false
  return input.phoneBound !== true
}

/**
 * 403 `PHONE_REQUIRED`（已登录但未绑定手机号，#514）的形状判定。
 *
 * 与上面 `isUnauthenticatedError` 同理只看字段、不 `import` `lib/request`：本文件要保持
 * Taro-free 才能在 bun 里直接测。
 */
export function isPhoneRequiredError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const shaped = error as { code?: unknown; status?: unknown }
  return shaped.code === 'PHONE_REQUIRED' && shaped.status === 403
}
