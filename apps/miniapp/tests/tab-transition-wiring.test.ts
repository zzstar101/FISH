import { beforeEach, expect, mock, test } from 'bun:test'
import { TAB_SLOT_RPX, TAB_TRANSITION_MS } from '../src/lib/tab-transition'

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

test('胶囊用常驻节点 + transform 过渡，不再靠 key 重建/关键帧重播（#736）；减少动态效果时直接落位', async () => {
  const app = await Bun.file(new URL('../src/app.scss', import.meta.url)).text()
  const bar = await Bun.file(new URL('../src/custom-tab-bar/index.scss', import.meta.url)).text()
  expect(app).toContain('@keyframes tab-content-enter-a')
  expect(app).toContain('opacity: 0.96')
  expect(app).toContain('prefers-reduced-motion: reduce')
  // 胶囊用 transform 过渡：元素不重建，浏览器从当前计算值续接到新槽位。
  // 时长与状态机的 TAB_TRANSITION_MS 对齐（否则视觉滑完/未滑完与意图窗口不同步）。
  expect(bar).toContain('transition: transform')
  expect(bar).toContain(`transition: transform ${TAB_TRANSITION_MS}ms`)
  expect(bar).toContain('cubic-bezier(0.333333, 1, 0.666667, 1)')
  expect(bar).toContain('prefers-reduced-motion: reduce')
  // 减少动态效果时必须直接落到 active 槽：按槽位类覆盖内联 transform。
  // 槽位坐标从 TAB_SLOT_RPX 推导，防止 SCSS 与状态机各写一套后漂移。
  // 底栏 5 槽：发布动作占第 2 格，chat/profile 分别是第 3/4 格。
  for (const [key, index] of [
    ['home', 0],
    ['wish', 1],
    ['chat', 3],
    ['profile', 4],
  ] as const) {
    expect(bar).toContain(`.tabbar__capsule--${key}`)
    const x = index === 0 ? '0rpx' : `${Number((index * TAB_SLOT_RPX).toFixed(1))}rpx`
    expect(bar).toContain(`translateX(${x}) !important`)
  }
  // 不再有 keyframe 重播 / 起点变量 —— 它们曾让新建节点先画终点、再从起点回放（A→B→A→B）。
  expect(bar).not.toContain('@keyframes tab-capsule-enter')
  expect(bar).not.toContain('var(--tab-capsule-from)')

  // 组件源码：胶囊是常驻节点，绝不因 motion.id 改 key 重建（#736 根因）。
  const component = await Bun.file(
    new URL('../src/custom-tab-bar/index.tsx', import.meta.url),
  ).text()
  expect(component).not.toContain('key={motion')
  expect(component).not.toContain('capsuleMotion')
  expect(component).toMatch(/tabbar__capsule tabbar__capsule--\$\{active\}/)
  expect(component).toContain('readTabTransitionStart')
  // 首帧种子的剩余时长必须进入内联 style，否则半程位置仍按固定 160ms 滑。
  expect(component).toContain('transitionDuration')
  // 同一段动效的广播不能把已消费过首帧种子的实例再拉回起点重播。
  expect(component).toContain('lastMotionIdRef')
  expect(component).toContain('motion.id === lastMotionIdRef.current')
})

// 仓库没有 React 挂载测试基建：生命周期/样式接线以源码契约补充，实际渲染另在开发者工具验证。
test('四页共用显示/卸载接线，内容不靠 key 卸载重建；App 后台使意图失效', async () => {
  const hook = Bun.file(new URL('../src/lib/use-tab-transition.ts', import.meta.url))
  expect(await hook.exists()).toBe(true)
  const source = await hook.text()
  expect(source).toContain('useDidShow(')
  expect(source).toContain('notifyTabbarRoute()')
  expect(source).toContain('useUnload(resetTabTransition)')
  for (const page of ['home', 'wish', 'chat', 'profile']) {
    const content = await Bun.file(
      new URL(`../src/pages/${page}/index.tsx`, import.meta.url),
    ).text()
    expect(content).toContain('useTabTransition()')
    expect(content).toContain('tabContentClass')
    expect(content).not.toContain('key={tabContentClass}')
  }
  const app = await Bun.file(new URL('../src/app.ts', import.meta.url)).text()
  expect(app).toContain('useDidHide(resetTabTransition)')
})
