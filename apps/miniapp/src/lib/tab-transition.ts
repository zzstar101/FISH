/** Decorative motion only: page selection always comes from the actual onShow route. */
export const TAB_TRANSITION_MS = 160
export const TAB_SLOT_RPX = 130.8
const INTENT_TTL_MS = 750

export type TabTransition = {
  id: number
  route: string
  from: number
  to: number
  startedAt: number
}

/** 目标页底栏首次挂载时的胶囊首帧：从哪来、此刻在哪、这段动效还剩多久。 */
export type TabTransitionStart = {
  id: number
  route: string
  x: number
  remainingMs: number
}

type Intent = {
  id: number
  from: string
  to: string
  at: number
  /** 目标页底栏实际挂载（CSS 开始计时）的时刻与起点；未挂载前为 undefined。 */
  visualAt?: number
  visualX?: number
}

function position(route: string): number | undefined {
  switch (route) {
    case 'pages/home/index':
      return 0
    case 'pages/wish/index':
      return TAB_SLOT_RPX
    case 'pages/chat/index':
      return TAB_SLOT_RPX * 3
    case 'pages/profile/index':
      return TAB_SLOT_RPX * 4
    default:
      return undefined
  }
}

/** 在 `now` 时刻采样一条正在进行的动效位置（easeOutCubic，对应 CSS 的 cubic-bezier(1/3,1,2/3,1)）。 */
export function sampleTabTransition(motion: TabTransition, now: number): number {
  const progress = Math.max(0, Math.min(1, (now - motion.startedAt) / TAB_TRANSITION_MS))
  return motion.from + (motion.to - motion.from) * (1 - (1 - progress) ** 3)
}

export function createTabTransition() {
  let sequence = 0
  let pending: Intent | null = null
  let motion: TabTransition | null = null

  return {
    begin(from: string, to: string, now: number): number {
      const id = ++sequence
      pending =
        from !== to && position(from) !== undefined && position(to) !== undefined
          ? { id, from, to, at: now }
          : null
      return id
    },
    arrive(route: string, now: number): TabTransition | null {
      const intent = pending
      pending = null
      const previous = motion
      motion = null
      if (!intent || intent.to !== route) {
        return null
      }
      const to = position(route)
      let from = intent.visualX ?? position(intent.from)
      if (from === undefined || to === undefined) return null
      // TTL 必须按「真正开始绘制」计时：底栏挂载早、onShow 晚时不能用点击时刻误判过期。
      const since = intent.visualAt ?? intent.at
      if (now - since > INTENT_TTL_MS || now < intent.at) return null
      // 底栏已经挂载过：动画时钟从挂载时刻起算，而不是从页面 onShow 起算。
      if (intent.visualX === undefined && previous?.route === intent.from) {
        // Sample at arrival, not at click time: the previous visual keeps moving during navigation.
        from = sampleTabTransition(previous, now)
      }
      motion = { id: intent.id, route, from, to, startedAt: intent.visualAt ?? now }
      return motion
    },
    read(route: string, now: number): TabTransition | null {
      return motion?.route === route &&
        now >= motion.startedAt &&
        now - motion.startedAt < TAB_TRANSITION_MS
        ? motion
        : null
    },
    /**
     * 首帧种子（#736）：目标页底栏首次挂载时，返回胶囊此刻应处的横坐标（rpx）、目标 route
     * 与剩余时长，避免先把胶囊画到终点再往回跳、也避免用固定 160ms 走完只剩一半的路。
     * 挂载可能早于或晚于 onShow 的 arrive：未到达时看 pending，若上一段动效仍在走则按当前
     * 时刻采样（保留半程的分数位置）；已到达时采样 motion。窗口外或非本次目标返回 null。
     */
    startX(route: string, now: number): TabTransitionStart | null {
      if (
        pending &&
        pending.to === route &&
        now >= pending.at &&
        now - (pending.visualAt ?? pending.at) <= INTENT_TTL_MS
      ) {
        const from =
          motion && motion.route === pending.from
            ? sampleTabTransition(motion, now)
            : position(pending.from)
        if (from === undefined) return null
        // 第一次被目标页底栏读取 = 胶囊真正开始绘制/计时；arrive 复用同一时钟，避免两套时间线。
        if (pending.visualAt === undefined) {
          pending.visualAt = now
          pending.visualX = from
        }
        const visualAt = pending.visualAt
        return {
          id: pending.id,
          route: pending.to,
          x: pending.visualX ?? from,
          remainingMs: Math.max(0, TAB_TRANSITION_MS - (now - visualAt)),
        }
      }
      if (
        motion &&
        motion.route === route &&
        now >= motion.startedAt &&
        now - motion.startedAt < TAB_TRANSITION_MS
      ) {
        return {
          id: motion.id,
          route,
          x: sampleTabTransition(motion, now),
          remainingMs: TAB_TRANSITION_MS - (now - motion.startedAt),
        }
      }
      return null
    },
    cancel(id: number): void {
      // A delayed rejection from an earlier switch must not cancel a newer click.
      if (pending?.id === id) pending = null
    },
    reset(): void {
      pending = null
      motion = null
    },
  }
}
