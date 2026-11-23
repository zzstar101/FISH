import { addRentalDays, rentalDays, shanghaiRentalDate } from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE } from '@fish/contracts/rentals/schema'
import { Button } from '@fish/ui/button'
import { EmptyState, ErrorState, LoadingState } from '@fish/ui/states'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { fetchRentalAvailability, requestRentalOrder } from './api'
import { useRentalDetail } from './queries'
import { formatDailyPrice, rentalErrorCopy } from './view'
import { formatPrice } from '../../lib/format'

/**
 * 预约页（#712 RNT-08）：选日期 → 看可用性 → 提交申请。
 *
 * 可用性只显示「已被占用」的日期，不画整月日历 —— 服务端只给 `occupiedDates` 与 `today`，
 * 画月历就要端上自己维护「哪些日期可选」的规则（最短/最长租期、跨月边界），
 * 与服务端判定重复且容易漂移。这里用「取物日期 + 归还日期」两个日期输入 + 一句冲突提示，
 * 规则判定完全交给 `GET /rentals/:id/availability` 与提交时的服务端校验。
 */
export function RentalBookingPage({ listingId }: { listingId: string }) {
  const detail = useRentalDetail(listingId)
  if (detail.isPending) return <LoadingState label="正在加载出租信息…" />
  if (detail.isError) {
    return <ErrorState message="出租信息加载失败" onRetry={() => void detail.refetch()} />
  }
  if (detail.data === null) {
    return <EmptyState description="该出租已下架或不可见" emoji="📦" title="无法预约" />
  }
  return <BookingForm listingId={listingId} minDays={detail.data.minDays} maxDays={detail.data.maxDays} dailyPriceCents={detail.data.dailyPriceCents} depositCents={detail.data.depositCents} />
}

function BookingForm({
  listingId,
  minDays,
  maxDays,
  dailyPriceCents,
  depositCents,
}: {
  listingId: string
  minDays: number
  maxDays: number
  dailyPriceCents: number
  depositCents: number
}) {
  const navigate = useNavigate()
  const today = shanghaiRentalDate()
  const [startDate, setStartDate] = useState(today)
  const [endDateExclusive, setEndDateExclusive] = useState(addRentalDays(today, minDays))
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const days = useMemo(
    () => rentalDays(startDate, endDateExclusive),
    [startDate, endDateExclusive],
  )
  const durationValid = days >= minDays && days <= maxDays && days > 0
  const rentCents = durationValid ? days * dailyPriceCents : 0

  const availability = useQuery({
    queryKey: ['pc', 'rentals', 'availability', listingId, startDate, endDateExclusive],
    queryFn: () => fetchRentalAvailability(listingId, startDate, endDateExclusive),
    staleTime: 10_000,
    // 租期非法时不发请求：服务端会 422，没必要制造噪音。
    enabled: durationValid,
  })

  const conflictDates =
    availability.data?.occupiedDates.filter(
      (date) => date >= startDate && date < endDateExclusive,
    ) ?? []

  async function submit() {
    if (submitting || !durationValid || conflictDates.length > 0) return
    if (!availability.data) return
    setSubmitting(true)
    setError(null)
    try {
      const order = await requestRentalOrder({
        listingId,
        body: {
          startDate,
          endDateExclusive,
          termsVersion: availability.data.terms.termsVersion,
          clientRequestId: crypto.randomUUID(),
        },
      })
      // 新预约必然是「我租入」：详情挂在 `/rental/orders` 布局下，`role` 是父路由的
      // 必填 search（用于返回列表时保持同一 Tab）。
      await navigate({
        to: '/rental/orders/$orderId',
        params: { orderId: order.id },
        search: { role: 'renter' },
      })
    } catch (caught) {
      setError(rentalErrorCopy(caught))
      setSubmitting(false)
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
            min={addRentalDays(startDate, minDays)}
            onChange={(event) => setEndDateExclusive(event.target.value)}
            type="date"
            value={endDateExclusive}
          />
        </label>

        {!durationValid ? (
          <p className="text-danger text-sm">
            租期需在 {minDays}–{maxDays} 天之间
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
            <dd>{formatDailyPrice(dailyPriceCents)} / 天</dd>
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
            <dd>{depositCents === 0 ? '免押金' : formatPrice(depositCents)}</dd>
          </div>
        </dl>

        <p className="text-ink-3 text-xs leading-relaxed">{RENTAL_DEPOSIT_NOTICE.short}</p>
        {error ? <p className="text-danger text-sm">{error}</p> : null}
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
      </div>
    </div>
  )
}
