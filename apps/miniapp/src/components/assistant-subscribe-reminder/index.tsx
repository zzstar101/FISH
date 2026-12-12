import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useState } from 'react'
import { authSnapshot } from '@/features/auth/store'
import { loadSubscribeRemaining } from '@/features/subscribe/api'
import { requestAllSubscribeKinds } from '@/features/subscribe/request'
import './index.scss'

/** 微信订阅消息剩余总量低于此值时主动弹气泡提醒（可调）。 */
const REMINDER_THRESHOLD = 3
const aria = (label: string) =>
  ({ 'aria-role': 'button', 'aria-label': label }) as Record<string, string>

/**
 * 微信提醒余额不足的**主动气泡**：不打开 AI 对话也会在右下角（AI 悬浮球上方）冒出来，
 * 提示「余额不足」，气泡内右侧带「去增加」按钮（按钮在气泡里，不往下堆）。
 * 样式与商品详情页的伴随导购气泡一致（毛玻璃）。
 *
 * 按钮点击必须在用户手势里同步发起 `requestAllSubscribeKinds`（微信硬约束），随后跳设置页。
 */
export default function AssistantSubscribeReminder({
  hidden,
  refreshKey,
}: {
  hidden?: boolean
  refreshKey?: number
}) {
  const [enabled, setEnabled] = useState(false)
  const [remaining, setRemaining] = useState<{ CHAT: number; TX: number; REVIEW: number } | null>(
    null,
  )

  useEffect(() => {
    // refreshKey 只用于“回到首页时强制重拉”，本身不参与渲染
    void refreshKey
    // 面板打开（hidden）时不显示全局气泡；未登录不发起必然 401 的请求。
    if (hidden) return
    if (!authSnapshot().user) {
      setEnabled(false)
      setRemaining(null)
      return
    }
    let cancelled = false
    void loadSubscribeRemaining().then((res) => {
      if (cancelled) return
      setEnabled(Boolean(res?.enabled))
      setRemaining(res ? res.remaining : null)
    })
    return () => {
      cancelled = true
    }
  }, [hidden, refreshKey])

  const total = remaining ? remaining.CHAT + remaining.TX + remaining.REVIEW : 0
  if (hidden || !enabled || remaining === null || total >= REMINDER_THRESHOLD) return null

  const goSubscribe = () => {
    // 微信硬约束：必须在点击手势里同步发起（requestAllSubscribeKinds 内部不先等待异步）。
    void requestAllSubscribeKinds().then((result) => {
      if (result) setRemaining(result.remaining)
      void Taro.navigateTo({ url: '/pkg-auth/pages/settings/index' })
    })
  }

  return (
    <View className="assistant-subscribe-reminder">
      <View className="assistant-subscribe-reminder__bubble">
        <Text className="assistant-subscribe-reminder__text">
          {`微信提醒余额只剩 ${total} 次，点「去增加」补充`}
        </Text>
        <View
          className="assistant-subscribe-reminder__btn"
          onClick={goSubscribe}
          {...aria('去增加微信消息提醒')}
        >
          <Text className="assistant-subscribe-reminder__btn-text">去增加</Text>
        </View>
      </View>
    </View>
  )
}
