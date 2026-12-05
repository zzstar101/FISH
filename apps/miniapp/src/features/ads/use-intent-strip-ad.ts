import { ADS_ROUTES } from '@fish/contracts/ads/routes'
import { AdSlotsResponseSchema, type NativeAdSlot } from '@fish/contracts/ads/schema'
import Taro, { useDidShow } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '@/features/auth/store'
import { apiRequest, isApiError } from '@/lib/request'
import { onSessionChanged, readSession } from '@/lib/session'

export function useIntentStripAd() {
  const { status } = useAuth()
  const [ad, setAd] = useState<NativeAdSlot | null>(null)
  const sequence = useRef(0)
  const reload = useCallback(async () => {
    const requestId = ++sequence.current
    const session = readSession()
    try {
      const response = AdSlotsResponseSchema.parse(
        await apiRequest(ADS_ROUTES.slots, { query: { placements: 'intent_strip' } }),
      )
      if (requestId === sequence.current && session === readSession())
        setAd(response.slots.intent_strip?.[0] ?? null)
    } catch {
      if (requestId === sequence.current && session === readSession()) setAd(null)
    }
  }, [])

  useDidShow(() => void reload())
  useEffect(() => {
    const unsubscribe = onSessionChanged(() => {
      setAd(null)
      void reload()
    })
    return () => {
      unsubscribe()
      sequence.current++
    }
  }, [reload])

  const dismiss = async (id: NativeAdSlot['id']) => {
    const session = readSession()
    if (!session) return
    try {
      await apiRequest(ADS_ROUTES.dismiss(id), { method: 'POST' })
      if (session === readSession()) {
        sequence.current++
        setAd((current) => (current?.id === id ? null : current))
      }
    } catch (error) {
      if (session === readSession())
        void Taro.showToast({
          title: isApiError(error) ? error.message : '关闭失败，请重试',
          icon: 'none',
        })
    }
  }
  return { ad, dismiss: status === 'authed' ? dismiss : undefined }
}
