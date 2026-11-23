import type { RentalOrder } from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE } from '@fish/contracts/rentals/schema'
import type { RentalCard, RentalDetail } from '@fish/contracts/rentals/schema'
import { Badge } from '@fish/ui/badge'
import { Button } from '@fish/ui/button'
import { Card } from '@fish/ui/card'
import { Link } from '@tanstack/react-router'
import { CalendarDays } from 'lucide-react'
import { formatPrice } from '../../lib/format'
import { formatDailyPrice } from './view'
import { RENTAL_ORDER_STATUS_META, rentalBookable } from './view'

/**
 * 广场卡片（#712）。
 *
 * **不复用出售域的 `PcListingCard`**：那张卡的 `formatPrice(priceCents)` 是售价语义，
 * 复用会让日租价被当成售价渲染（票面验收第 2 条：出租商品不会以售价样式混入出售列表）。
 */
export function PcRentalCard({ item }: { item: RentalCard }) {
  return (
    <Card className="overflow-hidden">
      <Link params={{ listingId: item.id }} to="/rental/$listingId">
        <div className="aspect-[4/3] w-full overflow-hidden bg-surface-2">
          {item.coverUrl ? (
            <img alt={item.title} className="h-full w-full object-cover" src={item.coverUrl} />
          ) : (
            <div className="flex h-full items-center justify-center text-ink-3 text-sm">暂无图片</div>
          )}
        </div>
        <div className="space-y-2 p-4">
          <h3 className="line-clamp-2 font-medium text-ink text-sm">{item.title}</h3>
          <p className="font-semibold text-lg text-price">
            {formatDailyPrice(item.dailyPriceCents)}
            <span className="ml-1 font-normal text-ink-3 text-xs">/ 天</span>
          </p>
          <p className="text-ink-3 text-xs">
            押金 {item.depositCents === 0 ? '免押金' : formatPrice(item.depositCents)}
          </p>
          <p className="flex items-center gap-1 text-ink-3 text-xs">
            <CalendarDays className="size-3.5" />
            {item.minDays}–{item.maxDays} 天
            {item.nextAvailableDate ? ` · 最早 ${item.nextAvailableDate}` : ' · 暂无档期'}
          </p>
          <p className="text-ink-3 text-xs">{item.owner.nickname}</p>
        </div>
      </Link>
    </Card>
  )
}

/**
 * 详情页主体（只读部分）：价格 / 押金 / 租期 / 规则 / 免责声明。
 *
 * 押金免责声明**默认可见、不得折叠**（#704 M0 第 7 条，小程序审核会看这段）——
 * 这里直接渲染契约常量，不做任何条件包裹。
 */
export function PcRentalSummary({ detail }: { detail: RentalDetail }) {
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-5">
        <h1 className="font-semibold text-2xl tracking-[-0.02em]">{detail.title}</h1>
        <p className="font-semibold text-price text-xl">
          {formatDailyPrice(detail.dailyPriceCents)}
          <span className="ml-1 font-normal text-ink-3 text-sm">/ 天</span>
        </p>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-ink-3">约定押金</dt>
            <dd>{detail.depositCents === 0 ? '免押金' : formatPrice(detail.depositCents)}</dd>
          </div>
          <div>
            <dt className="text-ink-3">可租天数</dt>
            <dd>
              {detail.minDays}–{detail.maxDays} 天
            </dd>
          </div>
          <div>
            <dt className="text-ink-3">成色</dt>
            <dd>{detail.condition}</dd>
          </div>
          <div>
            <dt className="text-ink-3">出租人</dt>
            <dd>{detail.owner.nickname}</dd>
          </div>
        </dl>
      </Card>

      {detail.rules ? (
        <Card className="space-y-2 p-5">
          <h2 className="font-medium text-sm">出租规则</h2>
          <p className="whitespace-pre-wrap text-ink-2 text-sm">{detail.rules}</p>
        </Card>
      ) : null}

      <Card className="space-y-2 p-5">
        <h2 className="font-medium text-sm">押金说明</h2>
        {/* 默认可见、不得折叠：直接引用契约全文。 */}
        <p className="text-ink-3 text-sm leading-relaxed">{RENTAL_DEPOSIT_NOTICE.full}</p>
      </Card>
    </div>
  )
}

/** 订单状态胶囊。 */
export function RentalStatusBadge({ status }: { status: RentalOrder['status'] }) {
  const meta = RENTAL_ORDER_STATUS_META[status]
  const variant = meta.tone === 'ok' ? 'success' : meta.tone === 'warn' ? 'warn' : 'secondary'
  return <Badge variant={variant}>{meta.label}</Badge>
}

/** 详情页「预约」按钮的可用性（导出便于测试与页面共用同一判据）。 */
export function rentalBookingButtonState(detail: RentalDetail): {
  disabled: boolean
  reason: string | null
  onBookPath: string
} {
  if (detail.isOwner) {
    return { disabled: true, reason: '这是你自己发布的出租', onBookPath: '' }
  }
  if (!rentalBookable(detail)) {
    return {
      disabled: true,
      reason:
        detail.governanceDelisted
          ? '该商品已被平台下架'
          : detail.moderationStatus === 'REVIEW'
            ? '该商品正在审核中，暂时无法预约'
            : '该商品当前不可预约',
      onBookPath: '',
    }
  }
  return { disabled: false, reason: null, onBookPath: '' }
}

/** 「立即预约」按钮（受 `rentalBookingButtonState` 驱动）。 */
export function RentalBookButton({ detail }: { detail: RentalDetail }) {
  const state = rentalBookingButtonState(detail)
  if (state.disabled) {
    return (
      <div className="space-y-1">
        <Button disabled>立即预约</Button>
        {state.reason ? <p className="text-ink-3 text-xs">{state.reason}</p> : null}
      </div>
    )
  }
  return (
    <Link params={{ listingId: detail.id }} to="/rental/$listingId/book">
      <Button>立即预约</Button>
    </Link>
  )
}
