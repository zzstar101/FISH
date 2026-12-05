import { beforeEach, expect, mock, test } from 'bun:test'
import type { RentalCard, RentalSort } from '@fish/contracts/rentals/schema'

type Listener = (...args: unknown[]) => void
const eventListeners = new Map<string, Set<Listener>>()

let hookIndex = 0
const slots: unknown[] = []
const effectRecords = new Map<number, { deps: unknown[] | undefined; cleanup?: () => void }>()
const pendingEffects: Array<() => void> = []
let didShowCb: () => void = () => {}
let didHideCb: () => void = () => {}

function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
  if (!prev || !next) return true
  if (prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true
  }
  return false
}

mock.module('react', () => ({
  useState: <T>(initial: T) => {
    const index = hookIndex++
    if (!(index in slots)) slots[index] = initial
    return [
      slots[index] as T,
      (value: T | ((previous: T) => T)) => {
        slots[index] =
          typeof value === 'function' ? (value as (previous: T) => T)(slots[index] as T) : value
      },
    ] as const
  },
  useRef: <T>(initial: T) => {
    const index = hookIndex++
    if (!(index in slots)) slots[index] = { current: initial }
    return slots[index] as { current: T }
  },
  useCallback: <T>(fn: T, _deps?: unknown[]) => fn,
  useMemo: <T>(factory: () => T, deps?: unknown[]) => {
    const index = hookIndex++
    const prev = slots[index] as { value: T; deps: unknown[] | undefined } | undefined
    if (!prev || depsChanged(prev.deps, deps)) {
      const value = factory()
      slots[index] = { value, deps }
      return value
    }
    return prev.value
  },
  useEffect: (effect: () => unknown, deps?: unknown[]) => {
    const index = hookIndex++
    const prev = effectRecords.get(index)
    if (!prev || depsChanged(prev.deps, deps)) {
      pendingEffects.push(() => {
        prev?.cleanup?.()
        const cleanup = effect()
        effectRecords.set(index, {
          deps,
          cleanup: typeof cleanup === 'function' ? (cleanup as () => void) : undefined,
        })
      })
    }
  },
}))

const showToast = mock(async (_options: { title: string; icon: string }) => {})
const navigateTo = mock(async (_options: { url: string }) => {})

mock.module('@tarojs/taro', () => ({
  default: {
    showToast,
    navigateTo,
    eventCenter: {
      on: (event: string, fn: Listener) => {
        const set = eventListeners.get(event) ?? new Set()
        set.add(fn)
        eventListeners.set(event, set)
      },
      off: (event: string, fn: Listener) => {
        eventListeners.get(event)?.delete(fn)
      },
      trigger: (event: string, ...args: unknown[]) => {
        for (const fn of eventListeners.get(event) ?? []) {
          fn(...args)
        }
      },
    },
  },
  useDidShow: (cb: () => void) => {
    didShowCb = cb
  },
  useDidHide: (cb: () => void) => {
    didHideCb = cb
  },
}))

type FeedRequest = {
  args: { keyword?: string; sort?: RentalSort; days?: number; cursor?: string }
  batches: number
  resolve: (value: { items: RentalCard[]; nextCursor: string | null }) => void
  reject: (reason?: unknown) => void
}

const requests: FeedRequest[] = []
let autoResolveItems: RentalCard[] | null = null

const card = (id: string, title = '佳能 R50 微单相机'): RentalCard => ({
  id,
  listingNo: '100000000001',
  title,
  dailyPriceCents: 6800,
  depositCents: 0,
  category: 'DIGITAL',
  condition: 'LIKE_NEW',
  status: 'ACTIVE',
  minDays: 1,
  maxDays: 14,
  coverUrl: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  owner: {
    id: 'usr_owner_1',
    nickname: '出租人',
    avatarUrl: null,
    authStatus: 'VERIFIED',
  },
  nextAvailableDate: '2026-12-02',
})

mock.module('@/features/rental/api', () => ({
  RENTAL_LISTING_STATUS_CHANGED: 'rental:listing-status-changed',
  fetchRentalFeed: (args: FeedRequest['args'] = {}, batches = 1) => {
    if (autoResolveItems !== null) {
      requests.push({
        args,
        batches,
        resolve: () => {},
        reject: () => {},
      })
      return Promise.resolve({ items: autoResolveItems, nextCursor: null })
    }
    return new Promise<{ items: RentalCard[]; nextCursor: string | null }>((resolve, reject) => {
      requests.push({ args, batches, resolve, reject })
    })
  },
}))

const { useHomeRental } = await import('../src/pages/home/use-home-rental')
const { RENTAL_LISTING_STATUS_CHANGED } = await import('@/features/rental/api')

function renderController(active: boolean) {
  hookIndex = 0
  pendingEffects.length = 0
  // biome-ignore lint/correctness/useHookAtTopLevel: 单测模拟 React Hook 环境驱动控制器
  const result = useHomeRental({ active })
  while (pendingEffects.length > 0) {
    const fn = pendingEffects.shift()
    fn?.()
  }
  return result
}

function unmountController() {
  for (const record of effectRecords.values()) {
    record.cleanup?.()
  }
  effectRecords.clear()
}

async function flushMicrotasks() {
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  unmountController()
  slots.length = 0
  hookIndex = 0
  pendingEffects.length = 0
  eventListeners.clear()
  requests.length = 0
  autoResolveItems = null
  showToast.mockClear()
  navigateTo.mockClear()
  didShowCb = () => {}
  didHideCb = () => {}
})

test('首次切入 RENTAL 与身份重置后重切首帧必须处于骨架态，不闪空态', async () => {
  // 先挂在 IDLE 频道，不发请求
  renderController(false)
  expect(requests).toHaveLength(0)

  // 切入 RENTAL：首帧在 fetch 返回前即必须 loading=true 且 heroItem=null
  let ctrl = renderController(true)
  expect(ctrl.loading).toBe(true)
  expect(ctrl.heroItem).toBeNull()
  expect(requests).toHaveLength(1)

  requests[0].resolve({ items: [card('r1'), card('r2')], nextCursor: null })
  await flushMicrotasks()

  ctrl = renderController(true)
  expect(ctrl.loading).toBe(false)
  expect(ctrl.heroItem?.id).toBe('r1')
  expect(ctrl.gridItems.map((i) => i.id)).toEqual(['r2'])

  // 切回 IDLE 后触发身份重置，再切回 RENTAL 时首帧同样不得闪空态
  ctrl = renderController(false)
  ctrl.resetForIdentityChange()
  ctrl = renderController(true)
  expect(ctrl.loading).toBe(true)
  expect(ctrl.heroItem).toBeNull()
  expect(requests).toHaveLength(2)
})

test('后台隐藏时收到发布/上下架变更只记 stale，回到前台 useDidShow 才静默刷新', async () => {
  autoResolveItems = [card('r1')]
  renderController(true)
  await flushMicrotasks()
  renderController(true)
  expect(requests).toHaveLength(1)

  // 前往发布页前页面进入隐藏态
  didHideCb()
  const set = eventListeners.get(RENTAL_LISTING_STATUS_CHANGED)
  for (const fn of set ?? []) {
    fn('r2', 'ACTIVE')
  }
  // 后台不立刻发起请求
  expect(requests).toHaveLength(1)

  // 发布完成返回首页触发 useDidShow → 立即静默刷新
  didShowCb()
  await flushMicrotasks()
  expect(requests).toHaveLength(2)
})

test('同一帧连续切换排序与起租天数时同步携带最新组合条件，且重复点选已选中项不发重复请求', async () => {
  autoResolveItems = [card('r1')]
  let ctrl = renderController(true)
  await flushMicrotasks()
  ctrl = renderController(true)
  requests.length = 0

  ctrl.setSort('priceAsc')
  ctrl.setDays(3)
  await flushMicrotasks()

  expect(requests).toHaveLength(2)
  expect(requests[1].args).toEqual({
    keyword: undefined,
    sort: 'priceAsc',
    days: 3,
  })

  ctrl = renderController(true)
  requests.length = 0
  ctrl.setSort('priceAsc')
  expect(requests).toHaveLength(0)
})

test('切回闲置会关闭租赁浮层并保留已应用关键词', async () => {
  autoResolveItems = [card('r1')]
  let ctrl = renderController(true)
  await flushMicrotasks()
  ctrl = renderController(true)

  expect(ctrl.toggleSearch()).toBe(true)
  ctrl = renderController(true)
  expect(ctrl.searchOpen).toBe(true)
  expect(ctrl.searchFocus).toBe(true)

  // 主动收起空搜索框
  expect(ctrl.toggleSearch()).toBe(false)
  ctrl = renderController(true)
  expect(ctrl.searchOpen).toBe(false)
  expect(ctrl.searchFocus).toBe(false)

  ctrl.toggleSearch()
  ctrl = renderController(true)
  ctrl.submitSearch('相机')
  ctrl.setKeyword('未提交的输入')
  ctrl.toggleFilter()
  ctrl.closePanels()
  ctrl = renderController(false)
  expect(ctrl.appliedKeyword).toBe('相机')
  expect(ctrl.keyword).toBe('相机')
  expect(ctrl.searchOpen).toBe(false)
  expect(ctrl.searchFocus).toBe(false)
  expect(ctrl.filterOpen).toBe(false)

  ctrl = renderController(true)
  expect(ctrl.searchOpen).toBe(false)
  ctrl.clearSearch()
  ctrl = renderController(true)
  expect(ctrl.appliedKeyword).toBe('')
})

test('组件卸载作废在途请求，拒绝后不会误弹错误 Toast', async () => {
  renderController(true)
  expect(requests).toHaveLength(1)

  unmountController()
  requests[0].reject(new Error('network down'))
  await flushMicrotasks()

  expect(showToast).not.toHaveBeenCalled()
})
