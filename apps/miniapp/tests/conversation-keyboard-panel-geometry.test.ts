import { describe, expect, test } from 'bun:test'
import {
  BOTTOM_SLACK_PX,
  growBottomAllowance,
  isNearBottom,
  isStaleCloseReport,
  KEYBOARD_TAIL_WINDOW_MS,
  mergeViewportShrink,
  nextKeyboardInset,
  PANEL_CONTENT_RPX,
  planScrollFix,
  resolveBottomInset,
  resolvePanelHeightPx,
  resolveSentinel,
  shouldHandOffToKeyboard,
  stickAfterScroll,
} from '../src/pkg-social/pages/conversation/view'

describe('贴底判据（#561）', () => {
  test('底部差在容差内算贴底，差得远算没贴底', () => {
    // 底部完全对齐
    expect(isNearBottom({ scrollTop: 400, scrollHeight: 1000, viewportHeight: 600 })).toBe(true)
    // 差一点点（输入框长高几 px / iOS 取整）：仍算贴底
    expect(
      isNearBottom({ scrollTop: 400 - BOTTOM_SLACK_PX, scrollHeight: 1000, viewportHeight: 600 }),
    ).toBe(true)
    // 往上翻了一大段：不算贴底，几何变化时不许把人拽回底部
    expect(
      isNearBottom({
        scrollTop: 400 - BOTTOM_SLACK_PX - 1,
        scrollHeight: 1000,
        viewportHeight: 600,
      }),
    ).toBe(false)
  })

  test('内容不足一屏时恒贴底', () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 300, viewportHeight: 600 })).toBe(true)
  })

  test('视口还没量到按贴底处理：宁可多滚一次到底，也不把偏移丢掉', () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 2000, viewportHeight: 0 })).toBe(true)
  })

  test('本页自己造成的视口缩量按 slack 临时放宽：多行输入后仍算贴底', () => {
    // 输入框从 1 行长到 4 行，视口矮 54pt：滚动事件可能还是「旧 scrollTop + 新 scrollHeight」
    const shrunk = { scrollTop: 400 - 54, scrollHeight: 1000, viewportHeight: 600 }
    // 只有常驻基线（24）时会被判成「翻历史」—— 正是 #560 说的「多行输入后再切更明显」
    expect(isNearBottom(shrunk)).toBe(false)
    // 把本次缩量算进容差后仍算贴底，重锚不会被守卫挡掉
    expect(isNearBottom(shrunk, 54)).toBe(true)
    // 真往上翻了一大段时，再大的 slack 也不能算贴底（否则会把翻历史的人拽回底部）
    expect(isNearBottom({ ...shrunk, scrollTop: 0 }, 54)).toBe(false)
  })
})

describe('贴底标志与偏移回读的判据（#561，纯函数表驱动）', () => {
  test('onScroll 之后贴底标志恒等于「此刻贴底」，不取反', () => {
    // 取反的后果：贴底的人再也回不到底部、翻历史的人被拽回底部，端上只表现为「有时候跳一下」
    expect(stickAfterScroll(true)).toBe(true)
    expect(stickAfterScroll(false)).toBe(false)
  })

  test('偏移没丢 / 丢的那次是正常截断 → 什么都不做', () => {
    // 回读时仍在底部附近：没丢
    expect(planScrollFix({ prevTop: 800, top: 790, stick: true })).toEqual({ kind: 'none' })
    expect(planScrollFix({ prevTop: 800, top: 790, stick: false })).toEqual({ kind: 'none' })
    // 内容不足一屏 / 刚打开就贴底：顶部本来就没有可滚的
    expect(planScrollFix({ prevTop: 0, top: 0, stick: true })).toEqual({ kind: 'anchor' })
    expect(planScrollFix({ prevTop: 0, top: 0, stick: false })).toEqual({ kind: 'none' })
  })

  test('偏移掉回顶部：贴底重指尾行，翻历史把原值写回去', () => {
    // 复现里的形态：几何突变后偏移掉成 0
    expect(planScrollFix({ prevTop: 800, top: 0, stick: true })).toEqual({ kind: 'anchor' })
    // 「写回哪个值」由纯函数给：写成观测值就是一次空操作
    expect(planScrollFix({ prevTop: 800, top: 0, stick: false })).toEqual({
      kind: 'restore',
      top: 800,
    })
  })

  test('边界就钉在容差上：`top` 恰等于容差算丢，多一 px 算没丢', () => {
    // `top > BOTTOM_SLACK_PX` 改成 `>=` 会让「恰好掉到容差上」被放过
    expect(planScrollFix({ prevTop: 800, top: BOTTOM_SLACK_PX, stick: false })).toEqual({
      kind: 'restore',
      top: 800,
    })
    expect(planScrollFix({ prevTop: 800, top: BOTTOM_SLACK_PX, stick: true })).toEqual({
      kind: 'anchor',
    })
    expect(planScrollFix({ prevTop: 800, top: BOTTOM_SLACK_PX + 1, stick: true })).toEqual({
      kind: 'none',
    })
    // `prevTop > BOTTOM_SLACK_PX` 改成 `>=` 会把「从没滚过」当成真实位置
    expect(planScrollFix({ prevTop: BOTTOM_SLACK_PX, top: 0, stick: false })).toEqual({
      kind: 'none',
    })
    expect(planScrollFix({ prevTop: BOTTOM_SLACK_PX + 1, top: 0, stick: false })).toEqual({
      kind: 'restore',
      top: BOTTOM_SLACK_PX + 1,
    })
  })

  test('量不到位置（`NaN`）不动，也不许拿它去翻锚点', () => {
    // `typeof NaN === 'number'`：只判类型挡不住，`NaN > 24` 又会静默变成 false
    expect(planScrollFix({ prevTop: 800, top: Number.NaN, stick: true })).toEqual({ kind: 'none' })
    expect(planScrollFix({ prevTop: Number.NaN, top: 0, stick: false })).toEqual({ kind: 'none' })
  })
})

describe('贴底容差的记账口径（#560/#561，纯函数表驱动）', () => {
  test('输入行长高：累计相加，不是只留最后一次增量', () => {
    // 1 行 → 2 行：让出 30
    expect(growBottomAllowance({ allowance: 0, prevInputPx: 34, nextInputPx: 64 })).toBe(30)
    // 2 行 → 3 行：原生那次截断滚动反映的是相对单行基线的累计 60，只留 30 就不够
    expect(growBottomAllowance({ allowance: 30, prevInputPx: 64, nextInputPx: 94 })).toBe(60)
  })

  test('输入行缩回去（删行 / autoHeight 回落）时余量要收，不是只增不减', () => {
    // 只增不减的后果：余量长期停在高水位，用户上翻不到那么多仍被判成贴底，
    // 随后的重锚把他从历史里拽回底部（#561 验收第一条）
    expect(growBottomAllowance({ allowance: 60, prevInputPx: 94, nextInputPx: 64 })).toBe(30)
    // 收到 0 为止，不留负数
    expect(growBottomAllowance({ allowance: 10, prevInputPx: 94, nextInputPx: 34 })).toBe(0)
    // 高度没变时不动
    expect(growBottomAllowance({ allowance: 30, prevInputPx: 64, nextInputPx: 64 })).toBe(30)
  })

  test('输入行基线不明（还没量到 / 刚清空）时不记增量', () => {
    // 此时 `nextInputPx` 是单行基线，不是让出的高度（记下来就等于把判据一次放到最松）
    expect(growBottomAllowance({ allowance: 0, prevInputPx: 0, nextInputPx: 94 })).toBe(0)
    expect(growBottomAllowance({ allowance: 30, prevInputPx: 0, nextInputPx: 94 })).toBe(30)
    // 回调报 0 / 负数（键盘收起时有的机型会报一次）也不记
    expect(growBottomAllowance({ allowance: 30, prevInputPx: 64, nextInputPx: 0 })).toBe(30)
  })

  test('视口缩量并进余量：取大不覆盖，且只认「缩」', () => {
    // 量测报的缩量比已有余量大 → 用大的
    expect(mergeViewportShrink({ allowance: 0, prevViewport: 600, nextViewport: 546 })).toBe(54)
    // 比已有余量小（布局没落定的一帧）→ **不许**把 `onLineChange` 刚记的增量清零
    expect(mergeViewportShrink({ allowance: 30, prevViewport: 600, nextViewport: 594 })).toBe(30)
    // 视口变高不是「让出高度」：取绝对值就会把键盘收起当成放宽
    expect(mergeViewportShrink({ allowance: 0, prevViewport: 570, nextViewport: 600 })).toBe(0)
    expect(mergeViewportShrink({ allowance: 12, prevViewport: 570, nextViewport: 600 })).toBe(12)
  })

  test('首次量测没有可比对象，不许一次性放宽到整屏', () => {
    // `prevViewport` 还是 0：差值就是整个视口高
    expect(mergeViewportShrink({ allowance: 0, prevViewport: 0, nextViewport: 600 })).toBe(0)
    expect(mergeViewportShrink({ allowance: 8, prevViewport: 0, nextViewport: 600 })).toBe(8)
    // 量到的高度无效时同理
    expect(mergeViewportShrink({ allowance: 8, prevViewport: 600, nextViewport: 0 })).toBe(8)
  })

  test('面板开合那一次缩量不记进余量（#597：主动切换不是「内容长高」）', () => {
    /**
     * 面板占掉一整块底部（内容高 + 安全区）：记进余量就等于把「贴底」一次放宽到面板那么高。
     * 翻历史的人下一次开面板时，可视高度骤降一两百 px，判定会把「他离底还很远」误读成
     * 「贴底」→ 重锚把他从历史里拽到最新一条（#597 现象三）。
     */
    expect(
      mergeViewportShrink({
        allowance: 0,
        prevViewport: 600,
        nextViewport: 600 - resolvePanelHeightPx({ windowWidth: 375, safeAreaBottom: 34 }),
        panelTransition: true,
      }),
    ).toBe(0)
    // 也不会把 `onLineChange` 刚记下的多行增量一起清掉之外的任何放宽带进来
    expect(
      mergeViewportShrink({
        allowance: 30,
        prevViewport: 600,
        nextViewport: 300,
        panelTransition: true,
      }),
    ).toBe(0)
    // 面板不开合时口径不变（同一组入参不带标志，缩量照记）
    expect(mergeViewportShrink({ allowance: 0, prevViewport: 600, nextViewport: 546 })).toBe(54)
  })
})

describe('底部底座的高度真源（#597，纯函数表驱动）', () => {
  /** 面板在 375 宽（designWidth 的一半）、34pt 安全区的 iPhone 上占多高：194rpx → 97px，再加 34 */
  const panelOn375 = resolvePanelHeightPx({ windowWidth: 375, safeAreaBottom: 34 })

  test('键盘态取键盘高度，键盘收起就是不占', () => {
    expect(
      resolveBottomInset({ panelOpen: false, keyboardHeight: 280, panelHeight: panelOn375 }),
    ).toBe(280)
    expect(
      resolveBottomInset({ panelOpen: false, keyboardHeight: 0, panelHeight: panelOn375 }),
    ).toBe(0)
    // 负值（有的机型收起时报一次）当 0，别给它一个负内边距
    expect(resolveBottomInset({ panelOpen: false, keyboardHeight: -12, panelHeight: 0 })).toBe(0)
  })

  test('面板态取「面板自己的内容高」，与此刻的键盘高度无关', () => {
    /**
     * 开面板那一刻键盘正在单调收起（280 → 196 → 0）。面板高度必须**一次**到位：
     * 跟着 `keyboardHeight` 走就会让底座连跳三档，正是 #597 现象一（整页移动 / 消息流抽搐）。
     *
     * 面板高度也**不再**取「上次/最高键盘高」（#597 追加任务）：三格图标撑成一把键盘高
     * 只会在下面留一片空白。大屏外接键盘（430 那种）同样不许把面板抬起来。
     */
    for (const keyboardHeight of [280, 196, 0, 430]) {
      expect(resolveBottomInset({ panelOpen: true, keyboardHeight, panelHeight: panelOn375 })).toBe(
        panelOn375,
      )
    }
  })

  test('面板高度只由内容与安全区决定（rpx → px 换算 + 安全区叠加）', () => {
    // 750 宽 = designWidth：scss 里的 1px 就是 1rpx，换算比 1
    expect(resolvePanelHeightPx({ windowWidth: 750, safeAreaBottom: 0 })).toBe(PANEL_CONTENT_RPX)
    // 375 宽（常见 iPhone）：194rpx → 97px
    expect(resolvePanelHeightPx({ windowWidth: 375, safeAreaBottom: 0 })).toBe(
      Math.round(PANEL_CONTENT_RPX / 2),
    )
    // 414 宽（Plus / Max）：四舍五入到整数，不吐小数
    expect(resolvePanelHeightPx({ windowWidth: 414, safeAreaBottom: 0 })).toBe(
      Math.round((PANEL_CONTENT_RPX * 414) / 750),
    )
    // 安全区原样叠在内容高之上（面板自己的 padding-bottom 里也带 env，两边必须对齐）
    expect(resolvePanelHeightPx({ windowWidth: 375, safeAreaBottom: 34 })).toBe(
      Math.round(PANEL_CONTENT_RPX / 2) + 34,
    )
    // 负的安全区当 0
    expect(resolvePanelHeightPx({ windowWidth: 375, safeAreaBottom: -10 })).toBe(
      Math.round(PANEL_CONTENT_RPX / 2),
    )
    // 量不到窗口宽度（老基础库）按 375 估：不许退化成 0，也不能是整屏
    const fallback = resolvePanelHeightPx({ windowWidth: 0, safeAreaBottom: 0 })
    expect(fallback).toBeGreaterThan(60)
    expect(fallback).toBeLessThan(140)
    // 面板整体得落在「三个 104rpx 圆钮放得下、又不至于顶掉半屏消息」的量级里
    expect(panelOn375).toBeGreaterThan(100)
    expect(panelOn375).toBeLessThan(200)
  })

  test('面板态 → 聚焦输入框 → 键盘首帧：中间不许塌成 0，交接只变一次（#597 F1）', () => {
    /**
     * 反方向（面板 → 键盘）的交接序列。焦点落在输入框时键盘还没起来，这一刻若就
     * `setPanelOpen(false)`，`resolveBottomInset` 只能拿到 `keyboardHeight === 0`（开面板
     * 走过 `collapseKeyboard()`）→ 底座直落 0、视口放大一整把键盘，下一拍平台报高度再长回来：
     * 「输入栏先掉到屏幕底、下方空一片、再被顶上去」，正是现象一的镜像。
     * 所以收起时刻必须推迟到键盘真落地第一帧 —— 页面就是这么接的（见下一条源码断言）。
     *
     * 面板不再与键盘等高（#597 追加任务），第 ③ 帧底座会**一次**从面板高换成键盘高，
     * 差值 = 键盘高 − 面板高。这是预期行为：只变一次，且任何一档都不是 0。
     */
    const steps = [
      // ① 面板展开：占住面板内容那一条
      { label: '① 面板态', panelOpen: true, keyboardHeight: 0 },
      // ② 聚焦当拍（键盘仍未落地）：仍然是面板态，高度不许动
      { label: '② 聚焦当拍', panelOpen: true, keyboardHeight: 0 },
      // ③ 键盘首帧到达：同一帧里收面板、落地键盘高度 —— 交接一次到位
      { label: '③ 键盘首帧', panelOpen: false, keyboardHeight: 280 },
    ]
    const heights = steps.map((step) =>
      resolveBottomInset({
        panelOpen: step.panelOpen,
        keyboardHeight: step.keyboardHeight,
        panelHeight: panelOn375,
      }),
    )
    expect(heights).toEqual([panelOn375, panelOn375, 280])
    // 序列里任何一档都不许是 0（0 = 视口凭空放大一整把键盘，就是「当拍塌空」那一档）
    expect(heights.every((height) => height > 0)).toBe(true)
    // 反面：这就是「当拍关」会塌成的那一档，钉住禁令
    expect(
      resolveBottomInset({ panelOpen: false, keyboardHeight: 0, panelHeight: panelOn375 }),
    ).toBe(0)
  })
})

describe('交接判据：这一帧键盘上报算不算「新占用者到了」（#597，纯函数表驱动）', () => {
  /**
   * 光有「面板 → 键盘推迟到键盘帧」还不够（P1 复审阻断）：收键盘动画的每一帧高度都 `> 0`，
   * 而点「+」当拍就走过 `collapseKeyboard()`，平台紧接着把收键盘拆成若干递减帧。判据里少了
   * `!closing`，键盘**开着**点「+」会在第一帧（250 那类中间值）被当成「新键盘到了」，面板
   * 约 40ms 就自己消失、底座一路连降 —— 现象一原样复发，比改前更糟。
   *
   * 这张表是纯函数层面的直接钉桩：喂的是 `nextKeyboardInset` 真实产出的三元组，页面里只
   * 调用这一个判据。**回滚页面那行条件改动，本组必须变红**（`closing: true` 那几行）。
   */
  const cases: {
    label: string
    panelOpen: boolean
    closing: boolean
    inset: number
    handOff: boolean
  }[] = [
    {
      label: '面板态 + 键盘首帧真落地',
      panelOpen: true,
      closing: false,
      inset: 280,
      handOff: true,
    },
    {
      label: '面板态 + 更矮的键盘真落地',
      panelOpen: true,
      closing: false,
      inset: 196,
      handOff: true,
    },
    { label: '面板态 + 还没落地', panelOpen: true, closing: false, inset: 0, handOff: false },
    // ↓ 这一组就是 P1：键盘开着点「+」后，平台报来的收键盘动画帧 —— 一律不许交接
    {
      label: '面板态 + 收键盘动画首帧',
      panelOpen: true,
      closing: true,
      inset: 280,
      handOff: false,
    },
    {
      label: '面板态 + 收键盘动画中间帧',
      panelOpen: true,
      closing: true,
      inset: 250,
      handOff: false,
    },
    { label: '面板态 + 收键盘动画尾帧', panelOpen: true, closing: true, inset: 60, handOff: false },
    { label: '面板态 + 收干净', panelOpen: true, closing: true, inset: 0, handOff: false },
    {
      label: '没有面板：无所谓交不交接',
      panelOpen: false,
      closing: false,
      inset: 280,
      handOff: false,
    },
    { label: '没有面板 + 收键盘', panelOpen: false, closing: true, inset: 250, handOff: false },
  ]

  for (const item of cases) {
    test(`交接判据：${item.label} → ${item.handOff}`, () => {
      expect({
        handOff: shouldHandOffToKeyboard({
          panelOpen: item.panelOpen,
          closing: item.closing,
          inset: item.inset,
        }),
      }).toEqual({ handOff: item.handOff })
    })
  }

  test('两条主路径的整条帧序列：键盘开着点「+」一次都不交接，面板态点输入框只交接一次', () => {
    /**
     * 路径 A：键盘开着（280）点「+」 —— 点「+」当拍 `collapseKeyboard()` 置 `closing`，平台随后
     * 报 250 / 180 / 60 / 0。这一段是**旧占用者退场**，面板必须一路留着，底座高度恒为面板高。
     */
    const openingPanel = [
      { inset: 280, closing: true },
      { inset: 250, closing: true },
      { inset: 180, closing: true },
      { inset: 60, closing: true },
      { inset: 0, closing: false },
    ]
    expect(
      openingPanel.map((frame) => shouldHandOffToKeyboard({ panelOpen: true, ...frame })),
    ).toEqual([false, false, false, false, false])

    /**
     * 路径 B：面板态点输入框 —— 直到键盘真落地那一帧才交接。按页面里的真实写法（判据成立就
     * 立刻把 `panelOpenRef` 写成 false）逐帧模拟，交接**恰好一次**，后续帧不再重复 setState。
     */
    const openingKeyboard = [
      { inset: 0, closing: false },
      { inset: 280, closing: false },
      { inset: 280, closing: false },
    ]
    let panelOpenRef = true
    const decisions = openingKeyboard.map((frame) => {
      const handOff = shouldHandOffToKeyboard({ panelOpen: panelOpenRef, ...frame })
      if (handOff) panelOpenRef = false
      return handOff
    })
    expect(decisions).toEqual([false, true, false])
    expect(decisions.filter(Boolean)).toHaveLength(1)
  })
})

describe('键盘高度阶梯：收起动画的中间值不许当终值（#560 安卓真机）', () => {
  type RunState = {
    inset: number
    closing: boolean
    closingFrom: number
    closedFrom: number
    closedAt: number
    aboveFrom: number
    pending: number
  }
  /** 一次事件里页面要回写的那几个字段（与 `nextKeyboardInset` 的输出同构） */
  const again = (step: ReturnType<typeof nextKeyboardInset>) => ({
    prev: step.inset,
    closing: step.closing,
    closingFrom: step.closingFrom,
    closedFrom: step.closedFrom,
    closedAt: step.closedAt,
    aboveFrom: step.aboveFrom,
    pending: step.pending,
  })
  /** `Partial<RunState>` → `nextKeyboardInset` 的入参（`inset` 在入参里叫 `prev`） */
  const againState = (state: Partial<RunState>) => ({
    prev: state.inset ?? 0,
    closing: state.closing ?? false,
    closingFrom: state.closingFrom ?? 0,
    closedFrom: state.closedFrom ?? 0,
    closedAt: state.closedAt ?? 0,
    aboveFrom: state.aboveFrom ?? 0,
    pending: state.pending ?? 0,
  })
  /** 按事件序列跑一遍阶梯 —— 页面 handler 做的就是把这几个字段原样回写 */
  const feed = (
    sequence: number[],
    start: Partial<RunState> & { now?: number[] } = {},
  ): { state: RunState; insets: number[]; changed: boolean[]; closings: boolean[] } => {
    let state: RunState = {
      inset: start.inset ?? 0,
      closing: start.closing ?? false,
      closingFrom: start.closingFrom ?? 0,
      closedFrom: start.closedFrom ?? 0,
      closedAt: start.closedAt ?? 0,
      aboveFrom: start.aboveFrom ?? 0,
      pending: start.pending ?? 0,
    }
    const insets: number[] = []
    const changed: boolean[] = []
    /**
     * 闩的**逐帧**轨迹。只看末态会漏掉「中途误置、下一个事件又自己解掉」的形态 —— 那正是
     * R1 的杀伤路径：变矮当收起之后，那一帧紧跟的变高会被丢弃（高度停在矮值），末态却仍然
     * 正常。所以每一条序列都要连闩一起断言。
     */
    const closings: boolean[] = []
    sequence.forEach((next, index) => {
      const step = nextKeyboardInset({
        prev: state.inset,
        closing: state.closing,
        closingFrom: state.closingFrom,
        closedFrom: state.closedFrom,
        closedAt: state.closedAt,
        aboveFrom: state.aboveFrom,
        pending: state.pending,
        next,
        now: start.now?.[index] ?? 1000 + index,
      })
      state = {
        inset: step.inset,
        closing: step.closing,
        closingFrom: step.closingFrom,
        closedFrom: step.closedFrom,
        closedAt: step.closedAt,
        aboveFrom: step.aboveFrom,
        pending: step.pending,
      }
      insets.push(step.inset)
      changed.push(step.changed)
      closings.push(step.closing)
    })
    return { state, insets, changed, closings }
  }
  /** 页面主动收过键盘之后的状态：闩已释放、尾巴窗口从 `closedAt` 起算 */
  const afterCollapse = (closedFrom: number, closedAt: number) =>
    ({
      inset: 0,
      closing: false,
      closingFrom: 0,
      closedFrom,
      closedAt,
      aboveFrom: 0,
      pending: 0,
    }) satisfies Partial<RunState>

  test('开键盘：一路跟着平台抬上去，每一档都要落地', () => {
    const run = feed([120, 260, 336])
    expect(run.insets).toEqual([120, 260, 336])
    expect(run.changed).toEqual([true, true, true])
    expect(run.state.closing).toBe(false)
  })

  test('同一个高度重复上报：不落地（页面据此跳过重指尾行）', () => {
    const run = feed([336, 336])
    expect(run.insets).toEqual([336, 336])
    expect(run.changed).toEqual([true, false])
  })

  test('换输入法 / 候选栏伸缩：键盘没关、只是变矮，之后变高必须跟回来（R1）', () => {
    const run = feed([300, 336], { inset: 336 })
    expect(run.insets).toEqual([300, 336])
    expect(run.changed).toEqual([true, true])
    // 每一帧都不许置闩：变矮不是「在收」
    expect(run.closings).toEqual([false, false])
    // 关键：变矮**不许**被当成「开始收起」—— 闩一旦误置，后面那个 336 会被丢弃，内边距停在
    // 300、更高的那把键盘把输入栏整条盖住，且只能靠彻底收键盘自愈
    expect(run.state.closing).toBe(false)
  })

  test('意图收起 336→300→180→0：单调向下，0 释放闩并记下尾巴窗口', () => {
    const run = feed([300, 180, 0], {
      inset: 336,
      closing: true,
      closingFrom: 336,
      now: [1000, 1100, 1300],
    })
    expect(run.insets).toEqual([300, 180, 0])
    expect(run.changed).toEqual([true, true, true])
    // 收藏起过程里闩一直按住，只有收到 0 才释放
    expect(run.closings).toEqual([true, true, false])
    expect(run.state.closing).toBe(false)
    expect(run.state.closedFrom).toBe(336)
    expect(run.state.closedAt).toBe(1300)
  })

  test('收起途中被抬 / 原地重复：丢弃且闩保持，继续变小才跟随', () => {
    const up = feed([300], { inset: 180, closing: true, closingFrom: 336 })
    expect(up.insets).toEqual([180])
    expect(up.changed).toEqual([false])
    expect(up.closings).toEqual([true])
    const same = feed([180], { inset: 180, closing: true, closingFrom: 336 })
    expect(same.insets).toEqual([180])
    expect(same.changed).toEqual([false])
    expect(same.closings).toEqual([true])
    const down = feed([90], { inset: 180, closing: true, closingFrom: 336 })
    expect(down.insets).toEqual([90])
    expect(down.changed).toEqual([true])
    expect(down.closings).toEqual([true])
  })

  test('收起途中键盘又被开回来：要连续两帧越过起点才认（G）', () => {
    const run = feed([336, 336], { inset: 200, closing: true, closingFrom: 336 })
    // 单帧越过起点还可能是收起动画里的抖动：第一帧丢弃，第二帧才承认键盘真回来了
    expect(run.insets).toEqual([200, 336])
    expect(run.changed).toEqual([false, true])
    expect(run.closings).toEqual([true, false])
    expect(run.state.closing).toBe(false)
  })

  test('收起动画里的单次越过不解闩，整段只许向下（G，bumpAboveFrom）', () => {
    const run = feed([336, 200, 340, 300, 180, 0], {
      inset: 336,
      closing: true,
      closingFrom: 336,
      now: [1000, 1010, 1020, 1030, 1040, 1300],
    })
    // 340 那一帧是抖动：丢弃（停在 200），后面接着变小，全程没有一次回抬
    expect(run.insets).toEqual([336, 200, 200, 200, 180, 0])
    expect(run.closings).toEqual([true, true, true, true, true, false])
  })

  test('0 是唯一的终点：只有报 0（或负数）才归零', () => {
    for (const closing of [false, true]) {
      const run = feed([0], { inset: 336, closing, closingFrom: 336 })
      expect(run.insets).toEqual([0])
      expect(run.changed).toEqual([true])
      expect(run.closings).toEqual([false])
    }
    const negative = feed([-12], { inset: 336, closing: true, closingFrom: 336 })
    expect(negative.insets).toEqual([0])
  })

  test('收完之后再开键盘：闩已释放，正常跟随', () => {
    const closed = feed([0], { inset: 60, closing: true, closingFrom: 336 })
    expect(closed.state.closing).toBe(false)
    // 窗口外（或比收完时更高）就是真的又开了键盘
    const reopened = nextKeyboardInset({ ...again(closed.state), next: 336, now: 2000 })
    expect(reopened.inset).toBe(336)
    expect(reopened.changed).toBe(true)
  })

  test('收尾尾巴（R3）：收完 400ms 内的动画残值丢弃，窗口外照收', () => {
    const closed = nextKeyboardInset({
      prev: 336,
      next: 0,
      closing: true,
      closingFrom: 336,
      closedFrom: 0,
      closedAt: 0,
      aboveFrom: 0,
      pending: 0,
      now: 1000,
    })
    expect(closed.closedFrom).toBe(336)
    // 窗口内、量级差得远（40 对 336）= 动画残值，丢弃（照收就是「先上提、再回落」原样复发）
    const tail = nextKeyboardInset({ ...again(closed), next: 40, now: 1200 })
    expect(tail.inset).toBe(0)
    expect(tail.changed).toBe(false)
    // 窗口外的同值照收：不是永久忽略，用户真的又开键盘必须跟得上
    const later = nextKeyboardInset({ ...again(closed), next: 40, now: 2000 })
    expect(later.inset).toBe(40)
    expect(later.changed).toBe(true)
    // 窗口内但比收完时更高 = 真的又开键盘，也照收
    const reopen = nextKeyboardInset({ ...again(closed), next: 336, now: 1200 })
    expect(reopen.inset).toBe(336)
    expect(reopen.changed).toBe(true)
  })

  test('收完立刻重开一把更矮的键盘：那是真高度，不是尾巴（R3 + B2）', () => {
    // 平台在收完之后稳定报 300（切到一把更矮的输入法/键盘）：只比「更矮」绝不能吞
    const run = feed([300, 300], afterCollapse(336, 1000), { now: [1100, 1200] })
    expect(run.insets).toEqual([300, 300])
    expect(run.changed).toEqual([true, false])
  })

  test('用户自己收键盘（没有意图闩）：尾巴窗口照样按「收完时的高度」判定（B4）', () => {
    // 系统自己收（返回键 / 点空白）时闩没置，`closedFrom` 必须取**收完前那一帧**的高度；
    // 取成 `closingFrom`（=0）则窗口形同虚设，尾巴 40 会被照收、抬出去 40px
    const run = feed([0, 40], {
      inset: 336,
      closing: false,
      now: [1000, 1080],
    })
    expect(run.insets).toEqual([0, 0])
    expect(run.changed).toEqual([true, false])
    expect(run.state.closedFrom).toBe(336)
  })

  test('收起起点只许原地保大：拿动画中间高度当起点，尾部的回抬就能提前解闩（E）', () => {
    // 连调两次「主动收键盘」时，第二次读到的 `from` 只是收起动画里的**中间高度**（200）。
    // 页面用 `Math.max(from, keyboardClosingFromRef.current)` 保住第一次的 336：
    // 于是尾部那一下 220 仍然低于起点、照旧丢弃。
    const kept = feed([220, 220], { inset: 200, closing: true, closingFrom: 336 })
    expect(kept.insets).toEqual([200, 200])
    expect(kept.closings).toEqual([true, true])
    // 反证：起点一旦被下修成 200，同一串 220 就「越过起点」、连两帧后被认作键盘重开、闩被解开
    const lowered = feed([220, 220], { inset: 200, closing: true, closingFrom: 200 })
    expect(lowered.closings).toEqual([true, false])
    expect(lowered.insets).toEqual([200, 220])
  })

  test('终值只上报一次：丢弃那一帧的高度必须留住，否则永久停在中间值（G）', () => {
    // 安卓实测形态：`[200, 340]` 之后平台不再报 —— 340 只来一次，两帧制会丢掉它。
    const run = feed([200, 340], { inset: 336, closing: true, closingFrom: 336 })
    expect(run.insets).toEqual([200, 200])
    expect(run.changed).toEqual([true, false])
    // 丢弃的是「立刻落地这个动作」，不是「这一个高度」：候选值留在 `pending` 里
    expect(run.state.pending).toBe(340)
    // 页面到点兜底时落 `max(当前, 候选)`，才不会停在 200 被 340 的键盘盖住 140px
    expect(Math.max(run.state.inset, run.state.pending)).toBe(340)
  })

  test('两帧制落地时取「候选值」与「本帧」的较大者', () => {
    // 上一帧丢弃时记下 340，这一帧报 340 → 落地 340（不是把候选值丢掉再落地 340 之外的值）
    const run = feed([340, 340], { inset: 200, closing: true, closingFrom: 336 })
    expect(run.insets).toEqual([200, 340])
    expect(run.changed).toEqual([false, true])
    expect(run.state.pending).toBe(0)
    expect(run.state.closing).toBe(false)
    // 候选值比落地帧更高时取候选值：340 是平台报过的真高度，不许被后面的 336 覆盖成更矮
    const higher = feed([340, 336], { inset: 200, closing: true, closingFrom: 336 })
    expect(higher.insets).toEqual([200, 340])
  })

  test('无闩落地时同样取较大者，不让陈旧候选把高度落小', () => {
    // 纯函数契约：任何「落地」帧都不许把值落到候选值以下（页面侧落地即清候选，这里直接喂）
    const step = nextKeyboardInset({
      prev: 200,
      next: 180,
      closing: false,
      closingFrom: 0,
      closedFrom: 0,
      closedAt: 0,
      aboveFrom: 0,
      pending: 340,
      now: 1000,
    })
    expect(step.inset).toBe(340)
    expect(step.changed).toBe(true)
    expect(step.pending).toBe(0)
  })

  test('收尾尾巴的量级阈值两侧（`closedFrom = 336` 时 168 / 169）', () => {
    const base = afterCollapse(336, 1000)
    // 恰好一半（168 * 2 = 336，不小于 336 的一半）→ 不是残值量级，算是真高度
    const half = nextKeyboardInset({ ...againState(base), next: 168, now: 1200 })
    expect(half.inset).toBe(168)
    expect(half.changed).toBe(true)
    // 再高一档（169 * 2 = 338 > 336）同样是真高度
    const above = nextKeyboardInset({ ...againState(base), next: 169, now: 1200 })
    expect(above.inset).toBe(169)
    // 更矮一档就落进残值量级（166 * 2 = 332 < 336）→ 丢弃
    const below = nextKeyboardInset({ ...againState(base), next: 166, now: 1200 })
    expect(below.inset).toBe(0)
    expect(below.changed).toBe(false)
  })

  test('闩在时的尾巴基准取「收起起点」，不是最后一档高度（V1b）', () => {
    // 起点 336、收到 180 之后再报 0：闭合基准必须是 336，否则窗口判据整体失效
    const run = feed([180, 0], { inset: 336, closing: true, closingFrom: 336 })
    expect(run.state.closedFrom).toBe(336)
    // 反证：若基准取最后一档 180，随后一把 168 的残值就会被当真高度照收
    expect(run.state.closedFrom).not.toBe(180)
  })

  test('收到 0 必须把候选值一起清掉（否则下一次开键盘会被旧候选顶高）', () => {
    // 336 时平台报 340（两帧制的丢弃帧）→ 候选 340；紧接着报 0（真收完了）
    const run = feed([340, 0], { inset: 336, closing: true, closingFrom: 336 })
    expect(run.insets).toEqual([336, 0])
    expect(run.state.pending).toBe(0)
    // 尾巴窗口早过（9999 - 1001），这一帧就是真高度：候选没清的话会被 max(100, 340) 顶成 340
    const reopened = feed([100], { ...run.state, now: [9999] })
    expect(reopened.insets).toEqual([100])
  })

  test('尾巴残值不许升格为候选值（收完的动画残值不是「平台报过的高度」）', () => {
    // 336 收完报 0（closedAt = 1000），100ms 后补报 100 —— 量级差得远，是动画尾巴
    const run = feed([0, 100], {
      inset: 336,
      closing: true,
      closingFrom: 336,
      now: [1000, 1100],
    })
    expect(run.insets).toEqual([0, 0])
    expect(run.state.pending).toBe(0)
    // 残值一旦进了候选，哨兵兜底时就会把这条动画尾巴当成「平台报过的真高度」落下去
    expect(
      resolveSentinel({
        closing: false,
        seen: 0,
        pending: run.state.pending,
        height: 0,
        focused: true,
        rearms: 0,
      }).inset,
    ).toBe(0)
  })

  test('丢弃帧的候选值取「最高的那一次」，不是最后一帧（抖动序列里末帧更低）', () => {
    // 已经抬高的 200 上连着报 250、240：两帧都属于「等第二帧」的丢弃帧，候选必须留 250
    const run = feed([250, 240], { inset: 200, closing: true, closingFrom: 336 })
    expect(run.insets).toEqual([200, 200])
    expect(run.state.pending).toBe(250)
  })

  test('尾巴窗口的边界恰好含 400ms（401ms 才是窗口外）', () => {
    // 收到 0 那一帧 closedAt = 1000，400ms 后（1400）补报 100 仍算动画尾巴
    const inside = feed([0, 100], { inset: 336, now: [1000, 1400] })
    expect(inside.insets).toEqual([0, 0])
    // 401ms 就是窗口外：同一把 100 的键盘要照收
    const outside = feed([0, 100], { inset: 336, now: [1000, 1401] })
    expect(outside.insets).toEqual([0, 100])
  })

  test('非有限值一律不动，交给下一次事件', () => {
    const idle = nextKeyboardInset({
      prev: 336,
      next: Number.NaN,
      closing: false,
      closingFrom: 0,
      closedFrom: 0,
      closedAt: 0,
      aboveFrom: 0,
      pending: 0,
      now: 1000,
    })
    expect(idle.inset).toBe(336)
    expect(idle.changed).toBe(false)
    const closingIdle = nextKeyboardInset({
      prev: 336,
      next: Number.NaN,
      closing: true,
      closingFrom: 336,
      closedFrom: 0,
      closedAt: 0,
      aboveFrom: 1,
      pending: 0,
      now: 1000,
    })
    expect(closingIdle.inset).toBe(336)
    expect(closingIdle.changed).toBe(false)
    expect(closingIdle.closing).toBe(true)
    // 抖动计数不能被一帧 NaN 清掉，否则「连两帧」的判据会被非有限值反复重置
    expect(closingIdle.aboveFrom).toBe(1)
  })
})

describe('活性哨兵的结论：只看「报过的最高值」与焦点（#560 B1）', () => {
  test('还在输入框里（聚焦）：绝不猜 0，落报过的最高真实值', () => {
    // 平台报过与当前值相等的同一把键盘（切语音 336 → 500ms 内点回输入框还是 336）
    const same = resolveSentinel({
      closing: true,
      seen: 336,
      pending: 0,
      height: 336,
      focused: true,
      rearms: 0,
    })
    expect(same.releaseLatch).toBe(true)
    expect(same.inset).toBe(336)
    // 报过中间值 300 然后静默、键盘其实还开着：落 300，绝不写 0
    const mid = resolveSentinel({
      closing: true,
      seen: 300,
      pending: 0,
      height: 300,
      focused: true,
      rearms: 0,
    })
    expect(mid.inset).toBe(300)
  })

  test('报过但没报满：直接用报过的值，不许退回当前高度（否则先回抬一整个周期）', () => {
    // 平台只报了 100 就静默，而页面当前高度还是 336（收起动画没走完就断了）
    const plan = resolveSentinel({
      closing: true,
      seen: 100,
      pending: 0,
      height: 336,
      focused: true,
      rearms: 0,
    })
    // 退回到 336 = 输入栏被抬回上一轮的高度、并且要挂到下一次事件才纠正（正是 #560 的观感）
    expect(plan).toEqual({ releaseLatch: true, inset: 100, rearms: 0 })
  })

  test('已经失焦：键盘该走，归零', () => {
    const plan = resolveSentinel({
      closing: true,
      seen: 300,
      pending: 0,
      height: 300,
      focused: false,
      rearms: 0,
    })
    expect(plan.releaseLatch).toBe(true)
    expect(plan.inset).toBe(0)
  })

  test('候选取值参与兜底：终值只报过一次时落在候选值上（G），且不许退回当前高度', () => {
    const plan = resolveSentinel({
      closing: true,
      seen: 200,
      pending: 340,
      height: 200,
      focused: true,
      rearms: 0,
    })
    expect(plan.inset).toBe(340)
    // 没报满（平台只报过 100，页面当前高度还是 336）：落 100。
    // 退回 336 = 输入栏先被抬回上一轮的高度、还要挂到下一次事件才纠正（正是 #560 的观感）。
    expect(
      resolveSentinel({
        closing: true,
        seen: 100,
        pending: 0,
        height: 336,
        focused: true,
        rearms: 0,
      }),
    ).toEqual({ releaseLatch: true, inset: 100, rearms: 0 })
  })

  test('既没上报过、又仍聚焦：这一拍不下结论，重发一次再判（第二个周期）', () => {
    const first = resolveSentinel({
      closing: true,
      seen: 0,
      pending: 0,
      height: 336,
      focused: true,
      rearms: 0,
    })
    expect(first.releaseLatch).toBe(true)
    // 不许归零、也不许动高度；要求页面重新武装一次
    expect(first.inset).toBe(336)
    expect(first.rearms).toBe(1)
    // 第二个周期到点还是什么都没有：接受现状（保持当前高度），不再无限重发
    const second = resolveSentinel({
      closing: true,
      seen: 0,
      pending: 0,
      height: 336,
      focused: true,
      rearms: 1,
    })
    expect(second.inset).toBe(336)
    expect(second.rearms).toBe(1)
  })

  test('闩本来就不在：什么都不做（不释放、不动高度）', () => {
    const plan = resolveSentinel({
      closing: false,
      seen: 0,
      pending: 0,
      height: 336,
      focused: false,
      rearms: 0,
    })
    expect(plan.releaseLatch).toBe(false)
    expect(plan.inset).toBe(336)
  })
})

describe('刚开键盘就报来的 0 是上一次收键盘的迟到回执（#560 审查，纯函数表驱动）', () => {
  const base = { openRequestedAt: 1_000, focused: true }

  test('刚要求打开键盘、人还在输入框：这条 0 吞掉（旧收起动画的回执）', () => {
    expect(isStaleCloseReport({ ...base, next: 0, now: 1_050 })).toBe(true)
    // 「要求」与「报 0」同一毫秒也算：平台完全可能同批送达
    expect(isStaleCloseReport({ ...base, next: 0, now: 1_000 })).toBe(true)
  })

  test('窗口边界恰含 400ms，401ms 起照收（用户真收键盘必须跟得上）', () => {
    expect(isStaleCloseReport({ ...base, next: 0, now: 1_400 })).toBe(true)
    expect(isStaleCloseReport({ ...base, next: 0, now: 1_401 })).toBe(false)
  })

  test('人已经离开输入框：照收（真收键盘那一路 onBlur 已把焦点置假）', () => {
    expect(isStaleCloseReport({ ...base, focused: false, next: 0, now: 1_050 })).toBe(false)
  })

  test('正高度不是回执，永远照收', () => {
    expect(isStaleCloseReport({ ...base, next: 300, now: 1_050 })).toBe(false)
  })

  test('从没要求过打开键盘（0）：没有可比对的意图，照收', () => {
    expect(isStaleCloseReport({ ...base, openRequestedAt: 0, next: 0, now: 1_050 })).toBe(false)
  })

  test('窗口可覆盖，默认值与阶梯共用同一个常量', () => {
    expect(KEYBOARD_TAIL_WINDOW_MS).toBe(400)
    expect(isStaleCloseReport({ ...base, next: 0, now: 1_100, tailWindowMs: 50 })).toBe(false)
    expect(isStaleCloseReport({ ...base, next: 0, now: 1_020, tailWindowMs: 50 })).toBe(true)
  })
})
