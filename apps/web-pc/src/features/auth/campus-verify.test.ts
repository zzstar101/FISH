import { describe, expect, test } from 'bun:test'
import { ApiError } from '../../lib/api-client'
import { isCampusVerificationRequiredError, needsCampusVerify } from './campus-verify'

describe('web-pc campus-verify helper (#797)', () => {
  test('needsCampusVerify 仅对已登录且非 VERIFIED 返回 true', () => {
    expect(needsCampusVerify(null)).toBe(false)
    expect(needsCampusVerify(undefined)).toBe(false)
    expect(needsCampusVerify({ authStatus: 'UNVERIFIED' })).toBe(true)
    expect(needsCampusVerify({ authStatus: 'VERIFIED' })).toBe(false)
  })

  test('isCampusVerificationRequiredError 识别 403 CAMPUS_VERIFICATION_REQUIRED ApiError', () => {
    expect(
      isCampusVerificationRequiredError(
        new ApiError('CAMPUS_VERIFICATION_REQUIRED', 403, '完成校园认证后即可使用该功能'),
      ),
    ).toBe(true)
    expect(
      isCampusVerificationRequiredError(new ApiError('PHONE_REQUIRED', 403, '请先绑定手机号')),
    ).toBe(false)
    expect(
      isCampusVerificationRequiredError(
        new ApiError('CAMPUS_VERIFICATION_REQUIRED', 401, '未登录'),
      ),
    ).toBe(false)
  })
})
