import { addRentalDays, shanghaiRentalDate } from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE, type RentalDetail } from '@fish/contracts/rentals/schema'
import { Button, PageContainer, Text, View } from '@tarojs/components'
import Taro, { useRouter, useShareAppMessage } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import UserAvatar from '@/components/user-avatar'
import { useAuth } from '@/features/auth/store'
import {
  fetchRentalDetail,
  offlineRental,
  onlineRental,
  RENTAL_LISTING_STATUS_CHANGED,
} from '@/features/rental/api'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import { fetchOwnerRentalAvailability } from '@/features/rental/orders-api'
import { formatAmount } from '@/lib/money'
import { readSession } from '@/lib/session'
import AvailabilitySheet from './availability-sheet'
import RentalGallery from './gallery'
import ManageAvailabilitySheet from './manage-availability-sheet'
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
  const { user } = useAuth()
  const viewerId = user?.id

  const [detail, setDetail] = useState<RentalDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [availabilityOpen, setAvailabilityOpen] = useState(false)
  const [manageOpen, setManageOpen] = useState(false)
  const [summaryAttempt, setSummaryAttempt] = useState(0)
  const [pausedSummary, setPausedSummary] = useState('')
  const detailRequest = useRef(0)
  const isOwner = Boolean(
    detail && (user ? user.id === detail.owner.id : readSession() && detail.isOwner),
  )
  const canManage = Boolean(
    isOwner && detail?.moderationStatus === 'APPROVED' && !detail.governanceDelisted,
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: 管理弹层保存后重新读取摘要
  useEffect(() => {
    if (!canManage) return
    let active = true
    const today = shanghaiRentalDate()
    void fetchOwnerRentalAvailability(id, today, addRentalDays(today, 30))
      .then(({ pausedDates }) => {
        if (!active) return
        const first = pausedDates[0]
        if (!first) {
          setPausedSummary('')
          return
        }
        let last = first
        for (const date of pausedDates.slice(1)) {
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
    if (!detail || busy) return
    setBusy(true)
    try {
      const next =
        detail.status === 'ACTIVE' ? await offlineRental(detail.id) : await onlineRental(detail.id)
      setDetail(next)
      Taro.eventCenter.trigger(RENTAL_LISTING_STATUS_CHANGED, next.id, next.status)
      await Taro.showToast({
        title: next.status === 'ACTIVE' ? '已重新上架' : '已下架',
        icon: 'none',
      })
    } catch {
      await Taro.showToast({ title: '操作失败，请重试', icon: 'none' })
    } finally {
      setBusy(false)
    }
  }, [detail, busy])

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

  return (
    <View className="rd">
      <TopBar variant="glass" spacer back center={<Text className="rd__title">出租详情</Text>} />

      <View className="rd__body">
        <RentalGallery key={detail.id} title={detail.title} images={detail.images} />

        <View className="rd__card rd__summary">
          <Text className="rd__name">{detail.title}</Text>
          <View className="rd__price-row">
            <Text className="rd__price">¥{formatAmount(detail.dailyPriceCents)}</Text>
            <Text className="rd__unit">/天</Text>
          </View>
          <View className="rd__meta">
            <Text className="rd__meta-item">
              {detail.depositCents === 0 ? '免押' : `押金 ¥${formatAmount(detail.depositCents)}`}
            </Text>
            <Text className="rd__meta-item">
              可租 {detail.minDays}–{detail.maxDays} 天
            </Text>
            <Text className="rd__meta-item">{CONDITION_LABEL[detail.condition]}</Text>
          </View>
          {/*
           * REVIEW 与「自己下架」必须分开说：两者在库里的 `status` 都是 OFFLINE，
           * 但对卖家是两件完全不同的事（一个是等审核，一个是他自己按的）。
           * 只有前者不能「重新上架」—— 上架要求 `moderation_status = 'APPROVED'`。
           */}
          {detail.moderationStatus === 'REVIEW' ? (
            <Text className="rd__offline-note">审核中，通过后自动公开</Text>
          ) : detail.status !== 'ACTIVE' ? (
            <Text className="rd__offline-note">当前已下架，其他用户看不到这件出租</Text>
          ) : null}
          {canManage ? (
            <Button className="rd__availability-row" onClick={() => setManageOpen(true)}>
              <Text>可租日期</Text>
              <Text className="rd__availability-summary">{pausedSummary}</Text>
              <Text aria-hidden>›</Text>
            </Button>
          ) : null}
        </View>

        <View className="rd__card rd__owner">
          <UserAvatar className="rd__avatar" src={detail.owner.avatarUrl} />
          <View className="rd__owner-info">
            <Text className="rd__owner-label">出租人</Text>
            <Text className="rd__owner-name">{detail.owner.nickname}</Text>
          </View>
          {detail.owner.authStatus === 'VERIFIED' ? (
            <Text className="rd__owner-badge is-ok">已认证</Text>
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

        <View className="rd__notice">
          <Text className="rd__notice-title">押金说明</Text>
          <Text>{RENTAL_DEPOSIT_NOTICE.full}</Text>
        </View>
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
            <Button className="rd__action" onClick={() => setAvailabilityOpen(true)}>
              查看档期并预约
            </Button>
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
      {!isOwner && RENTAL_ENTRY_ENABLED ? (
        <PageContainer
          show={availabilityOpen}
          round
          zIndex={200}
          onClickOverlay={() => setAvailabilityOpen(false)}
          onBeforeLeave={() => setAvailabilityOpen(false)}
        >
          {availabilityOpen ? (
            <AvailabilitySheet listingId={detail.id} onClose={() => setAvailabilityOpen(false)} />
          ) : null}
        </PageContainer>
      ) : null}
    </View>
  )
}

const CONDITION_LABEL: Record<RentalDetail['condition'], string> = {
  NEW: '全新',
  LIKE_NEW: '几乎全新',
  GOOD: '成色良好',
  FAIR: '有明显使用痕迹',
}
