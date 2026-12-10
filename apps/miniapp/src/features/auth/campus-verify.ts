import type { Me } from '@fish/contracts/auth/user'

export const CAMPUS_VERIFY_ACTION = '去进行学生认证'
export const CAMPUS_VERIFY_PAGE = '/pkg-auth/pages/verify/index'

/**
 * 是否需要先完成校园认证（#797）。
 * 仅针对已登录且 `authStatus !== 'VERIFIED'` 的用户；未登录由登录守卫/401 处理。
 */
export function needsCampusVerify(user: Pick<Me, 'authStatus'> | null | undefined): boolean {
  return Boolean(user && user.authStatus !== 'VERIFIED')
}

/**
 * 403 `CAMPUS_VERIFICATION_REQUIRED`（已登录但未完成校园认证，#797）的形状判定。
 * 不直接 `import` `lib/request`，保持 Taro-free 以便在 bun 里直接单测。
 */
export function isCampusVerificationRequiredError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const shaped = error as { code?: unknown; status?: unknown }
  return shaped.code === 'CAMPUS_VERIFICATION_REQUIRED' && shaped.status === 403
}

export function campusVerifyPromptContent(actionLabel: string): {
  title: string
  content: string
  confirmText: string
  cancelText: string
} {
  return {
    title: CAMPUS_VERIFY_ACTION,
    content: `完成广应科校园邮箱认证后即可${actionLabel}。`,
    confirmText: '去认证',
    cancelText: '再逛逛',
  }
}
