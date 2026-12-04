import type { TrendingWishesResponse } from '@fish/contracts/wishes/schema'
import { Button, Image, Text, View, type ViewProps } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { WISH_POOL_ASSETS } from '@/assets/page-illustrations/wish'
import { POOL_MIN_COUNT } from '@/lib/wish-pool'

export const BASIN_TRENDING_LIMIT = 6
export const POOL_RULE = `同一关键词和分类至少有 ${POOL_MIN_COUNT} 位同学求购，才会汇入愿望池，保护个人隐私。`

const BEAD_SLOTS = [
  { left: '28%', top: '30%' },
  { left: '73%', top: '37%' },
  { left: '27%', top: '53%' },
  { left: '74%', top: '60%' },
  { left: '31%', top: '75%' },
  { left: '72%', top: '81%' },
]

const COIN_SLOTS = [
  [19, 81, -22],
  [26, 88, 16],
  [43, 82, -8],
  [52, 90, 12],
  [80, 86, -14],
  [87, 75, 28],
  [14, 67, 18],
  [31, 74, -20],
  [61, 79, 30],
  [70, 92, -12],
  [94, 62, 22],
  [39, 92, 32],
]

type SplashPoint = { left: string; top: string }
type WaterTap = Parameters<NonNullable<ViewProps['onClick']>>[0]
type HitPreview = { wishId: string; title: string; total: number }

type BasinContent =
  | { kind: 'loading' | 'failed' | 'empty' | 'pool' }
  | { kind: 'mine'; totalHits: number; previews: HitPreview[] }

type BasinProps = {
  content: BasinContent
  activeWishes: number
  toss: number
  trending: TrendingWishesResponse['items']
  focusKeyword: string | null
  onPublish: () => void
  onRetry: () => void
  onFocus: (keyword: string) => void
  onReveal: (wishId: string) => void
}

export default function WishBasin({
  content,
  activeWishes,
  toss,
  trending,
  focusKeyword,
  onPublish,
  onRetry,
  onFocus,
  onReveal,
}: BasinProps) {
  const [rulesOpen, setRulesOpen] = useState(false)
  const [splashes, setSplashes] = useState<(SplashPoint & { id: number })[]>([])
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  const tapId = useRef(0)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    const pending = timers.current
    return () => {
      mounted.current = false
      for (const timer of pending.values()) clearTimeout(timer)
      pending.clear()
    }
  }, [])

  const addSplash = (point: SplashPoint, id: number) => {
    if (!mounted.current) return
    const pending = timers.current
    const oldest = pending.keys().next().value
    if (pending.size === 3 && oldest !== undefined) {
      clearTimeout(pending.get(oldest))
      pending.delete(oldest)
    }
    pending.set(
      id,
      setTimeout(() => {
        pending.delete(id)
        setSplashes((current) => current.filter((splash) => splash.id !== id))
      }, 750),
    )
    const visible = new Set(pending.keys())
    setSplashes((current) => [
      ...current.filter((splash) => visible.has(splash.id)),
      { ...point, id },
    ])
  }

  const tapWater = (event: WaterTap, fallback?: SplashPoint) => {
    const id = ++tapId.current
    const touch = (
      event as WaterTap & {
        changedTouches?: { clientX: number; clientY: number }[]
      }
    ).changedTouches?.[0]
    const { x, y } = event.detail ?? {}
    const query = Taro.createSelectorQuery()
    query.select('#wish-basin-water').boundingClientRect()
    query.selectViewport().scrollOffset()
    query.exec(([rect, viewport]) => {
      const clientX = touch?.clientX ?? (typeof x === 'number' ? x : undefined)
      const clientY =
        touch?.clientY ?? (typeof y === 'number' ? y - (viewport?.scrollTop ?? 0) : undefined)
      if (rect?.width && rect.height && clientX !== undefined && clientY !== undefined) {
        const left = (clientX - rect.left) / rect.width
        const top = (clientY - rect.top) / rect.height
        if (left >= 0 && left <= 1 && top >= 0 && top <= 1) {
          addSplash({ left: `${left * 100}%`, top: `${top * 100}%` }, id)
          return
        }
      }
      if (fallback) addSplash(fallback, id)
    })
  }

  const beads = trending.slice(0, BASIN_TRENDING_LIMIT).flatMap((item, index) => {
    if (content.kind === 'pool') return [{ item, index, point: BEAD_SLOTS[index] }]
    // A trend can qualify across several categories while no individual pool group qualifies.
    // Keep its selected bead above the empty-state action so the same bead can clear the filter.
    if (content.kind === 'empty' && item.keyword === focusKeyword) {
      return [{ item, index, point: { left: '50%', top: '25%' } }]
    }
    return []
  })

  return (
    <View className="wish-basin">
      <View className="wish-basin__rim">
        <View
          id="wish-basin-water"
          className={`wish-basin__water is-${content.kind}`}
          onClick={tapWater}
        >
          <Image className="wish-basin__floor" src={WISH_POOL_ASSETS.poolFloor} mode="aspectFill" />
          <View className="wish-basin__coins" aria-hidden>
            {COIN_SLOTS.slice(0, 6 + Math.min(activeWishes, 6)).map(([left, top, angle], index) => (
              <View
                key={left}
                className="wish-basin__coin"
                style={{
                  left: `${left}%`,
                  top: `${top}%`,
                  transform: `rotate(${angle}deg)`,
                  animationDelay: `${index * -0.41}s`,
                }}
              />
            ))}
          </View>
          <View className="wish-basin__caustic" aria-hidden />
          <View className="wish-basin__caustic wish-basin__caustic--second" aria-hidden />
          <View className="wish-basin__koi wish-basin__koi--gold" aria-hidden>
            <Image className="wish-basin__fish" src={WISH_POOL_ASSETS.koiGold} mode="aspectFit" />
          </View>
          <View className="wish-basin__koi wish-basin__koi--ice" aria-hidden>
            <Image className="wish-basin__fish" src={WISH_POOL_ASSETS.koiIce} mode="aspectFit" />
          </View>
          {content.kind === 'failed' ? <View className="wish-basin__fog" aria-hidden /> : null}

          <View className="wish-basin__surface">
            <View className="wish-basin__tag">
              <View className="wish-basin__tag-dot" aria-hidden />
              <Text>广应科锦鲤池{trending.length > 0 ? ` · ${trending.length} 枚热愿` : ''}</Text>
            </View>
            <Button
              className="wish-basin__rules"
              aria-label="愿望池规则"
              aria-expanded={rulesOpen}
              onClick={(event) => {
                event.stopPropagation()
                setRulesOpen((open) => !open)
              }}
            >
              ?
              <Text className="wish__assistive-text">
                {rulesOpen ? '收起愿望池规则' : '展开愿望池规则'}
              </Text>
            </Button>
            {rulesOpen ? <Text className="wish-basin__rule-tip">{POOL_RULE}</Text> : null}

            {beads.map(({ item, index, point }) => (
              <View className="wish-basin__float-slot" style={point} key={item.keyword}>
                <Button
                  className={`wish-basin__bead wish-basin__bead--${index % 3}${index < 3 ? ' is-gold' : ''}${focusKeyword === item.keyword ? ' is-selected' : ''}`}
                  aria-label={`筛选${item.keyword}，${item.wisherCount} 人在找`}
                  aria-pressed={focusKeyword === item.keyword}
                  onClick={(event) => {
                    event.stopPropagation()
                    tapWater(event, point)
                    onFocus(item.keyword)
                  }}
                >
                  {index < 3 ? <Text aria-hidden>✦</Text> : null}
                  <Text className="wish-basin__bead-title">{item.keyword}</Text>
                  <Text className="wish-basin__bead-count">{item.wisherCount} 人</Text>
                </Button>
              </View>
            ))}

            {content.kind === 'mine' ? (
              <>
                <View className={`wish-basin__compass${content.totalHits > 0 ? ' is-gold' : ''}`}>
                  <Text className="wish-basin__total">{content.totalHits}</Text>
                  <Text className="wish-basin__compass-label">同校命中</Text>
                </View>
                {content.previews.map((preview, index) => (
                  <View
                    className={`wish-basin__preview wish-basin__preview--${index + 1}`}
                    key={preview.wishId}
                  >
                    <Button
                      className={`wish-basin__bead wish-basin__bead--${index}`}
                      aria-label={`查看${preview.title}的愿望卡，命中 ${preview.total} 件`}
                      onClick={(event) => {
                        event.stopPropagation()
                        onReveal(preview.wishId)
                      }}
                    >
                      <Text className="wish-basin__bead-title">{preview.title}</Text>
                      <Text className="wish-basin__bead-count">{preview.total} 件</Text>
                    </Button>
                  </View>
                ))}
              </>
            ) : null}

            {content.kind === 'empty' ? (
              <View className="wish-basin__drop">
                <Button
                  className="wish-basin__drop-mark"
                  aria-label="投一枚心愿"
                  onClick={(event) => {
                    event.stopPropagation()
                    onPublish()
                  }}
                >
                  <View className="wish-basin__drop-ring" aria-hidden />✦
                  <Text className="wish__assistive-text">投一枚心愿</Text>
                </Button>
                <Text>{focusKeyword ? '池底暂无同词求购' : '池面还很安静'}</Text>
                <Text className="wish-basin__drop-label">
                  {focusKeyword ? '投一枚心愿币' : '投下你的第一枚心愿币'}
                </Text>
              </View>
            ) : null}

            {content.kind === 'failed' ? (
              <View className="wish-basin__signal" role="status">
                <Text>水面信号有点波动</Text>
                <Button
                  className="wish-small-button"
                  onClick={(event) => {
                    event.stopPropagation()
                    onRetry()
                  }}
                >
                  重新感应
                </Button>
              </View>
            ) : null}

            {content.kind === 'loading' ? (
              <View className="wish-basin__loading-wave" aria-hidden />
            ) : null}
          </View>

          {splashes.map((splash) => (
            <View
              className="wish-basin__splash"
              key={splash.id}
              style={{ left: splash.left, top: splash.top }}
              aria-hidden
            >
              <View className="wish-basin__ring" />
              <View className="wish-basin__ring wish-basin__ring--second" />
              <View className="wish-basin__drop-bubble" />
              <View className="wish-basin__drop-bubble wish-basin__drop-bubble--second" />
            </View>
          ))}
          {toss > 0 ? (
            <View
              className="wish-basin__splash wish-basin__splash--toss"
              key={`toss-${toss}`}
              aria-hidden
            >
              <View className="wish-basin__falling-coin">
                <Text>✦</Text>
              </View>
              <View className="wish-basin__ring" />
              <View className="wish-basin__ring wish-basin__ring--second" />
              <View className="wish-basin__ring wish-basin__ring--third" />
            </View>
          ) : null}
        </View>
      </View>
      <Button className="wish-basin__toss" onClick={onPublish}>
        ✦ 投一枚心愿
      </Button>
    </View>
  )
}
