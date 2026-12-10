import { Button } from '@fish/ui/button'
import { EmptyState, ErrorState, LoadingState } from '@fish/ui/states'
import { Link } from '@tanstack/react-router'
import { Loader2, UserRoundPlus } from 'lucide-react'
import { useState } from 'react'
import { currentHref } from '../../lib/redirect'
import { useAuth } from '../auth/auth-provider'
import { needsCampusVerify } from '../auth/campus-verify'
import { CampusVerifyNotice } from '../auth/campus-verify-notice'
import { BlockAction } from '../blocks/block-button'
import { CampusPassCard } from '../campus-pass/pass-card'
import { FollowButtonView, followButtonState } from '../follows/follow-button'
import { useFollowMutation, useFollowState, useUnfollowMutation } from '../follows/queries'
import { PcListingCard } from '../listings/listing-card'
import { signatureFirstLine } from '../profile/signature'
import { usePublicProfile, useUserActiveListings } from './queries'
import { isUserNotFound, profileStats } from './view'

/**
 * 他人主页（`/users/$userId`）。
 *
 * 这条路由在 `__root.tsx` 里属于**免登录白名单**：契约明确要求他人主页对未登录
 * 访客也可读（`USER_ROUTES` 两个端点都不挂 `requireAuth`）。
 */
export function UserProfilePage({ userId }: { userId: string }) {
  const { me, isInitializing } = useAuth()
  const profile = usePublicProfile(userId)
  // 资料没拿到之前不查在售：契约对不存在的用户返回 404 而不是空列表，
  // 并发发出会先闪一下「TA 暂无在售商品」再被覆盖。
  const listings = useUserActiveListings(userId, profile.isSuccess)
  const items = listings.data?.pages.flatMap((page) => page.items) ?? []

  // 关注态以服务端为准：读用 GET 的真实结果，写成功后写缓存的是服务端返回值，
  // 失败只显示错误文本、绝不本地翻转。未登录与本人都不发这条查询。
  const followState = useFollowState(userId, me?.id !== undefined && me.id !== userId)
  const followMutation = useFollowMutation()
  const unfollowMutation = useUnfollowMutation()
  const [followError, setFollowError] = useState<string | null>(null)

  /** 已关注 → 取关（DELETE 幂等）；未关注 → 关注（POST 幂等）。 */
  function handleFollowToggle() {
    const data = followState.data
    if (data === undefined || data.kind !== 'loaded') return
    setFollowError(null)
    const mutate = data.following ? unfollowMutation : followMutation
    mutate.mutate(userId, {
      onSuccess: (result) => {
        if (result.kind === 'failed') setFollowError(result.message)
      },
    })
  }

  if (profile.isPending) return <LoadingState label="正在加载用户资料…" />

  if (profile.isError) {
    if (isUserNotFound(profile.error)) {
      return (
        <EmptyState description="这位用户不存在，或者已不可见。" emoji="🔍" title="用户不存在" />
      )
    }
    return <ErrorState message="用户资料加载失败" onRetry={() => void profile.refetch()} />
  }

  const user = profile.data
  const isSelf = me?.id === user.id

  return (
    <div className="space-y-6">
      <CampusPassCard
        actions={
          isSelf ? (
            <Button
              asChild
              className="rounded-full bg-white/85 text-ink hover:bg-white"
              size="sm"
              variant="outline"
            >
              <Link to="/profile">这是你的公开主页 · 去个人中心</Link>
            </Button>
          ) : isInitializing ? null : me === null ? (
            <Button
              asChild
              className="rounded-full bg-white/85 text-ink hover:bg-white"
              size="sm"
              variant="outline"
            >
              <Link search={{ redirect: currentHref() }} to="/login">
                <UserRoundPlus className="size-4" />
                登录后关注
              </Link>
            </Button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {needsCampusVerify(me) &&
              followState.data?.kind === 'loaded' &&
              !followState.data.following ? (
                <CampusVerifyNotice actionLabel="关注用户" />
              ) : (
                <FollowButtonView
                  mutual={followState.data?.kind === 'loaded' ? followState.data.mutual : false}
                  onToggle={handleFollowToggle}
                  state={followButtonState({
                    errorMessage:
                      followState.data?.kind === 'failed' ? followState.data.message : null,
                    pending: followMutation.isPending || unfollowMutation.isPending,
                    read:
                      followState.data === undefined
                        ? 'loading'
                        : followState.data.kind === 'loaded'
                          ? followState.data.following
                            ? 'following'
                            : 'notFollowing'
                          : followState.data.kind === 'notFound'
                            ? 'notFound'
                            : 'unknown',
                  })}
                />
              )}
              {followError !== null ? <p className="text-danger text-xs">{followError}</p> : null}
              <BlockAction nickname={user.nickname} userId={user.id} />
            </div>
          )
        }
        avatarUrl={user.avatarUrl}
        footerExtra={
          <dl className="grid grid-cols-3 gap-4 rounded-2xl border border-white/85 bg-white/85 px-5 py-3.5 text-ink">
            {profileStats(user).map((stat) => (
              <div key={stat.label}>
                <dd className="font-bold text-xl tabular-nums">{stat.value}</dd>
                <dt className="mt-0.5 text-ink-2 text-xs">{stat.label}</dt>
              </div>
            ))}
          </dl>
        }
        headingAs="h1"
        nickname={user.nickname}
        pass={
          user.pass
            ? {
                tier: user.pass.tier,
                cardSkin: user.pass.cardSkin,
                avatarFrame: user.pass.avatarFrame,
                title: user.pass.title,
                featuredSeller: user.pass.featuredSeller,
                creditLevel: user.pass.creditLevel,
                fulfillmentRate: user.pass.fulfillmentRate,
                goodRate: user.pass.goodRate,
              }
            : null
        }
        signature={user.signature ? signatureFirstLine(user.signature) : null}
        uid={user.uid}
        verified={user.authStatus === 'VERIFIED'}
      />

      <section aria-label="TA 的在售商品" className="space-y-5">
        <div className="flex items-end justify-between gap-6">
          <h2 className="font-semibold text-[22px] tracking-[-0.03em]">在售商品</h2>
          <p className="text-ink-3 text-xs">只展示在售；已下架与已售出不在列表中。</p>
        </div>

        {listings.isPending ? <LoadingState label="正在加载在售商品…" /> : null}

        {listings.isError ? (
          // 防御性兜底：资料查询成功才发这条查询（见上方 `enabled`），所以正常情况下
          // 同一个 userId 不会再 404。只有资料来自 30s 缓存、而用户在两次请求之间被删掉
          // 时才会走到这里 —— 那时给「用户不存在」比「加载失败」准确。
          isUserNotFound(listings.error) ? (
            <EmptyState
              description="这位用户不存在，或者已不可见。"
              emoji="🔍"
              title="用户不存在"
            />
          ) : (
            <ErrorState message="在售商品加载失败" onRetry={() => void listings.refetch()} />
          )
        ) : null}

        {listings.isSuccess && items.length === 0 ? (
          <EmptyState description="TA 目前没有在售的商品。" emoji="🐟" title="暂无在售商品" />
        ) : null}

        {items.length > 0 ? (
          <div className="grid grid-cols-4 gap-5">
            {items.map((item) => (
              <PcListingCard item={item} key={item.id} />
            ))}
          </div>
        ) : null}

        {listings.hasNextPage ? (
          <div className="flex justify-center">
            <Button
              disabled={listings.isFetchingNextPage}
              onClick={() => void listings.fetchNextPage()}
              variant="outline"
            >
              {listings.isFetchingNextPage ? <Loader2 className="size-4 animate-spin" /> : null}
              {listings.isFetchingNextPage ? '正在加载…' : '加载更多'}
            </Button>
          </div>
        ) : null}

        {listings.isFetchNextPageError ? (
          <p className="text-center text-danger text-xs">加载更多失败，请重试</p>
        ) : null}
      </section>
    </div>
  )
}
