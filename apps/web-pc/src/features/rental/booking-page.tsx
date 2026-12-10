import { addRentalDays, rentalDays, shanghaiRentalDate } from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE } from '@fish/contracts/rentals/schema'
import { Button } from '@fish/ui/button'
import { EmptyState, ErrorState, LoadingState } from '@fish/ui/states'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { formatPrice } from '../../lib/format'
import { useAuth } from '../auth/auth-provider'
import { isCampusVerificationRequiredError, needsCampusVerify } from '../auth/campus-verify'
import { CampusVerifyNotice } from '../auth/campus-verify-notice'
import { fetchRentalAvailability, requestRentalOrder } from './api'
import { RENTAL_ENTRY_ENABLED } from './flag'
import { useRentalDetail } from './queries'
import { formatDailyPrice, formatDeposit, rentalBookable, rentalErrorCopy } from './view'

/**
 * 预约页（#712 RNT-08）：选日期 → 看可用性 → 提交申请。
 *
 * 不画整月日历：服务端只给 `occupiedDates` 与 `today`，画月历就要端上自己维护「哪些日期可选」
 * 的规则（最短/最长租期、跨月边界），与服务端判定重复且容易漂移。这里用两个日期输入 + 冲突提示，
 * 规则判定完全交给 `GET /rentals/:id/availability` 与提交时的服务端校验。
 *
 * ## 单一数据源（审查 P1-6）
 *
 * 价格与租期区间一律取可用性响应的 `terms`，不混用详情页数值。原实现展示详情快照（旧价、
 * 旧 minDays/maxDays）却用可用性里的 `termsVersion` 下单 —— 卖家两次请求之间改价时，
 * 页面合计与实际成单金额不一致。小程序同样只用 `snapshot.terms` 一个来源。
 *
 * ## 409 后强制重拉（审查 P1-7）
 *
 * `RENTAL_TERMS_CHANGED` / `RENTAL_DATES_OCCUPIED` 说明本地可用性已陈旧。全局
 * `refetchOnWindowFocus: false` + `staleTime: 10s`，不主动重拉就会让用户反复点出同一个 409。
 * 用 `attempt` 进 queryKey 换一个缓存键强制重新取数。
 *
 * ## 开关与资格（审查 P2-11 / P2-12）
 *
 * - `RENTAL_ENTRY_ENABLED` 关闭时禁止**新预约**（不只是隐藏入口），与小程序一致。
 * - 复用 `rentalBookable`：本人商品、已下架、审核中、治理下架直接给说明，而不是渲染一个
 *   提交后必然 403/404 的表单。
 */
export function RentalBookingPage({ listingId }: { listingId: string }) {
  const detail = useRentalDetail(listingId)
  if (!RENTAL_ENTRY_ENABLED) {
    return (
      <EmptyState
        description="租赁入口当前未开放，暂时无法发起新预约"
        emoji="📦"
        title="暂不可用"
      />
    )
  }
  if (detail.isPending) return <LoadingState label="正在加载出租信息…" />
  if (detail.isError) {
    return <ErrorState message="出租信息加载失败" onRetry={() => void detail.refetch()} />
  }
  if (detail.data === null) {
    return <EmptyState description="该出租已下架或不可见" emoji="📦" title="无法预约" />
  }
  if (!rentalBookable(detail.data)) {
    return (
      <EmptyState
        description={
          detail.data.isOwner
            ? '这是你自己发布的出租，不能预约'
            : detail.data.governanceDelisted
              ? '该商品已被平台下架'
              : detail.data.moderationStatus === 'REVIEW'
                ? '该商品正在审核中，暂时无法预约'
                : '该商品当前不可预约'
        }
        emoji="📦"
        title="无法预约"
      />
    )
  }
  return <BookingForm listingId={listingId} />
}

function BookingForm({ listingId }: { listingId: string }) {
  const navigate = useNavigate()
  const { me } = useAuth()
  const [campusVerifyRequiredFor, setCampusVerifyRequiredFor] = useState<typeof me>(null)
  const needsVerification = needsCampusVerify(me) || (me !== null && campusVerifyRequiredFor === me)
  const today = shanghaiRentalDate()
  const [startDate, setStartDate] = useState(today)
  const [endDateExclusive, setEndDateExclusive] = useState(addRentalDays(today, 1))
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  /** 409 之后自增：换一个 queryKey 强制重新取可用性（见文件头「409 后强制重拉」）。 */
  const [attempt, setAttempt] = useState(0)

  const availability = useQuery({
    queryKey: ['pc', 'rentals', 'availability', listingId, startDate, endDateExclusive, attempt],
    queryFn: () => fetchRentalAvailability(listingId, startDate, endDateExclusive),
    staleTime: 0,
  })

  const terms = availability.data?.terms
  const days = useMemo(() => rentalDays(startDate, endDateExclusive), [startDate, endDateExclusive])
  const durationValid =
    terms !== undefined && days >= terms.minDays && days <= terms.maxDays && days > 0
  // 唯一来源：金额按可用性返回的当前日租价计算（不用详情快照的旧价）。
  const rentCents = durationValid && terms ? days * terms.dailyPriceCents : 0

  // 首次拿到可用性后把默认结束日校正到该商品的最短租期（现在才知道 minDays）。
  useEffect(() => {
    if (!terms) return
    if (rentalDays(startDate, endDateExclusive) < terms.minDays) {
      setEndDateExclusive(addRentalDays(startDate, terms.minDays))
    }
  }, [terms, startDate, endDateExclusive])

  const conflictDates =
    availability.data?.occupiedDates.filter(
      (date) => date >= startDate && date < endDateExclusive,
    ) ?? []

  async function submit() {
    if (needsVerification || submitting || !durationValid || conflictDates.length > 0 || !terms)
      return
    setSubmitting(true)
    setError(null)
    try {
      const order = await requestRentalOrder({
        listingId,
        body: {
          startDate,
          endDateExclusive,
          termsVersion: terms.termsVersion,
          clientRequestId: crypto.randomUUID(),
        },
      })
      await navigate({
        to: '/rental/orders/$orderId',
        params: { orderId: order.id },
        search: { role: 'renter' },
      })
    } catch (caught) {
      if (isCampusVerificationRequiredError(caught)) {
        setCampusVerifyRequiredFor(me)
        setSubmitting(false)
        return
      }
      const code = (caught as { code?: unknown } | null)?.code
      setError(rentalErrorCopy(caught))
      setSubmitting(false)
      // 条款/占用类冲突：本地数据已陈旧，强制重拉一次（否则用户重按必然再吃同一个 409）。
      if (
        code === 'RENTAL_TERMS_CHANGED' ||
        code === 'RENTAL_DATES_OCCUPIED' ||
        code === 'RENTAL_REQUEST_EXPIRED'
      ) {
        setAttempt((current) => current + 1)
      }
    }
  }

  return (
    <div className="mx-auto max-w-[720px] space-y-5">
      <h1 className="font-semibold text-[26px] tracking-[-0.03em]">预约租借</h1>

      <div className="space-y-4 rounded-xl border border-border bg-surface p-5">
        <label className="block space-y-1">
          <span className="text-ink-3 text-sm">取物日期</span>
          <input
            className="w-full rounded-lg border border-border px-3 py-2"
            min={today}
            onChange={(event) => setStartDate(event.target.value)}
            type="date"
            value={startDate}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-ink-3 text-sm">归还日期（不含当天）</span>
          <input
            className="w-full rounded-lg border border-border px-3 py-2"
            min={terms ? addRentalDays(startDate, terms.minDays) : addRentalDays(startDate, 1)}
            onChange={(event) => setEndDateExclusive(event.target.value)}
            type="date"
            value={endDateExclusive}
          />
        </label>

        {availability.isPending ? <p className="text-ink-3 text-sm">正在查询可用档期…</p> : null}
        {terms && !durationValid ? (
          <p className="text-danger text-sm">
            租期需在 {terms.minDays}–{terms.maxDays} 天之间
          </p>
        ) : null}
        {conflictDates.length > 0 ? (
          <p className="text-danger text-sm">
            所选日期已被占用：{conflictDates.join('、')}，请换一段日期
          </p>
        ) : null}
        {availability.isError ? (
          <p className="text-danger text-sm">{rentalErrorCopy(availability.error)}</p>
        ) : null}

        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-ink-3">日租单价</dt>
            <dd>{terms ? `${formatDailyPrice(terms.dailyPriceCents)} / 天` : '—'}</dd>
          </div>
          <div>
            <dt className="text-ink-3">租期</dt>
            <dd>{durationValid ? `${days} 天` : '—'}</dd>
          </div>
          <div>
            <dt className="text-ink-3">租金合计</dt>
            <dd>{durationValid ? formatPrice(rentCents) : '—'}</dd>
          </div>
          <div>
            <dt className="text-ink-3">约定押金</dt>
            <dd>{terms ? formatDeposit(terms.depositCents) : '—'}</dd>
          </div>
        </dl>

        <p className="text-ink-3 text-xs leading-relaxed">{RENTAL_DEPOSIT_NOTICE.full}</p>
        {error ? <p className="text-danger text-sm">{error}</p> : null}
        {needsVerification ? (
          <CampusVerifyNotice actionLabel="预约租赁" />
        ) : (
          <Button
            disabled={
              submitting ||
              !durationValid ||
              conflictDates.length > 0 ||
              availability.isPending ||
              availability.isError
            }
            onClick={() => void submit()}
          >
            {submitting ? '提交中…' : '提交预约申请'}
          </Button>
        )}
      </div>
    </div>
  )
}
