import { View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import AssistantAvatar, { type AssistantAvatarState } from '@/components/assistant-avatar'
import './index.scss'

/**
 * 悬浮窗当前在屏幕中的锚点（px）：左上角坐标 + 直径。
 * 聊天面板据此把面板放到图标对侧，既不压住图标也不越过屏幕安全区。
 */
export type AssistantIconAnchor = { left: number; top: number; size: number }

/** 拖到的位置（px，相对窗口左上）存本地，下次进来还在原地。 */
const POS_KEY = 'assistant-entry-pos-v9'

/** 悬浮窗空闲多久后开始缓慢变为半透明（ms）。 */
const IDLE_FADE_MS = 8000

type Pos = { left: number; top: number }

type WindowMetrics = {
  width: number
  height: number
  /** 顶部安全区（状态栏/刘海）高度：图标拖到顶部时不能钻进状态栏下面。 */
  safeTop: number
}

function windowMetrics(): WindowMetrics {
  try {
    const info = Taro.getWindowInfo() as unknown as {
      windowWidth: number
      windowHeight: number
      statusBarHeight?: number
      safeArea?: { top: number }
    }
    return {
      width: info.windowWidth,
      height: info.windowHeight,
      safeTop: info.safeArea?.top ?? info.statusBarHeight ?? 0,
    }
  } catch {
    const info = Taro.getSystemInfoSync() as unknown as {
      windowWidth: number
      windowHeight: number
      statusBarHeight?: number
      safeArea?: { top: number }
    }
    return {
      width: info.windowWidth,
      height: info.windowHeight,
      safeTop: info.safeArea?.top ?? info.statusBarHeight ?? 0,
    }
  }
}

/** rpx 按屏宽换算 px（750rpx = 屏宽），纵横同率。 */
function toPx(rpx: number, winWidth: number) {
  return (rpx * winWidth) / 750
}

/** 默认锚点（右 24rpx、下 340rpx）对应的左上坐标，与样式表保持一致。 */
function defaultPos(sizeRpx: number): Pos {
  const { width, height } = windowMetrics()
  const sizePx = toPx(sizeRpx, width)
  // 兜底（测量失败时）：比 TabBar 顶边低 16rpx。
  return {
    left: toPx(24, width),
    top: height - toPx(138, width) - sizePx,
  }
}

function clampPos(pos: Pos, sizeRpx: number): Pos {
  const { width, height, safeTop } = windowMetrics()
  const sizePx = toPx(sizeRpx, width)
  // 默认 138rpx 不变；极限允许拖到 110rpx（再往下会更深入底栏，仅影响可视部分）。
  const sideMargin = 4
  const topMargin = 8
  const bottomReservePx = toPx(110, width)
  const minTop = safeTop + topMargin
  return {
    left: Math.min(
      Math.max(pos.left, sideMargin),
      Math.max(sideMargin, width - sizePx - sideMargin),
    ),
    top: Math.min(Math.max(pos.top, minTop), Math.max(minTop, height - bottomReservePx - sizePx)),
  }
}

function loadPos(sizeRpx: number): Pos | null {
  try {
    const raw = Taro.getStorageSync(POS_KEY) as { left?: unknown; top?: unknown } | ''
    if (raw && typeof raw.left === 'number' && typeof raw.top === 'number') {
      return clampPos({ left: raw.left, top: raw.top }, sizeRpx)
    }
  } catch {
    // 存储不可用就用默认锚点
  }
  return null
}

/**
 * 首页圆形悬浮窗：她在白圆盘里正对用户，默认浮在页面右下角
 * （面板下方、底栏上方）。点她开关助手面板；长按可拖到任意位置，
 * 位置存本地，下次进来还在原地。**开关面板时她的位置与尺寸都不变（原地不动）**，
 * 只是打开时抬到遮罩之上；助手回答中她切成打字态。
 * 空闲一段时间没有任何交互后，她会缓慢变为半透明，一有触摸/点击立即恢复。
 */
export default function AssistantEntry({
  state,
  elevated,
  onPress,
  onPositionChange,
}: {
  state: AssistantAvatarState
  /** 面板打开时为 true：悬浮窗抬到遮罩之上（位置/尺寸保持不变，图标原地不动）。 */
  elevated?: boolean
  onPress: () => void
  /** 位置变化后回报当前锚点（px），供聊天面板做避让定位。 */
  onPositionChange?: (anchor: AssistantIconAnchor) => void
}) {
  // 开关面板不再放大/缩小：尺寸恒定，保证「点哪里停哪里」，不因尺寸档切换而位移。
  const size = 116
  const [pos, setPos] = useState<Pos | null>(() => loadPos(size))
  const [dragging, setDragging] = useState(false)
  const [dimmed, setDimmed] = useState(false)
  const draggingRef = useRef(false)
  // 拖完抑制 click 的截止时刻：微信端长按后松手根本不派发 tap，
  // 标记若靠 click 消费会残留下来吞掉下一次真实点击；H5 端 tap 紧随
  // touchend（毫秒级），所以用 500ms 时间窗区分两种情况。
  const suppressUntilRef = useRef(0)
  const posRef = useRef<Pos | null>(pos)
  /** 拖动中向父级回报锚点的节流时间戳（展开态才回报，约 15fps，避免每帧整页重渲染）。 */
  const lastReportRef = useRef(0)
  /** 空闲渐变的计时器。 */
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 空闲渐变：超过 IDLE_FADE_MS 没有交互就缓慢变半透明；任何触摸/点击/拖动都会立即恢复并重新计时。
  // 但**面板打开时（elevated）不进入半透明**——半透明只用于「浏览商品、闲置不理会助手」时的沉浸感。
  const resetIdle = useCallback(() => {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
    setDimmed(false)
    if (elevated) return
    idleTimerRef.current = setTimeout(() => setDimmed(true), IDLE_FADE_MS)
  }, [elevated])

  useEffect(() => {
    resetIdle()
    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
    }
  }, [resetIdle])

  // 回报当前锚点：面板据此把聊天窗放到图标对侧，避免遮挡。
  // 只在挂载、尺寸档切换与拖动结束时回报；拖动过程中不刷，避免每帧 setState。
  const reportPosition = useCallback(() => {
    const { width } = windowMetrics()
    const current = posRef.current ?? defaultPos(size)
    onPositionChange?.({ left: current.left, top: current.top, size: toPx(size, width) })
  }, [onPositionChange])

  // 挂载后把已存位置夹回屏内（尺寸恒定 116rpx，无档位切换）。
  useEffect(() => {
    if (!posRef.current) return
    const clamped = clampPos(posRef.current, 116)
    if (clamped.left !== posRef.current.left || clamped.top !== posRef.current.top) {
      posRef.current = clamped
      setPos(clamped)
    }
  }, [])

  // 挂载与尺寸档切换后回报锚点：优先用 CSS 的真实渲染位置（fixed 的 bottom:154rpx 就是
  // TabBar 顶边），不再用 windowHeight 手算——两者坐标系不一致会算偏。
  useEffect(() => {
    if (posRef.current) {
      reportPosition()
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      Taro.createSelectorQuery()
        .select('.assistant-entry')
        .boundingClientRect((rect) => {
          if (cancelled) return
          const r = rect as { left?: unknown; top?: unknown } | null
          if (typeof r?.left === 'number' && typeof r?.top === 'number') {
            const measured = { left: r.left, top: r.top }
            posRef.current = measured
            setPos(measured)
            const { width } = windowMetrics()
            onPositionChange?.({ left: measured.left, top: measured.top, size: toPx(size, width) })
            return
          }
          reportPosition()
        })
        .exec()
    }, 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [reportPosition, onPositionChange])

  const handleLongPress = () => {
    resetIdle()
    draggingRef.current = true
    setDragging(true)
    if (!posRef.current) {
      const initial = defaultPos(size)
      posRef.current = initial
      setPos(initial)
    }
  }

  const handleTouchMove = (event: unknown) => {
    if (!draggingRef.current) return
    // 与会话页同款防御读法：触点坐标拿不到就当这次移动不存在
    const touch = (event as { touches?: Array<{ clientX?: number; clientY?: number }> } | null)
      ?.touches?.[0]
    if (typeof touch?.clientX !== 'number' || typeof touch?.clientY !== 'number') return
    const { width } = windowMetrics()
    const sizePx = toPx(size, width)
    const next = clampPos(
      { left: touch.clientX - sizePx / 2, top: touch.clientY - sizePx / 2 },
      size,
    )
    posRef.current = next
    setPos(next)
    // 面板打开时拖动悬浮窗，让聊天窗跟着图标走：按 ~15fps 节流回报，避免每帧触发整页重渲染；
    // 收起态没有面板要跟随，完全不回报（拖动结束由 endDrag 统一回报一次）。
    if (elevated) {
      const now = Date.now()
      if (now - lastReportRef.current >= 66) {
        lastReportRef.current = now
        reportPosition()
      }
    }
  }

  const endDrag = () => {
    if (!draggingRef.current) return
    draggingRef.current = false
    setDragging(false)
    // 拖完紧跟的那次 click（仅 H5 端会来）要吞掉，别把面板误开关
    suppressUntilRef.current = Date.now() + 500
    if (posRef.current) {
      try {
        Taro.setStorageSync(POS_KEY, posRef.current)
      } catch {
        // 存不下就算了，本次会话内位置仍有效
      }
    }
    // 拖动结束后回报新锚点：面板下一次打开时按新角落避让。
    reportPosition()
  }

  const handleClick = () => {
    resetIdle()
    if (Date.now() < suppressUntilRef.current) {
      suppressUntilRef.current = 0
      return
    }
    onPress()
  }

  return (
    <View
      className={`assistant-entry ${elevated ? 'assistant-entry--elevated' : ''} ${dragging ? 'assistant-entry--dragging' : ''} ${dimmed ? 'assistant-entry--dimmed' : ''}`}
      style={
        pos
          ? { left: `${pos.left}px`, top: `${pos.top}px`, right: 'auto', bottom: 'auto' }
          : undefined
      }
      catchMove
      onTouchStart={resetIdle}
      onClick={handleClick}
      onLongPress={handleLongPress}
      onTouchMove={handleTouchMove}
      onTouchEnd={endDrag}
      onTouchCancel={endDrag}
      {...({ 'aria-role': 'button', 'aria-label': 'AI 助手小应' } as Record<string, string>)}
    >
      {/* 打开聊天界面时以中心为轴小幅度放大（位置不动），关闭恢复；缩放放内层避免与漂浮动画的 transform 冲突 */}
      <View
        className="assistant-entry__inner"
        style={elevated ? { transform: 'scale(1.12)' } : undefined}
      >
        <AssistantAvatar state={state} size={size} />
      </View>
    </View>
  )
}
