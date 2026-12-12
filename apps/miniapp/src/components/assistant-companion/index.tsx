import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import AssistantAvatar from '@/components/assistant-avatar'
import { fetchListingComments } from '@/features/assistant/api'
import { COMPANION_PREF_EVENT, isCompanionEnabled } from '@/features/assistant/preferences'
import { isApiError, isUnauthenticatedError } from '@/lib/request'
import type { MockListing } from '@/mock/types'
import './index.scss'

type Bubble = { id: number; text: string; leaving?: boolean }
type Status = 'loading' | 'ready' | 'error'

/** 小程序消费级 aria 属性（Taro 类型未覆盖，用对象展开透传）。 */
const aria = (label: string) =>
  ({ 'aria-role': 'button', 'aria-label': label }) as Record<string, string>
const MAX_BUBBLES = 3
const BUBBLE_TTL_MS = 14000

/**
 * 商品详情页的「伴随式导购」小应：右下角常驻小球，自动读取当前商品并逐条冒点评气泡。
 * 只走服务端 `/assistant/listings/:id/comments`（无本地直连）。
 * 有加载 / 失败 / 空 状态；可点「不再提示」收起（本次会话），点小球重试。
 */
export default function AssistantCompanion({ listing }: { listing: MockListing }) {
  const [bubbles, setBubbles] = useState<Bubble[]>([])
  const [status, setStatus] = useState<Status>('loading')
  /** 用户是否启用「AI 伴随点评」（设置页开关，本地偏好）。 */
  const [enabled, setEnabled] = useState(() => isCompanionEnabled())
  useEffect(() => {
    const handler = (value: boolean) => setEnabled(Boolean(value))
    Taro.eventCenter.on(COMPANION_PREF_EVENT, handler)
    return () => {
      Taro.eventCenter.off(COMPANION_PREF_EVENT, handler)
    }
  }, [])
  const [hidden, setHidden] = useState(false)
  const [nonce, setNonce] = useState(0)
  const seqRef = useRef(0)
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([])

  useEffect(() => {
    if (hidden || !enabled) {
      if (!enabled) {
        setBubbles([])
        setStatus('loading')
      }
      return
    }
    // nonce 仅用于「点小球重新点评」时强制重跑本 effect
    void nonce
    const timers = timersRef.current
    let cancelled = false
    setBubbles([])
    setStatus('loading')
    void (async () => {
      let comments: string[] = []
      try {
        comments = await fetchListingComments(listing.id)
      } catch (error) {
        if (cancelled) return
        // 未登录 / 后端未配置智能点评：静默不打扰；其余错误才显示可重试气泡。
        if (
          isUnauthenticatedError(error) ||
          (isApiError(error) && error.code === 'ASSISTANT_NOT_CONFIGURED')
        ) {
          setHidden(true)
          return
        }
        setStatus('error')
        return
      }
      if (cancelled) return
      setStatus('ready')
      comments.slice(0, MAX_BUBBLES).forEach((text, index) => {
        const show = setTimeout(
          () => {
            const id = ++seqRef.current
            setBubbles((prev) => [...prev, { id, text }].slice(-MAX_BUBBLES))
            const fade = setTimeout(() => {
              setBubbles((prev) =>
                prev.map((bubble) => (bubble.id === id ? { ...bubble, leaving: true } : bubble)),
              )
              const remove = setTimeout(
                () => setBubbles((prev) => prev.filter((bubble) => bubble.id !== id)),
                400,
              )
              timers.push(remove)
            }, BUBBLE_TTL_MS)
            timers.push(fade)
          },
          400 + index * 1000,
        )
        timers.push(show)
      })
    })()
    return () => {
      cancelled = true
      for (const timer of timers) clearTimeout(timer)
      timersRef.current = []
    }
  }, [listing, nonce, hidden, enabled])

  const dismiss = () => {
    setHidden(true)
    setBubbles([])
    for (const timer of timersRef.current) clearTimeout(timer)
    timersRef.current = []
  }

  const retry = () => {
    setHidden(false)
    setNonce((value) => value + 1)
  }

  if (!enabled) return null

  return (
    <View className="assistant-companion">
      <View className="assistant-companion__bubbles">
        {status === 'loading' && !hidden ? (
          <View className="assistant-companion__bubble">
            <Text className="assistant-companion__bubble-text">小应正在看这件商品…</Text>
          </View>
        ) : null}
        {status === 'error' && !hidden ? (
          <View className="assistant-companion__bubble" onClick={retry} {...aria('重新点评')}>
            <Text className="assistant-companion__bubble-text">暂时看不了这件商品，点这里重试</Text>
          </View>
        ) : null}
        {bubbles.map((bubble) => (
          <View
            key={bubble.id}
            className={`assistant-companion__bubble${bubble.leaving ? ' is-leaving' : ''}`}
            onClick={() => setBubbles((prev) => prev.filter((item) => item.id !== bubble.id))}
          >
            <Text className="assistant-companion__bubble-text">{bubble.text}</Text>
          </View>
        ))}
      </View>
      <View
        className="assistant-companion__avatar"
        onClick={retry}
        {...aria('AI 导购小应，点击重新点评')}
      >
        <AssistantAvatar state="idle" size={108} />
      </View>
      {!hidden && status !== 'error' ? (
        <View className="assistant-companion__dismiss" onClick={dismiss} {...aria('不再提示')}>
          <Text className="assistant-companion__dismiss-text">不再提示</Text>
        </View>
      ) : null}
    </View>
  )
}
