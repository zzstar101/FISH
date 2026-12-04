import { addRentalDays, shanghaiRentalDate } from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE, type RentalDetail } from '@fish/contracts/rentals/schema'
import { Button, Image, PageContainer, Text, View } from '@tarojs/components'
import Taro, { usePageScroll, useRouter, useShareAppMessage } from '@tarojs/taro'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import LoadError from '@/components/load-error'
import NavBar from '@/components/nav-bar'
import TopBar from '@/components/top-bar'
import UserAvatar from '@/components/user-avatar'
import { useAuth } from '@/features/auth/store'
import { fetchConversationPage } from '@/features/chat/api'
import { creditLabel } from '@/features/growth/presentation'
import {
  fetchRentalDetail,
  offlineRental,
  onlineRental,
  RENTAL_LISTING_STATUS_CHANGED,
} from '@/features/rental/api'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import { fetchOwnerRentalAvailability } from '@/features/rental/orders-api'
import { conditionLabel } from '@/lib/listing-labels'
import { formatAmount } from '@/lib/money'
import { readNavMetrics } from '@/lib/nav-metrics'
import { isApiError, isUnauthenticatedError } from '@/lib/request'
import { readSession } from '@/lib/session'
import AvailabilitySheet from './availability-sheet'
import RentalGallery from './gallery'
import ManageAvailabilitySheet from './manage-availability-sheet'
import { canBookRental, rentalTopNotice } from './state'
import './index.scss'

/**
 * 出租详情（#706 RNT-02）。
 *
 * ## 押金说明常驻
 *
 * `RENTAL_DEPOSIT_NOTICE.full` 在本页**默认可见、不得折叠** —— 它是免责声明的核心
 * （平台不代收 / 不托管 / 不垫付 / 不赔付），小程序审核会看这一段。所以它是一块独立卡片，
 * 不与规则文字挤在一起。
 *
 * 档期在详情页选择，预约页确认当前条款。
 */
export default function RentalDetailPage() {
  const router = useRouter()
  const id = router.params.id ?? ''
  const { user, status: authStatus } = useAuth()
  const viewerId = user?.id

  const [detail, setDetail] = useState<RentalDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [contactBusy, setContactBusy] = useState(false)
  const [manageOpen, setManageOpen] = useState(false)
  const [summaryAttempt, setSummaryAttempt] = useState(0)
  const [pausedSummary, setPausedSummary] = useState('')
  const [bookingDates, setBookingDates] = useState<{
    startDate: string
    endDateExclusive: string
  } | null>(null)
  const [scrolled, setScrolled] = useState(false)
  const nav = useMemo(() => readNavMetrics(), [])
  usePageScroll(({ scrollTop }) => {
    const next = scrollTop > 160
    setScrolled((prev) => (prev === next ? prev : next))
  })
  const detailRequest = useRef(0)
  const toggleRunningRef = useRef(false)
  const contactRunningRef = useRef(false)
  const bookingNavRef = useRef(false)
  const isOwner = Boolean(
    detail && (user ? user.id === detail.owner.id : readSession() && detail.isOwner),
  )
  const canManage = Boolean(
    isOwner && detail?.moderationStatus === 'APPROVED' && !detail.governanceDelisted,
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: 管理弹层保存后重新读取摘要
  useEffect(() => {
    if (!canManage) {
      setPausedSummary('')
      return
    }
    let active = true
    const today = shanghaiRentalDate()
    void fetchOwnerRentalAvailability(id, today, addRentalDays(today, 30))
      .then(({ today: serverToday, pausedDates }) => {
        if (!active) return
        const upcomingPaused = pausedDates.filter((date) => date >= serverToday)
        const first = upcomingPaused[0]
        if (!first) {
          setPausedSummary('')
          return
        }
        let last = first
        for (const date of upcomingPaused.slice(1)) {
          if (date !== addRentalDays(last, 1)) break
          last = date
        }
        const label = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`
        setPausedSummary(`${label(first)}${first === last ? '' : `至 ${label(last)}`}暂停`)
      })
      .catch(() => {
        if (active) setPausedSummary('')
      })
    return () => {
      active = false
    }
  }, [canManage, id, summaryAttempt])

  const load = useCallback(async () => {
    const request = ++detailRequest.current
    toggleRunningRef.current = false
    contactRunningRef.current = false
    setBusy(false)
    setContactBusy(false)
    setBookingDates(null)
    if (!id) {
      setLoading(false)
      return
    }
    setLoading(true)
    setFailed(false)
    try {
      const result = await fetchRentalDetail(id)
      if (request === detailRequest.current) setDetail(result)
    } catch {
      if (request === detailRequest.current) setFailed(true)
    } finally {
      if (request === detailRequest.current) setLoading(false)
    }
  }, [id])

  // biome-ignore lint/correctness/useExhaustiveDependencies: 详情按当前登录身份返回不同的字段。
  useEffect(() => {
    void load()
    return () => {
      detailRequest.current += 1
    }
  }, [load, viewerId])

  /**
   * 右上角菜单转发：分享这件出租给同学。与出售详情（`listing-detail`）同一取舍 ——
   * `index.config.ts` 开了 `enableShareAppMessage`，不给文案就会用默认标题（微信显示成
   * 「鱼小应的动态」之类），所以这里显式给标题与直达路径。
   */
  useShareAppMessage(() => {
    const title = detail
      ? `${detail.title} · ¥${formatAmount(detail.dailyPriceCents)}/天`
      : '鱼小应 · 校园租赁'
    return {
      title,
      path: `/pkg-rental/pages/rental-detail/index?id=${id}`,
      ...(detail?.images[0] ? { imageUrl: detail.images[0].url } : {}),
    }
  })

  const toggleStatus = useCallback(async () => {
    if (!detail || toggleRunningRef.current) return
    const request = detailRequest.current
    toggleRunningRef.current = true
    setBusy(true)
    try {
      const next =
        detail.status === 'ACTIVE' ? await offlineRental(detail.id) : await onlineRental(detail.id)
      if (request !== detailRequest.current) return
      setDetail(next)
      Taro.eventCenter.trigger(RENTAL_LISTING_STATUS_CHANGED, next.id, next.status)
      await Taro.showToast({
        title: next.status === 'ACTIVE' ? '已重新上架' : '已下架',
        icon: 'none',
      })
    } catch (error) {
      if (request !== detailRequest.current) return
      await Taro.showToast({
        title: isApiError(error) ? error.message : '操作失败，请重试',
        icon: 'none',
      })
    } finally {
      if (request === detailRequest.current) {
        toggleRunningRef.current = false
        setBusy(false)
      }
    }
  }, [detail])

  const contactOwner = async () => {
    if (!detail || contactRunningRef.current || isOwner) return
    if (authStatus === 'anonymous' || (!user && !readSession())) {
      await Taro.showToast({ title: '请先登录后再联系出租人', icon: 'none' })
      return
    }
    const request = detailRequest.current
    contactRunningRef.current = true
    setContactBusy(true)
    try {
      const seenCursors = new Set<string>()
      let cursor: string | undefined
      let matchedId: string | null = null
      for (let pageIndex = 0; pageIndex < 50; pageIndex += 1) {
        const page = await fetchConversationPage(cursor, 'RENTAL')
        if (request !== detailRequest.current) return
        const matched = page.items.find(
          (conversation) =>
            conversation.listingId === detail.id && conversation.counterpart.id === detail.owner.id,
        )
        if (matched !== undefined) {
          matchedId = matched.id
          break
        }
        const next = page.nextCursor
        if (next === null || seenCursors.has(next)) break
        seenCursors.add(next)
        cursor = next
      }
      if (request !== detailRequest.current) return
      if (matchedId) {
        await Taro.navigateTo({
          url: `/pkg-social/pages/conversation/index?id=${encodeURIComponent(matchedId)}`,
        })
      } else {
        await Taro.showToast({ title: '提交预约后即可与出租人聊天', icon: 'none' })
      }
    } catch (error) {
      if (request !== detailRequest.current) return
      await Taro.showToast({
        title: isUnauthenticatedError(error)
          ? '请先登录后再联系出租人'
          : '暂时无法联系出租人，请重试',
        icon: 'none',
      })
    } finally {
      if (request === detailRequest.current) {
        contactRunningRef.current = false
        setContactBusy(false)
      }
    }
  }

  if (loading) {
    return (
      <View className="rd">
        <TopBar variant="glass" spacer back center={<Text className="rd__title">出租详情</Text>} />
        <View className="rd__skeleton" />
      </View>
    )
  }

  if (failed) {
    return (
      <View className="rd">
        <TopBar variant="glass" spacer back center={<Text className="rd__title">出租详情</Text>} />
        <LoadError onRetry={() => void load()} />
      </View>
    )
  }

  if (!detail) {
    return (
      <View className="rd">
        <TopBar variant="glass" spacer back center={<Text className="rd__title">出租详情</Text>} />
        <View className="rd__empty">
          <Text className="rd__empty-title">这件出租不存在或已下架</Text>
          <Text className="rd__empty-hint">看看广场上的其它物品</Text>
        </View>
      </View>
    )
  }

  const canBook = canBookRental({
    isOwner,
    entryEnabled: RENTAL_ENTRY_ENABLED,
    status: detail.status,
    moderationStatus: detail.moderationStatus,
    governanceDelisted: detail.governanceDelisted,
  })
  const topNotice = rentalTopNotice(detail)
  const hasThumbs = detail.images.length > 1
  const shareGeo = Math.round(nav.capsuleHeight)
  const shareRightMargin = Math.max(0, nav.capsuleInset - 16)

  return (
    <View className="rd">
      <NavBar
        fixed
        back
        glass={scrolled}
        title={scrolled ? '出租详情' : undefined}
        actions={
          <Button
            className="navfloat__btn rd__share-btn"
            openType="share"
            aria-label="分享这件出租"
            style={{
              width: `${shareGeo}px`,
              height: `${shareGeo}px`,
              marginRight: `${shareRightMargin}px`,
            }}
          >
            <Image className="rd__share-ic" src={ICONS.shareFg} mode="aspectFit" />
          </Button>
        }
      />

      <View className="rd__body">
        <RentalGallery
          key={detail.id}
          title={detail.title}
          images={detail.images}
          badgeTopPx={
            nav.statusBarHeight + nav.capsuleGap + Math.max(0, (nav.capsuleHeight - 28) / 2)
          }
        />

        <View className={`rd__card rd__ticket${hasThumbs ? ' rd__ticket--flat' : ''}`}>
          <View className="rd__ticket-head">
            <View className="rd__ticket-main">
              <Text className="rd__name">{detail.title}</Text>
              <View className="rd__meta">
                <Text className="rd__meta-item">
                  {detail.depositCents === 0
                    ? '免押'
                    : `押金 ¥${formatAmount(detail.depositCents)}`}
                </Text>
                <Text className="rd__meta-item">
                  可租 {detail.minDays}–{detail.maxDays} 天
                </Text>
                <Text className="rd__meta-item">{conditionLabel(detail.condition)}</Text>
              </View>
            </View>
            <View className="rd__price-row">
              <Text className="rd__price">¥{formatAmount(detail.dailyPriceCents)}</Text>
              <Text className="rd__unit">/天</Text>
            </View>
          </View>
          {/*
           * REVIEW 与「自己下架」必须分开说：两者在库里的 `status` 都是 OFFLINE，
           * 但对卖家是两件完全不同的事（一个是等审核，一个是他自己按的）。
           * 只有前者不能「重新上架」—— 上架要求 `moderation_status = 'APPROVED'`。
           */}
          {topNotice ? (
            <View className="rd__ticket-note">
              <Text className="rd__offline-note">{topNotice}</Text>
            </View>
          ) : null}
          {canManage ? (
            <View className="rd__ticket-manage">
              <Button className="rd__availability-row" onClick={() => setManageOpen(true)}>
                <Text>可租日期</Text>
                <Text className="rd__availability-summary">{pausedSummary}</Text>
                <Text aria-hidden>›</Text>
              </Button>
            </View>
          ) : null}

          {canBook ? (
            <>
              <View className="rd__seam">
                <View className="rd__seam-notch rd__seam-notch--left" />
                <View className="rd__seam-line" />
                <View className="rd__seam-notch rd__seam-notch--right" />
              </View>
              <AvailabilitySheet
                key={detail.id}
                listingId={detail.id}
                embedded
                dailyPriceCents={detail.dailyPriceCents}
                onClose={() => undefined}
                onConfirm={setBookingDates}
                onSelectionChange={setBookingDates}
              />
            </>
          ) : null}
        </View>

        <View className="rd__notice">
          <View className="rd__notice-head">
            <Text className="rd__notice-title">押金与面交说明</Text>
            <Text className="rd__notice-deposit num">
              {detail.depositCents === 0 ? '免押' : `押金 ¥${formatAmount(detail.depositCents)}`}
            </Text>
          </View>
          <Text>{RENTAL_DEPOSIT_NOTICE.full}</Text>
        </View>

        <View className="rd__card rd__owner">
          <UserAvatar
            className="rd__avatar"
            src={detail.owner.avatarUrl}
            frame={detail.owner.pass?.avatarFrame}
            frameSize="full"
          />
          <View className="rd__owner-info">
            <Text className="rd__owner-name">{detail.owner.nickname}</Text>
            <Text className="rd__owner-sub">
              {detail.ownerCredit
                ? detail.ownerCredit.level === 'NEW' && detail.ownerCredit.fulfillmentRate === null
                  ? creditLabel.NEW
                  : `${creditLabel[detail.ownerCredit.level]} · ${detail.ownerCredit.fulfillmentRate === null ? '履约样本不足' : `履约率 ${detail.ownerCredit.fulfillmentRate}%`}`
                : '出租人'}
            </Text>
          </View>
          {detail.owner.authStatus === 'VERIFIED' ? (
            <Text className="rd__owner-badge is-ok">同校认证</Text>
          ) : null}
        </View>

        {detail.description || detail.rules ? (
          <View className="rd__card rd__info">
            {detail.description ? (
              <View className="rd__info-section">
                <Text className="rd__section-title">商品介绍</Text>
                <Text className="rd__desc">{detail.description}</Text>
              </View>
            ) : null}
            {detail.rules ? (
              <View className="rd__info-section">
                <Text className="rd__section-title">出租规则</Text>
                <Text className="rd__desc">{detail.rules}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {isOwner || RENTAL_ENTRY_ENABLED ? (
        <View className="rd__bar">
          {isOwner ? (
            detail.governanceDelisted ? (
              // 治理下架：`POST /online` 会因 moderation_status 不是 APPROVED 而 409。
              // 与「审核中」分开呈现 —— 前者等平台处理，后者等审核结论，卖家要做的事不同。
              <View className="rd__action rd__action--disabled">已被平台下架，请联系客服</View>
            ) : detail.moderationStatus === 'REVIEW' ? (
              // 审核中不给上下架入口：`POST /online` 要求 APPROVED，按下去必然 409。
              <View className="rd__action rd__action--disabled">审核中，暂不可操作</View>
            ) : detail.moderationStatus === 'BLOCKED' ? (
              // 机器判 BLOCK 后落 OFFLINE（#732 口径：照样发布、给卖家可见的原因）：
              // 同样不能自助上架，需要平台人工放行。
              <View className="rd__action rd__action--disabled">未通过审核，暂不可上架</View>
            ) : (
              <Button
                className="rd__action rd__action--ghost"
                disabled={busy}
                loading={busy}
                onClick={toggleStatus}
              >
                {detail.status === 'ACTIVE' ? '下架' : '重新上架'}
              </Button>
            )
          ) : (
            <>
              <Button
                className="rd__action rd__action--ghost"
                disabled={contactBusy}
                loading={contactBusy}
                onClick={() => void contactOwner()}
              >
                聊一聊
              </Button>
              {canBook ? (
                <Button
                  className="rd__action"
                  disabled={!bookingDates}
                  onClick={() => {
                    if (!bookingDates) {
                      void Taro.showToast({ title: '请先选择租赁日期', icon: 'none' })
                      return
                    }
                    if (bookingNavRef.current) return
                    bookingNavRef.current = true
                    void Taro.navigateTo({
                      url: `/pkg-rental/pages/rental-booking/index?id=${encodeURIComponent(detail.id)}&startDate=${bookingDates.startDate}&endDateExclusive=${bookingDates.endDateExclusive}`,
                    })
                      .catch(() => {
                        void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
                      })
                      .finally(() => {
                        bookingNavRef.current = false
                      })
                  }}
                >
                  {bookingDates ? '预约档期' : '选择日期后预约'}
                </Button>
              ) : (
                <View className="rd__action rd__action--disabled">暂不可预约</View>
              )}
            </>
          )}
        </View>
      ) : null}
      {canManage ? (
        <PageContainer
          show={manageOpen}
          round
          zIndex={200}
          onClickOverlay={() => setManageOpen(false)}
          onBeforeLeave={() => setManageOpen(false)}
        >
          {manageOpen ? (
            <ManageAvailabilitySheet
              listingId={detail.id}
              offline={detail.status !== 'ACTIVE'}
              onClose={() => setManageOpen(false)}
              onChanged={() => setSummaryAttempt((value) => value + 1)}
            />
          ) : null}
        </PageContainer>
      ) : null}
    </View>
  )
}
