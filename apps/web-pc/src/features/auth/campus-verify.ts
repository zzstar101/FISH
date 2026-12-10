import type { Me } from '@fish/contracts/auth/user'
import { ApiError } from '../../lib/api-client'

/**
 * 是否需要先完成校园认证（#797）。
 * 仅针对已登录且 `authStatus !== 'VERIFIED'` 的用户；未登录由登录引导/401 处理。
 */
export function needsCampusVerify(user: Pick<Me, 'authStatus'> | null | undefined): boolean {
  return Boolean(user && user.authStatus !== 'VERIFIED')
}

/**
 * 403 `CAMPUS_VERIFICATION_REQUIRED`（已登录但未完成校园认证，#797）的形状判定。
 */
export function isCampusVerificationRequiredError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    error.code === 'CAMPUS_VERIFICATION_REQUIRED'
  )
}
