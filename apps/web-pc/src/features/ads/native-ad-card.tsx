import type { NativeAdSlot } from '@fish/contracts/ads/schema'
import { X } from 'lucide-react'

function resolvePcAdHref(targetUrl: string): string | null {
  if (/^https?:\/\//i.test(targetUrl)) return targetUrl
  if (!targetUrl.startsWith('/')) return null
  if (targetUrl.startsWith('/pc/') || targetUrl === '/pc') return targetUrl

  const [rawPath, rawQuery] = targetUrl.split('?')
  const params = new URLSearchParams(rawQuery ?? '')
  const query = rawQuery ? `?${rawQuery}` : ''

  if (rawPath === '/pages/home/index') return '/pc/'
  if (rawPath === '/pages/wish/index') return '/pc/wish'
  if (rawPath === '/pkg-rental/pages/rental-square/index') return '/pc/rental'
  if (rawPath === '/pkg-browse/pages/search/index') return `/pc/search${query}`
  if (rawPath === '/pkg-browse/pages/listing-detail/index') {
    const id = params.get('id')
    return id ? `/pc/listing/${encodeURIComponent(id)}` : null
  }
  if (rawPath === '/pkg-rental/pages/rental-detail/index') {
    const id = params.get('id')
    return id ? `/pc/rental/${encodeURIComponent(id)}` : '/pc/rental'
  }
  if (rawPath?.startsWith('/pkg-') || rawPath?.startsWith('/pages/')) return null
  return `/pc${targetUrl}`
}

export function NativeAdCard({
  ad,
  dismissError = false,
  dismissPending = false,
  onDismiss,
  preview = false,
}: {
  ad: Omit<NativeAdSlot, 'id' | 'placement'>
  dismissError?: boolean
  dismissPending?: boolean
  onDismiss?: (() => void) | undefined
  preview?: boolean
}) {
  const href = resolvePcAdHref(ad.targetUrl)
  const external = href ? /^https?:\/\//i.test(href) : false

  const body = (
    <>
      <div className="relative m-2.5 aspect-[16/10] overflow-hidden rounded-2xl">
        <img alt={ad.title} className="size-full object-cover" src={ad.imageUrl} />
        <span className="absolute top-2.5 left-2.5 rounded-full border border-amber-200/80 bg-white/92 px-2.5 py-1 font-medium text-[11px] text-amber-800 shadow-sm">
          {ad.sponsorLabel}
        </span>
      </div>
      <div className="px-4 pt-1 pb-4">
        <h3 className="line-clamp-1 font-semibold text-[15px] text-ink">{ad.title}</h3>
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="shrink-0 font-semibold text-gold-ink text-xs">{ad.benefitText}</span>
          <span className="min-w-0 truncate text-ink-3 text-xs">
            {href || preview ? ad.subtitle : '请在鱼小应小程序内查看'}
          </span>
        </div>
      </div>
    </>
  )

  return (
    <article className="pc-glass-gold group relative overflow-hidden rounded-[24px] transition hover:-translate-y-0.5 hover:shadow-[0_22px_48px_rgba(53,85,126,.18)]">
      {ad.dismissible && onDismiss ? (
        <button
          aria-label="关闭广告"
          className="absolute top-3 right-3 z-10 grid size-7 place-items-center rounded-full bg-slate-950/55 text-white opacity-85 transition hover:bg-slate-950/80 hover:opacity-100 focus:opacity-100 disabled:cursor-wait"
          disabled={dismissPending}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onDismiss()
          }}
          type="button"
        >
          <X className="size-3.5" />
        </button>
      ) : null}
      {dismissError ? (
        <p className="mr-12 px-4 pt-3 text-red-700 text-xs" role="alert">
          关闭广告失败，请重试
        </p>
      ) : null}
      {href && !preview ? (
        <a
          className="block"
          href={href}
          rel={external ? 'noreferrer' : undefined}
          target={external ? '_blank' : undefined}
        >
          {body}
        </a>
      ) : (
        <div className="block cursor-default">{body}</div>
      )}
    </article>
  )
}
