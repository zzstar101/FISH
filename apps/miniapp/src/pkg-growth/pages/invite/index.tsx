import type {
  InvitedBySummary,
  InviteRecordItem,
  MyInviteSummaryResponse,
} from '@fish/contracts/invitations/schema'
import { Button, Image, Input, Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePullDownRefresh, useShareAppMessage } from '@tarojs/taro'
import { useCallback, useEffect, useState } from 'react'
import { BADGE } from '@/assets/badge'
import { BRAND } from '@/assets/brand'
import { ICONS } from '@/assets/lib-icons'
import { EMPTY_ICONS } from '@/assets/page-illustrations/empty'
import UserAvatar from '@/components/user-avatar'
import { useAuth } from '@/features/auth/store'
import {
  formatInviteTime,
  inviteChannelLabel,
  inviteCodeDisplay,
  inviteErrorMessage,
  inviteStatusLabel,
  needsInviteReload,
  normalizeInviteParam,
  sanitizeInviteCodeInput,
} from '@/lib/invite'
import { acceptInvite, fetchMyInvite, fetchMyInviteRecords } from '@/lib/invite-api'
import { GrowthPageShell, GrowthReadState } from '../../page-shell'
import './index.scss'

/** 「认证后可以」三条权益：与设计稿 locked 态一致 */
const BENEFITS = [
  {
    icon: ICONS.shieldCheckBrand,
    title: '专属邀请码',
    text: '8 位，随时复制',
  },
  {
    icon: ICONS.shareFg,
    title: '分享给同校同学',
    text: '微信好友、群里都能收',
  },
  {
    icon: ICONS.userAddBrand,
    title: '查看谁接受了邀请',
    text: '已接受 / 已认证两个口径',
  },
] as const

export default function InvitePage() {
  const { user } = useAuth()
  const [summary, setSummary] = useState<MyInviteSummaryResponse | null>(null)
  const [records, setRecords] = useState<InviteRecordItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [recordsError, setRecordsError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [copied, setCopied] = useState(false)
  const [manualCode, setManualCode] = useState('')
  const [binding, setBinding] = useState(false)
  const [bindError, setBindError] = useState<string | null>(null)

  const verified = user?.authStatus === 'VERIFIED'

  const load = useCallback(async () => {
    setPending(true)
    setError(null)
    setRecordsError(null)
    try {
      const data = await fetchMyInvite()
      setSummary(data)
      if (!data.canInvite) {
        setRecords([])
        setNextCursor(null)
        return
      }
      try {
        const page = await fetchMyInviteRecords({ status: 'ALL' })
        setRecords(page.items)
        setNextCursor(page.nextCursor)
      } catch (cause) {
        setRecords([])
        setNextCursor(null)
        setRecordsError(inviteErrorMessage(cause))
      }
    } catch (cause) {
      setError(inviteErrorMessage(cause))
    } finally {
      setPending(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /*
    从校园认证页返回：`applyVerification` 已经把 store 的 `authStatus` 改成 VERIFIED，
    但本页的 `summary` 还是认证前拉的。两个口径不一致就重拉一次；一致时不动，
    避免每次从别的页面返回都多打一轮请求。
  */
  useDidShow(() => {
    if (!summary) return
    if (needsInviteReload(summary.canInvite, verified)) void load()
  })

  usePullDownRefresh(() => {
    void load().finally(() => Taro.stopPullDownRefresh())
  })

  useShareAppMessage(() => {
    const code = summary?.code
    return {
      title: user?.nickname
        ? `${user.nickname} 邀请你一起逛校园闲置`
        : '鱼小应 · 校园闲置好物，来看看',
      path: code ? `/pages/home/index?inv=${code}` : '/pages/home/index',
      imageUrl: BRAND.share,
    }
  })

  const copyCode = async () => {
    if (!summary?.code) return
    try {
      await Taro.setClipboardData({ data: summary.code })
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      void Taro.showToast({ title: '复制失败', icon: 'none' })
    }
  }

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return
    setLoadingMore(true)
    try {
      const page = await fetchMyInviteRecords({ cursor: nextCursor, status: 'ALL' })
      setRecords((current) => [...current, ...page.items])
      setNextCursor(page.nextCursor)
    } catch (cause) {
      void Taro.showToast({ title: inviteErrorMessage(cause), icon: 'none' })
    } finally {
      setLoadingMore(false)
    }
  }

  const openVerify = () => {
    void Taro.navigateTo({ url: '/pkg-auth/pages/verify/index' })
  }

  const bindManualCode = async () => {
    const code = normalizeInviteParam(manualCode)
    if (!code) {
      void Taro.showToast({ title: '请输入 8 位邀请码', icon: 'none' })
      return
    }
    if (binding) return
    setBinding(true)
    setBindError(null)
    try {
      await acceptInvite(code, 'CODE')
      setManualCode('')
      await load()
      void Taro.showToast({ title: '绑定成功', icon: 'success' })
    } catch (cause) {
      setBindError(inviteErrorMessage(cause))
    } finally {
      setBinding(false)
    }
  }

  const renderManualBind = (data: MyInviteSummaryResponse) => {
    if (data.invitedBy) return null
    return (
      <View className="invite-manual">
        <View className="invite-manual__head">
          <Text className="invite-manual__title">有同学邀请你？</Text>
          <Text className="invite-manual__hint">输入对方分享的 8 位邀请码，直接绑定邀请人</Text>
        </View>
        <View className="invite-manual__field">
          {/*
            上限放宽到 16：粘贴「K7M3 9QX2」时不能先被 maxlength 截成 7 位；
            真正的 8 位上限由 `sanitizeInviteCodeInput` 在 onInput 里兜底。
          */}
          <Input
            className="invite-manual__input"
            value={manualCode}
            maxlength={16}
            placeholder="例如 K7M3 9QX2"
            confirmType="done"
            onInput={(event) => setManualCode(sanitizeInviteCodeInput(event.detail.value))}
            onConfirm={() => void bindManualCode()}
          />
          <Button
            className="invite-manual__button"
            loading={binding}
            disabled={binding || manualCode.length !== 8}
            onClick={() => void bindManualCode()}
          >
            {binding ? '绑定中…' : '绑定'}
          </Button>
        </View>
        {bindError ? <Text className="invite-manual__error">{bindError}</Text> : null}
      </View>
    )
  }

  const renderReferrer = (invitedBy: InvitedBySummary) => (
    <View className="invite-referrer">
      <Text className="invite-referrer__eyebrow">你的引荐人</Text>
      <View className="invite-referrer__row">
        <UserAvatar src={invitedBy.inviter.avatarUrl} className="invite-referrer__avatar" />
        <View className="invite-referrer__who">
          <View className="invite-referrer__name-line">
            <Text className="invite-referrer__name">{invitedBy.inviter.nickname}</Text>
            {invitedBy.inviter.authStatus === 'VERIFIED' ? (
              <Image className="invite-referrer__badge" src={BADGE.verified} mode="aspectFit" />
            ) : null}
          </View>
          <Text className="invite-referrer__meta">
            通过{inviteChannelLabel(invitedBy.channel)}邀请你 ·{' '}
            {formatInviteTime(invitedBy.createdAt)}
          </Text>
        </View>
        <Text
          className={`invite-status ${
            invitedBy.status === 'QUALIFIED' ? 'invite-status--done' : 'invite-status--bound'
          }`}
        >
          {inviteStatusLabel(invitedBy.status)}
        </Text>
      </View>
    </View>
  )

  const renderRecords = () => {
    if (recordsError) {
      return (
        <View className="invite-records__state">
          <Text className="invite-records__state-text">{recordsError}</Text>
          <Button
            className="invite-page__more"
            onClick={() => {
              void load()
            }}
          >
            重新加载
          </Button>
        </View>
      )
    }
    if (records.length === 0) {
      return (
        <View className="invite-records__state">
          <Image className="invite-records__empty-icon" src={EMPTY_ICONS.users} mode="aspectFit" />
          <Text className="invite-records__state-title">还没有同学接受邀请</Text>
          <Text className="invite-records__state-text">
            把通行证分享给同校同学，第一张就会出现在这里。
          </Text>
        </View>
      )
    }
    return (
      <>
        {records.map((record) => (
          <View className="invite-record" key={record.id}>
            <UserAvatar src={record.invitee.avatarUrl} className="invite-record__avatar" />
            <View className="invite-record__who">
              <View className="invite-record__name-line">
                <Text className="invite-record__name">{record.invitee.nickname}</Text>
                {record.invitee.authStatus === 'VERIFIED' ? (
                  <Image className="invite-record__badge" src={BADGE.verified} mode="aspectFit" />
                ) : null}
              </View>
              <Text className="invite-record__meta">
                {inviteChannelLabel(record.channel)} · {formatInviteTime(record.createdAt)}
              </Text>
            </View>
            <Text
              className={`invite-status ${
                record.status === 'QUALIFIED' ? 'invite-status--done' : 'invite-status--bound'
              }`}
            >
              {inviteStatusLabel(record.status)}
            </Text>
          </View>
        ))}
        {nextCursor ? (
          <Button className="invite-page__more" onClick={() => void loadMore()}>
            {loadingMore ? '正在加载…' : '加载更多'}
          </Button>
        ) : (
          <Text className="invite-records__end">已经到底了</Text>
        )}
      </>
    )
  }

  const renderCenter = (data: MyInviteSummaryResponse) => (
    <>
      <View className="invite-hero">
        <Text className="invite-hero__eyebrow">INVITE · CAMPUS PASS</Text>
        <Text className="invite-hero__title">
          把鱼小应，
          <Text className="invite-hero__accent">递给下一位同学</Text>
        </Text>
        <Text className="invite-hero__sub">同校同学越多，闲置流动得越快。</Text>
      </View>

      <View className="invite-pass">
        <View className="invite-pass__holo" />
        <View className="invite-pass__head">
          <Image className="invite-pass__brand" src={BRAND.mark} mode="aspectFit" />
          <Text className="invite-pass__brand-text">鱼小应 · 校园通行证</Text>
          <Text className="invite-pass__tag">邀请卡</Text>
        </View>
        <View className="invite-pass__person">
          <UserAvatar src={user?.avatarUrl} className="invite-pass__avatar" />
          <View className="invite-pass__who">
            <View className="invite-pass__name-line">
              <Text className="invite-pass__name">{user?.nickname ?? '同学'}</Text>
              {verified ? (
                <Image className="invite-pass__badge" src={BADGE.verified} mode="aspectFit" />
              ) : null}
            </View>
            <Text className="invite-pass__campus">校园认证</Text>
          </View>
        </View>
        <Text className="invite-pass__quote">「邀请你一起逛校园闲置」</Text>
        <View className="invite-pass__perf" />
        <Text className="invite-pass__label">邀请码</Text>
        <View className="invite-pass__code-row">
          <Text className="invite-pass__code">
            {data.code ? inviteCodeDisplay(data.code) : '— — — —  — — — —'}
          </Text>
          <View className="invite-pass__copy" onClick={() => void copyCode()}>
            <Image className="invite-pass__copy-icon" src={ICONS.docFg} mode="aspectFit" />
            <Text>{copied ? '已复制' : '复制'}</Text>
          </View>
        </View>
        <Button className="invite-page__primary" openType="share">
          分享给同学
        </Button>
        <Text className="invite-pass__note">
          同一张码可以递给很多同学 · 每位同学只能绑定一位邀请人
        </Text>
      </View>

      <View className="invite-stats">
        <View className="invite-stats__cell">
          <Text className="invite-stats__num">{data.stats.totalCount}</Text>
          <Text className="invite-stats__label">已接受邀请</Text>
        </View>
        <View className="invite-stats__divider" />
        <View className="invite-stats__cell">
          <Text className="invite-stats__num invite-stats__num--mint">
            {data.stats.qualifiedCount}
          </Text>
          <Text className="invite-stats__label">已认证</Text>
        </View>
      </View>
      <Text className="invite-stats__hint">
        已接受 = 通过你的邀请码绑定；已认证 = 其中完成校园认证
      </Text>

      {renderManualBind(data)}

      <View className="invite-records">
        <View className="invite-records__head">
          <Text className="invite-records__title">谁拿了通行证</Text>
          <Text className="invite-records__count">共 {data.stats.totalCount} 人</Text>
        </View>
        {renderRecords()}
      </View>

      {data.invitedBy ? renderReferrer(data.invitedBy) : null}
      <Text className="invite-page__footnote">邀请码终身只能绑定一位邀请人 · 请分享给同校同学</Text>
    </>
  )

  const renderLocked = (data: MyInviteSummaryResponse) => (
    <>
      <View className="invite-hero">
        <Text className="invite-hero__eyebrow">CAMPUS PASS · 待激活</Text>
        <Text className="invite-hero__title">
          先领一张
          <Text className="invite-hero__accent">校园通行证</Text>
        </Text>
        <Text className="invite-hero__sub">完成校园认证，就能把鱼小应递给同学。</Text>
      </View>

      <View className="invite-locked">
        <View className="invite-locked__head">
          <Image className="invite-pass__brand" src={BRAND.mark} mode="aspectFit" />
          <Text className="invite-pass__brand-text">鱼小应 · 校园通行证</Text>
          <Text className="invite-locked__tag">待认证</Text>
        </View>
        <View className="invite-pass__person">
          <UserAvatar src={user?.avatarUrl} className="invite-pass__avatar" />
          <View className="invite-pass__who">
            <Text className="invite-pass__name">{user?.nickname ?? '同学'}</Text>
            <Text className="invite-pass__campus">校园认证 · 待认证</Text>
          </View>
        </View>
        <Text className="invite-pass__quote">「认证后，邀请同学一起逛校园闲置」</Text>
        <View className="invite-locked__lock">
          <Image className="invite-locked__lock-icon" src={ICONS.lockFg} mode="aspectFit" />
          <Text className="invite-locked__lock-title">完成校园认证后解锁邀请码</Text>
          <Text className="invite-locked__lock-text">认证后，这里会生成你的专属 8 位邀请码</Text>
        </View>
        <Button className="invite-page__primary" onClick={openVerify}>
          去校园认证
        </Button>
        <Text className="invite-pass__note">仅需完成校园认证，即可生成邀请码</Text>
      </View>

      {renderManualBind(data)}

      <View className="invite-benefits">
        <Text className="invite-benefits__title">认证后可以</Text>
        {BENEFITS.map((benefit) => (
          <View className="invite-benefit" key={benefit.title}>
            <View className="invite-benefit__icon">
              <Image className="invite-benefit__icon-img" src={benefit.icon} mode="aspectFit" />
            </View>
            <View className="invite-benefit__body">
              <Text className="invite-benefit__title">{benefit.title}</Text>
              <Text className="invite-benefit__text">{benefit.text}</Text>
            </View>
          </View>
        ))}
      </View>

      {data.invitedBy ? renderReferrer(data.invitedBy) : null}
      <Text className="invite-page__footnote">邀请码终身只能绑定一位邀请人 · 请分享给同校同学</Text>
    </>
  )

  return (
    <GrowthPageShell title="邀请同学">
      {() => (
        <View className="invite-page">
          {!summary && pending ? (
            <GrowthReadState error={null} pending retry={() => void load()} />
          ) : null}
          {!summary && !pending && error ? (
            <GrowthReadState error={error} pending={false} retry={() => void load()} />
          ) : null}
          {summary ? (summary.canInvite ? renderCenter(summary) : renderLocked(summary)) : null}
        </View>
      )}
    </GrowthPageShell>
  )
}
