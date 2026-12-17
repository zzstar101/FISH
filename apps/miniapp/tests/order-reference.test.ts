import { expect, mock, test } from 'bun:test'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

let click: () => Promise<void>
const write = mock(async (_options: { data: string }) => {})
const toast = mock(async (_options: { title: string; icon: string }) => {})

mock.module('@tarojs/taro', () => ({ default: { setClipboardData: write, showToast: toast } }))
mock.module('@tarojs/components', () => ({
  View: ({ onClick, children }: { onClick: typeof click; children: ReactNode }) => {
    click = onClick
    return children
  },
  Text: 'span',
}))

const { default: OrderReference } = await import('../src/components/order-reference')

test('只在主动点击时复制当前订单号，失败时提示并允许重试', async () => {
  const id = 'rno_01j0000000e008000000000001'
  expect(renderToStaticMarkup(createElement(OrderReference, { id }))).toContain(id)
  expect(write).not.toHaveBeenCalled()
  write.mockRejectedValueOnce(new Error('denied'))
  await click()
  expect(toast).toHaveBeenCalledWith({ title: '订单号复制失败，请重试', icon: 'none' })
  await click()
  expect(write).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenLastCalledWith({ data: id })
  expect(toast).toHaveBeenCalledTimes(1)
})
