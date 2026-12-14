import Taro from '@tarojs/taro'
import { normalizeInviteParam } from './invite'

/**
 * 邀请码的本地暂存：**只服务于「点开邀请 → 去登录 → 登录后回到首页」这一条链路**。
 *
 * 为什么不在登录页加 `back` 参数：登录页只认扫码确认页的 `back` + `ticket`（见
 * `pkg-auth/pages/login/index.tsx`），登录成功后固定 `switchTab` 回首页；邀请入口是 Tab 页，
 * 不在页面栈里，没法原路返回。把码写进本地，首页 `useDidShow` 拿到登录态后自己把弹层补开。
 */
const PENDING_INVITE_KEY = 'fish:invite:pending'

/** 写入待处理的邀请码；格式不合法时不写 */
export function savePendingInvite(raw: string): string | null {
  const code = normalizeInviteParam(raw)
  if (!code) return null
  try {
    Taro.setStorageSync(PENDING_INVITE_KEY, code)
  } catch {
    // 本地存储失败不阻断登录；最坏情况是登录后需要用户从「我的」重新进入
  }
  return code
}

/** 读取待处理的邀请码；没有 / 已损坏返回 `null` */
export function peekPendingInvite(): string | null {
  try {
    return normalizeInviteParam(Taro.getStorageSync(PENDING_INVITE_KEY))
  } catch {
    return null
  }
}

/** 弹层已消费 / 用户关闭后清掉，避免每次回首页都重新弹出 */
export function clearPendingInvite(): void {
  try {
    Taro.removeStorageSync(PENDING_INVITE_KEY)
  } catch {
    // 同上，清理失败不影响主流程
  }
}
