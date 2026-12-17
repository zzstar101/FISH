import { expect, mock, test } from 'bun:test'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

mock.module('@tarojs/components', () => ({
  View: ({ className, children }: { className?: string; children?: ReactNode }) =>
    createElement('div', { className }, children),
  Text: 'span',
  Image: () => null,
  Input: ({ value, focus }: { value: string; focus: boolean }): ReactNode =>
    createElement('input', { defaultValue: value, autoFocus: focus }),
}))

const { default: BuyerVerification } = await import(
  '../src/pkg-trade/pages/transaction-meetup/buyer-verification'
)

function render(code: string | null, error = '') {
  return renderToStaticMarkup(
    createElement(BuyerVerification, {
      title: '降噪耳机',
      amount: '¥680',
      code,
      error,
      canSubmit: code?.length === 6,
      onScan: () => {},
      onChange: () => {},
      onSubmit: () => {},
    }),
  )
}

test('待面交默认只展示扫码和手动入口，不挂载键盘与收货按钮', () => {
  const html = render(null)
  expect(html).toContain('扫卖家交易码')
  expect(html).toContain('手动输入交易码')
  expect(html).not.toContain('<input')
  expect(html).not.toContain('验证并确认收货')
})

test('手动输入弹层直接核对本单，空串也要挂载并聚焦输入框', () => {
  const html = render('')
  expect(html).toContain('降噪耳机')
  expect(html).toContain('¥680')
  expect(html).toContain('autofocus')
  expect(html).toContain('验证并确认收货')
  expect(html.match(/trade-code-input__cell/g)).toHaveLength(6)
})

test('扫码失败不强制弹手输，手动核验失败则保留含前导零的交易码和错误', () => {
  const scan = render(null, '扫码验证失败')
  expect(scan).toContain('扫码验证失败')
  expect(scan).not.toContain('<input')
  const manual = render('012345', '请核对交易码')
  expect(manual).toContain('value="012345"')
  expect(manual.match(/请核对交易码/g)).toHaveLength(1)
})
