import type { ListingCard, ListingCategory } from '@fish/contracts/listings/schema'
import { Button } from '@fish/ui/button'
import { EmptyState, ErrorState, LoadingState } from '@fish/ui/states'
import { createFileRoute, Link } from '@tanstack/react-router'
import { NativeAdCard } from '../features/ads/native-ad-card'
import { useDismissNativeAd, useNativeAds, useTrendingWishes } from '../features/ads/queries'
import { useAuth } from '../features/auth/auth-provider'
import { AnnouncementBar } from '../features/home/announcement-bar'
import { PcListingCard } from '../features/listings/listing-card'
import { useHomeFeed } from '../features/listings/queries'
import { useHiddenListings } from '../features/recommendation/hidden'
import { RENTAL_ENTRY_ENABLED } from '../features/rental/flag'
import { CATEGORY_LABEL, categoryLabel } from '../lib/labels'

export const Route = createFileRoute('/')({ component: HomePage })

/** 一张卡片在推荐 Feed 里的位置：position 跨页连续，pageIndex 只用于曝光元数据。 */
type FeedCard = { item: ListingCard; pageIndex: number; position: number }

const WORKBENCH_CATEGORIES = Object.entries(CATEGORY_LABEL) as [ListingCategory, string][]

function HomePage() {
  const { me } = useAuth()
  const feed = useHomeFeed()
  const { hiddenIds, hideListing } = useHiddenListings()
  const pages = feed.data?.pages ?? []
  const feedAds = useNativeAds('feed_card')
  const dismissFeedAd = useDismissNativeAd('feed_card')
  const trending = useTrendingWishes()

  // position 是**本次推荐请求内跨页连续**的全局序号：接着上一页已加载的条数往下数，
  // 不能只取本页下标，否则第二页的「第 0 位」会和第一页撞号。
  const cards: FeedCard[] = []
  for (const [pageIndex, page] of pages.entries()) {
    for (const item of page.items) cards.push({ item, pageIndex, position: cards.length })
  }

  // 隐藏名单只影响展示：position 已按推荐返回的原始顺序算好，过滤不会打乱它。
  const visibleCards = cards.filter((card) => !hiddenIds.has(card.item.id))
  const requestId = pages[0]?.requestId ?? null
  const feedAd = feedAds.data?.[0]
  const featured = visibleCards[0]?.item

  return (
    <div>
      <AnnouncementBar />

      <section
        aria-label="今日校内上新与许愿回响雷达"
        className="mt-7 mb-7 grid grid-cols-[minmax(0,1.78fr)_minmax(300px,1fr)] gap-5"
      >
        <div className="pc-glass-l flex flex-col justify-between rounded-[28px] p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h1 className="font-semibold text-[26px] tracking-[-0.03em] text-ink">
                今日校内上新
              </h1>
              <p className="mt-1.5 text-ink-3 text-sm">广应科校内 · 100% 同校面交</p>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            <Link
              className="rounded-full bg-slate-950 px-4 py-2 font-semibold text-white text-xs shadow-sm"
              to="/search"
            >
              全部
            </Link>
            {RENTAL_ENTRY_ENABLED ? (
              <Link
                className="inline-flex items-center gap-1.5 rounded-full border border-white/85 bg-white/80 px-3.5 py-2 font-medium text-ink text-xs transition hover:border-brand/40 hover:text-brand"
                to="/rental"
              >
                <span className="size-2 rounded-full bg-gold-bright" />
                校园租赁
              </Link>
            ) : null}
            {WORKBENCH_CATEGORIES.map(([key, label]) => (
              <Link
                className="rounded-full border border-white/85 bg-white/80 px-3.5 py-2 text-ink-2 text-xs transition hover:border-brand/40 hover:text-brand"
                key={key}
                search={{ category: key }}
                to="/search"
              >
                {label}
              </Link>
            ))}
          </div>
          {featured ? (
            <Link
              className="mt-4 flex min-w-0 items-center gap-2 text-sm text-brand hover:underline"
              params={{ listingId: featured.id }}
              to="/listing/$listingId"
            >
              <span className="shrink-0 font-semibold">精选</span>
              <span className="truncate">{featured.title}</span>
            </Link>
          ) : null}
        </div>

        <div className="pc-glass-gold flex flex-col justify-between rounded-[28px] p-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="size-2 rounded-full bg-gold-bright" />
              <h2 className="font-semibold text-base text-gold-ink">许愿回响雷达</h2>
            </div>
            <Link className="font-medium text-brand text-xs hover:underline" to="/wish">
              去许愿墙 →
            </Link>
          </div>
          {trending.isPending ? (
            <p className="mt-4 text-ink-3 text-sm">正在加载求购趋势…</p>
          ) : trending.isError ? (
            <p className="mt-4 text-ink-3 text-sm">求购趋势暂时不可用</p>
          ) : trending.data?.items.length ? (
            <div className="mt-4 space-y-2">
              {trending.data.items.slice(0, 3).map((item, index) => (
                <Link
                  className="flex items-center justify-between gap-3 rounded-xl border border-white/85 bg-white/85 px-3.5 py-2 text-sm transition hover:border-amber-300"
                  key={`${item.keyword}-${item.category}`}
                  search={{ q: item.keyword }}
                  to="/search"
                >
                  <span className="min-w-0 truncate font-medium text-ink">{item.keyword}</span>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 font-mono text-xs ${index === 0 ? 'bg-gold-soft text-gold-ink' : 'bg-brand-soft text-brand'}`}
                  >
                    {categoryLabel(item.category)} · {item.wisherCount} 人
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <p className="mt-4 text-ink-3 text-sm">暂无热门求购，去发一条心愿试试</p>
          )}
        </div>
      </section>

      {feed.isPending ? <LoadingState label="正在加载商品…" /> : null}
      {feed.isError ? (
        <ErrorState message="首页加载失败" onRetry={() => void feed.refetch()} />
      ) : null}
      {feed.isSuccess && visibleCards.length === 0 ? (
        <EmptyState description="还没有人发布闲置" emoji="🐟" title="暂时没有商品" />
      ) : null}
      {visibleCards.length > 0 ? (
        // 瀑布流：四列琉璃商品网格，在第 8 位（index === 7）自然穿插 feed_card 原生琉璃广告。
        <section aria-label="商品列表" className="grid grid-cols-4 items-start gap-5">
          {visibleCards.map((card, index) => (
            <div className="contents" key={card.item.id}>
              <div className="break-inside-avoid">
                <PcListingCard
                  impression={{ requestId, pageIndex: card.pageIndex, position: card.position }}
                  item={card.item}
                  onHide={hideListing}
                />
              </div>
              {index === 7 && feedAd ? (
                <NativeAdCard
                  ad={feedAd}
                  key={`feed-ad-${feedAd.id}`}
                  onDismiss={me ? () => dismissFeedAd.mutate(feedAd.id) : undefined}
                />
              ) : null}
            </div>
          ))}
        </section>
      ) : null}

      {feed.isFetchNextPageError ? (
        <ErrorState message="加载更多失败" onRetry={() => void feed.fetchNextPage()} />
      ) : null}
      {feed.hasNextPage && !feed.isFetchNextPageError ? (
        <div className="flex justify-center pt-2">
          <Button
            disabled={feed.isFetchingNextPage}
            onClick={() => void feed.fetchNextPage()}
            variant="outline"
          >
            {feed.isFetchingNextPage ? '正在加载…' : '加载更多'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
