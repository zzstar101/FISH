import { describe, expect, mock, test } from 'bun:test'
import { ACCOUNT_DELETION_CONFIRMATION_PHRASE } from '@fish/contracts/account-deletion/schema'
import { CAMPUS_EMAIL_DOMAIN, CampusEmailSchema } from '@fish/contracts/auth/verification'
import { disputeFieldErrors } from '../src/features/disputes/form'
import { campusAddress } from '../src/features/verify/address'

mock.module('@tarojs/taro', () => ({ default: {} }))
const { confirmPhraseMismatch, isConfirmPhrase } = await import(
  '../src/pkg-auth/pages/account-deletion/view'
)

describe('校园邮箱填写', () => {
  test('只补全前缀，粘贴完整地址时不重复拼接', () => {
    const address = `student${CAMPUS_EMAIL_DOMAIN}`
    expect(campusAddress(' student ')).toBe(address)
    expect(campusAddress(` ${address} `)).toBe(address)
    expect(campusAddress('  ')).toBe('')
    expect(CampusEmailSchema.safeParse(campusAddress('student')).success).toBe(true)
  })

  test('不把外校或非法地址改写成可发送的校园邮箱', () => {
    for (const value of ['abc@other.edu', 'a@@campus', 'ab c', '@']) {
      expect(CampusEmailSchema.safeParse(campusAddress(value)).success).toBe(false)
    }
  })
})

describe('交易与租赁争议的就地提示', () => {
  test('缺少类型只提示类型，选择其他时才要求写具体说明', () => {
    expect(disputeFieldErrors(null, '说明')).toEqual({ type: '请选择争议类型' })
    expect(disputeFieldErrors('OTHER', '  \n')).toEqual({
      detail: '选择「其他」时，请说明发生了什么',
    })
    expect(disputeFieldErrors('OTHER', '对方拒绝沟通')).toEqual({})
  })

  test('两类订单的明确争议类型都允许空说明', () => {
    expect(disputeFieldErrors('ITEM_MISMATCH', '')).toEqual({})
    expect(disputeFieldErrors('DEPOSIT_DISPUTE', '')).toEqual({})
  })
})

test('注销确认词：输入中不误报，完整匹配才能提交', () => {
  const phrase = ACCOUNT_DELETION_CONFIRMATION_PHRASE
  for (const prefix of ['', phrase.slice(0, 2)]) {
    expect(confirmPhraseMismatch(prefix)).toBe(false)
    expect(isConfirmPhrase(prefix)).toBe(false)
  }
  expect(confirmPhraseMismatch(` ${phrase} `)).toBe(false)
  expect(isConfirmPhrase(phrase)).toBe(true)
  expect(confirmPhraseMismatch(`${phrase}！`)).toBe(true)
  expect(isConfirmPhrase(`${phrase}！`)).toBe(false)
})
