import { describe, expect, test } from 'bun:test'
import { createTabTransition, TAB_SLOT_RPX } from '../src/lib/tab-transition'

const home = 'pages/home/index'
const wish = 'pages/wish/index'
const chat = 'pages/chat/index'
const profile = 'pages/profile/index'

// 控制时间，不依赖真实 timer 或微信运行时；实际路由始终由 onShow 提供。
describe('Tab 过渡意图', () => {
  test('只有显式切换且目标 onShow 到达后才产生动画，首次/重复显示不重播', () => {
    const transition = createTabTransition()
    expect(transition.arrive(home, 0)).toBeNull()
    transition.begin(home, wish, 10)
    expect(transition.read(wish, 10)).toBeNull()
    const motion = transition.arrive(wish, 30)
    expect(motion).toMatchObject({ from: 0, to: TAB_SLOT_RPX, route: wish, startedAt: 30 })
    expect(transition.read(home, 40)).toBeNull()
    expect(transition.read(wish, 40)).toEqual(motion)
    expect(transition.arrive(wish, 50)).toBeNull()
  })

  test('快速反向从当前曲线位置续接，不从上一个逻辑槽位跳起', () => {
    const transition = createTabTransition()
    transition.begin(home, profile, 0)
    const first = transition.arrive(profile, 0)
    expect(first).not.toBeNull()
    transition.begin(profile, wish, 30)
    // easeOutCubic 在半程时到达 87.5%；导航期间原动效继续，不在点击时冻结。
    const next = transition.arrive(wish, 80)
    expect(next?.from).toBeCloseTo(TAB_SLOT_RPX * 4 * 0.875, 4)
    expect(next?.to).toBe(TAB_SLOT_RPX)
    expect(next?.id).not.toBe(first?.id)
    expect(transition.read(profile, 80)).toBeNull()
    expect(transition.read(wish, 240)).toBeNull()
  })

  test('只消费最新意图，旧导航的失败回调不能清掉新意图', () => {
    const transition = createTabTransition()
    const oldId = transition.begin(home, wish, 0)
    transition.begin(home, chat, 10)
    transition.cancel(oldId)
    expect(transition.arrive(chat, 20)?.to).toBeCloseTo(TAB_SLOT_RPX * 3)
  })

  test('失败导航不改变可见状态，也不向后续显示泄漏动效', () => {
    const transition = createTabTransition()
    const id = transition.begin(home, wish, 0)
    transition.cancel(id)
    expect(transition.arrive(wish, 10)).toBeNull()
    expect(transition.read(wish, 10)).toBeNull()
  })

  test('超时或路由不匹配时立即落到实际路由，不排队等待', () => {
    const transition = createTabTransition()
    transition.begin(home, wish, 0)
    expect(transition.arrive(wish, 1000)).toBeNull()
    transition.begin(wish, chat, 1100)
    expect(transition.arrive(profile, 1110)).toBeNull()
    expect(transition.arrive(chat, 1120)).toBeNull()
  })

  test('后台/页面卸载 reset 后，reLaunch 不能沿用旧意图或动画', () => {
    const transition = createTabTransition()
    transition.begin(home, wish, 0)
    transition.arrive(wish, 10)
    transition.begin(wish, chat, 20)
    transition.reset()
    expect(transition.read(wish, 30)).toBeNull()
    expect(transition.arrive(chat, 30)).toBeNull()
    transition.begin(chat, home, 40)
    expect(transition.arrive(home, 50)?.from).toBeCloseTo(TAB_SLOT_RPX * 3)
  })

  test('出物、非 Tab 与同页点击不参与动效，且会废弃旧意图', () => {
    const transition = createTabTransition()
    for (const [from, to] of [
      [home, 'pages/sell/index'],
      ['pages/sell/index', home],
      [home, 'pkg-browse/pages/listing-detail/index'],
      [wish, wish],
    ]) {
      transition.begin(home, profile, 0)
      transition.begin(from ?? '', to ?? '', 10)
      expect(transition.arrive(to ?? '', 20)).toBeNull()
      expect(transition.arrive(profile, 30)).toBeNull()
    }
  })

  // #736：目标页底栏首次挂载时，用「这次从哪来」的当前位置决定胶囊首帧起点，
  // 避免先把胶囊画到终点、再被动画从起点回放（A→B→A→B 回弹）。
  test('首帧种子：挂载早于 arrive 用上一槽起点，晚于 arrive 按当前时刻采样并缩短剩余时长', () => {
    const transition = createTabTransition()
    transition.begin(home, wish, 10)
    // 目标页底栏在 arrive 之前挂载 → 取 pending 的起点槽，剩余整段 160ms
    expect(transition.startX(wish, 10)).toEqual({ id: 1, route: wish, x: 0, remainingMs: 160 })
    expect(transition.startX(home, 10)).toBeNull()
    // 到达后 → 动画时钟从挂载时刻（10ms）起算；40ms 时已走 30ms，剩余 130ms
    transition.arrive(wish, 30)
    const mid = transition.startX(wish, 40)
    expect(mid?.route).toBe(wish)
    expect(mid?.remainingMs).toBe(130)
    expect(mid?.x).toBeCloseTo(TAB_SLOT_RPX * (1 - (1 - 30 / 160) ** 3), 4)
    // 动效窗口（TAB_TRANSITION_MS=160）结束后不再给起点 → 直接落位
    expect(transition.startX(wish, 30 + 160)).toBeNull()
  })

  test('延迟挂载：CSS 计时从底栏挂载时刻起算，arrive 不能把已走的时间丢掉', () => {
    const transition = createTabTransition()
    transition.begin(home, wish, 0)
    const mounted = transition.startX(wish, 100)
    expect(mounted).toEqual({ id: 1, route: wish, x: 0, remainingMs: 160 })
    const motion = transition.arrive(wish, 200)
    // 挂载 100ms 时 CSS 已开始，onShow 200ms 才到：动画时钟必须仍是 100ms。
    expect(motion?.startedAt).toBe(100)
    expect(motion?.from).toBe(0)
    expect(transition.startX(wish, 200)?.remainingMs).toBe(60)
  })

  test('TTL 按底栏实际挂载计时：点击后超过 750ms 才 onShow 也能接上已开始的动画', () => {
    const transition = createTabTransition()
    transition.begin(home, wish, 0)
    // 底栏 700ms 才挂载（点击仍在 750ms 意图窗口内），CSS 已从 0 起跑。
    expect(transition.startX(wish, 700)).toEqual({
      id: 1,
      route: wish,
      x: 0,
      remainingMs: 160,
    })
    // onShow 在 1000ms 才到：按点击时刻已超 750ms，但按挂载时刻只过了 300ms，必须接上。
    const motion = transition.arrive(wish, 1000)
    expect(motion?.startedAt).toBe(700)
    expect(motion?.from).toBe(0)
  })

  test('挂载后二次读取沿用同一视觉时钟，不按点击时刻误判过期', () => {
    const transition = createTabTransition()
    transition.begin(home, wish, 0)
    expect(transition.startX(wish, 700)).toMatchObject({ x: 0, remainingMs: 160 })
    // 800ms 距点击已超 750ms，但距挂载只过 100ms；目标页再次读取仍必须拿到同一段动画。
    expect(transition.startX(wish, 800)).toMatchObject({ x: 0, remainingMs: 60 })
    expect(transition.arrive(wish, 1000)?.startedAt).toBe(700)
  })

  test('首帧种子：无在途切换、目标不符、过期意图都返回 null（直接落位，不回跳）', () => {
    const transition = createTabTransition()
    expect(transition.startX(wish, 0)).toBeNull()
    transition.begin(home, wish, 0)
    expect(transition.startX(profile, 10)).toBeNull()
    expect(transition.startX(wish, 1000)).toBeNull()
  })

  test('首帧种子保留快速反向的半程分数位置，不从整个槽位跳起', () => {
    const transition = createTabTransition()
    transition.begin(home, profile, 0)
    transition.arrive(profile, 0)
    transition.begin(profile, wish, 30)
    // 目标页在 arrive 前挂载：上一段已走 80/160，easeOutCubic = 87.5%。
    expect(transition.startX(wish, 80)?.x).toBeCloseTo(TAB_SLOT_RPX * 4 * 0.875, 4)
    // 即使 arrive 先发生，motion.from 也是同一采样的分数位置；此刻刚开始，剩余整段。
    transition.arrive(wish, 80)
    const started = transition.startX(wish, 80)
    expect(started?.x).toBeCloseTo(TAB_SLOT_RPX * 4 * 0.875, 4)
    expect(started?.remainingMs).toBe(160)
  })

  test('复用实例快速反向：arrive 的快照 from 是上一段当前采样，不从整槽跳起', () => {
    const transition = createTabTransition()
    transition.begin(home, profile, 0)
    transition.arrive(profile, 0)
    transition.begin(profile, wish, 30)
    transition.arrive(wish, 80)
    transition.begin(wish, home, 90)
    const reverse = transition.arrive(home, 120)
    // wish→home 到达时，上一段 profile→wish 已走 40/160；from 必须是半程位置而非整槽。
    const startAt = TAB_SLOT_RPX * 4 * 0.875
    const expected = startAt + (TAB_SLOT_RPX - startAt) * (1 - (1 - 40 / 160) ** 3)
    expect(reverse?.from).toBeCloseTo(expected, 4)
  })
})
