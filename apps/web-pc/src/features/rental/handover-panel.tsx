import type { RentalOrder } from '@fish/contracts/rentals/orders'
import { Button } from '@fish/ui/button'
import { Card } from '@fish/ui/card'
import { useAuth } from '../auth/auth-provider'
import { isCampusVerificationRequiredError, needsCampusVerify } from '../auth/campus-verify'
import { CampusVerifyNotice } from '../auth/campus-verify-notice'
import { useRentalHandover, useRentalHandoverAction } from './queries'
import { rentalErrorCopy } from './view'

/**
 * 履约面板（#712 RNT-08「预约及履约操作」）。
 *
 * ## 为什么客户端也要有
 *
 * 票面验收第 3 条要求「浏览器实操覆盖至少一条双用户预约到归还流程」，而验收第 1 条要求
 * 「PC 可按租入和租出角色完成相应流程」。只把履约留在小程序会让 PC 上的「租入→归还」无法闭环
 * （审查 P1-8 实测 PC 全仓零引用 `RENTAL_HANDOVER_ROUTES`）。
 *
 * ## 判据完全来自服务端
 *
 * 四个能力位（`canConfirmPickup` / `canStartReturn` / `canConfirmReturn` / `canCancel`）都由
 * `GET /rental-orders/:id/handover` 给出，端上**不自己推导** —— 交接的双确认、逾期天数与
 * 「单方取物不能发起归还」这类规则在服务端（`handover.ts` 的 `mayStartReturn`），
 * 端上重算必然漂移。
 *
 * ## 只在履约阶段出现
 *
 * 服务端在 `REQUESTED` / 终态上把能力位都置 false，这里再加一层状态过滤：避免终态单上也挂一个
 * 空面板。证据上传（需要二进制 PUT）仍归小程序 —— PC 这一版只做双确认，足够闭环验收要求的流程。
 */
export function RentalHandoverPanel({ order }: { order: RentalOrder }) {
  const { me } = useAuth()
  const inHandoverPhase = ['ACCEPTED', 'IN_USE'].includes(order.status)
  const handover = useRentalHandover(order.id, inHandoverPhase)
  const action = useRentalHandoverAction(order.id)
  const pickupRequiresVerification =
    needsCampusVerify(me) || isCampusVerificationRequiredError(action.error)

  if (!inHandoverPhase) return null

  if (handover.isPending) {
    return (
      <Card className="space-y-2 p-5">
        <h2 className="font-medium text-sm">取物与归还</h2>
        <p className="text-ink-3 text-xs">正在加载交接状态…</p>
      </Card>
    )
  }
  if (handover.isError) {
    return (
      <Card className="space-y-2 p-5">
        <h2 className="font-medium text-sm">取物与归还</h2>
        <p className="text-ink-3 text-xs">交接状态加载失败，请刷新重试</p>
      </Card>
    )
  }

  const state = handover.data
  // 本人在该阶段的确认时刻（判断「我是否已点过」用；服务端能力位已排除重复确认）。
  const isOwner = order.role === 'owner'
  const pickupMine = isOwner ? state.pickup.ownerConfirmedAt : state.pickup.renterConfirmedAt
  const returnMine = isOwner ? state.return.ownerConfirmedAt : state.return.renterConfirmedAt
  const bothPickup =
    state.pickup.ownerConfirmedAt !== null && state.pickup.renterConfirmedAt !== null

  return (
    <Card className="space-y-3 p-5">
      <div className="flex items-center justify-between">
        <h2 className="font-medium text-sm">取物与归还</h2>
        {state.overdueDays > 0 ? (
          <span className="text-danger text-xs">已逾期 {state.overdueDays} 天</span>
        ) : null}
      </div>

      <div className="space-y-1 text-ink-2 text-xs">
        <p>
          取物确认：出租方 {state.pickup.ownerConfirmedAt ? '已确认' : '未确认'} · 承租方{' '}
          {state.pickup.renterConfirmedAt ? '已确认' : '未确认'}
        </p>
        <p>
          归还确认：出租方 {state.return.ownerConfirmedAt ? '已确认' : '未确认'} · 承租方{' '}
          {state.return.renterConfirmedAt ? '已确认' : '未确认'}
        </p>
        {state.returnedOn ? <p>已于 {state.returnedOn} 完成归还</p> : null}
      </div>

      {action.isError && !isCampusVerificationRequiredError(action.error) ? (
        <p className="text-danger text-sm">{rentalErrorCopy(action.error)}</p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {state.canConfirmPickup && pickupRequiresVerification ? (
          <CampusVerifyNotice actionLabel="确认取物" />
        ) : state.canConfirmPickup ? (
          <Button disabled={action.isPending} onClick={() => action.mutate('pickup')}>
            {pickupMine ? '已确认取物' : '确认已取物'}
          </Button>
        ) : null}
        {state.canStartReturn ? (
          <Button
            disabled={action.isPending}
            onClick={() => action.mutate('startReturn')}
            variant="secondary"
          >
            发起归还
          </Button>
        ) : null}
        {state.canConfirmReturn ? (
          <Button
            disabled={action.isPending}
            onClick={() => action.mutate('confirmReturn')}
            variant="secondary"
          >
            {returnMine ? '已确认归还' : '确认已归还'}
          </Button>
        ) : null}
      </div>

      {!bothPickup && state.status === 'ACCEPTED' ? (
        <p className="text-ink-3 text-xs">双方都确认取物后，物品进入租用中状态。</p>
      ) : null}
      {state.returnStartedAt && !state.returnedAt ? (
        <p className="text-ink-3 text-xs">归还确认中：双方都确认后租期结束。</p>
      ) : null}
      <p className="text-ink-3 text-xs">证据照片上传在小程序端完成；押金请当面结清。</p>
    </Card>
  )
}
