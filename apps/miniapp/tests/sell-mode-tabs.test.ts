import { expect, mock, test } from 'bun:test'

type Element = { props: Record<string, unknown> }
const jsx = (_type: unknown, props: Element['props']): Element => ({ props })
mock.module('react/jsx-runtime', () => ({ jsx, jsxs: jsx }))
mock.module('react/jsx-dev-runtime', () => ({ jsxDEV: jsx }))
mock.module('@tarojs/components', () => ({ Text: 'Text', View: 'View' }))

const { default: SellModeTabs } = await import('../src/pages/sell/mode-tabs')

function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (typeof node !== 'object' || node === null || !('props' in node)) return []
  const element = node as Element
  return [element, ...elements(element.props.children)]
}

function render(
  value: 'sell' | 'rent',
  locked: boolean,
  onChange: (mode: 'sell' | 'rent') => void,
) {
  return elements(SellModeTabs({ value, locked, onChange }))
}

function click(item: Element | undefined) {
  const onClick = item?.props.onClick
  if (typeof onClick !== 'function') throw new Error('Missing onClick')
  onClick()
}

test('出售 / 出租分段渲染并回调选择结果', () => {
  const onChange = mock((_mode: 'sell' | 'rent') => {})
  const items = render('sell', false, onChange).filter(({ props }) =>
    String(props.className).startsWith('sell__mode-item'),
  )

  expect(items).toHaveLength(2)
  expect(items[0]?.props.className).toBe('sell__mode-item is-on')
  expect(items[1]?.props.className).toBe('sell__mode-item')

  click(items[1])
  expect(onChange).toHaveBeenCalledWith('rent')
})

test('提交中锁定的分段不响应切换', () => {
  const onChange = mock((_mode: 'sell' | 'rent') => {})
  const elements = render('rent', true, onChange)

  expect(elements.some(({ props }) => props.className === 'sell__mode is-locked')).toBe(true)

  const items = elements.filter(({ props }) =>
    String(props.className).startsWith('sell__mode-item'),
  )
  click(items[0])
  click(items[1])
  expect(onChange).not.toHaveBeenCalled()
})
