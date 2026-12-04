import type { AdPlacement, AdStatus, CreateNativeAd } from '@fish/contracts/ads/schema'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { currentSessionGeneration } from '../../lib/session-cache'
import {
  createNativeAd,
  dismissNativeAd,
  fetchAdminNativeAds,
  fetchNativeAds,
  fetchTrendingWishes,
  setNativeAdStatus,
  updateNativeAd,
} from './api'

export const adKeys = {
  public: (placement: AdPlacement) => ['pc', 'ads', placement] as const,
  admin: () => ['pc', 'admin', 'ads', currentSessionGeneration()] as const,
}

export function useNativeAds(placement: AdPlacement) {
  return useQuery({
    queryKey: adKeys.public(placement),
    queryFn: () => fetchNativeAds(placement),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
}

export function useTrendingWishes() {
  return useQuery({
    queryKey: ['pc', 'wishes', 'trending'],
    queryFn: fetchTrendingWishes,
    staleTime: 60_000,
  })
}

export function useAdminNativeAds() {
  return useQuery({ queryKey: adKeys.admin(), queryFn: fetchAdminNativeAds, staleTime: 0 })
}

export function useCreateNativeAd() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateNativeAd) => createNativeAd(input),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['pc', 'admin'] })
      await client.invalidateQueries({ queryKey: ['pc', 'ads'] })
    },
  })
}

export function useUpdateNativeAd() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<CreateNativeAd> }) =>
      updateNativeAd(id, input),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['pc', 'admin'] })
      await client.invalidateQueries({ queryKey: ['pc', 'ads'] })
    },
  })
}

export function useSetNativeAdStatus() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: AdStatus }) => setNativeAdStatus(id, status),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['pc', 'admin'] })
      await client.invalidateQueries({ queryKey: ['pc', 'ads'] })
    },
  })
}

export function useDismissNativeAd(placement: AdPlacement) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: dismissNativeAd,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: adKeys.public(placement) })
    },
  })
}
