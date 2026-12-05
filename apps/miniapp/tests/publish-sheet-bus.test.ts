import { beforeEach, describe, expect, mock, test } from 'bun:test'

type Listener = (payload?: unknown) => void
const listeners = new Map<string, Set<Listener>>()

mock.module('@tarojs/taro', () => ({
  default: {
    eventCenter: {
      on: (event: string, fn: Listener) => {
        const set = listeners.get(event) ?? new Set()
        set.add(fn)
        listeners.set(event, set)
      },
      off: (event: string, fn: Listener) => {
        listeners.get(event)?.delete(fn)
      },
      trigger: (event: string, payload?: unknown) => {
        for (const fn of listeners.get(event) ?? []) {
          fn(payload)
        }
      },
    },
  },
}))

const { PUBLISH_SHEET_EVENT, requestPublishSheet, shouldAcceptPublishSheet } = await import(
  '../src/lib/publish-sheet-bus'
)

beforeEach(() => {
  listeners.clear()
})

describe('publish-sheet-bus', () => {
  test('有活跃订阅方消费时返回 true，无消费方时返回 false', () => {
    expect(requestPublishSheet()).toBe(false)

    const handler = (req?: { handled: boolean }) => {
      if (req) req.handled = true
    }
    listeners.set(PUBLISH_SHEET_EVENT, new Set([handler as Listener]))
    expect(requestPublishSheet()).toBe(true)
  })

  test('shouldAcceptPublishSheet 隔离后台重挂载的其它 Tab 页', () => {
    // 后台页面重挂载时虽初始化态可能尝试为可见，但当前栈顶路由是 home，必须拒绝 wish/chat/profile
    expect(
      shouldAcceptPublishSheet({
        route: 'pages/wish/index',
        activeRoute: 'pages/home/index',
        visible: true,
      }),
    ).toBe(false)

    // 命中当前栈顶页且本身可见时才允许响应
    expect(
      shouldAcceptPublishSheet({
        route: '/pages/home/index',
        activeRoute: 'pages/home/index',
        visible: true,
      }),
    ).toBe(true)

    // 同一页面已进入隐藏态时拒绝
    expect(
      shouldAcceptPublishSheet({
        route: 'pages/home/index',
        activeRoute: 'pages/home/index',
        visible: false,
      }),
    ).toBe(false)

    // 无法读取栈顶路由时退回组件可见态判断
    expect(
      shouldAcceptPublishSheet({
        route: 'pages/home/index',
        activeRoute: '',
        visible: true,
      }),
    ).toBe(true)
  })
})
