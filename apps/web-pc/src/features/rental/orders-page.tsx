import type { RentalOrder, RentalOrderRole } from '@fish/contracts/rentals/orders'
import { rentalDays } from '@fish/contracts/rentals/orders'
import { RENTAL_DEPOSIT_NOTICE } from '@fish/contracts/rentals/schema'
import { Button } from '@fish/ui/button'
import { Card } from '@fish/ui/card'
import { EmptyState, ErrorState, LoadingState } from '@fish/ui/states'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { formatPrice } from '../../lib/format'
import { useAuth } from '../auth/auth-provider'
import { isCampusVerificationRequiredError, needsCampusVerify } from '../auth/campus-verify'
import { CampusVerifyNotice } from '../auth/campus-verify-notice'
import { actOnRentalOrder } from './api'
import { RentalStatusBadge } from './components'
import { RentalHandoverPanel } from './handover-panel'
import { rentalKeys, useRentalOrder, useRentalOrders } from './queries'
import {
  formatDailyPrice,
  formatDeposit,
  RENTAL_ORDER_ACTION_LABELS,
  rentalErrorCopy,
  rentalOrderActions,
  rentalTermsChanges,
} from './view'

/**
 * 租赁订单（#712 RNT-08）：`/rental/orders`（租入 / 租出）+ `/rental/orders/$orderId`。
 *
 * 与出售域的 `/orders` **刻意分开**：出售订单的金额语义是成交价，租赁是多日租金 + 押金，
 * 两种单据的状态机与动作也不同（租赁有接单 / 取消 / 期间交接）。混在一张表里会让
 * 「租金」被当成「成交价」渲染（票面验收第 2 条）。
 */

const ROLE_TABS: ReadonlyArray<{ value: RentalOrderRole; label: string }> = [
  { value: 'renter', label: '我租入' },
  { value: 'owner', label: '我租出' },
]

export function RentalOrdersPage({ role }: { role: RentalOrderRole }) {
  const navigate = useNavigate()
  const orders = useRentalOrders(role)
  const items = orders.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <div className="mx-auto max-w-[980px] space-y-5">
      <div>
        <h1 className="font-semibold text-[26px] tracking-[-0.03em]">租赁订单</h1>
        <p className="mt-1.5 text-ink-3 text-sm">租金与押金由双方线下自行结算。</p>
      </div>

      <div className="flex gap-2">
        {ROLE_TABS.map((tab) => (
          <Button
            key={tab.value}
            onClick={() => void navigate({ search: { role: tab.value }, to: '/rental/orders' })}
            variant={role === tab.value ? 'default' : 'secondary'}
          >
            {tab.label}
          </Button>
        ))}
      </div>

      {orders.isPending ? <LoadingState label="正在加载租赁订单…" /> : null}
      {orders.isError ? (
        <ErrorState message="租赁订单加载失败" onRetry={() => void orders.refetch()} />
      ) : null}
      {orders.isSuccess && items.length === 0 ? (
        <EmptyState
          description={role === 'renter' ? '还没有租入记录' : '还没有租出记录'}
          emoji="📦"
          title="暂无租赁订单"
        />
      ) : null}

      {items.map((order) => (
        <Card className="flex items-center justify-between gap-4 p-5" key={order.id}>
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="font-medium text-sm">{order.title}</h2>
              <RentalStatusBadge order={order} />
            </div>
            <p className="text-ink-3 text-xs">
              {order.startDate} 至 {order.endDateExclusive} · 租金 {formatPrice(order.rentCents)}
            </p>
          </div>
          <Link params={{ orderId: order.id }} search={{ role }} to="/rental/orders/$orderId">
            <Button variant="secondary">查看订单</Button>
          </Link>
        </Card>
      ))}

      {orders.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            disabled={orders.isFetchingNextPage}
            onClick={() => void orders.fetchNextPage()}
            variant="secondary"
          >
            {orders.isFetchingNextPage ? '加载中…' : '加载更多'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** 租赁订单详情（#712）：条款 / 金额 / 角色动作。 */
export function RentalOrderDetailPage({ orderId }: { orderId: string }) {
  const order = useRentalOrder(orderId)
  if (order.isPending) return <LoadingState label="正在加载租赁订单…" />
  if (order.isError) {
    if ((order.error as { status?: number }).status === 404) {
      return <EmptyState description="订单不存在或无权查看" emoji="📦" title="没有找到该订单" />
    }
    return <ErrorState message="租赁订单加载失败" onRetry={() => void order.refetch()} />
  }
  return <OrderDetail order={order.data} />
}

function OrderDetail({ order }: { order: RentalOrder }) {
  const { me } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const days = rentalDays(order.startDate, order.endDateExclusive)
  const actions = rentalOrderActions(order)
  const changes = rentalTermsChanges(order)

  const mutation = useMutation({
    mutationFn: (action: Parameters<typeof actOnRentalOrder>[1]) =>
      actOnRentalOrder(order.id, action),
    onSuccess: (next) => {
      queryClient.setQueryData(rentalKeys.order(order.id), next)
      void queryClient.invalidateQueries({ queryKey: rentalKeys.all })
    },
  })

  const needsVerification =
    needsCampusVerify(me) || isCampusVerificationRequiredError(mutation.error)

  return (
    <div className="mx-auto max-w-[820px] space-y-4">
      <Card className="space-y-2 p-5">
        <div className="flex items-center gap-2">
          <h1 className="font-semibold text-xl">{order.title}</h1>
          <RentalStatusBadge order={order} />
        </div>
        <p className="text-ink-3 text-sm">
          {order.startDate} 至 {order.endDateExclusive}（{days} 天） ·{' '}
          {order.role === 'owner' ? '我是出租方' : '我是承租方'}
        </p>
        <p className="text-ink-2 text-sm">订单号 {order.id}</p>
      </Card>

      <Card className="space-y-2 p-5">
        <h2 className="font-medium text-sm">订单约定</h2>
        <p className="text-ink-2 text-sm">
          日租 {formatDailyPrice(order.terms.dailyPriceCents)} × {days} 天 = 租金{' '}
          {formatPrice(order.rentCents)}
        </p>
        <p className="text-ink-2 text-sm">约定押金 {formatDeposit(order.terms.depositCents)}</p>
        <p className="text-ink-2 text-sm">出租规则 · {order.terms.rules ?? '无额外规则'}</p>
        <p className="text-ink-3 text-xs leading-relaxed">{RENTAL_DEPOSIT_NOTICE.full}</p>
      </Card>

      {changes ? (
        <Card className="space-y-2 border-warn-soft p-5">
          <h2 className="font-medium text-sm">条款有更新</h2>
          {changes.dailyPriceCents ? (
            <p className="text-ink-2 text-sm">
              日租价 {formatDailyPrice(changes.dailyPriceCents.before)} →{' '}
              {formatDailyPrice(changes.dailyPriceCents.after)}
            </p>
          ) : null}
          {changes.depositCents ? (
            <p className="text-ink-2 text-sm">
              押金 {formatDeposit(changes.depositCents.before)} →{' '}
              {formatDeposit(changes.depositCents.after)}
            </p>
          ) : null}
          {changes.rules ? (
            <p className="text-ink-2 text-sm">
              出租规则 {changes.rules.before ?? '无额外规则'} →{' '}
              {changes.rules.after ?? '无额外规则'}
            </p>
          ) : null}
          {changes.range ? (
            <p className="text-ink-2 text-sm">
              可租天数 {changes.range.before.join('–')} 天 → {changes.range.after.join('–')} 天
            </p>
          ) : null}
          <p className="text-ink-3 text-xs">确认最新条款后，出租人才能接单。</p>
        </Card>
      ) : null}

      {mutation.isError && !isCampusVerificationRequiredError(mutation.error) ? (
        <p className="text-danger text-sm">{rentalErrorCopy(mutation.error)}</p>
      ) : null}

      {actions.length > 0 && needsVerification ? (
        <CampusVerifyNotice actionLabel="确认或取消租赁预约" />
      ) : actions.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <Button
              disabled={mutation.isPending}
              key={action}
              onClick={() => {
                if (action === 'accept' || action === 'reconfirm') {
                  const terms = action === 'reconfirm' ? order.currentTerms : order.terms
                  if (!terms) return
                  mutation.mutate({ type: action, termsVersion: terms.termsVersion })
                  return
                }
                mutation.mutate({ type: action })
              }}
              variant={action === 'accept' || action === 'reconfirm' ? 'default' : 'secondary'}
            >
              {RENTAL_ORDER_ACTION_LABELS[action]}
            </Button>
          ))}
        </div>
      ) : null}

      {/*
        争议入口不在本单范围：租赁争议的端上交付归 #710，PC 侧落点待那张单的契约与
        页面确定后再接（此处不留一个指向未注册路由的按钮）。当前契约里租赁订单也没有
        「本单争议」列表，硬接要么 404 要么多查一次全量列表。
      */}

      <RentalHandoverPanel order={order} />

      <Button
        onClick={() => void navigate({ to: '/rental/orders', search: { role: order.role } })}
        variant="ghost"
      >
        返回订单列表
      </Button>
    </div>
  )
}
