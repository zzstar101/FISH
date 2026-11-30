/**
 * 微信 custom-tab-bar 每页一实例：onShow 广播实际路由，选中态与显隐只认它。
 * #612 的共享状态仅描述装饰动画，不提前改选中项，也不延迟/代理页面栈。
 */
import Taro from '@tarojs/taro'
import {
  createTabTransition,
  sampleTabTransition,
  type TabTransition,
  type TabTransitionStart,
} from './tab-transition'

export const TABBAR_ROUTE_EVENT = 'tabbar:route-changed'

/** 广播负载：实际落到的 route + 本次到达动效（重复显示/无切换时为 null）+ 此刻的胶囊位置。 */
export type TabbarRouteChange = { route: string; motion: TabTransition | null; x: number | null }
const transition = createTabTransition()

export function currentTabRoute(): string {
  if (process.env.TARO_ENV === 'h5' && typeof window !== 'undefined') {
    return window.location.hash.replace(/^#\/?/, '').split('?')[0] ?? ''
  }
  try {
    const pages = Taro.getCurrentPages()
    return pages[pages.length - 1]?.route ?? ''
  } catch {
    return ''
  }
}

/** 仅由底栏点击发起；失败只撤销自己的意图，不触碰任何页面或取数状态。 */
export function switchTabWithTransition(url: string, now = Date.now()): void {
  const id = transition.begin(currentTabRoute(), url.replace(/^\//, ''), now)
  void Taro.switchTab({ url }).catch(() => transition.cancel(id))
}

/**
 * 目标页底栏首次挂载时调用：返回胶囊首帧应处的横坐标（rpx，保留半程的分数位置）、
 * 目标 route 与剩余动效时长；无在途切换时返回 null（胶囊直接落在当前选中槽）。
 */
export function readTabTransitionStart(now = Date.now()): TabTransitionStart | null {
  return transition.startX(currentTabRoute(), now)
}

export function resetTabTransition(): void {
  transition.reset()
}

/** Tab 页每次 onShow 调一次；广播携带实际 route 与到达动效，各实例不再各自重读页面栈。 */
export function notifyTabbarRoute(now = Date.now()): TabTransition | null {
  const route = currentTabRoute()
  const motion = transition.arrive(route, now)
  // x 是广播这一刻胶囊的真实位置：复用实例不能在 onShow 时跳回 motion.from（起点）。
  const change: TabbarRouteChange = {
    route,
    motion,
    x: motion ? sampleTabTransition(motion, now) : null,
  }
  Taro.eventCenter.trigger(TABBAR_ROUTE_EVENT, change)
  return motion
}
