import { beforeEach, expect, mock, test } from 'bun:test'
import { TAB_SLOT_RPX } from '../src/lib/tab-transition'

let route = 'pages/home/index'
const calls: string[] = []
let lastChange: {
  route?: string
  motion?: { from: number; to: number; startedAt: number } | null
  x?: number | null
} | null = null
let failNavigation = false
mock.module('@tarojs/taro', () => ({
  default: {
    getCurrentPages: () => [{ route }],
    eventCenter: {
      trigger: (event: string, change?: { route?: string }) => {
        calls.push(change?.route ? `${event}:${change.route}` : event)
        lastChange = change ?? null
      },
    },
    switchTab: ({ url }: { url: string }) => {
      calls.push(url)
      return failNavigation ? Promise.reject(new Error('navigation failed')) : Promise.resolve()
    },
  },
}))
const sync = await import('../src/lib/tabbar-sync')

beforeEach(() => {
  calls.length = 0
  lastChange = null
  route = 'pages/home/index'
  failNavigation = false
  sync.resetTabTransition?.()
})

test('点击同步调用原生导航，不抢改高光；目标显示才广播并启动动效', () => {
  expect(typeof sync.switchTabWithTransition).toBe('function')
  sync.switchTabWithTransition('/pages/wish/index', 0)
  expect(calls).toEqual(['/pages/wish/index'])
  // 目标页挂载时栈顶已是 wish：arrive 前也能拿到上一槽起点（home 的 0rpx）。
  route = 'pages/wish/index'
  expect(sync.readTabTransitionStart(10)).toEqual({
    id: 1,
    route: 'pages/wish/index',
    x: 0,
    remainingMs: 160,
  })
  expect(sync.notifyTabbarRoute(20)).toMatchObject({ from: 0, to: TAB_SLOT_RPX })
  // 广播必须携带实际 route 与动效快照（复用实例据此取首帧起点，不依赖隐藏 WebView 上一帧）。
  expect(calls).toEqual(['/pages/wish/index', `${sync.TABBAR_ROUTE_EVENT}:pages/wish/index`])
  expect(lastChange?.motion).toMatchObject({ from: 0, to: TAB_SLOT_RPX })
  // 广播位置 = 广播时刻的采样位置（挂载 10ms 起算，20ms 时已走 10ms），不是固定起点。
  expect(lastChange?.x).toBeCloseTo(TAB_SLOT_RPX * (1 - (1 - 10 / 160) ** 3), 4)
  // 到达后 40ms 才挂载：只剩余 110ms（挂载 10ms 已开始计时），不能又按固定 160ms 跑一遍。
  expect(sync.readTabTransitionStart(60)?.remainingMs).toBe(110)
})

test('onShow 晚于底栏挂载时，广播位置取当前采样，不把胶囊拉回起点', () => {
  sync.switchTabWithTransition('/pages/wish/index', 0)
  route = 'pages/wish/index'
  // 底栏 100ms 才挂载：CSS 从 0 起跑；200ms 才 onShow，广播必须是 100ms 时的位置。
  expect(sync.readTabTransitionStart(100)).toMatchObject({ x: 0, remainingMs: 160 })
  sync.notifyTabbarRoute(200)
  expect(lastChange?.motion).toMatchObject({ from: 0, to: TAB_SLOT_RPX, startedAt: 100 })
  expect(lastChange?.x).toBeCloseTo(TAB_SLOT_RPX * (1 - (1 - 100 / 160) ** 3), 4)
})

test('平台拒绝导航后，后续程序化进入不重播已失败意图', async () => {
  expect(typeof sync.switchTabWithTransition).toBe('function')
  failNavigation = true
  sync.switchTabWithTransition('/pages/wish/index', 0)
  await Promise.resolve()
  route = 'pages/wish/index'
  expect(sync.notifyTabbarRoute(10)).toBeNull()
})

test('出物仍走相同 switchTab，且不触发动效', () => {
  expect(typeof sync.switchTabWithTransition).toBe('function')
  sync.switchTabWithTransition('/pages/sell/index', 0)
  expect(calls).toEqual(['/pages/sell/index'])
  route = 'pages/sell/index'
  expect(sync.notifyTabbarRoute(10)).toBeNull()
})
