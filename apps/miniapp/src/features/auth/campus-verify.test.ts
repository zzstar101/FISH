import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  campusVerifyPromptContent,
  isCampusVerificationRequiredError,
  needsCampusVerify,
} from './campus-verify'

describe('campus-verify helper (#797)', () => {
  test('needsCampusVerify 仅对已登录且非 VERIFIED 返回 true', () => {
    assert.equal(needsCampusVerify(null), false)
    assert.equal(needsCampusVerify(undefined), false)
    assert.equal(needsCampusVerify({ authStatus: 'UNVERIFIED' }), true)
    assert.equal(needsCampusVerify({ authStatus: 'VERIFIED' }), false)
  })

  test('isCampusVerificationRequiredError 识别 403 CAMPUS_VERIFICATION_REQUIRED', () => {
    assert.equal(
      isCampusVerificationRequiredError({ status: 403, code: 'CAMPUS_VERIFICATION_REQUIRED' }),
      true,
    )
    assert.equal(isCampusVerificationRequiredError({ status: 403, code: 'PHONE_REQUIRED' }), false)
    assert.equal(
      isCampusVerificationRequiredError({ status: 401, code: 'CAMPUS_VERIFICATION_REQUIRED' }),
      false,
    )
    assert.equal(isCampusVerificationRequiredError(null), false)
  })

  test('campusVerifyPromptContent 包含操作名称', () => {
    const prompt = campusVerifyPromptContent('与卖家聊一聊')
    assert.equal(prompt.title, '去进行学生认证')
    assert.ok(prompt.content.includes('与卖家聊一聊'))
    assert.equal(prompt.confirmText, '去认证')
  })
})
