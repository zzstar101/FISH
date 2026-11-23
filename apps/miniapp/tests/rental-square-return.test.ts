import { beforeEach, expect, mock, test } from 'bun:test'
import type { RentalCard } from '@fish/contracts/rentals/schema'

let hookIndex = 0
const slots: unknown[] = []
let didShow = () => {}
let pullDownRefresh = async () => {}
const showToast = mock(async (_options: { title: string; icon: string }) => {})
const stopPullDownRefresh = mock(async () => {})
const navigateTo = mock(async (_options: { url: string }) => {})
const requests: Array<{ keyword?: string; cursor?: string; batches: number }> = []
let pendingRefresh: Promise<void> | undefined
let emptyFeed = false

mock.module('react', () => ({
  useState: <T>(initial: T) => {
    const index = hookIndex++
    if (!(index in slots)) slots[index] = initial
    return [
      slots[index],
      (value: T | ((previous: T) => T)) => {
        slots[index] =
          typeof value === 'function' ? (value as (previous: T) => T)(slots[index] as T) : value
      },
    ]
  },
  useRef: <T>(initial: T) => {
    const index = hookIndex++
    slots[index] ??= { current: initial }
    return slots[index]
  },
  useCallback: <T>(callback: T) => callback,
  useEffect: () => {},
}))

mock.module('@tarojs/taro', () => ({
  default: { navigateTo, showToast, stopPullDownRefresh },
  useDidShow: (callback: () => void) => {
    didShow = callback
  },
  usePageScroll: () => {},
  usePullDownRefresh: (callback: () => Promise<void>) => {
    pullDownRefresh = callback
  },
}))
mock.module('@tarojs/components', () => ({
  Button: 'Button',
  Image: 'Image',
  Input: 'Input',
  ScrollView: 'ScrollView',
  Text: 'Text',
  View: 'View',
}))
mock.module('@/components/back-top', () => ({ default: 'BackTop', BACK_TOP_THRESHOLD: 500 }))
mock.module('@/components/load-error', () => ({ default: 'LoadError' }))
mock.module('@/components/top-bar', () => ({ default: 'TopBar' }))
mock.module('@/features/rental/flag', () => ({ RENTAL_ENTRY_ENABLED: true }))

const card: RentalCard = {
  id: 'lst_01j00000000000000000000001',
  listingType: 'RENTAL',
  title: '相机',
  status: 'ACTIVE',
  category: 'DIGITAL',
  condition: 'GOOD',
  dailyPriceCents: 100,
  depositCents: 0,
  minDays: 1,
  maxDays: 2,
  coverUrl: null,
  owner: {
    id: 'usr_01j00000000000000000000001',
    nickname: '出租人',
    avatarUrl: null,
    authStatus: 'VERIFIED',
  },
  nextAvailableDate: null,
}
mock.module('@/features/rental/api', () => ({
  RENTAL_LISTING_STATUS_CHANGED: 'rental-status-changed',
  fetchRentalFeed: async (args: { keyword?: string; cursor?: string }, batches = 1) => {
    requests.push({ ...args, batches })
    if (pendingRefresh) await pendingRefresh
    if (emptyFeed) return { items: [], nextCursor: null }
    const offset = Number(args.cursor ?? 0)
    return {
      items: Array.from({ length: batches }, (_, index) => ({
        ...card,
        id: `${card.id}-${offset + index}`,
      })),
      nextCursor: String(offset + batches),
    }
  },
}))

type Element = { props: Record<string, unknown> }
const jsx = (_type: unknown, props: Element['props']): Element => ({ props })
mock.module('react/jsx-runtime', () => ({ jsx, jsxs: jsx }))
mock.module('react/jsx-dev-runtime', () => ({ jsxDEV: jsx }))

const { default: RentalSquarePage } = await import('../src/pkg-rental/pages/rental-square/index')

function render() {
  hookIndex = 0
  return RentalSquarePage()
}

function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (typeof node !== 'object' || node === null || !('props' in node)) return []
  const element = node as Element
  return [element, ...elements(element.props.children)]
}

function handler(className: string, event: string) {
  const callback = elements(render()).find(({ props }) => props.className === className)?.props[
    event
  ]
  if (typeof callback !== 'function') throw new Error(`Missing ${event} on ${className}`)
  return callback
}

beforeEach(() => {
  slots.length = 0
  requests.length = 0
  pendingRefresh = undefined
  emptyFeed = false
  navigateTo.mockClear()
  showToast.mockClear()
  stopPullDownRefresh.mockClear()
})

test('从发布后的详情返回，按已提交的关键词保留已加载的两批商品', async () => {
  handler('rs__search-input', 'onInput')({ detail: { value: '相机' } })
  await handler('rs__search-submit', 'onClick')()
  await handler('rs__load-more', 'onClick')()
  expect(requests[1]).toEqual({ keyword: '相机', cursor: '1', batches: 1 })

  handler('rs__search-input', 'onInput')({ detail: { value: '手机' } })
  await handler('rs__fab', 'onClick')()
  expect(navigateTo).toHaveBeenCalledWith({ url: '/pkg-rental/pages/rental-publish/index' })

  // 发布页已被新商品详情替换，返回时广场只会收到页面显示回调。
  const refresh = Promise.withResolvers<void>()
  pendingRefresh = refresh.promise
  render()
  didShow()

  expect(requests.at(-1)).toEqual({ keyword: '相机', batches: 2 })
  const duringRefresh = elements(render())
  expect(duringRefresh.filter(({ props }) => props.className === 'rs__card')).toHaveLength(2)
  expect(
    duringRefresh.find(({ props }) => props.className === 'rs__load-more')?.props,
  ).toMatchObject({ loading: true, disabled: true })

  refresh.reject(new Error('请求失败'))
  pendingRefresh = undefined
  await Bun.sleep(0)
  expect(showToast).toHaveBeenCalledWith({ title: '刷新失败，请重试', icon: 'none' })
  const afterRefresh = elements(render())
  expect(afterRefresh.filter(({ props }) => props.className === 'rs__card')).toHaveLength(2)
  expect(
    afterRefresh.find(({ props }) => props.className === 'rs__load-more')?.props,
  ).toMatchObject({ loading: false, disabled: false })
  await pullDownRefresh()
  expect(requests.at(-1)).toEqual({ keyword: '相机', batches: 2 })
  expect(stopPullDownRefresh).toHaveBeenCalledTimes(1)
  const afterRetry = elements(render())
  expect(afterRetry.filter(({ props }) => props.className === 'rs__card')).toHaveLength(2)
  expect(afterRetry.find(({ props }) => props.className === 'rs__search-input')?.props.value).toBe(
    '手机',
  )
})

test('空列表返回刷新失败，显示错误并可按已提交的关键词重试', async () => {
  emptyFeed = true
  handler('rs__search-input', 'onInput')({ detail: { value: '相机' } })
  await handler('rs__search-submit', 'onClick')()
  expect(elements(render()).some(({ props }) => props.className === 'rs__empty')).toBe(true)

  handler('rs__search-input', 'onInput')({ detail: { value: '手机' } })
  const refresh = Promise.withResolvers<void>()
  pendingRefresh = refresh.promise
  render()
  didShow()
  expect(elements(render()).some(({ props }) => props.className === 'rs__skeleton')).toBe(true)

  refresh.reject(new Error('请求失败'))
  pendingRefresh = undefined
  await Bun.sleep(0)
  const retry = elements(render()).find(({ props }) => typeof props.onRetry === 'function')?.props
    .onRetry
  if (typeof retry !== 'function') throw new Error('未显示重试按钮')

  emptyFeed = false
  retry()
  await Bun.sleep(0)
  expect(requests.at(-1)).toEqual({ keyword: '相机', batches: 1 })
  expect(elements(render()).some(({ props }) => props.className === 'rs__card')).toBe(true)
})
