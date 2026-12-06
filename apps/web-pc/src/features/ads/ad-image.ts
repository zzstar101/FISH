import { ApprovedAdImageKeySchema } from '@fish/contracts/ads/schema'

export function approvedAdImageKey(input: string): string | null {
  const value = input.trim()
  const direct = ApprovedAdImageKeySchema.safeParse(value)
  if (direct.success) return direct.data
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const path = /(?:^|\/)(listings\/[^/]+\/[^/]+)$/.exec(url.pathname)?.[1]
    const key = ApprovedAdImageKeySchema.safeParse(path)
    return key.success ? key.data : null
  } catch {
    return null
  }
}
