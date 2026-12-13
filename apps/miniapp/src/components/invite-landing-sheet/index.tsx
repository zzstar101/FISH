import type { InviteUserSummary } from '@fish/contracts/invitations/schema'
import { Button, Image, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useState } from 'react'
import { BADGE } from '@/assets/badge'
import { ICONS } from '@/assets/lib-icons'
import UserAvatar from '@/components/user-avatar'
import { LOGIN_PAGE } from '@/features/auth/guard'
import { authSnapshot } from '@/features/auth/store'
import { inviteErrorMessage } from '@/lib/invite'
import { acceptInvite, resolveInvite } from '@/lib/invite-api'
import { savePendingInvite } from '@/lib/invite-pending'
import './index.scss'

type InviteLandingSheetProps = {
  open: boolean
  code: string
  onClose: () => void
  onAccepted: () => void
}

const PERKS = [
  {
    icon: ICONS.shieldCheckBrand,
    title: '同校面交',
    text: '约在校园里，不用等快递',
  },
  {
    icon: ICONS.sparkleBrand,
    title: '许愿匹配',
    text: '想要什么，有人帮你找',
  },
  {
    icon: ICONS.verifiedBrand,
    title: '校园认证',
    text: '都是广应科的同学',
  },
] as const

/**
 * 首页邀请落地弹层：`pages/home/index?inv=XXXXXXXX` 进来先看邀请人，再决定收不收。
 *
 * 匿名也能看邀请人（`GET /invites/resolve/:code` 是公开接口）；点「收下通行证」时才要求登录，
 * 登录前把邀请码暂存到本地，登录成功回首页后由首页把同一张弹层补开。
 */
export default function InviteLandingSheet({
  open,
  code,
  onClose,
  onAccepted,
}: InviteLandingSheetProps) {
  const [inviter, setInviter] = useState<InviteUserSummary | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [accepting, setAccepting] = useState(false)
  const [accepted, setAccepted] = useState(false)

  useEffect(() => {
    if (!open) return
    let alive = true
    setInviter(null)
    setError(null)
    setAccepted(false)
    setPending(true)
    resolveInvite(code)
      .then((data) => {
        if (alive) setInviter(data.inviter)
      })
      .catch((cause) => {
        if (alive) setError(inviteErrorMessage(cause))
      })
      .finally(() => {
        if (alive) setPending(false)
      })
    return () => {
      alive = false
    }
  }, [open, code])

  if (!open) return null

  const handleAccept = async () => {
    if (!inviter || accepting) return
    if (authSnapshot().status !== 'authed') {
      // 登录页只认扫码确认页的 back + ticket，登录成功固定 switchTab 回首页；
      // 把码留在本地，首页在登录态恢复后自己把这张弹层补开。
      savePendingInvite(code)
      void Taro.navigateTo({ url: LOGIN_PAGE }).catch(() => {
        void Taro.showToast({ title: '请先登录后再接受邀请', icon: 'none' })
      })
      return
    }
    setAccepting(true)
    setError(null)
    try {
      await acceptInvite(code, 'LINK')
      setAccepted(true)
      onAccepted()
    } catch (cause) {
      setError(inviteErrorMessage(cause))
    } finally {
      setAccepting(false)
    }
  }

  const renderBody = () => {
    if (pending) {
      return (
        <View className="invite-sheet__state">
          <Text className="invite-sheet__state-text">正在查看这张通行证…</Text>
        </View>
      )
    }
    if (!inviter) {
      return (
        <View className="invite-sheet__state">
          <Image className="invite-sheet__state-icon" src={ICONS.lockFg} mode="aspectFit" />
          <Text className="invite-sheet__state-title">这张通行证暂时打不开</Text>
          <Text className="invite-sheet__state-text">{error ?? '邀请码不存在或已失效'}</Text>
          <Button className="invite-sheet__secondary" onClick={onClose}>
            先随便逛逛
          </Button>
        </View>
      )
    }
    if (accepted) {
      return (
        <View className="invite-sheet__state">
          <View className="invite-sheet__success-icon">
            <Image
              className="invite-sheet__success-img"
              src={ICONS.checkCircleBrand}
              mode="aspectFit"
            />
          </View>
          <Text className="invite-sheet__state-title">已收下通行证</Text>
          <Text className="invite-sheet__state-text">
            已绑定 {inviter.nickname} 为邀请人，一起逛校园闲置吧。
          </Text>
          <Button className="invite-sheet__primary" onClick={onClose}>
            去逛逛
          </Button>
        </View>
      )
    }
    return (
      <>
        <View className="invite-sheet__inviter">
          <UserAvatar src={inviter.avatarUrl} className="invite-sheet__avatar" />
          <View className="invite-sheet__who">
            <View className="invite-sheet__name-line">
              <Text className="invite-sheet__name">{inviter.nickname}</Text>
              {inviter.authStatus === 'VERIFIED' ? (
                <Image className="invite-sheet__badge" src={BADGE.verified} mode="aspectFit" />
              ) : null}
            </View>
            <Text className="invite-sheet__campus">
              {inviter.authStatus === 'VERIFIED' ? '校园认证' : '待认证'}
            </Text>
          </View>
        </View>

        <Text className="invite-sheet__title">
          同学，给你一张
          <Text className="invite-sheet__title-line">校园通行证</Text>
        </Text>
        <Text className="invite-sheet__sub">
          {inviter.nickname} 邀请你一起逛校园闲置。同校面交，不用等快递。
        </Text>

        <View className="invite-sheet__perks">
          {PERKS.map((perk) => (
            <View className="invite-sheet__perk" key={perk.title}>
              <View className="invite-sheet__perk-icon">
                <Image className="invite-sheet__perk-img" src={perk.icon} mode="aspectFit" />
              </View>
              <View className="invite-sheet__perk-body">
                <Text className="invite-sheet__perk-title">{perk.title}</Text>
                <Text className="invite-sheet__perk-text">{perk.text}</Text>
              </View>
            </View>
          ))}
        </View>

        {error ? <Text className="invite-sheet__error">{error}</Text> : null}

        <Button
          className="invite-sheet__primary"
          loading={accepting}
          disabled={accepting}
          onClick={() => void handleAccept()}
        >
          {accepting ? '正在收下…' : '收下通行证'}
        </Button>
        <Button className="invite-sheet__secondary" onClick={onClose}>
          先随便逛逛
        </Button>
        <Text className="invite-sheet__fine">
          接受后，你将绑定 {inviter.nickname} 为邀请人 · 每位同学只能绑定一位
        </Text>
      </>
    )
  }

  return (
    <View className="invite-sheet__scrim" catchMove onClick={onClose}>
      <View className="invite-sheet" onClick={(event) => event.stopPropagation()}>
        <View className="invite-sheet__grabber" />
        <View className="invite-sheet__close" onClick={onClose}>
          <Image className="invite-sheet__close-img" src={ICONS.closeFg} mode="aspectFit" />
        </View>
        {renderBody()}
      </View>
    </View>
  )
}
