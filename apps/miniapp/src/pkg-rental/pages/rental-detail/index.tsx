import { addRentalDays, shanghaiRentalDate } from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE, type RentalDetail } from '@fish/contracts/rentals/schema'
import { Button, PageContainer, Text, View } from '@tarojs/components'
import Taro, { useRouter, useShareAppMessage } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import { DetailGallery, DetailHeader, DetailPublisher } from '@/components/trade-detail'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { useAuth } from '@/features/auth/store'
import { creditLabel } from '@/features/growth/presentation'
import {
  fetchRentalDetail,
  offlineRental,
  onlineRental,
  RENTAL_LISTING_STATUS_CHANGED,
} from '@/features/rental/api'
import { findRentalConversation } from '@/features/rental/disputes-conversation'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import { fetchOwnerRentalAvailability } from '@/features/rental/orders-api'
import { formatRentalAvailability } from '@/features/rental/product-types'
import { conditionLabel } from '@/lib/listing-labels'
import { formatAmount } from '@/lib/money'
import { isApiError, isUnauthenticatedError } from '@/lib/request'
import { readSession } from '@/lib/session'
import AvailabilitySheet from './availability-sheet'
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
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [summaryAttempt, setSummaryAttempt] = useState(0)
  const [pausedSummary, setPausedSummary] = useState('')
  const detailRequest = useRef(0)
  const toggleRunningRef = useRef(false)
  const contactRunningRef = useRef(false)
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
    setCalendarOpen(false)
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
    const takingOffline = detail.status === 'ACTIVE'
    const actionLabel = takingOffline ? '下架出租' : '重新上架出租'
    if (!takingOffline && !guardCampusVerified(user, actionLabel)) return
    const request = detailRequest.current
    toggleRunningRef.current = true
    setBusy(true)
    try {
      const next = takingOffline ? await offlineRental(detail.id) : await onlineRental(detail.id)
      if (request !== detailRequest.current) return
      setDetail(next)
      Taro.eventCenter.trigger(RENTAL_LISTING_STATUS_CHANGED, next.id, next.status)
      await Taro.showToast({
        title: next.status === 'ACTIVE' ? '已重新上架' : '已下架',
        icon: 'none',
      })
    } catch (error) {
      if (request !== detailRequest.current) return
      if (handleCampusVerificationError(error, actionLabel)) return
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
  }, [detail, user])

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
      const matchedId = await findRentalConversation(
        detail.id,
        detail.owner.id,
        () => request === detailRequest.current,
      )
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
  const urls = detail.images.map((image) => image.url)
  const deposit =
    detail.depositCents === 0 ? '免押金' : `押金 ¥${formatAmount(detail.depositCents)}`
  const credit = detail.ownerCredit
  const ownerSummary = !credit
    ? '出租人'
    : credit.level === 'NEW' && credit.fulfillmentRate === null
      ? creditLabel.NEW
      : `${creditLabel[credit.level]} · ${credit.fulfillmentRate === null ? '履约样本不足' : `履约率 ${credit.fulfillmentRate}%`}`
  const showCalendar = () => setCalendarOpen(true)
  const closeCalendar = () => setCalendarOpen(false)

  return (
    <View className="rd">
      <DetailHeader label="租赁">
        <DetailPublisher
          user={detail.owner}
          frame={detail.owner.pass?.avatarFrame}
          summary={ownerSummary}
        />
      </DetailHeader>

      <View className="rd__body">
        <View className="market__post">
          <DetailGallery
            key={detail.id}
            title={detail.title}
            urls={urls}
            onView={(index) => void Taro.previewImage({ current: urls[index], urls })}
          />
          <View className="market__price-line">
            <View className="market__price">
              <Text className="market__currency">¥</Text>
              <Text>{formatAmount(detail.dailyPriceCents)}</Text>
              <Text className="market__unit">/ 天</Text>
            </View>
            <Text className="market__highlight">{deposit}</Text>
            {canBook && detail.nextAvailableDate ? (
              <Text className="rd__soonest">
                {formatRentalAvailability(detail.nextAvailableDate).text}
              </Text>
            ) : null}
          </View>
          <Text className="market__name">{detail.title}</Text>
          <View className="market__tags">
            <Text className="market__tag">{conditionLabel(detail.condition)}</Text>
            <Text className="market__tag">
              {detail.minDays === detail.maxDays
                ? `租期 ${detail.minDays} 天`
                : `可租 ${detail.minDays}–${detail.maxDays} 天`}
            </Text>
            <Text className="market__tag">归还日不计租金</Text>
          </View>
          {topNotice ? <Text className="rd__offline-note">{topNotice}</Text> : null}
          {canManage ? (
            <Button className="rd__availability-row" onClick={showCalendar}>
              <Text>管理可租日期</Text>
              <Text className="rd__availability-summary">{pausedSummary}</Text>
              <Text aria-hidden>›</Text>
            </Button>
          ) : null}
          {detail.description ? (
            <Text className="market__description">{detail.description}</Text>
          ) : null}
        </View>

        {detail.rules ? (
          <View className="rd__rules">
            <Text className="rd__section-title">出租规则</Text>
            <Text className="market__description">{detail.rules}</Text>
          </View>
        ) : null}

        <View className="rd__notice">
          <View className="rd__notice-head">
            <Text className="rd__notice-title">押金与面交说明</Text>
            <Text className="rd__notice-deposit num">{deposit}</Text>
          </View>
          <Text>{RENTAL_DEPOSIT_NOTICE.full}</Text>
        </View>
      </View>

      {isOwner || RENTAL_ENTRY_ENABLED ? (
        <View className="market__dock">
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
                <Button className="rd__action rd__book" onClick={showCalendar}>
                  选择租期
                </Button>
              ) : (
                <View className="rd__action rd__action--disabled">暂不可预约</View>
              )}
            </>
          )}
        </View>
      ) : null}
      {canManage || canBook ? (
        <PageContainer
          show={calendarOpen}
          round
          zIndex={200}
          onClickOverlay={closeCalendar}
          onBeforeLeave={closeCalendar}
        >
          {calendarOpen && canManage ? (
            <ManageAvailabilitySheet
              listingId={detail.id}
              offline={detail.status !== 'ACTIVE'}
              onClose={closeCalendar}
              onChanged={() => setSummaryAttempt((value) => value + 1)}
            />
          ) : null}
          {calendarOpen && canBook ? (
            <AvailabilitySheet listingId={detail.id} onClose={closeCalendar} />
          ) : null}
        </PageContainer>
      ) : null}
    </View>
  )
}
