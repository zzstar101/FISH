import type { CreateNativeAd, UpdateNativeAd } from '@fish/contracts/ads/schema'
import type { AdminNativeAd } from './api'

export function changedAdFields(original: AdminNativeAd, proposed: UpdateNativeAd): UpdateNativeAd {
  const changes: UpdateNativeAd = {}

  function includeChange<K extends keyof CreateNativeAd>(key: K) {
    const value = proposed[key]
    if (value !== undefined && value !== original[key]) changes[key] = value
  }

  for (const key of Object.keys(proposed) as (keyof CreateNativeAd)[]) includeChange(key)
  return changes
}
