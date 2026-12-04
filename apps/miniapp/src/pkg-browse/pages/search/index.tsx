import { Image, Input, Text, View } from '@tarojs/components'
import Taro, { useDidShow, useLoad, usePageScroll, useRouter } from '@tarojs/taro'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import BackTop, { BACK_TOP_THRESHOLD } from '@/components/back-top'
import EmptyState from '@/components/empty-state'
import LoadError from '@/components/load-error'
import NativeGlassAdSlot from '@/components/native-glass-ad-slot'
import ProductCard from '@/components/product-card'
import { scanPageUrl } from '@/components/scan-tabs/tabs'
import TopBar from '@/components/top-bar'
import { useIntentStripAd } from '@/features/ads/use-intent-strip-ad'
import { loadSearch } from '@/features/fetchers'
import { findListingByNumber } from '@/features/listing/api'
import { isListingNumberQuery } from '@/features/listing/number'
import {
  beginSearchTask,
  invalidateSearchTasks,
  isSearchTaskCurrent,
} from '@/features/listing/search-task'
import { readHiddenListingIds } from '@/features/recommendation/hidden'
import { isApiError } from '@/lib/request'
import { routeParam } from '@/lib/route-param'
import {
  defaultSearchHistory,
  hotSearches,
  searchFilters,
  searchPlaceholder,
} from '@/lib/search-defaults'
import type { MockListing, SearchFilter } from '@/mock/types'
import './index.scss'

/** 结果瀑布流列宽（设计值 = 2×pt）：750 - 左右各 40 - 列间距 24，再除以 2 */
const COLUMN_WIDTH = 337

/** 设计稿的错落比例 → 图片区高度 */
const RATIO_HEIGHT: Record<MockListing['ratio'], number> = {
  '1x1': COLUMN_WIDTH,
  '4x5': Math.round((COLUMN_WIDTH * 5) / 4),
  '5x6': Math.round((COLUMN_WIDTH * 6) / 5),
  '3x4': Math.round((COLUMN_WIDTH * 4) / 3),
  '4x3': Math.round((COLUMN_WIDTH * 3) / 4),
}

/** 搜索历史最多留 10 条，新的放最前 */
const HISTORY_LIMIT = 10

function splitColumns(items: MockListing[]): [MockListing[], MockListing[]] {
  const left: MockListing[] = []
  const right: MockListing[] = []
  items.forEach((item, index) => {
    if (index % 2 === 0) left.push(item)
    else right.push(item)
  })
  return [left, right]
}

export default function Search() {
  const intentAd = useIntentStripAd()
  const router = useRouter<{ q?: string }>()
  /** `?q=` 由心愿页用 `encodeURIComponent` 拼来，读的时候要解一次（见 `lib/route-param`） */
  const initialKeyword = routeParam(router.params.q).trim()

  /** 输入框里的文字（受控） */
  const [keyword, setKeyword] = useState(initialKeyword)
  /** 已提交的关键词；为空时显示建议面板（搜索历史 + 热门搜索） */
  const [submitted, setSubmitted] = useState(initialKeyword)
  const [results, setResults] = useState<MockListing[]>([])
  /**
   * 本机「不感兴趣」名单：进页读一次，每次搜索与每次回到本页再读一次。
   *
   * 为什么页面也要存一份：名单是**跨页**的 —— 在首页或详情页的「同类推荐」里隐藏了商品，
   * 回到搜索页时 `results` 里它还在（结果是当初加载的）。页面这份 state 一变，卡片就会
   * 跟着不渲染（见 `components/product-card` 的 `hidden` 入参），计数与空态也一起对上。
   */
  const [hiddenIds, setHiddenIds] = useState<readonly string[]>(() => readHiddenListingIds())
  /** 回到顶部钮（共享组件）：滚过一屏浮现 */
  const [showTop, setShowTop] = useState(false)
  usePageScroll(({ scrollTop }) => setShowTop(scrollTop > BACK_TOP_THRESHOLD))
  const backToTop = () => {
    void Taro.pageScrollTo({ scrollTop: 0, duration: 300 })
  }
  const [sort, setSort] = useState<SearchFilter>('综合')
  const [history, setHistory] = useState<string[]>(defaultSearchHistory)
  const [loading, setLoading] = useState(false)
  const [panelOpen, setPanelOpen] = useState(initialKeyword.length === 0)
  /** 识图按钮的上传在途：防连点（原生取图面板是模态的，上传腿不是） */
  const [visionBusy, setVisionBusy] = useState(false)
  /** 真实接口失败且没有回退 mock（生产口径）：显示错误态而不是「没找到」 */
  const [failed, setFailed] = useState(false)
  /**
   * 编号精确查询的结果：
   * - `none`   不是编号查询（走关键词路径）
   * - `miss`   404，这个编号不存在 → 说「没找到这个编号」
   * - `opened` 命中且已跳详情 → 返回本页时得说清楚「刚才打开了什么」，不能回落成「没有找到相关闲置」
   */
  const [numberState, setNumberState] = useState<'none' | 'miss' | 'opened'>('none')

  const hot = useMemo(() => hotSearches(), [])

  /**
   * 本页唯一的任务代次（PR #280 复查 P2-2）：编号精确查询与关键词搜索**共用**一把尺子。
   * 新搜索、清空输入、页面卸载都让它前进，迟到的响应据此自我作废（判据见
   * `@/features/listing/search-task`）。
   */
  const taskLog = useRef(0)

  /**
   * 12 位商品编号（#217）走精确查询，和关键词搜索是两条路：
   * 契约对 `/listings/by-number/:listingNo` 的命中是**唯一一件**，页面不做列表，直接进详情。
   *
   * 只有 404 才是「这个编号不存在」。429（限流，带 `retryAfterSeconds`）与 503（暂时不可用）
   * 都**不能**说成没找到 —— 用户会以为编号写错了，而实际上只是要等一下。
   *
   * `startedAt` 是发起本次查询时的代次：命中后要**打开详情页**，所以写状态、弹提示、导航
   * 三件事都必须先确认这次响应仍属于最新那次搜索 —— 否则 N1 在途时搜了 N2，N1 迟到成功会
   * 把用户不想要的 N1 商品推上来。
   */
  const runNumber = async (term: string, startedAt: number) => {
    setLoading(true)
    setNumberState('none')
    setFailed(false)
    setResults([])
    setSubmitted(term)
    setPanelOpen(false)
    try {
      const id = await findListingByNumber(term)
      if (!isSearchTaskCurrent(taskLog, startedAt)) return
      setLoading(false)
      if (id === null) {
        setNumberState('miss')
        return
      }
      setNumberState('opened')
      void Taro.navigateTo({
        url: `/pkg-browse/pages/listing-detail/index?id=${encodeURIComponent(id)}`,
      })
    } catch (error) {
      if (!isSearchTaskCurrent(taskLog, startedAt)) return
      setLoading(false)
      setFailed(true)
      if (isApiError(error) && error.status === 429) {
        const wait = error.retryAfterSeconds
        void Taro.showToast({
          title: wait === undefined ? '查询太频繁，请稍后再试' : `查询太频繁，请 ${wait} 秒后再试`,
          icon: 'none',
        })
      }
    }
  }

  const run = async (nextKeyword: string, nextSort: SearchFilter) => {
    // 开新任务：编号查询与关键词搜索共用这一个代次，旧的在途任务就此作废
    const startedAt = beginSearchTask(taskLog)
    const term = nextKeyword.trim()
    if (!term) {
      setSubmitted('')
      setPanelOpen(true)
      setResults([])
      setNumberState('none')
      setLoading(false)
      return
    }
    if (isListingNumberQuery(term)) {
      await runNumber(term, startedAt)
      return
    }
    setNumberState('none')
    setLoading(true)
    // 「真实接口优先、只有演示构建（`TARO_APP_MOCK=1`）才退 mock」由 fetchers 统一负责，页面不自己 try/catch
    const { items: list, failed: nextFailed } = await loadSearch(term, nextSort)
    if (!isSearchTaskCurrent(taskLog, startedAt)) return
    /*
      「不感兴趣」的本地名单**不在这里从 `results` 里删**（R1 没有服务端隐藏接口，见
      `recommendation/hidden`）：瀑布流按 index 奇偶分列（`splitColumns`），删一条会让它
      后面的每张卡换列 —— 跨父节点移动在 React 里就是卸载重挂（图片重载、状态重来），
      用户看到的是整屏跳一下。卡片自己会就地不渲染，这里只留一份 id 把计数说对（`shownCount`）。
      每次搜索重读一次名单：期间可能在别的页面隐藏过东西。
    */
    setHiddenIds(readHiddenListingIds())
    setResults(list)
    setFailed(nextFailed)
    setSubmitted(term)
    setPanelOpen(false)
    setLoading(false)
  }

  const remember = (term: string) => {
    setHistory((prev) => [term, ...prev.filter((item) => item !== term)].slice(0, HISTORY_LIMIT))
  }

  /** 点历史 / 热门词：填进输入框并直接搜索 */
  const pickTerm = (term: string) => {
    setKeyword(term)
    remember(term)
    void run(term, sort)
  }

  /** 键盘确认 / 点「搜索」按钮 */
  const submit = () => {
    const term = keyword.trim()
    if (!term) return
    remember(term)
    void run(term, sort)
  }

  /** 清空输入：回到建议面板，并作废在途任务（否则迟到的响应会把结果写回已清空的页面） */
  const clearInput = () => {
    invalidateSearchTasks(taskLog)
    setKeyword('')
    setSubmitted('')
    setPanelOpen(true)
    setResults([])
    setNumberState('none')
    setLoading(false)
  }

  /**
   * 切排序口径。
   *
   * 相同排序直接短路（#564）：`toListingSort` 眼下把「综合 / 最新 / 成色」都映射成
   * `newest`（`features/fetchers.ts`），所以连点两下同一个 chip 会发两条请求、走两遍
   * `loading` —— 列表没变，却要陪着计数行闪一次。重复点当前档本来也没有语义。
   */
  const changeSort = (next: SearchFilter) => {
    if (next === sort) return
    setSort(next)
    if (submitted) void run(submitted, next)
  }

  /**
   * 识图（#324 / #583）：进扫码页的「拍图搜」tab（拍 / 选图 → 整图上传 → 识图结果页都在那页）。
   *
   * 本页**不动**自己的关键词 / 排序 / 历史 / 已展示结果：识图是另一条检索路径，结果渲染在独立的
   * 结果页（`pages/vision-result`），用户从扫码页返回时本页照常可用。
   *
   * 但在途的文本 / 编号搜索**必须就地作废**（#637）：扫码页是 `navigateTo` 压在本页之上的，
   * 本页不卸载、卸载 effect 不触发 —— 跳转期间编号查询迟到命中会过守卫后 `navigateTo`，
   * 把商品详情又压在扫码页之上；关键词搜索迟到则把结果写回用户已经离开的页面。
   *
   * 作废的代价是迟到的响应在守卫处**直接 return**，跳过它自己的收尾（`setLoading(false)`），
   * 所以这里得替它收尾，否则从扫码页返回时本页会永远停在「请求在途」。
   */
  const visionSearch = async () => {
    if (visionBusy) return
    setVisionBusy(true)
    invalidateSearchTasks(taskLog)
    /*
      被打断的搜索分两种收尾：
      - 屏幕上已经有一批结果：什么都不用动，返回时照旧看得到（`loading` 归 false 而已）；
      - 还没有任何结果（`results` 为空、也没有编号查询的结论）：**不能**留在结果区 ——
        空结果会被渲染成「没有找到相关闲置」，把「没查完」说成「没这件东西」，还把人往许愿墙引。
        此时退回建议面板：输入框里的词、排序口径、搜索历史都不动，按一下搜索就能重来。
    */
    if (loading) {
      setLoading(false)
      if (results.length === 0 && numberState === 'none') {
        setSubmitted('')
        setPanelOpen(true)
      }
    }
    try {
      await Taro.navigateTo({ url: scanPageUrl('photo') })
    } catch {
      void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
    } finally {
      setVisionBusy(false)
    }
  }

  useLoad(() => {
    if (initialKeyword) void run(initialKeyword, '综合')
  })

  // 回到本页再读一次本机名单：期间可能在别的页面（首页 / 详情页同类推荐）隐藏过东西
  useDidShow(() => {
    setHiddenIds(readHiddenListingIds())
  })

  /** 卸载：作废在途任务，免得离页后迟到的编号命中仍然 navigateTo 出详情页 */
  useEffect(() => {
    return () => invalidateSearchTasks(taskLog)
  }, [])

  const [left, right] = useMemo(() => splitColumns(results), [results])

  /** 屏幕上真能看到的条数：`results` 里减掉本机隐藏的（空态判定读它，不读 `results.length`） */
  const shownCount = useMemo(
    () => results.filter((item) => !hiddenIds.includes(item.id)).length,
    [results, hiddenIds],
  )

  /** 本机隐藏掉的条数：计数行据实说明「找到 N 件，其中 M 件已隐藏」，不把两件事混成一个数 */
  const hiddenCount = results.length - shownCount

  /** 已提交的是 12 位编号：排序筛选与「为你找到 N 件」都无意义（命中只有唯一一件） */
  const isNumber = isListingNumberQuery(submitted)

  return (
    <View className="search">
      {/*
        固定顶栏（glass 变体）：返回钮 + 输入框，标题与微信胶囊同行居中。
        原先本页自绘「状态栏占位 + sticky 搜索条」，高度 148px（74pt），
        而设计稿 `.sbar` 是 88px（44pt）—— 现在由 top-bar 统一按胶囊反推，天然对齐。
      */}
      <TopBar
        variant="glass"
        spacer
        back
        center={
          <View className="search__field">
            <Input
              className="search__input"
              value={keyword}
              type="text"
              placeholder={searchPlaceholder}
              placeholderClass="search__input-ph"
              confirmType="search"
              onInput={(event) => setKeyword(event.detail.value)}
              onConfirm={submit}
            />
            {keyword.length > 0 ? (
              <View className="search__clear" onClick={clearInput}>
                <Image className="search__clear-img" src={ICONS.closeFg} mode="aspectFit" />
              </View>
            ) : null}
            {/*
              识图按钮：与首页搜索框左侧那枚相机图标同一个能力（#324），这里补在输入框右端 ——
              搜索页是「已经在搜索里」的场景，用户在这里更可能想换一种输入方式（拍/选图）。
              点它进扫码页的「拍图搜」tab（#583）。跳转在途时按钮压暗防连点。
            */}
            <View
              className={`search__vision${visionBusy ? ' is-busy' : ''}`}
              onClick={visionSearch}
            >
              <Image className="search__vision-ic" src={ICONS.cameraMuted} mode="aspectFit" />
            </View>
            <View className="search__submit" onClick={submit}>
              <Text>搜索</Text>
            </View>
          </View>
        }
      />

      {panelOpen ? (
        <View className="search__panel">
          <View className="search__block">
            <View className="search__block-head">
              <Text className="search__block-title">搜索历史</Text>
              {history.length > 0 ? (
                <View className="search__ghost" onClick={() => setHistory([])}>
                  <Image className="search__ghost-img" src={ICONS.trashFg} mode="aspectFit" />
                </View>
              ) : null}
            </View>
            {history.length > 0 ? (
              <View className="search__chips">
                {history.map((term) => (
                  <View key={term} className="search__chip" onClick={() => pickTerm(term)}>
                    <Text>{term}</Text>
                  </View>
                ))}
              </View>
            ) : (
              <Text className="search__hist-empty">暂无搜索历史</Text>
            )}
          </View>

          <View className="search__block">
            <View className="search__block-head">
              <Text className="search__block-title">热门搜索</Text>
              <Text className="search__block-note">同校热度 · 今日</Text>
            </View>
            <View className="search__hot">
              {hot.map((item, index) => (
                <View key={item.term} className="search__hot-i" onClick={() => pickTerm(item.term)}>
                  <Text className={`search__rank${index === 0 ? ' is-top' : ''}`}>{index + 1}</Text>
                  <Text className="search__hot-t">{item.term}</Text>
                  <Text className="search__hot-c">{item.count}</Text>
                </View>
              ))}
            </View>
          </View>
        </View>
      ) : (
        <View className="search__results">
          {/* 编号精确查询没有「综合 / 价格 / 最新」这些排序口径，命中只有唯一一件 */}
          {isNumber ? null : (
            <View className="search__filters">
              {searchFilters.map((item) => (
                <View
                  key={item}
                  className={`search__fchip${item === sort ? ' is-on' : ''}`}
                  onClick={() => changeSort(item)}
                >
                  <Text>{item}</Text>
                  {item === '价格' ? (
                    <View className="search__sort">
                      <Image
                        className="search__sort-img"
                        src={ICONS.chevronUpMuted}
                        mode="aspectFit"
                      />
                      <Image
                        className="search__sort-img"
                        src={ICONS.chevronDownMuted}
                        mode="aspectFit"
                      />
                    </View>
                  ) : null}
                </View>
              ))}
            </View>
          )}

          {submitted && intentAd.ad ? (
            <View className="search__intent-ad">
              <NativeGlassAdSlot ad={intentAd.ad} variant="strip" onDismiss={intentAd.dismiss} />
            </View>
          ) : null}

          {/* 结果计数不能早于结果本身：否则请求途中会先显示「为你找到 0 件」；
              失败时也不显示，免得把「没加载出来」说成「一件都没有」。
              但它是**常驻盒子**（#564）：请求途中只加 `is-wait` 把它藏起来，绝不卸载 ——
              整块卸载会让下方瀑布流上移 88rpx，结果回来再插回去，用户看到的就是
              「切个排序，列表先上抽一下又弹回来」。藏起来时保留旧文案，连换行后的高度都一致。
              例外是**结果为空**（首次搜索 / `failed` 时 `results` 恒为空）：下方没有卡片可被顶动，
              这时挂着「藏起来的 88rpx」只剩一条纯空白带，故直接不挂。 */}
          {/* 计数报**搜索结果**（服务端给的条数），本机隐藏的另说一句 —— 两件事实都不含糊 */}
          {isNumber || (results.length === 0 && (loading || failed)) ? null : (
            <View className={`search__meta${loading || failed ? ' is-wait' : ''}`}>
              <Text>为你找到</Text>
              <Text className="search__meta-num num">{results.length}</Text>
              <Text>
                {`件「${submitted}」相关闲置${
                  hiddenCount === 0 ? '' : `（已隐藏 ${hiddenCount} 件）`
                }`}
              </Text>
            </View>
          )}

          {failed ? (
            <LoadError onRetry={() => void run(submitted, sort)} />
          ) : numberState === 'miss' ? (
            <EmptyState
              title="没有找到这个编号的商品"
              text="编号是 12 位数字。确认没输错的话，这件商品可能已经下架了。"
              actionText="按关键词搜索"
              onAction={() => clearInput()}
            />
          ) : numberState === 'opened' ? (
            <EmptyState
              title="已打开这件商品"
              text={`编号 ${submitted} 对应的商品刚才已经打开，可以再打开一次。`}
              actionText="再打开一次"
              onAction={() => void run(submitted, sort)}
            />
          ) : !loading && results.length === 0 ? (
            <EmptyState
              title="没有找到相关闲置"
              text="换个关键词试试，或者到许愿墙发一条心愿，让同校的人来接单。"
              actionText="去许愿墙发心愿"
              onAction={() => void Taro.switchTab({ url: '/pages/wish/index' })}
            />
          ) : !loading && shownCount === 0 ? (
            /*
              搜到了商品、但本机把它们全标了「不感兴趣」。这不是「没找到」——说成没找到
              等于把用户自己的操作结果说成事实缺失，还把人往许愿墙引。
            */
            <EmptyState
              title="这些商品都不感兴趣了"
              text="搜到的闲置都被你标过「不感兴趣」，所以这里不显示了。换几个关键词试试。"
              actionText="换个关键词"
              onAction={() => clearInput()}
            />
          ) : (
            <View className="waterfall">
              <View className="waterfall__col">
                {left.map((item) => (
                  <ProductCard
                    key={item.id}
                    listing={item}
                    seller={item.seller}
                    imageHeight={RATIO_HEIGHT[item.ratio]}
                    /* 卡片自己会隐藏；页面这份名单管的是跨页同步与计数（不删 `results`，避免换列） */
                    hidden={hiddenIds.includes(item.id)}
                    onDislike={() => setHiddenIds((prev) => [...prev, item.id])}
                  />
                ))}
              </View>
              <View className="waterfall__col">
                {right.map((item) => (
                  <ProductCard
                    key={item.id}
                    listing={item}
                    seller={item.seller}
                    imageHeight={RATIO_HEIGHT[item.ratio]}
                    hidden={hiddenIds.includes(item.id)}
                    onDislike={() => setHiddenIds((prev) => [...prev, item.id])}
                  />
                ))}
              </View>
            </View>
          )}
        </View>
      )}

      {/* 回到顶部 */}
      <BackTop show={showTop} onTop={backToTop} />
    </View>
  )
}
