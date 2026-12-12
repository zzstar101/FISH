import { describe, expect, test } from 'bun:test'

/**
 * 助手聊天窗「跟随图标避让」的**接线**测试（源码片段钉住，先例 `tests/home-mount-wiring.test.ts`）。
 *
 * 纯几何函数由 `tests/assistant-panel-geometry.test.ts` 覆盖；但几何再对，只要
 * `home` 忘了把锚点传下去、或面板忘了调用 `computePanelRect` / 忘了把
 * `iconRect` 与 `keyboardHeight` 作为实参喂进去、或忘了套用样式，功能就会失效，
 * 而类型检查与纯函数测试都不会报错。这里用**去注释+空白归一后的整段片段**把这些接线钉住，
 * 而不是只匹配零散标识符，避免「逻辑反转仍全绿」。
 */

const homeUrl = new URL('../src/pages/home/index.tsx', import.meta.url)
const entryUrl = new URL('../src/components/assistant-entry/index.tsx', import.meta.url)
const panelUrl = new URL('../src/components/assistant-panel/index.tsx', import.meta.url)

async function source(url: URL): Promise<string> {
  return await Bun.file(url).text()
}

/** 去注释 + 空白归一：注释里出现的标识符不算实现（先例 back-top-scroll-source.test.ts）。 */
function squash(input: string): string {
  return input
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
}

describe('助手聊天窗避让接线', () => {
  test('home 保存图标锚点状态，并把 onPositionChange / iconRect 传给入口与面板', async () => {
    const src = squash(await source(homeUrl))
    expect(src).toContain('useState<AssistantIconAnchor | null>(null)')
    expect(src).toContain('onPositionChange={setAssistantIconPos}')
    expect(src).toContain('iconRect={assistantIconPos}')
  })

  test('入口把当前锚点（px）回报出去，并在展开态拖动时节流回报', async () => {
    const src = squash(await source(entryUrl))
    expect(src).toContain(
      'onPositionChange?.({ left: current.left, top: current.top, size: toPx(size, width) })',
    )
    // 展开态拖动时按时间戳节流回报；收起态不回报。
    expect(src).toContain('if (elevated) {')
    expect(src).toContain('now - lastReportRef.current >= 66')
  })

  test('面板用 iconRect 与 keyboardHeight 调用 computePanelRect，并把结果套到内联样式', async () => {
    const src = squash(await source(panelUrl))
    expect(src).toContain("from './geometry'")
    // 真把 iconRect、键盘高作为实参喂进几何函数（改坏成常量/写死键盘会在这里变红）。
    expect(src).toMatch(
      /computePanelRect\(\s*iconRect,\s*info\.windowWidth,\s*info\.windowHeight,\s*safeTop,\s*safeBottom,\s*keyboardHeight,/,
    )
    // 无锚点时退回默认样式；有锚点时才用 panelStyle 覆盖位置。
    expect(src).toContain('if (!iconRect) {')
    expect(src).toContain('style={panelStyle}')
  })

  test('面板接了键盘高度监听并把它纳入定位依赖（否则键盘避让/跟随会静默失效）', async () => {
    const src = squash(await source(panelUrl))
    // 键盘高度监听链：删掉任一环，keyboardHeight 恒为 0，键盘避让失效而几何测试仍全绿。
    expect(src).toContain('Taro.onKeyboardHeightChange(handler)')
    expect(src).toContain('Taro.offKeyboardHeightChange(handler)')
    expect(src).toContain('setKeyboardHeight(res.height)')
    // 定位 useMemo 必须依赖 iconRect 与 keyboardHeight：删掉 iconRect 则拖动时面板不再跟随。
    expect(src).toContain('}, [iconRect, keyboardHeight])')
  })
})
