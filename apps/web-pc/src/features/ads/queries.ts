import type {
  AdPlacement,
  AdStatus,
  CreateNativeAd,
  UpdateNativeAd,
} from '@fish/contracts/ads/schema'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { currentSessionGeneration } from '../../lib/session-cache'
import { useAuth } from '../auth/auth-provider'
import {
  type AdminNativeAd,
  createNativeAd,
  dismissNativeAd,
  fetchAdminNativeAds,
  fetchNativeAds,
  fetchTrendingWishes,
  setNativeAdStatus,
  updateNativeAd,
} from './api'

export const adKeys = {
  public: (placement: AdPlacement, viewerId: string | null) =>
    ['pc', 'ads', placement, viewerId, currentSessionGeneration()] as const,
  admin: () => ['pc', 'admin', 'ads', currentSessionGeneration()] as const,
}

export function useNativeAd(placement: AdPlacement) {
  const { me, isInitializing, error } = useAuth()
  const client = useQueryClient()
  const viewerId = me?.id ?? null
  const queryKey = adKeys.public(placement, viewerId)
  const ready = !isInitializing && (!error || me !== null)
  const storageKey = `fish.ads.guestDismissed.${placement}`
  const [guestDismissals, setGuestDismissals] = useState<ReadonlySet<string>>(() => {
    try {
      return new Set(window.sessionStorage.getItem(storageKey)?.split(','))
    } catch {
      return new Set()
    }
  })
  const ads = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchNativeAds(placement, signal),
    enabled: ready,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const dismissAd = useMutation({
    mutationFn: ({ id }: { id: string; key: typeof queryKey }) => dismissNativeAd(id),
    onSuccess: (_result, { id, key }) => {
      if (key[4] !== currentSessionGeneration()) return
      client.setQueryData<typeof ads.data>(key, (current) => current?.filter((ad) => ad.id !== id))
      void client.invalidateQueries({ queryKey: key })
    },
  })
  const ad = ready
    ? ads.data?.find((ad) => viewerId !== null || !guestDismissals.has(ad.id))
    : undefined
  const dismissal = dismissAd.variables
  const isCurrentDismissal =
    dismissal?.id === ad?.id && dismissal?.key[3] === viewerId && dismissal?.key[4] === queryKey[4]

  function dismiss(id: string) {
    if (viewerId !== null) {
      dismissAd.mutate({ id, key: queryKey })
      return
    }
    const next = new Set(guestDismissals).add(id)
    setGuestDismissals(next)
    try {
      window.sessionStorage.setItem(storageKey, [...next].join(','))
    } catch {
      // 本页仍会过滤访客已关闭的广告。
    }
  }

  return {
    ad,
    dismiss,
    dismissPending: isCurrentDismissal && dismissAd.isPending,
    dismissError: isCurrentDismissal && dismissAd.isError,
  }
}

export function useTrendingWishes() {
  return useQuery({
    queryKey: ['pc', 'wishes', 'trending'],
    queryFn: fetchTrendingWishes,
    staleTime: 60_000,
  })
}

export function useAdminNativeAds() {
  return useQuery({
    queryKey: adKeys.admin(),
    queryFn: ({ signal }) => fetchAdminNativeAds(signal),
    staleTime: 0,
  })
}

export function useCreateNativeAd() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ input, signal }: { input: CreateNativeAd; signal: AbortSignal }) =>
      createNativeAd(input, signal),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['pc', 'admin'] })
      void client.invalidateQueries({ queryKey: ['pc', 'ads'] })
    },
  })
}

export function useUpdateNativeAd() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      input,
      signal,
    }: {
      id: string
      input: UpdateNativeAd
      signal: AbortSignal
    }) => updateNativeAd(id, input, signal),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['pc', 'admin'] })
      void client.invalidateQueries({ queryKey: ['pc', 'ads'] })
    },
  })
}

export function useSetNativeAdStatus() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: AdStatus }) => setNativeAdStatus(id, status),
    onMutate: () => currentSessionGeneration(),
    onSuccess: (ad, _input, generation) => {
      if (generation !== currentSessionGeneration()) return
      client.setQueryData<AdminNativeAd[]>(adKeys.admin(), (items) =>
        items?.map((item) => (item.id === ad.id ? ad : item)),
      )
      void client.invalidateQueries({ queryKey: ['pc', 'admin'] })
      void client.invalidateQueries({ queryKey: ['pc', 'ads'] })
    },
  })
}
