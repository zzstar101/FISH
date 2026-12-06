import { describe, expect, test } from 'bun:test'
import { isPhoneRequiredError, needsPhoneBeforePublish } from '../src/features/auth/phone'

describe('needsPhoneBeforePublish', () => {
  test('新建：未绑定 / 未知都要先绑', () => {
    expect(needsPhoneBeforePublish({ phoneBound: false, editing: false })).toBe(true)
    expect(needsPhoneBeforePublish({ phoneBound: undefined, editing: false })).toBe(true)
  })

  test('新建：已绑定放行', () => {
    expect(needsPhoneBeforePublish({ phoneBound: true, editing: false })).toBe(false)
  })

  test('编辑已有商品不挡（服务端 PATCH 不要求手机号）', () => {
    expect(needsPhoneBeforePublish({ phoneBound: false, editing: true })).toBe(false)
  })
})

describe('isPhoneRequiredError', () => {
  test('只认 403 + PHONE_REQUIRED', () => {
    expect(isPhoneRequiredError({ code: 'PHONE_REQUIRED', status: 403, message: 'x' })).toBe(true)
    expect(isPhoneRequiredError({ code: 'PHONE_REQUIRED', status: 400 })).toBe(false)
    expect(isPhoneRequiredError({ code: 'FORBIDDEN', status: 403 })).toBe(false)
    expect(isPhoneRequiredError(new Error('PHONE_REQUIRED'))).toBe(false)
    expect(isPhoneRequiredError(null)).toBe(false)
  })
})
