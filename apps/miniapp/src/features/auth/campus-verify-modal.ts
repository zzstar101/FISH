import type { Me } from '@fish/contracts/auth/user'
import Taro from '@tarojs/taro'
import {
  CAMPUS_VERIFY_PAGE,
  campusVerifyPromptContent,
  isCampusVerificationRequiredError,
  needsCampusVerify,
} from './campus-verify'

/**
 * 弹出「需要校园认证」确认框；用户点击「去认证」时跳转到校园邮箱认证页。
 */
export async function promptCampusVerify(actionLabel: string): Promise<boolean> {
  const modal = campusVerifyPromptContent(actionLabel)
  const result = await Taro.showModal({
    title: modal.title,
    content: modal.content,
    confirmText: modal.confirmText,
    cancelText: modal.cancelText,
  })
  if (result.confirm) {
    await Taro.navigateTo({ url: CAMPUS_VERIFY_PAGE })
    return true
  }
  return false
}

/**
 * 前置门禁：若当前已登录用户未完成校园认证，弹出引导并返回 `false`。
 * 未登录用户返回 `true`（交由各入口自身的登录引导或 401 处理）。
 */
export function guardCampusVerified(
  user: Pick<Me, 'authStatus'> | null | undefined,
  actionLabel: string,
): boolean {
  if (!needsCampusVerify(user)) return true
  void promptCampusVerify(actionLabel)
  return false
}

/**
 * 403 兜底处理：若服务端返回 `CAMPUS_VERIFICATION_REQUIRED`，弹出认证引导并返回 `true`。
 */
export function handleCampusVerificationError(error: unknown, actionLabel: string): boolean {
  if (!isCampusVerificationRequiredError(error)) return false
  void promptCampusVerify(actionLabel)
  return true
}
