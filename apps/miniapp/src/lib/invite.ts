import {
  INVITE_CODE_REGEX,
  type InvitationChannel,
  type InvitationStatus,
  normalizeInviteCode,
} from '@fish/contracts/invitations/schema'

/** 邀请页路由（`pkg-growth` 分包；入口在「我的」与首页邀请弹层） */
export const INVITE_PAGE = '/pkg-growth/pages/invite/index'

/** 首页分享卡片落地参数名：`pages/home/index?inv=XXXXXXXX` */
export const INVITE_QUERY_KEY = 'inv'

/** 一次「进入参数」里的邀请入口；`raw` 原样保留，作为去重键 */
export interface InviteEntry {
  raw: string
  /** 规范化后的邀请码；非法时为 `null`（调用方负责提示一次） */
  code: string | null
}

/**
 * 从进入参数里取邀请入口，并按原始值去重。
 *
 * 首页是 tab 页：冷启动走 `useLoad`、热启动只走 `useDidShow`，两条路都会把 `inv`
 * 交进来；而且 `useDidShow` 每次切回首页都会再读一次 `getEnterOptionsSync()`，
 * 拿到的仍是上一次热启动的参数。`lastRaw` 由调用方持有，与当前值相同就返回
 * `null`，保证同一次进入只处理一次（弹层不重复弹、无效码不重复 toast）。
 */
export function pickInviteEntry(raw: unknown, lastRaw: string | null): InviteEntry | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  if (raw === lastRaw) return null
  return { raw, code: normalizeInviteParam(raw) }
}

/**
 * 回到邀请页时是否需要重拉。
 *
 * 校园认证成功后 `applyVerification` 会就地更新 auth store，但页面里的
 * `summary` 还是认证前拉的 —— 两个口径不一致就重拉一次；一致时不动，
 * 避免每次从别的页面返回都多打一轮请求。
 */
export function needsInviteReload(canInvite: boolean, verified: boolean): boolean {
  return canInvite !== verified
}

/**
 * 把 URL / 剪贴板里的原始值收成合法邀请码。
 *
 * 大小写和首尾空白由契约的 `normalizeInviteCode` 处理；这里额外把「不是字符串 / 空串 /
 * 长度不对 / 含 0O1IL」统一收成 `null`，调用方只处理「有码 / 没码」两种情况。
 */
export function normalizeInviteParam(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // 邀请码展示成「K7M3 9QX2」，用户粘贴回来时中间常带空格；先去掉再交给契约校验
  const code = normalizeInviteCode(raw.replace(/\s+/g, ''))
  return INVITE_CODE_REGEX.test(code) ? code : null
}

/** 展示用邀请码：`K7M39QX2` → `K7M3 9QX2`（设计稿的四四分栏） */
export function inviteCodeDisplay(code: string): string {
  const normalized = normalizeInviteCode(code)
  return normalized.length === 8 ? `${normalized.slice(0, 4)} ${normalized.slice(4)}` : normalized
}

/**
 * 手动输入框的实时清洗：转大写、去掉空白/标点，并剔除契约不接受的 0/O/1/I/L。
 *
 * 不直接复用 `normalizeInviteParam`：输入过程中只允许合法字符，避免用户先看到非法字符
 * 再在提交时被一次性拒绝；长度上限固定 8 位。
 */
export function sanitizeInviteCodeInput(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/[01OIL]/g, '')
    .slice(0, 8)
}

/** 邀请记录时间：`2026-12-12T14:20:00.000Z` → `12-12 14:20`（本地时区） */
export function formatInviteTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 邀请关系状态文案：BOUND = 已接受邀请，QUALIFIED = 已完成校园认证 */
export function inviteStatusLabel(status: InvitationStatus): string {
  return status === 'QUALIFIED' ? '已认证' : '已接受'
}

/** 渠道文案：`CODE` = 手填邀请码，`LINK` = 分享链接 */
export function inviteChannelLabel(channel: InvitationChannel): string {
  return channel === 'LINK' ? '分享链接' : '邀请码'
}

/**
 * 邀请域错误码 → 用户能读懂的一句话。
 *
 * 不直接读 `ApiError` 类：错误对象可能来自另一个 chunk（`lib/request` 的注释里解释过），
 * 这里只按契约稳定的 `code` 形状判断，纯函数也方便单测。
 */
export function inviteErrorMessage(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : null
  switch (typeof code === 'string' ? code : '') {
    case 'INVITE_CODE_INVALID':
      return '邀请码不存在或已失效'
    case 'INVITE_SELF_NOT_ALLOWED':
      return '不能接受自己的邀请'
    case 'INVITE_ALREADY_BOUND':
      return '你已经有邀请人了，每位同学只能绑定一位'
    case 'INVITE_CYCLE_NOT_ALLOWED':
      return '这个邀请暂时不能接受'
    case 'RATE_LIMITED':
      return '操作太频繁，请稍后再试'
    case 'UNAUTHENTICATED':
      return '登录后才能接受邀请'
    default:
      return '邀请暂时没有接上，请稍后再试'
  }
}
