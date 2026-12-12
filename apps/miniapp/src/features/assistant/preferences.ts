import Taro from '@tarojs/taro'

/**
 * AI 伴随点评的用户偏好（本地存储，不写后端）。
 *
 * 商品详情页的伴随小应是可关闭的：设置页「AI 伴随点评」开关写这里；
 * 组件挂载时读取，并用 `Taro.eventCenter` 订阅实时变化。
 */
const KEY = 'assistant-companion-enabled-v1'
export const COMPANION_PREF_EVENT = 'assistant-companion-pref'

export function isCompanionEnabled(): boolean {
  try {
    const raw = Taro.getStorageSync(KEY)
    return !(raw === '0' || raw === 0 || raw === false)
  } catch {
    return true
  }
}

export function setCompanionEnabled(enabled: boolean): void {
  try {
    Taro.setStorageSync(KEY, enabled ? '1' : '0')
  } catch {
    // 存储不可用时只影响偏好记忆，不影响本次开关
  }
  Taro.eventCenter.trigger(COMPANION_PREF_EVENT, enabled)
}
