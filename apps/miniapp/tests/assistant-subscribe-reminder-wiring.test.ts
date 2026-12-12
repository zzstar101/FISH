import { describe, expect, test } from 'bun:test'

/**
 * 「微信提醒余额不足」两处新增入口的订阅授权接线（弱验证，先例
 * `mylist-proposal-subscribe-wiring.test.ts`）：仓库没有 Taro 组件渲染基建，
 * 只能读源码文本钉住"在用户手势的同步阶段调、不 await"。
 *
 * 微信硬约束：`requestSubscribeMessage` 必须在点击回调里同步发起，调用前不能 await；
 * 一旦有人把 `await` 挪到调用之前，授权框就不再属于用户手势、直接失败且无告警。
 */

async function source(rel: string): Promise<string> {
  return Bun.file(new URL(rel, import.meta.url)).text()
}

function sliceFrom(code: string, start: string, end: string): string {
  const from = code.indexOf(start)
  expect(from, `源码里应出现 ${start}`).toBeGreaterThanOrEqual(0)
  const to = code.indexOf(end, from)
  expect(to, `${end} 应出现在 ${start} 之后`).toBeGreaterThanOrEqual(0)
  return code.slice(from, to)
}

describe('微信订阅提醒入口：手势内同步触发授权', () => {
  test('聊天面板「一键开启」：同步调用 requestAllSubscribeKinds 且不 await', async () => {
    const panel = await source('../src/components/assistant-panel/index.tsx')
    const fn = sliceFrom(panel, 'const openSubscribe = () => {', 'if (!open) return null')

    const requested = fn.indexOf('void requestAllSubscribeKinds()')
    expect(requested).toBeGreaterThanOrEqual(0)
    // 调用之前不能有任何 await（否则已脱离用户手势）
    expect(fn.slice(0, requested)).not.toContain('await')
    expect(fn).not.toContain('await requestAllSubscribeKinds')
    // 按钮确实绑到了这个处理函数
    expect(panel).toContain('onClick={openSubscribe}')
  })

  test('全局气泡「去增加」：同步调用 requestAllSubscribeKinds 且不 await', async () => {
    const bubble = await source('../src/components/assistant-subscribe-reminder/index.tsx')
    const fn = sliceFrom(bubble, 'const goSubscribe = () => {', 'return (')

    const requested = fn.indexOf('void requestAllSubscribeKinds()')
    expect(requested).toBeGreaterThanOrEqual(0)
    expect(fn.slice(0, requested)).not.toContain('await')
    expect(fn).not.toContain('await requestAllSubscribeKinds')
    expect(bubble).toContain('onClick={goSubscribe}')
  })
})
