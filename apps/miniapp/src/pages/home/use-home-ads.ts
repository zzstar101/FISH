import { ADS_ROUTES } from '@fish/contracts/ads/routes'
import { AdSlotsResponseSchema, type NativeAdSlot } from '@fish/contracts/ads/schema'
import Taro, { useDidShow } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '@/features/auth/store'
import { apiRequest, isApiError } from '@/lib/request'
import { onSessionChanged, readSession } from '@/lib/session'

type HomeAds = { feed: NativeAdSlot[]; hero: NativeAdSlot[] }
const empty: HomeAds = { feed: [], hero: [] }

export function useHomeAds() {
  const { status } = useAuth()
  const [ads, setAds] = useState<HomeAds>(empty)
  const sequence = useRef(0)
  const reload = useCallback(async () => {
    const seq = ++sequence.current
    const session = readSession()
    try {
      const { slots } = AdSlotsResponseSchema.parse(
        await apiRequest(ADS_ROUTES.slots, {
          query: { placements: 'feed_card,hero_slide' },
        }),
      )
      if (seq === sequence.current && session === readSession())
        setAds({ feed: slots.feed_card ?? [], hero: slots.hero_slide ?? [] })
    } catch {
      if (seq === sequence.current && session === readSession()) setAds(empty)
    }
  }, [])
  useDidShow(() => {
    void reload()
  })
  useEffect(() => {
    const unsubscribe = onSessionChanged(() => {
      setAds(empty)
      void reload()
    })
    return () => {
      unsubscribe()
      sequence.current++
    }
  }, [reload])

  async function dismiss(id: NativeAdSlot['id']) {
    const session = readSession()
    if (!session) return
    try {
      await apiRequest(ADS_ROUTES.dismiss(id), { method: 'POST' })
      if (session !== readSession()) return
      sequence.current++
      setAds(({ feed, hero }) => ({
        feed: feed.filter((ad) => ad.id !== id),
        hero: hero.filter((ad) => ad.id !== id),
      }))
    } catch (error) {
      if (session === readSession())
        void Taro.showToast({
          title: isApiError(error) ? error.message : '关闭失败，请重试',
          icon: 'none',
        })
    }
  }
  return { ...ads, dismiss: status === 'authed' ? dismiss : undefined }
}
