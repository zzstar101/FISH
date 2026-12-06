import type {
  AssistantAction,
  AssistantCard,
  AssistantMessage,
} from '@fish/contracts/assistant/schema'
import { Image, Input, RichText, ScrollView, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import sendIcon from '@/assets/assistant/icon-send.png'
import type { AssistantIconAnchor } from '@/components/assistant-entry'
import {
  createSession,
  listMessages,
  listSessions,
  sendMessageStreamBackend,
} from '@/features/assistant/api'
import { markdownToRichText } from '@/features/assistant/format'
import { LOGIN_PAGE } from '@/features/auth/guard'
import { authSnapshot } from '@/features/auth/store'
import { loadSubscribeRemaining } from '@/features/subscribe/api'
import { requestAllSubscribeKinds } from '@/features/subscribe/request'
import { formatAmount } from '@/lib/money'
import { isApiError, isUnauthenticatedError } from '@/lib/request'
import { computePanelRect } from './geometry'
import './index.scss'

/** 首次打开给的示例问题：点一下就发，不让用户对着空白输入框想问题。 */
const QUICK_QUESTIONS = ['怎么面交', '帮我找机械键盘', '我的愿望有匹配吗', '怎么发布许愿']

/** 微信订阅消息剩余总量低于此值时，AI 主动提醒补充（可调）。 */
const SUBSCRIBE_REMINDER_THRESHOLD = 3
type SubscribeRemaining = { CHAT: number; TX: number; REVIEW: number }
const aria = (label: string) =>
  ({ 'aria-role': 'button', 'aria-label': label }) as Record<string, string>

/** 卡片类型徽标：跨模块卡片混排时一眼分清是在售、租赁、许愿还是匹配。 */
const CARD_BADGES: Record<AssistantCard['type'], string> = {
  listing: '在售',
  rental: '租赁',
  wish: '许愿',
  match: '匹配',
}

type UiMessage = AssistantMessage & {
  failed?: boolean
  /** 动作协议：助手只提议、用户确认才执行；状态只在本地，不落服务端。 */
  action?: AssistantAction | null
  actionState?: 'pending' | 'accepted' | 'dismissed'
}

/**
 * AI 助手悬浮面板：点首页圆形悬浮窗或「我的」入口行打开，浮在当前页之上，
 * 不跳页面、不挡全屏——有悬浮窗时面板按其位置贴对侧自适应摆放（不压图标、
 * 不被屏幕边缘裁掉）；「我的」页无悬浮窗时用样式表默认位置（屏幕上半部）。
 * 版式按定版草图：左上标题「鱼小应」、右上关闭、空态给「猜你想问」，
 * 底部一条长胶囊输入框，发送钮是胶囊右端的小圆钮。
 * 她的形象在面板外的圆形悬浮窗里：回答中由 onSendingChange 通知宿主切打字态。
 *
 * 会话与消息逻辑沿用原助手页：全部走模型、卡片由服务端真实数据组装。
 * 首次打开才拉历史，之后开关面板不重复请求；会话 id 只存内存，
 * 服务端会话列表是唯一真源（重进小程序仍能接上最近会话）。
 */
export default function AssistantPanel({
  open,
  onClose,
  onSendingChange,
  iconRect,
}: {
  open: boolean
  onClose: () => void
  /** 回答中状态外报：宿主据此把圆形悬浮窗切成打字态（「我的」页无悬浮窗，可不传）。 */
  onSendingChange?: (sending: boolean) => void
  /**
   * 圆形悬浮窗当前锚点（px）。传了就按它把面板放到图标对侧自适应避让；
   * 不传（如「我的」页，无悬浮窗）则用样式表的默认位置。
   */
  iconRect?: AssistantIconAnchor | null
}) {
  const [messages, setMessages] = useState<UiMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  /** 当前正在流式填充的助手占位消息 id；有它时不再显示额外的“正在输入”气泡。 */
  const [streamingId, setStreamingId] = useState<string | null>(null)
  const streamingIdRef = useRef<string | null>(null)
  const [provider, setProvider] = useState<'stub' | 'live' | null>(null)
  const [subscribeRemaining, setSubscribeRemaining] = useState<SubscribeRemaining | null>(null)
  const [anchor, setAnchor] = useState('')
  const [keyboardHeight, setKeyboardHeight] = useState(0)
  const sessionIdRef = useRef<string | null>(null)
  const initedRef = useRef(false)
  const loadingRef = useRef(false)
  /** 渐显令牌：每次发送/关闭面板都自增，旧的回调据此自我作废。 */
  const revealTokenRef = useRef(0)

  // 回答中状态同步给宿主（圆形悬浮窗的打字态靠它驱动）
  useEffect(() => {
    onSendingChange?.(sending)
  }, [sending, onSendingChange])

  // 面板打开即进入“模态”态：通知自定义 TabBar 禁用点击（页面层由遮罩负责）。
  useEffect(() => {
    Taro.eventCenter.trigger('assistant-modal', open)
  }, [open])
  useEffect(() => {
    return () => {
      Taro.eventCenter.trigger('assistant-modal', false)
    }
  }, [])

  const scrollToBottom = useCallback((id: string) => {
    // 先清再设，保证同一 id 也能重新触发滚动
    setAnchor('')
    setTimeout(() => setAnchor(id), 30)
  }, [])

  // 首次打开拉最近会话与历史；未登录则关面板去登录页。
  // initedRef 只在加载成功后置位：失败（弱网、未登录跳走又回来）不置位，
  // 下次打开自动重试，不让一次失败把整个会话的历史加载堵死。
  useEffect(() => {
    if (!open || initedRef.current || loadingRef.current) return
    loadingRef.current = true
    void (async () => {
      try {
        const sessions = await listSessions()
        const latest = sessions[0]
        if (latest) {
          sessionIdRef.current = latest.id
          const history = await listMessages(latest.id)
          setMessages(history)
          const last = history[history.length - 1]
          if (last) scrollToBottom(last.id)
        }
        initedRef.current = true
      } catch (error) {
        if (isUnauthenticatedError(error)) {
          onClose()
          void Taro.navigateTo({ url: LOGIN_PAGE })
        }
      } finally {
        loadingRef.current = false
      }
    })()
  }, [open, onClose, scrollToBottom])

  // 键盘弹起时把面板整体抬到键盘上方，输入行始终可见。
  // 与会话页同一套规矩：自己补偿键盘高度时 Input 必须关 adjustPosition，
  // 否则平台再推一次页面会双重生效；低版本基础库没有这个 API，要先守卫。
  useEffect(() => {
    if (!open || typeof Taro.onKeyboardHeightChange !== 'function') return
    const handler = (res: { height: number }) => setKeyboardHeight(res.height)
    Taro.onKeyboardHeightChange(handler)
    return () => {
      Taro.offKeyboardHeightChange(handler)
      setKeyboardHeight(0)
    }
  }, [open])

  // 关闭面板时中断进行中的渐显：避免收起后仍继续 setState，也避免悬浮图标停留在打字态。
  useEffect(() => {
    if (!open) {
      revealTokenRef.current += 1
      // 关面板时若还在流式：把未完成的空/半截占位气泡一起清掉，避免重开残留。
      const staleId = streamingIdRef.current
      if (staleId) {
        setMessages((prev) => prev.filter((item) => item.id !== staleId))
        streamingIdRef.current = null
        setStreamingId(null)
      }
      setSending(false)
    }
  }, [open])

  // 每次打开面板读一次微信提醒剩余；低于阈值就在顶部提醒（AI 主动提醒 / 对话中顺带提醒）。
  useEffect(() => {
    if (!open || !authSnapshot().user) {
      setSubscribeRemaining(null)
      return
    }
    void loadSubscribeRemaining().then((res) => {
      setSubscribeRemaining(res?.enabled ? res.remaining : null)
    })
  }, [open])

  const doSend = async (content: string) => {
    const text = content.trim()
    if (!text || sending) return
    setSending(true)
    const requestToken = ++revealTokenRef.current
    const optimistic: UiMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      content: text,
      cards: [],
      createdAt: new Date().toISOString(),
    }
    setMessages((prev) => [...prev, optimistic])
    scrollToBottom(optimistic.id)
    setInput('')

    try {
      if (!sessionIdRef.current) {
        const session = await createSession()
        sessionIdRef.current = session.id
      }
      // 后端模式：真·SSE 逐 token（宿主不支持分块时自动回退整包）
      const token = requestToken
      const replyId = `local-a-${Date.now()}`
      streamingIdRef.current = replyId
      setStreamingId(replyId)
      setMessages((prev) => [
        ...prev,
        {
          id: replyId,
          role: 'assistant',
          content: '',
          cards: [],
          createdAt: new Date().toISOString(),
        },
      ])
      scrollToBottom(replyId)
      let acc = ''
      const result = await sendMessageStreamBackend(sessionIdRef.current, text, (delta) => {
        if (token !== revealTokenRef.current) return
        acc += delta
        setMessages((prev) =>
          prev.map((item) => (item.id === replyId ? { ...item, content: acc } : item)),
        )
      })
      if (token !== revealTokenRef.current) return
      setProvider(result.provider)
      setMessages((prev) =>
        prev.map((item) =>
          item.id === replyId
            ? {
                ...item,
                content: result.message.content,
                cards: result.message.cards,
                action: result.action,
                actionState: result.action ? 'pending' : undefined,
              }
            : item,
        ),
      )
      scrollToBottom(replyId)
    } catch (error) {
      if (requestToken !== revealTokenRef.current) return
      setMessages((prev) =>
        prev.map((item) => (item.id === optimistic.id ? { ...item, failed: true } : item)),
      )
      // 流式占位没有结果：移除空助手气泡，避免留下一个空框。
      if (streamingIdRef.current) {
        const failedId = streamingIdRef.current
        setMessages((prev) => prev.filter((item) => item.id !== failedId))
        streamingIdRef.current = null
        setStreamingId(null)
      }
      // 内联错误气泡（状态完整：不只依赖 toast）
      setMessages((prev) => [
        ...prev,
        {
          id: `local-err-${Date.now()}`,
          role: 'assistant',
          content: '网络有点问题，请重试',
          cards: [],
          createdAt: new Date().toISOString(),
        },
      ])
      if (isUnauthenticatedError(error)) {
        onClose()
        void Taro.navigateTo({ url: LOGIN_PAGE })
      } else if (isApiError(error)) {
        void Taro.showToast({ title: error.message, icon: 'none' })
      }
    } finally {
      if (requestToken === revealTokenRef.current) {
        streamingIdRef.current = null
        setStreamingId(null)
        setSending(false)
      }
    }
  }

  const openCard = (card: AssistantCard) => {
    // 先关面板再走：许愿卡指向的是原生 Tab 页，只能 switchTab；其余 navigateTo
    onClose()
    if (card.type === 'wish') {
      void Taro.switchTab({ url: card.route })
      return
    }
    void Taro.navigateTo({ url: card.route })
  }

  const resolveAction = (messageId: string, accepted: boolean) => {
    const item = messages.find((entry) => entry.id === messageId)
    if (!item?.action) return
    setMessages((prev) =>
      prev.map((entry) =>
        entry.id === messageId
          ? { ...entry, actionState: accepted ? 'accepted' : 'dismissed' }
          : entry,
      ),
    )
    if (accepted) {
      onClose()
      void Taro.navigateTo({
        url: `/pkg-social/pages/wish-publish/index?keyword=${encodeURIComponent(item.action.title)}`,
      })
    }
  }

  // 面板避让定位：有图标锚点时按对侧自适应，无图标（「我的」页）用样式表默认位置。
  const panelStyle = useMemo<CSSProperties | undefined>(() => {
    if (!iconRect) {
      return keyboardHeight > 0 ? { bottom: `${keyboardHeight + 12}px` } : undefined
    }
    let info: {
      windowWidth: number
      windowHeight: number
      statusBarHeight?: number
      safeArea?: { top: number; bottom: number }
    }
    try {
      info = Taro.getWindowInfo() as unknown as typeof info
    } catch {
      // 旧基础库 / H5 无 getWindowInfo：退回 getSystemInfoSync，避免白屏。
      info = Taro.getSystemInfoSync() as unknown as typeof info
    }
    // 窗口尺寸尚未就绪（异常/过早调用）时不套用避让，退回样式表默认，避免算出 0×0 面板。
    if (!info.windowWidth || !info.windowHeight) return undefined
    const safeTop = info.safeArea?.top ?? info.statusBarHeight ?? 0
    const safeBottom = info.safeArea ? Math.max(0, info.windowHeight - info.safeArea.bottom) : 0
    const rect = computePanelRect(
      iconRect,
      info.windowWidth,
      info.windowHeight,
      safeTop,
      safeBottom,
      keyboardHeight,
    )
    return {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      right: 'auto',
      bottom: 'auto',
    }
  }, [iconRect, keyboardHeight])

  const subscribeTotal = subscribeRemaining
    ? subscribeRemaining.CHAT + subscribeRemaining.TX + subscribeRemaining.REVIEW
    : 0
  const showSubscribeReminder =
    subscribeRemaining !== null && subscribeTotal < SUBSCRIBE_REMINDER_THRESHOLD
  const openSubscribe = () => {
    // 微信硬约束：必须在点击手势里同步发起（requestAllSubscribeKinds 内部不先等待异步）。
    void requestAllSubscribeKinds().then((result) => {
      if (result) setSubscribeRemaining(result.remaining)
      onClose()
      void Taro.navigateTo({ url: '/pkg-auth/pages/settings/index' })
    })
  }

  if (!open) return null

  return (
    <>
      <View className="assistant-panel__mask" onClick={onClose} catchMove />
      <View className="assistant-panel" style={panelStyle}>
        <View className="assistant-panel__head">
          <Text className="assistant-panel__name">鱼小应</Text>
          {provider === 'stub' ? <Text className="assistant-panel__badge">演示模式</Text> : null}
          <View className="assistant-panel__close" onClick={onClose} {...aria('关闭助手')}>
            <Text>✕</Text>
          </View>
        </View>

        {showSubscribeReminder ? (
          <View className="assistant-panel__reminder">
            <Text className="assistant-panel__reminder-text">
              {`小应提醒：微信提醒只剩 ${subscribeTotal} 次，点「一键开启」补充`}
            </Text>
            <View
              className="assistant-panel__reminder-btn"
              onClick={openSubscribe}
              {...aria('一键开启微信消息提醒')}
            >
              <Text className="assistant-panel__reminder-btn-text">一键开启</Text>
            </View>
          </View>
        ) : null}

        <ScrollView
          className="assistant-panel__scroll"
          scrollY
          scrollIntoView={anchor}
          scrollWithAnimation
          {...({ 'aria-role': 'log', 'aria-live': 'polite', 'aria-label': '对话消息' } as Record<
            string,
            string
          >)}
        >
          {messages.length === 0 ? (
            <View className="assistant-panel__welcome">
              <Text className="assistant-panel__guess-label">猜你想问</Text>
              <View className="assistant-panel__chips">
                {QUICK_QUESTIONS.map((question) => (
                  <View
                    key={question}
                    className="assistant-panel__chip"
                    onClick={() => void doSend(question)}
                  >
                    <Text>{question}</Text>
                  </View>
                ))}
              </View>
            </View>
          ) : (
            messages.map((item) => (
              <View
                key={item.id}
                id={item.id}
                className={`assistant-panel__row assistant-panel__row--${item.role}`}
              >
                <View className={`assistant-panel__bubble assistant-panel__bubble--${item.role}`}>
                  {item.role === 'assistant' && item.id === streamingId && item.content === '' ? (
                    <Text className="assistant-panel__typing">小应正在输入…</Text>
                  ) : item.role === 'assistant' ? (
                    <RichText
                      className="assistant-panel__rich"
                      nodes={markdownToRichText(item.content)}
                    />
                  ) : (
                    <Text className="assistant-panel__content">{item.content}</Text>
                  )}
                  {item.failed ? (
                    <Text
                      className="assistant-panel__retry"
                      onClick={() => void doSend(item.content)}
                    >
                      发送失败，点这里重试
                    </Text>
                  ) : null}
                </View>
                {item.cards.length > 0 ? (
                  <View className="assistant-panel__cards">
                    {item.cards.map((card) => (
                      <View
                        key={card.id}
                        className="assistant-panel__card"
                        onClick={() => openCard(card)}
                      >
                        <View className="assistant-panel__card-main">
                          <View className="assistant-panel__card-title-row">
                            <Text className="assistant-panel__card-badge">
                              {CARD_BADGES[card.type]}
                            </Text>
                            <Text className="assistant-panel__card-title">{card.title}</Text>
                          </View>
                          {card.subtitle ? (
                            <Text className="assistant-panel__card-sub">{card.subtitle}</Text>
                          ) : null}
                        </View>
                        {card.priceCents !== null ? (
                          <Text className="assistant-panel__card-price">
                            {formatAmount(card.priceCents)}
                            {card.type === 'rental' ? '/天' : ''}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}
                {item.action && item.actionState === 'pending' ? (
                  <View className="assistant-panel__action">
                    <Text className="assistant-panel__action-text">
                      暂时没有在售的「{item.action.title}
                      」。可以发布一条许愿，有人出的时候会通知你。
                    </Text>
                    <View className="assistant-panel__action-btns">
                      <View
                        className="assistant-panel__action-btn assistant-panel__action-btn--primary"
                        onClick={() => resolveAction(item.id, true)}
                      >
                        <Text>发布许愿</Text>
                      </View>
                      <View
                        className="assistant-panel__action-btn"
                        onClick={() => resolveAction(item.id, false)}
                      >
                        <Text>不用了</Text>
                      </View>
                    </View>
                  </View>
                ) : null}
                {item.action && item.actionState === 'accepted' ? (
                  <Text className="assistant-panel__action-done">
                    已打开许愿发布页，补上分类和预算就能发布
                  </Text>
                ) : null}
              </View>
            ))
          )}
          {sending && streamingId === null ? (
            <View className="assistant-panel__row assistant-panel__row--assistant">
              <View className="assistant-panel__bubble assistant-panel__bubble--assistant">
                <Text className="assistant-panel__typing">小应正在输入…</Text>
              </View>
            </View>
          ) : null}
          <View id="assistant-bottom" className="assistant-panel__bottom-pad" />
        </ScrollView>

        <View className="assistant-panel__bar">
          <View className="assistant-panel__pill">
            <Input
              className="assistant-panel__input"
              value={input}
              placeholder="问问小应…"
              aria-label="给小应发消息"
              confirmType="send"
              adjustPosition={false}
              onInput={(event) => setInput(event.detail.value)}
              onConfirm={() => void doSend(input)}
            />
            <View
              className={`assistant-panel__send ${input.trim() && !sending ? '' : 'assistant-panel__send--disabled'}`}
              onClick={() => void doSend(input)}
              {...aria('发送消息')}
            >
              <Image className="assistant-panel__send-icon" src={sendIcon} mode="aspectFit" />
            </View>
          </View>
        </View>
      </View>
    </>
  )
}
