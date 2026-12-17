/**
 * 商品卡（首页 / 搜索 / 相似推荐共用，同一套版式与同一套长按菜单）。
 *
 * 版式以 1改 稿首页瀑布流卡为准：成色印章压在标题前、价格走 --danger 红、
 * 右下「N人想要」（= 该商品已建会话的买家数，契约 `ListingCardSchema.wants`；
 * 字段缺席的老 mock 记录不渲染）。历史上曾有 `search` 变体
 * （价格深色、成色胶囊挪到价格同位），Owner 2026-09-28 拍板全部统一为首页版式，变体已收掉。
 *
 * 已售 / 已下架卡（#566）：`listing.status` 为 `SOLD` / `OFFLINE` 时，图片压一层中性 50% 黑罩
 * （`--scrim-cover`，`styles/_token-vars.scss`）、
 * 左上角换成「卖掉了 / 下架了」角标（与「0 元送 / 急出」互斥，二选一）、文字走 `--muted`；
 * 图片与卡片高度一律不变（灰罩是叠层）。
 *
 * **长按菜单长在卡片身上**（收藏 / 不感兴趣）：三处调用方拿到的是同一套交互，页面不再各自
 * 传长按回调 —— 否则「搜索页和相似推荐位没有长按」这类缺口只能靠每个页面记得接一遍。
 * 页面只按需接两个钩子做自己才做得了的账：`hidden`（页面那份跨页的隐藏名单，决定这张卡还画不画）
 * 与 `onDislike`（首页要结算曝光计时、把 id 记进页面名单）。
 *
 * 两项的**存储位置不同**，这也决定了它们各自能许诺什么：**收藏是真服务端状态**
 * （`GET|POST|DELETE /listings/:id/favorite`，见 `@/features/favorites/api`），
 * 所以只在写成功后报成功；**「不感兴趣」至今只有本机隐藏名单**（R1 没有服务端隐藏接口，
 * 见 `recommendation/hidden`），所以它当场生效、当场就在本地报。
 */
import { Image, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useRef, useState } from 'react'
import { BADGE } from '@/assets/badge'
import UserAvatar from '@/components/user-avatar'
import { fetchFavoriteState, setFavorite } from '@/features/favorites/api'
import { listingPreviewCache } from '@/features/listing/preview-cache'
import { outOfMarketLabel } from '@/features/listing/status-mark'
import { buildListingDetailUrl, type FeedAttribution } from '@/features/recommendation/attribution'
import { hideListing, readHiddenListingIds } from '@/features/recommendation/hidden'
import { trackRecommendationEvent } from '@/features/recommendation/track'
import { conditionLabel } from '@/lib/listing-labels'
import { formatAmount } from '@/lib/money'
import { isApiError } from '@/lib/request'
import { sessionEpoch } from '@/lib/session'
import type { MockListing, MockUser } from '@/mock/types'
import { wantsLabel } from './wants-label'
import './index.scss'

/** 长按菜单的选项；顺序即 `tapIndex`，判定用它而不是文案 */
const MENU_FAVORITE = 0
const MENU_DISLIKE = 1

/**
 * 收藏写失败时给用户的那句话。
 *
 * `LISTING_NOT_FOUND`（404）在**写**路径上只有一个含义：这件东西已经不在货架上了
 * （契约把「不存在 / 不可见 / 已不在售」合并成同码，正是为了不给商品 id 空间留探针，
 * 见 `packages/contracts/src/favorites/schema.ts`）。所以这一支直接说「已下架或卖掉了」，
 * 而不是把服务端那句通用文案丢给用户。其余（含未登录 401）照服务端文案走 ——
 * 它会说清楚是没登录还是别的。
 */
function favoriteFailureText(caught: unknown): string {
  if (isApiError(caught)) {
    return caught.code === 'LISTING_NOT_FOUND' ? '这件宝贝已经下架或卖掉了' : caught.message
  }
  return '操作没成功，请重试'
}

type ProductCardProps = {
  listing: MockListing
  /**
   * 卖家。**可为 `null`**：#191 起契约卡片内嵌 `seller`（公开四字段），调用方传
   * `listing.seller` 即真值；契约 `seller` 缺席的老 mock 记录是 `null`，
   * 此时整行不渲染 —— 不编一个卖家出来（`mock/users.ts` 的 `getUser` 会对未知 id
   * 兜底到某个真实演示用户，绝不能把卡片卖家喂给它）。
   */
  seller: MockUser | null
  hideFeaturedSeller?: boolean
  /** 图片区高度（rpx），由瀑布流按列宽 × 比例算好后传入 */
  imageHeight: number
  /**
   * 推荐归因（R1）：从推荐流点进详情时把它拼进详情页 URL，详情页据此发带 requestId 的事件。
   * 搜索 / 相似推荐等入口没有推荐来源，传 `null` 或不传 —— 详情页照样发 DETAIL_VIEW，只是不带归因。
   * 卡片菜单里的 HIDE / FAVORITE / UNFAVORITE 同样用它：来自推荐就带归因，其它入口照发（见下）。
   */
  attribution?: FeedAttribution | null
  /** 点开之前的钩子：首页推荐流用它记「这张卡被点开过」（快速划过的判定要求「未点开」） */
  onOpen?: () => void
  /**
   * 页面按本机隐藏名单判定的「这件已经不想看了」。**传了（哪怕是 `false`）= 页面托管**：
   * 页面在 mount / `useDidShow` / 隐藏回调三处维护这份名单，恒新鲜，卡片直接信它，
   * 不再在 mount 时各自同步读一遍存储（#595：一屏几十张卡就是几十次同 key 读取）。
   * **不传 = 没有页面级名单的调用方**（如识图结果页），卡片 mount 时自己读一次兜底。
   * 跨页同步只有页面做得到：在详情页隐藏了 B、返回首页时页面那份名单已经变了，
   * 卡片只靠自己 mount 时读一次的话，B 会一直留在首页。
   */
  hidden?: boolean
  /**
   * 「不感兴趣」的页面钩子。卡片自己已经做完通用那几步（发 HIDE、记本地隐藏名单、把自己从
   * 这一屏摘掉），这里只留给**页面才知道**的事 —— 首页要结算曝光计时、把这条 id 记进页面
   * 那份名单（计数 / 空态 / 同类推荐区块的显隐读的都是它）。不传即无事。
   */
  onDislike?: () => void
}

export default function ProductCard({
  listing,
  seller,
  hideFeaturedSeller = false,
  imageHeight,
  attribution = null,
  onOpen,
  hidden,
  onDislike,
}: ProductCardProps) {
  const verified = seller?.authStatus === 'VERIFIED'
  const price = formatAmount(listing.priceCents)

  /**
   * 长按「不感兴趣」那一刻自己记下的隐藏态；`hidden` 那份来自页面，两处任一为真就整张不渲染。
   *
   * 初始值只在**没有页面托管**（`hidden === undefined`）时才读一次存储兜底；页面传了
   * `hidden`（含 `false`）就信页面的名单，初始为 `false`、mount 不碰存储 —— 否则一屏几十张卡
   * 会在各自 mount 时把同一份隐藏名单同步读几十遍（#595）。长按当场仍靠 `setOwnHidden` 摘卡。
   */
  const [ownHidden, setOwnHidden] = useState(() =>
    hidden === undefined ? readHiddenListingIds().includes(listing.id) : false,
  )

  /**
   * 这张卡的收藏态。
   *
   * **不在 mount 时拉**：卡片是瀑布流里的一行，一屏就是二三十张 —— 逐个问
   * `GET /listings/:id/favorite` 就是二三十个请求，而契约里没有「批量查收藏态」的端点
   * （`ListingCardSchema` 没有收藏标记，见 `packages/contracts/src/listings/schema.ts`）。
   * 所以只在用户**真的长按了这张卡**时问一次，之后记住（`favoriteKnown`）。
   *
   * `favoriteKnown` 与 `faved` 分开：`faved === false` 既可能是「服务端说没收藏」，
   * 也可能是「还没问过」。菜单文案上两者一样（都显示「收藏」），但**写**的时候必须知道
   * 自己在翻转什么 —— 混成一个字段就会把「没问过」当成「没收藏」。
   */
  const [faved, setFaved] = useState(false)
  const [favoriteKnown, setFavoriteKnown] = useState(false)
  /** 写请求在途：挡住长按连点，避免同一张卡被写两遍 */
  const [favoriteBusy, setFavoriteBusy] = useState(false)

  /**
   * 长按之后微信仍会补一次 tap：不拦住的话菜单刚关，人就跳进详情页了。
   *
   * 用「吃掉紧随长按的那一次 tap」而不是时间窗：长按到松手的间隔是用户自己决定的，
   * 时间窗挡不住（长按 5 秒再松手，时间窗早过了）。
   */
  const swallowNextTapRef = useRef(false)

  const handleOpen = () => {
    if (swallowNextTapRef.current) {
      swallowNextTapRef.current = false
      return
    }
    onOpen?.()
    listingPreviewCache.stash(listing, seller, String(sessionEpoch()))
    void Taro.navigateTo({ url: buildListingDetailUrl(listing.id, attribution) })
  }

  /**
   * 卖家行是卡片内的**独立点击区**（#191 验收：点击进入正确公开主页）：
   * 拦下冒泡，同一次点击只进卖家主页、不进商品详情。
   * Taro 合成事件的 `stopPropagation` 在运行时阻断冒泡，效果等同小程序的 catch 语义。
   * 根节点的 `handleOpen` 不会触发。
   */
  const handleOpenSeller = (event: { stopPropagation: () => void }) => {
    event.stopPropagation()
    if (!seller) return
    void Taro.navigateTo({ url: `/pkg-browse/pages/user/index?id=${seller.id}` })
  }

  /**
   * 收藏 / 取消收藏。`current` 是长按那一刻菜单上呈现的状态（见 `handleLongPress`）。
   *
   * **以服务端返回为准**：`setFavorite` 是幂等写（POST / DELETE 指定目标状态，不读-改-写），
   * 回包里就是写完之后的关系。本地**不先翻转** —— 本地翻转在幂等写 + 并发下会显示成与库里
   * 相反的状态，而这一屏没有别的地方会把它纠正回来。
   *
   * 行为事件 `FAVORITE` / `UNFAVORITE` 只在**写成功后**发：写失败还发事件，等于给推荐
   * 喂了一条没发生过的行为。
   */
  const handleFavorite = async (current: boolean) => {
    if (favoriteBusy) return
    setFavoriteBusy(true)
    try {
      const state = await setFavorite(listing.id, !current)
      setFaved(state.favorited)
      setFavoriteKnown(true)
      trackRecommendationEvent({
        listingId: listing.id,
        eventType: state.favorited ? 'FAVORITE' : 'UNFAVORITE',
        attribution,
      })
      void Taro.showToast({ title: state.favorited ? '已收藏' : '已取消收藏', icon: 'none' })
    } catch (caught) {
      void Taro.showToast({ title: favoriteFailureText(caught), icon: 'none' })
    } finally {
      setFavoriteBusy(false)
    }
  }

  /**
   * 不感兴趣：发 HIDE、记进本地隐藏名单、把这张卡从屏幕上摘掉。
   *
   * R1 **没有**服务端隐藏接口（见 `recommendation/hidden`），所以这三步都在本地完成、
   * 立刻生效 —— 也就不会出现「点了没反应」这种最容易被读成坏了的状态。HIDE 是行为信号：
   * 来自推荐流就带上归因，搜索 / 相似推荐没有归因也照发（与 web-pc 卡片同口径）。
   */
  const handleDislike = () => {
    trackRecommendationEvent({ listingId: listing.id, eventType: 'HIDE', attribution })
    hideListing(listing.id)
    setOwnHidden(true)
    onDislike?.()
  }

  /**
   * 长按 → 原生菜单。**没有「调用方不传回调就不弹」这条分支**：菜单是卡片自己的能力，
   * 三处复用它的页面因此一致（原生 ActionSheet 够用，不自绘面板）。
   */
  const handleLongPress = async () => {
    // 先合上「吃掉下一次 tap」的开关：菜单弹出与关闭之间隔着好几帧，事后再设就晚了
    swallowNextTapRef.current = true

    // 菜单第一项的文案要读服务端真值：还没问过这张卡就先问一次
    let current = faved
    if (!favoriteKnown && !favoriteBusy) {
      try {
        current = (await fetchFavoriteState(listing.id)).favorited
        setFaved(current)
        setFavoriteKnown(true)
      } catch {
        // 读不到（未登录 / 网络）**不该让菜单弹不出来** —— 那会把「不感兴趣」一起废掉。
        // 按「未收藏」呈现；真点下去时由写接口给出准确结论，写失败会如实报错。
        current = false
      }
    }

    let tapIndex: number
    try {
      const result = await Taro.showActionSheet({
        itemList: [current ? '取消收藏' : '收藏', '不感兴趣'],
      })
      tapIndex = result.tapIndex
    } catch {
      // 用户点了取消 / 蒙层：`showActionSheet` 以 reject 收场，这不是错误
      return
    }

    if (tapIndex === MENU_FAVORITE) await handleFavorite(current)
    else if (tapIndex === MENU_DISLIKE) handleDislike()
  }

  // 已隐藏的卡片整张不渲染（hooks 全部在上面，条件分支之后没有 hooks）
  if (hidden || ownHidden) return null

  const wantsText = wantsLabel(listing.wants)
  /**
   * 已售 / 已下架（#566）：非空即「已出局」，图片压 50% 黑罩、左上角打状态角标、文字置灰。
   * 三个形态各自独立于高度 —— 灰罩是叠层，`pcard__ph` 的 rpx 高度由调用方传入、一个像素都不动，
   * 否则列表会跟着重排。
   */
  const outLabel = outOfMarketLabel(listing.status)

  return (
    <View
      className={outLabel === null ? 'pcard' : 'pcard pcard--out'}
      /*
        曝光观察器靠这两个属性把回调对回具体商品：`data-listing-id` 走 dataset，
        `id` 走回调的 `id` 字段。两条都写是因为宿主对 observeAll 回调的填充不完全一致，
        哪条先被认出来都能用（见 `features/recommendation/use-impressions.ts`）。
      */
      id={`pcard-${listing.id}`}
      data-listing-id={listing.id}
      onClick={handleOpen}
      onLongPress={() => void handleLongPress()}
    >
      <View className="pcard__ph" style={{ height: `${imageHeight}rpx` }}>
        <Image className="pcard__img" src={listing.coverUrl} mode="aspectFill" lazyLoad />
        {outLabel === null ? null : <View className="pcard__shade" />}
        {/*
          角标二选一（#566）：已出局就只交代状态 —— 「卖掉了 / 下架了」比「0 元送 / 急出」重要，
          两个叠在同一角上会互相压字。在售卡按商品属性、急出与免费区分角标。
        */}
        {outLabel !== null ? (
          <Text className="pcard__mark">{outLabel}</Text>
        ) : listing.badge ? (
          <Text
            className={
              listing.free ? 'pcard__badge-free' : listing.urgent ? 'pcard__badge' : 'pcard__cond'
            }
          >
            {listing.badge}
          </Text>
        ) : !hideFeaturedSeller && seller?.pass?.featuredSeller ? (
          <Text className="pcard__badge pcard__badge--featured">名仕严选</Text>
        ) : (
          <Text className="pcard__cond">{conditionLabel(listing.condition)}</Text>
        )}
      </View>

      <View className="pcard__body">
        <View className="pcard__title">
          <Text className="pcard__title-text">{listing.title}</Text>
        </View>

        <View className="pcard__foot">
          <View className="pcard__price">
            <Text className="pcard__cur">¥</Text>
            <Text className="pcard__amt">{price}</Text>
          </View>
          {/* 只有拿到真数才画；非数字（含 `undefined`）按"没有这个数"处理，不编成 0（#406 第 5 项） */}
          {wantsText === null ? null : <Text className="pcard__want">{wantsText}</Text>}
        </View>

        {/*
          卖家行整行依赖 seller：契约 `seller` 缺席的老 mock 记录传进来是 null。
          此时不渲染这一行，而不是显示一个占位名 —— 卡片下方留白比假人诚实。
          有卖家时整行可点：进 TA 的公开主页（详情页顶部卖家卡同一跳转口径）。
        */}
        {seller ? (
          <View className="pcard__seller" onClick={handleOpenSeller}>
            <UserAvatar
              className="pcard__avatar"
              frame={seller.pass?.avatarFrame}
              frameSize="compact"
              src={seller.avatarUrl}
              lazyLoad
            />
            <Text className="pcard__who">{seller.nickname}</Text>
            {seller.pass ? (
              <Text className={`pcard__level pcard__level--lv${seller.pass.tier}`}>
                LV.{seller.pass.tier}
              </Text>
            ) : null}
            {/* 认证徽章（#563）：与商品详情卖家行同一张「认证」3D 徽章，不再用旧的多边形勾 */}
            {verified ? (
              <Image className="pcard__tick" src={BADGE.verified} mode="aspectFit" />
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  )
}
