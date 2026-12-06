import { COSMETIC_CATALOG } from '@fish/contracts/growth/cosmetics'
import type { GrowthOverview } from '@fish/contracts/growth/schema'
import { UserAvatar } from '@fish/ui/user-avatar'
import { type ReactNode, useEffect, useRef, useState } from 'react'

type GrowthTier = GrowthOverview['tier']
type CreditLevel = GrowthOverview['credit']['level']

const TIER_NAMES: Record<GrowthTier, string> = {
  1: '小鱼苗',
  2: '冒泡鱼',
  3: '跃浪鱼',
  4: '珊瑚鲸',
  5: '鎏金鲲',
  6: '星海龙鱼',
}

const TIER_CARD_NAMES: Record<GrowthTier, string> = {
  1: '晴空初遇白瓷卡',
  2: '微风涟漪薄荷卡',
  3: '跃浪晴川釉金卡',
  4: '暮色潮汐琉璃卡',
  5: '深海蓝曜黑金卡',
  6: '全息棱镜白金卡',
}

const CREDIT_LABELS: Record<CreditLevel, string> = {
  NEW: '新加入',
  NORMAL: '普通',
  GOOD: '良好',
  HIGH: '优秀',
  EXCELLENT: '卓越',
  RESTRICTED: '受限',
}

const TIER_STYLES: Record<GrowthTier, string> = {
  1: 'border-sky-200 bg-gradient-to-br from-white via-sky-50 to-blue-100 text-slate-900',
  2: 'border-teal-200 bg-gradient-to-br from-cyan-50 via-teal-50 to-sky-200 text-slate-900',
  3: 'border-amber-300 bg-gradient-to-br from-blue-600 via-blue-700 to-blue-900 text-white',
  4: 'border-rose-200 bg-gradient-to-br from-indigo-800 via-violet-800 to-fuchsia-600 text-white',
  5: 'border-amber-300 bg-[radial-gradient(ellipse_at_85%_18%,rgba(255,184,77,.22),transparent_38%),linear-gradient(145deg,#0e172a,#203156)] text-white shadow-[inset_0_0_0_8px_rgba(229,178,103,.18)]',
  6: 'border-violet-300 bg-[radial-gradient(ellipse_at_16%_15%,rgba(25,230,255,.3),transparent_36%),linear-gradient(145deg,#eff8ff,#e6e3ff_55%,#fff0f6)] text-slate-900',
}

export type CampusPassData = {
  tier: GrowthTier
  cardSkin: string | null
  avatarFrame: string | null
  title: string | null
  featuredSeller: boolean
  creditLevel: CreditLevel
  fulfillmentRate: number | null
  goodRate: number | null
  progressPercent?: number
  nextTierMinExp?: number | null
  totalExp?: number
}

export function CampusPassCard({
  pass = null,
  uid,
  nickname,
  avatarUrl,
  signature,
  verified,
  headingAs = 'h2',
  actions,
  badgeExtra,
  verifyLabel,
  renderVerifyBadge,
  footerExtra,
}: {
  pass?: CampusPassData | null
  uid: string
  nickname: string
  avatarUrl: string | null
  signature: string | null
  verified: boolean
  headingAs?: 'h1' | 'h2'
  actions?: ReactNode
  badgeExtra?: ReactNode
  verifyLabel?: { verified: string; unverified: string }
  renderVerifyBadge?: (badge: ReactNode) => ReactNode
  footerExtra?: ReactNode
}) {
  const effectiveTier: GrowthTier = pass?.tier ?? (verified ? 2 : 1)
  const tierTitle =
    COSMETIC_CATALOG.find((item) => item.slot === 'title' && item.code === pass?.title)?.name ??
    TIER_NAMES[effectiveTier]
  const isCommemorative = pass?.cardSkin === 'skin_campus_commemorative'
  const skinTier = pass?.cardSkin?.match(/^skin_lv([1-6])$/)?.[1]
  const cardTier: GrowthTier = skinTier ? (Number(skinTier) as GrowthTier) : effectiveTier
  const cardName = isCommemorative ? '晴空纪念卡' : TIER_CARD_NAMES[cardTier]
  const dark = !isCommemorative && cardTier >= 3 && cardTier <= 5
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<number | undefined>(undefined)
  const copyLifecycle = useRef<AbortController | null>(null)
  useEffect(() => {
    const lifecycle = new AbortController()
    copyLifecycle.current = lifecycle
    return () => {
      lifecycle.abort()
      window.clearTimeout(copyTimer.current)
    }
  }, [])
  const HeadingTag = headingAs
  const verifyBadgeNode = verified ? (
    <span
      className={`rounded-full border px-2.5 py-1 text-xs ${dark ? 'border-amber-200/60 bg-slate-950/40 text-amber-100' : 'border-teal-300 bg-white/75 text-slate-800'}`}
    >
      {verifyLabel?.verified ?? '广应科认证'}
    </span>
  ) : (
    <span className="rounded-full border border-amber-500 border-dashed bg-amber-50 px-2.5 py-1 text-xs text-amber-800">
      {verifyLabel?.unverified ?? '待校园认证'}
    </span>
  )

  function handleCopyUid() {
    const lifecycle = copyLifecycle.current
    if (!lifecycle || !navigator.clipboard) return
    void navigator.clipboard
      .writeText(uid)
      .then(() => {
        if (lifecycle.signal.aborted) return
        window.clearTimeout(copyTimer.current)
        setCopied(true)
        copyTimer.current = window.setTimeout(() => setCopied(false), 1800)
      })
      .catch(() => undefined)
  }

  return (
    <section
      aria-label="广应科校园通行证与信用摘要"
      className={`relative overflow-hidden rounded-[28px] border p-7 shadow-[0_24px_56px_rgba(36,78,130,.14)] ${isCommemorative ? 'border-amber-300 bg-gradient-to-br from-amber-50 via-white to-teal-100 text-slate-900' : TIER_STYLES[cardTier]}`}
    >
      {cardTier === 5 && !isCommemorative ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-2 rounded-[22px] border border-amber-200/30"
        />
      ) : null}
      {cardTier >= 5 || isCommemorative ? (
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute -right-12 -bottom-12 size-64 opacity-20"
          fill="none"
          viewBox="0 0 240 240"
        >
          <circle cx="120" cy="120" r="36" stroke="#7cc4ff" strokeDasharray="4 4" strokeWidth="1" />
          <circle cx="120" cy="120" r="64" stroke="#7cc4ff" strokeWidth="0.9" />
          <circle
            cx="120"
            cy="120"
            r="92"
            stroke="#f3ca82"
            strokeDasharray="3 5"
            strokeWidth="0.9"
          />
          <circle cx="120" cy="120" r="116" stroke="#7cc4ff" strokeWidth="0.7" />
        </svg>
      ) : null}
      <div className="relative flex flex-wrap items-start justify-between gap-4">
        <div>
          <p
            className={`text-xs font-medium tracking-[0.18em] ${dark ? 'text-white/70' : 'text-ink-2'}`}
          >
            FISH · CAMPUS PASS
          </p>
          <h2 className="mt-2 font-semibold text-xl">鱼小应 · 广应科校园通行证</h2>
          <p className={`mt-1 text-sm ${dark ? 'text-white/75' : 'text-ink-2'}`}>{cardName}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {pass ? (
            <div
              className={`rounded-full border px-4 py-2 text-sm font-semibold ${dark ? 'border-amber-200/50 bg-white/10 text-amber-100' : 'border-gold/35 bg-white/70 text-ink'}`}
            >
              {pass.tier >= 3 ? '✦ ' : ''}LV.{pass.tier} · {tierTitle}
            </div>
          ) : null}
          {actions}
        </div>
      </div>

      <div className="relative mt-7 flex items-center gap-4">
        <div
          className={`rounded-full p-1 ${pass?.avatarFrame ? 'bg-gradient-to-br from-gold-bright via-sky-300 to-violet-300' : 'bg-white/70'}`}
        >
          <UserAvatar avatarUrl={avatarUrl} className="size-16 border-2 border-white" size="xl" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <HeadingTag className="truncate font-semibold text-lg">{nickname}</HeadingTag>
            {renderVerifyBadge ? renderVerifyBadge(verifyBadgeNode) : verifyBadgeNode}
            {badgeExtra}
          </div>
          {signature ? (
            <p className={`mt-1 line-clamp-1 text-sm ${dark ? 'text-white/75' : 'text-ink-2'}`}>
              {signature}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {pass?.featuredSeller ? (
            <span className="rounded-full border border-gold/45 bg-amber-100/90 px-3 py-1.5 text-xs font-semibold text-amber-900">
              名仕严选
            </span>
          ) : null}
          {verified ? (
            <div
              aria-hidden="true"
              className={`h-7 w-10 rounded-md border ${cardTier === 5 ? 'border-amber-400 bg-gradient-to-br from-amber-200 to-amber-500' : dark ? 'border-amber-200/70 bg-gradient-to-br from-amber-100 to-amber-300' : 'border-slate-300 bg-gradient-to-br from-slate-100 to-slate-300'}`}
            />
          ) : null}
        </div>
      </div>

      <div
        className={`relative mt-6 flex flex-wrap items-end justify-between gap-4 border-t border-dashed pt-4 ${dark ? 'border-white/30' : 'border-slate-400/30'}`}
      >
        <div>
          <p
            className={`text-[10px] tracking-[0.2em] ${dark ? 'text-[#f3ca82]/85' : 'text-ink-3'}`}
          >
            CAMPUS ID
          </p>
          <button
            aria-label={`复制 UID ${uid}`}
            className={`mt-1 inline-flex items-center gap-2 font-mono text-lg tracking-[0.12em] transition hover:opacity-80 ${dark ? 'text-[#f3ca82]' : 'text-ink'}`}
            onClick={handleCopyUid}
            type="button"
          >
            <span>UID {uid}</span>
            <span className="font-sans text-[11px] tracking-normal opacity-80">
              {copied ? '已复制' : '复制'}
            </span>
          </button>
        </div>
        {pass ? (
          <div className="text-right">
            <p
              className={`text-xs ${cardTier === 5 ? 'text-[#7cc4ff]' : dark ? 'text-sky-100' : 'text-ink-2'}`}
            >
              校园信用 · {CREDIT_LABELS[pass.creditLevel]}
            </p>
            <p
              className={`mt-1 font-mono text-sm ${cardTier === 5 ? 'text-[#7cc4ff]' : dark ? 'text-sky-100' : 'text-ink'}`}
            >
              履约率 {pass.fulfillmentRate === null ? '样本积累中' : `${pass.fulfillmentRate}%`}
            </p>
            <p className={`mt-1 font-mono text-sm ${dark ? 'text-white/90' : 'text-ink-2'}`}>
              好评率 {pass.goodRate === null ? '样本积累中' : `${pass.goodRate}%`}
            </p>
          </div>
        ) : null}
      </div>

      {pass?.progressPercent !== undefined ? (
        <div className="relative mt-5">
          <div
            className={`h-1.5 overflow-hidden rounded-full ${dark ? 'bg-white/20' : 'bg-slate-900/10'}`}
          >
            <div
              className="h-full rounded-full bg-gradient-to-r from-sky-400 via-blue-500 to-gold-bright"
              style={{ width: `${pass.progressPercent}%` }}
            />
          </div>
          <p
            className={`mt-2 text-right font-mono text-xs ${dark ? 'text-white/70' : 'text-ink-2'}`}
          >
            {pass.nextTierMinExp === null
              ? '已达最高阶'
              : `${pass.totalExp ?? 0} / ${pass.nextTierMinExp ?? '—'} EXP`}
          </p>
        </div>
      ) : null}

      {footerExtra ? <div className="relative mt-5">{footerExtra}</div> : null}
    </section>
  )
}
