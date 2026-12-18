import { ACCOUNT_DELETION_COOLING_OFF_DAYS } from '@fish/contracts/account-deletion/schema'
import { Button, Image, PageContainer, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { type ReactNode, useState } from 'react'
import { BADGE } from '@/assets/badge'
import { ICONS } from '@/assets/lib-icons'
import AppVersion from '@/components/app-version'
import TopBar from '@/components/top-bar'
import UserAvatar from '@/components/user-avatar'
import { useAuthGuard } from '@/features/auth/guard'
import { clearLocalSession, revokeServerSession, useAuth } from '@/features/auth/store'
import { usePhoneBind } from '@/features/auth/use-phone-bind'
import {
  COMMENT_POLICIES,
  NOTIFY_KEYS,
  parseStoredPrefs,
  SETTINGS_STORAGE_KEY,
} from '@/features/settings/preferences'
import { NOTIFY_PREFS_EVENT } from '@/features/settings/unread-badge'
import { requestAllSubscribeKinds } from '@/features/subscribe/request'
import { goBackOrTab } from '@/lib/nav-back'
import { settings } from '@/lib/settings-defaults'
import type { MockSettings } from '@/mock/types'
import { NOTIFY_LABELS, notificationControls } from './view'
import './index.scss'

const readStorage = (): unknown => {
  try {
    return Taro.getStorageSync(SETTINGS_STORAGE_KEY)
  } catch {
    return null
  }
}

type Panel = 'notifications' | 'comments' | 'logout'

function Arrow() {
  return <Image className="st__arrow" src={ICONS.chevronRightMuted} mode="aspectFit" aria-hidden />
}

function SettingsRow({
  icon,
  label,
  children,
  onClick,
}: {
  icon: string
  label: string
  children?: ReactNode
  onClick: () => void
}) {
  return (
    <View className="st__row" aria-role="button" onClick={onClick}>
      <Image className="st__icon" src={icon} mode="aspectFit" aria-hidden />
      <Text className="st__label">{label}</Text>
      {children ? <View className="st__value">{children}</View> : null}
      <Arrow />
    </View>
  )
}

export default function Settings() {
  useAuthGuard()
  const { user } = useAuth()
  const { binding, onGetPhoneNumber } = usePhoneBind()
  const [prefs, setPrefs] = useState(() => parseStoredPrefs(readStorage(), settings()))
  const [panel, setPanel] = useState<Panel | null>(null)
  const [loggingOut, setLoggingOut] = useState(false)

  const verified = user?.authStatus === 'VERIFIED'
  const notifications = notificationControls(prefs)
  const navigate = (url: string) => void Taro.navigateTo({ url })
  const toast = (title: string) => void Taro.showToast({ title, icon: 'none' })
  const closePanel = () => {
    if (!loggingOut) setPanel(null)
  }

  const persist = (patch: Partial<MockSettings>) => {
    try {
      const base = parseStoredPrefs(Taro.getStorageSync(SETTINGS_STORAGE_KEY), prefs)
      const next = { ...base, ...patch }
      Taro.setStorageSync(SETTINGS_STORAGE_KEY, next)
      setPrefs(next)
    } catch {
      toast('偏好保存失败，请重试')
      return false
    }
    if (NOTIFY_KEYS.some((key) => key in patch)) {
      Taro.eventCenter.trigger(NOTIFY_PREFS_EVENT)
    }
    return true
  }

  const subscribe = () => {
    void requestAllSubscribeKinds().then((result) => {
      if (result === null) {
        toast('本次未能订阅微信提醒')
        return
      }
      const { CHAT, TX, REVIEW } = result.remaining
      toast(`微信提醒剩余 ${CHAT + TX + REVIEW} 次`)
    })
  }

  const onLogout = () => {
    if (loggingOut) return
    setLoggingOut(true)
    void (async () => {
      // 分两步：先注销服务端会话并把必要的告知走完，再本地登出。
      // 本地登出会广播 `anonymous`，守卫随即把本页跳去登录页 ——
      // 若把提示写在登出之后，弹窗会落在正在卸载的页面上（弱网下等于不提示）。
      const serverRevoked = await revokeServerSession()
      setLoggingOut(false)
      setPanel(null)
      if (!serverRevoked) {
        await Taro.showModal({
          title: '已在本机退出',
          content: '服务器没有响应，登录会话可能仍然有效。联网后建议再退出一次。',
          showCancel: false,
          confirmText: '知道了',
        })
      }
      // 到这里才真正登出：守卫负责跳登录页，页面自己不再跳
      clearLocalSession()
    })()
  }

  return (
    <View className="st">
      <TopBar
        back
        spacer
        title="设置"
        titleAlign="center"
        variant="plain"
        onBack={() => void goBackOrTab('/pages/profile/index')}
      />
      <View className="st__content">
        <View
          className="st__profile"
          aria-role="button"
          aria-label={`${user?.nickname ?? '—'}，编辑个人资料`}
          onClick={() => navigate('/pkg-auth/pages/profile-edit/index')}
        >
          <UserAvatar className="st__avatar" src={user?.avatarUrl} />
          <View className="st__identity">
            <View className="st__name-row">
              <Text className="st__name">{user?.nickname ?? '—'}</Text>
              {verified ? (
                <Image className="st__badge" src={BADGE.verified} mode="aspectFit" />
              ) : null}
            </View>
            <Text className="st__uid">UID {user?.uid ?? '—'}</Text>
          </View>
          <Text className="st__edit">编辑资料</Text>
        </View>

        <View className="st__account">
          <View
            className="st__credential st__email"
            aria-role="button"
            onClick={() => navigate('/pkg-auth/pages/verify/index')}
          >
            <Text className="st__field">教育邮箱</Text>
            <Text className={user && !verified ? 'st__status is-action' : 'st__status'}>
              {user ? (verified ? '已验证' : '去验证') : '—'}
            </Text>
            <Arrow />
          </View>
          {user && !user.phoneBound ? (
            <Button
              className="st__credential st__bind"
              openType="getPhoneNumber"
              disabled={binding}
              onGetPhoneNumber={onGetPhoneNumber}
            >
              <Text className="st__field">手机号</Text>
              <Text className="st__status is-action">{binding ? '绑定中…' : '去绑定'}</Text>
              <Arrow />
            </Button>
          ) : (
            <View className="st__credential">
              <Text className="st__field">手机号</Text>
              <Text className="st__status">{user ? (user.maskedPhone ?? '已绑定') : '—'}</Text>
            </View>
          )}
        </View>

        <View className="st__group">
          <SettingsRow
            icon={ICONS.bellFg}
            label="消息红点"
            onClick={() => setPanel('notifications')}
          >
            <Text>{notifications.summary}</Text>
          </SettingsRow>
          <SettingsRow icon={ICONS.mailFg} label="微信消息提醒" onClick={subscribe}>
            <Text>订阅一次</Text>
          </SettingsRow>
        </View>

        <View className="st__group">
          <SettingsRow icon={ICONS.chatFg} label="留言偏好" onClick={() => setPanel('comments')}>
            <Text>{prefs.commentPolicy}</Text>
          </SettingsRow>
          <SettingsRow
            icon={ICONS.shieldFg}
            label="黑名单"
            onClick={() => navigate('/pkg-auth/pages/blocked/index')}
          />
        </View>

        <View className="st__group">
          <SettingsRow
            icon={ICONS.feedbackFg}
            label="意见反馈"
            onClick={() => navigate('/pkg-legal/pages/feedback/index')}
          />
          <SettingsRow
            icon={ICONS.infoFg}
            label="关于鱼小应"
            onClick={() => navigate('/pkg-legal/pages/about/index')}
          >
            <AppVersion />
          </SettingsRow>
          <View className="st__legal">
            <View
              className="st__link"
              aria-role="link"
              onClick={() => navigate('/pkg-legal/pages/terms/index')}
            >
              <Text>用户协议</Text>
            </View>
            <View
              className="st__link"
              aria-role="link"
              onClick={() => navigate('/pkg-legal/pages/privacy/index')}
            >
              <Text>隐私政策</Text>
            </View>
          </View>
        </View>

        <View className="st__logout" aria-role="button" onClick={() => setPanel('logout')}>
          <Text>退出登录</Text>
        </View>
        <View
          className="st__delete"
          aria-role="button"
          onClick={() => navigate('/pkg-auth/pages/account-deletion/index')}
        >
          <Text>注销账号</Text>
          <Text className="st__cooling">{ACCOUNT_DELETION_COOLING_OFF_DAYS} 天内可撤回</Text>
          <Arrow />
        </View>
      </View>

      <PageContainer
        show={panel !== null}
        round
        zIndex={200}
        onClickOverlay={closePanel}
        onBeforeLeave={closePanel}
      >
        <View className="st__sheet">
          {panel === 'notifications' ? (
            <>
              <View className="st__sheet-head">
                <Text className="st__sheet-title">消息红点</Text>
                <View
                  className="st__bulk"
                  aria-role="button"
                  onClick={() => persist(notifications.patch)}
                >
                  <Text>{notifications.action}</Text>
                </View>
              </View>
              {NOTIFY_KEYS.map((key) => (
                <View
                  key={key}
                  className="st__option"
                  aria-role="switch"
                  aria-label={NOTIFY_LABELS[key]}
                  aria-checked={prefs[key]}
                  onClick={() => persist({ [key]: !prefs[key] })}
                >
                  <Text>{NOTIFY_LABELS[key]}</Text>
                  <View className={`st__sw${prefs[key] ? ' is-on' : ''}`}>
                    <View className="st__knob" />
                  </View>
                </View>
              ))}
              <Text className="st__hint">
                只影响底部「消息」的未读数。许愿、交易和公告合并计数，三项都关闭后才不计入。
              </Text>
              <View className="st__done" aria-role="button" onClick={closePanel}>
                <Text>完成</Text>
              </View>
            </>
          ) : null}

          {panel === 'comments' ? (
            <>
              <Text className="st__sheet-title">希望谁给我留言</Text>
              {COMMENT_POLICIES.map((policy) => (
                <View
                  key={policy}
                  className="st__option"
                  aria-role="radio"
                  aria-checked={prefs.commentPolicy === policy}
                  onClick={() => {
                    if (persist({ commentPolicy: policy })) closePanel()
                  }}
                >
                  <Text>{policy}</Text>
                  {prefs.commentPolicy === policy ? (
                    <Image className="st__icon" src={ICONS.checkBrand} mode="aspectFit" />
                  ) : null}
                </View>
              ))}
              <Text className="st__hint">偏好仅保存在本机，暂时不会限制他人留言。</Text>
              <View className="st__cancel" aria-role="button" onClick={closePanel}>
                <Text>取消</Text>
              </View>
            </>
          ) : null}

          {panel === 'logout' ? (
            <>
              <Text className="st__sheet-title">退出登录？</Text>
              <Text className="st__hint">
                退出后需要重新登录才能聊天、查看订单。本地草稿和收藏会保留。
              </Text>
              <View className="st__actions">
                <View className="st__cancel" aria-role="button" onClick={closePanel}>
                  <Text>取消</Text>
                </View>
                <View
                  className={`st__confirm${loggingOut ? ' is-off' : ''}`}
                  aria-role="button"
                  onClick={onLogout}
                >
                  <Text>{loggingOut ? '退出中…' : '退出登录'}</Text>
                </View>
              </View>
            </>
          ) : null}
        </View>
      </PageContainer>
    </View>
  )
}
