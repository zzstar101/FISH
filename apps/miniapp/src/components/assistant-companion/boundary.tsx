import { Component, type ReactNode } from 'react'

/**
 * 伴随点评的错误边界：它只是详情页的“附加功能”，任何渲染异常都不该把整页打崩。
 * 出错时静默降级（不渲染），并把原始错误打到 console 方便定位。
 */
export default class AssistantCompanionBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch(error: unknown) {
    console.error('[assistant-companion] render failed（不影响详情页）', error)
  }

  override render() {
    return this.state.failed ? null : this.props.children
  }
}
