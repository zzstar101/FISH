import type { RentalDetail } from '@fish/contracts/rentals/schema'
import { Button } from '@fish/ui/button'
import { EmptyState, ErrorState, LoadingState } from '@fish/ui/states'
import { Link } from '@tanstack/react-router'
import { PcRentalCard, PcRentalSummary, RentalBookButton } from './components'
import { RENTAL_ENTRY_ENABLED } from './flag'
import { useRentalDetail, useRentalFeed } from './queries'

/**
 * PC 租赁广场（#712 RNT-08）。
 *
 * 与出售首页并列的**独立入口**（`/rental`）：出租的价格是日租单价、卡片的字段与筛选维度
 * 都和出售不同，混进首页会让「日租价」被当成售价（票面验收第 2 条）。入口由
 * `RENTAL_ENTRY_ENABLED` 控制（构建常量，缺省开；真正的服务端 kill switch 归 #713）。
 */
export function RentalSquarePage() {
  if (!RENTAL_ENTRY_ENABLED) {
    return <EmptyState description="租赁入口当前未开放" emoji="📦" title="暂不可用" />
  }
  return <RentalSquareContent />
}

function RentalSquareContent() {
  const feed = useRentalFeed({ sort: 'newest' })
  const items = feed.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <div className="mx-auto max-w-[1180px] space-y-6">
      <div>
        <h1 className="font-semibold text-[26px] tracking-[-0.03em]">租赁广场</h1>
        <p className="mt-1.5 text-ink-3 text-sm">
          校内数码设备出租 · 日租计费，押金由双方线下面交时自行结清
        </p>
      </div>

      {feed.isPending ? <LoadingState label="正在加载出租商品…" /> : null}
      {feed.isError ? (
        <ErrorState message="租赁广场加载失败" onRetry={() => void feed.refetch()} />
      ) : null}
      {feed.isSuccess && items.length === 0 ? (
        <EmptyState description="还没有人发布出租" emoji="📦" title="暂时没有出租商品" />
      ) : null}

      {items.length > 0 ? (
        <section aria-label="出租商品" className="columns-4 gap-5">
          {items.map((item) => (
            <div className="mb-5 break-inside-avoid" key={item.id}>
              <PcRentalCard item={item} />
            </div>
          ))}
        </section>
      ) : null}

      {feed.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            disabled={feed.isFetchingNextPage}
            onClick={() => void feed.fetchNextPage()}
            variant="secondary"
          >
            {feed.isFetchingNextPage ? '加载中…' : '加载更多'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** 出租详情（#712）。`/rental/$listingId`。 */
export function RentalDetailPage({ listingId }: { listingId: string }) {
  const detail = useRentalDetail(listingId)

  if (detail.isPending) return <LoadingState label="正在加载出租详情…" />
  if (detail.isError) {
    return <ErrorState message="出租详情加载失败" onRetry={() => void detail.refetch()} />
  }
  if (detail.data === null) {
    return <EmptyState description="该出租已下架或不可见" emoji="📦" title="没有找到这件出租" />
  }
  return <RentalDetailContent detail={detail.data} />
}

function RentalDetailContent({ detail }: { detail: RentalDetail }) {
  return (
    <div className="mx-auto grid max-w-[1180px] gap-6 lg:grid-cols-[1.2fr_1fr]">
      <div className="space-y-4">
        {detail.images.length > 0 ? (
          <div className="grid grid-cols-2 gap-3">
            {detail.images.map((image) => (
              <img
                alt={detail.title}
                className="aspect-[4/3] w-full rounded-xl object-cover"
                key={image.id}
                src={image.url}
              />
            ))}
          </div>
        ) : null}
        <PcRentalSummary detail={detail} />
      </div>
      <aside className="space-y-4">
        <div className="space-y-3 rounded-xl border border-border bg-surface p-5">
          <p className="text-ink-3 text-sm">预约流程</p>
          <ol className="list-decimal space-y-1 pl-4 text-ink-2 text-sm">
            <li>选择取物与归还日期，提交预约申请</li>
            <li>出租人在 2 小时内接受或拒绝</li>
            <li>双方当面验机交接，押金线下自行结清</li>
            <li>归还时双方各自确认，租期结束</li>
          </ol>
          <RentalBookButton detail={detail} />
          {/*
            「我的租赁订单」入口对双方都露出（审查 P1-9）：原实现只给 `isOwner`，承租人预约
            成功后没有任何回到订单区的入口，只能靠记住 URL。承租人默认落到「我租入」。
          */}
          <Link to="/rental/orders" search={{ role: detail.isOwner ? 'owner' : 'renter' }}>
            <Button variant="secondary">
              {detail.isOwner ? '查看我出租的订单' : '查看我的租赁订单'}
            </Button>
          </Link>
        </div>
      </aside>
    </div>
  )
}
