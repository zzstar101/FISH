import {
  type AdPlacement,
  AdPlacementSchema,
  type AdStatus,
  ApprovedAdImageKeySchema,
  NativeAdTargetSchema,
} from '@fish/contracts/ads/schema'
import { Button } from '@fish/ui/button'
import { Card } from '@fish/ui/card'
import { Input } from '@fish/ui/input'
import { skipToken, useQuery } from '@tanstack/react-query'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { currentSessionGeneration } from '../../lib/session-cache'
import { uploadListingImage } from '../publish/api'
import { changedAdFields } from './ad-edit'
import { approvedAdImageKey } from './ad-image'
import { type AdminNativeAd, fetchAdminAdImagePreview } from './api'
import { NativeAdCard } from './native-ad-card'
import {
  useAdminNativeAds,
  useCreateNativeAd,
  useSetNativeAdStatus,
  useUpdateNativeAd,
} from './queries'

const placementLabels: Record<AdPlacement, string> = {
  feed_card: '商品流卡片',
  hero_slide: '首页 Hero',
  intent_strip: '意图条',
  pc_sidebar: 'PC 侧栏',
}
const sponsors = ['校内合作 · 推广', '品牌合作', '合作商家', '推广'] as const
const emptyDraft = {
  placement: 'pc_sidebar' as AdPlacement,
  title: '',
  subtitle: '',
  benefitText: '',
  sponsorLabel: '品牌合作' as (typeof sponsors)[number],
  targetUrl: '',
  priority: '0',
  startsAt: '',
  endsAt: '',
  dismissible: true,
}

function dateTimeLocal(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function readScheduleInput(value: string, original: string | null): string | null {
  if (value === dateTimeLocal(original)) return original
  return value ? new Date(value).toISOString() : null
}

export function AdminAdsPage() {
  const ads = useAdminNativeAds()
  const create = useCreateNativeAd()
  const update = useUpdateNativeAd()
  const changeStatus = useSetNativeAdStatus()
  const [draft, setDraft] = useState(emptyDraft)
  const [saving, setSaving] = useState(false)
  const submission = useRef<AbortController | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [approvedImage, setApprovedImage] = useState('')
  const [imagePreview, setImagePreview] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [editingAd, setEditingAd] = useState<AdminNativeAd | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const objectUrlRef = useRef<string | null>(null)
  const previewKey = approvedAdImageKey(approvedImage)
  const preview = useQuery({
    queryKey: ['pc', 'admin', 'ads', 'image-preview', previewKey, currentSessionGeneration()],
    queryFn: previewKey ? ({ signal }) => fetchAdminAdImagePreview(previewKey, signal) : skipToken,
    retry: false,
  })
  const approvedPreviewUrl = preview.isError ? undefined : preview.data?.imageUrl
  const previewUrl = approvedImage.trim() ? approvedPreviewUrl : imagePreview

  function revokeObjectUrl() {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current)
      objectUrlRef.current = null
    }
  }

  useEffect(
    () => () => {
      submission.current?.abort()
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
        objectUrlRef.current = null
      }
    },
    [],
  )

  function resetForm() {
    revokeObjectUrl()
    setEditingAd(null)
    setDraft(emptyDraft)
    setFile(null)
    setApprovedImage('')
    setImagePreview('')
    setError(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  function editAd(ad: AdminNativeAd) {
    if (submission.current) return
    revokeObjectUrl()
    setEditingAd(ad)
    setDraft({
      placement: ad.placement,
      title: ad.title,
      subtitle: ad.subtitle,
      benefitText: ad.benefitText,
      sponsorLabel: ad.sponsorLabel,
      targetUrl: ad.targetUrl,
      priority: String(ad.priority),
      startsAt: dateTimeLocal(ad.startsAt),
      endsAt: dateTimeLocal(ad.endsAt),
      dismissible: ad.dismissible,
    })
    setFile(null)
    setApprovedImage('')
    setImagePreview(ad.imageUrl)
    setError(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submission.current) return
    const targetUrl = NativeAdTargetSchema.safeParse(draft.targetUrl)
    if (!targetUrl.success) {
      setError('请填写小程序页面路径或 HTTPS 链接')
      return
    }
    const selectedKey = approvedImage.trim() ? approvedAdImageKey(approvedImage) : null
    if (approvedImage.trim() && !selectedKey) {
      setError('请填写已通过审核的公开原图链接或对象键')
      return
    }
    if (!file && !selectedKey && !editingAd) {
      setError('请上传广告图片或选用已过审原图')
      return
    }
    const parsedPriority = Number(draft.priority)
    if (!Number.isInteger(parsedPriority)) {
      setError('优先级必须是整数')
      return
    }
    const generation = currentSessionGeneration()
    const controller = new AbortController()
    const isCurrent = () => !controller.signal.aborted && generation === currentSessionGeneration()
    submission.current = controller
    setSaving(true)
    setError(null)
    try {
      const startsAt = readScheduleInput(draft.startsAt, editingAd?.startsAt ?? null)
      const endsAt = readScheduleInput(draft.endsAt, editingAd?.endsAt ?? null)
      if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
        setError('结束时间必须晚于开始时间')
        return
      }
      const baseFields = {
        placement: draft.placement,
        title: draft.title.trim(),
        subtitle: draft.subtitle.trim(),
        benefitText: draft.benefitText.trim(),
        sponsorLabel: draft.sponsorLabel,
        targetUrl: targetUrl.data,
        dismissible: draft.dismissible,
        priority: parsedPriority,
        startsAt,
        endsAt,
      }
      let imageObjectKey = selectedKey
      if (file) {
        const uploaded = await uploadListingImage(file, { isCurrent, signal: controller.signal })
        if (!isCurrent()) return
        const key = ApprovedAdImageKeySchema.safeParse(uploaded)
        if (!key.success) {
          revokeObjectUrl()
          setFile(null)
          if (fileInputRef.current) fileInputRef.current.value = ''
          setImagePreview(editingAd?.imageUrl ?? '')
          setError('新图片尚未通过审核，广告未保存。请改用已过审原图。')
          return
        }
        imageObjectKey = key.data
      }
      if (!isCurrent()) return
      const fields = imageObjectKey ? { ...baseFields, imageObjectKey } : baseFields
      if (editingAd) {
        const changes = changedAdFields(editingAd, fields)
        if (Object.keys(changes).length === 0) {
          setError('请至少修改一项再保存')
          return
        }
        await update.mutateAsync({ id: editingAd.id, input: changes, signal: controller.signal })
      } else {
        if (!imageObjectKey) throw new Error('请选择广告图片')
        await create.mutateAsync({
          input: { ...fields, imageObjectKey },
          signal: controller.signal,
        })
      }
      if (isCurrent()) resetForm()
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error ? cause.message : '保存失败，请重试')
    } finally {
      submission.current = null
      if (!controller.signal.aborted) setSaving(false)
    }
  }

  return (
    <div className="space-y-7">
      <div>
        <h1 className="font-semibold text-[26px] tracking-[-0.03em]">原生广告位</h1>
        <p className="mt-1.5 text-ink-2 text-sm">创建广告、预览素材并管理排期与投放状态。</p>
      </div>

      <Card className="border border-white/75 bg-white/85 p-6 shadow-[0_18px_50px_rgba(53,85,126,.1)]">
        <h2 className="font-semibold text-lg">{editingAd ? '编辑广告' : '创建广告'}</h2>
        <form
          aria-busy={saving}
          className="mt-5 grid grid-cols-2 gap-4"
          onSubmit={(event) => void submit(event)}
        >
          <fieldset className="contents" disabled={saving}>
            <label className="grid gap-1.5 text-sm" htmlFor="native-ad-placement">
              投放位置
              <select
                className="h-10 rounded-lg border border-line bg-white px-3"
                id="native-ad-placement"
                onChange={(event) =>
                  setDraft({ ...draft, placement: event.target.value as AdPlacement })
                }
                value={draft.placement}
              >
                {AdPlacementSchema.options.map((placement) => (
                  <option key={placement} value={placement}>
                    {placementLabels[placement]}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm">
              赞助标识
              <select
                className="h-10 rounded-lg border border-line bg-white px-3"
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    sponsorLabel: event.target.value as typeof draft.sponsorLabel,
                  })
                }
                value={draft.sponsorLabel}
              >
                {sponsors.map((sponsor) => (
                  <option key={sponsor}>{sponsor}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm" htmlFor="native-ad-title">
              标题（最多 14 字）
              <Input
                id="native-ad-title"
                maxLength={14}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                required
                value={draft.title}
              />
            </label>
            <label className="grid gap-1.5 text-sm" htmlFor="native-ad-subtitle">
              副标题（最多 18 字）
              <Input
                id="native-ad-subtitle"
                maxLength={18}
                onChange={(event) => setDraft({ ...draft, subtitle: event.target.value })}
                required
                value={draft.subtitle}
              />
            </label>
            <label className="grid gap-1.5 text-sm" htmlFor="native-ad-benefit">
              利益点（最多 12 字）
              <Input
                id="native-ad-benefit"
                maxLength={12}
                onChange={(event) => setDraft({ ...draft, benefitText: event.target.value })}
                required
                value={draft.benefitText}
              />
            </label>
            <label className="grid gap-1.5 text-sm" htmlFor="native-ad-target-url">
              目标链接
              <Input
                id="native-ad-target-url"
                maxLength={2048}
                onChange={(event) => setDraft({ ...draft, targetUrl: event.target.value })}
                placeholder="https://… 或 /pkg-…/index 页面路径"
                required
                type="text"
                value={draft.targetUrl}
              />
            </label>
            <label className="grid gap-1.5 text-sm" htmlFor="native-ad-priority">
              优先级
              <Input
                id="native-ad-priority"
                onChange={(event) => setDraft({ ...draft, priority: event.target.value })}
                type="number"
                value={draft.priority}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              广告图片（JPG / PNG / WebP）
              <input
                accept="image/jpeg,image/png,image/webp"
                onChange={(event) => {
                  revokeObjectUrl()
                  const next = event.target.files?.[0] ?? null
                  setFile(next)
                  setError(null)
                  if (next) {
                    setApprovedImage('')
                    const url = URL.createObjectURL(next)
                    objectUrlRef.current = url
                    setImagePreview(url)
                  } else {
                    setImagePreview(editingAd?.imageUrl ?? '')
                  }
                }}
                ref={fileInputRef}
                type="file"
              />
            </label>
            <label className="col-span-2 grid gap-1.5 text-sm" htmlFor="native-ad-approved-image">
              或使用已过审原图
              <Input
                id="native-ad-approved-image"
                maxLength={2048}
                onChange={(event) => {
                  setApprovedImage(event.target.value)
                  setError(null)
                  if (event.target.value.trim() && file) {
                    revokeObjectUrl()
                    setFile(null)
                    setImagePreview(editingAd?.imageUrl ?? '')
                    if (fileInputRef.current) fileInputRef.current.value = ''
                  }
                }}
                placeholder="从管理台商品详情复制已过审的原图链接，或填写对象键"
                type="text"
                value={approvedImage}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              开始时间
              <input
                className="h-10 rounded-lg border border-line bg-white px-3"
                onChange={(event) => setDraft({ ...draft, startsAt: event.target.value })}
                type="datetime-local"
                value={draft.startsAt}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              结束时间
              <input
                className="h-10 rounded-lg border border-line bg-white px-3"
                onChange={(event) => setDraft({ ...draft, endsAt: event.target.value })}
                type="datetime-local"
                value={draft.endsAt}
              />
            </label>
            <label className="col-span-2 flex items-center gap-2 text-sm">
              <input
                checked={draft.dismissible}
                onChange={(event) => setDraft({ ...draft, dismissible: event.target.checked })}
                type="checkbox"
              />
              允许用户关闭
            </label>
            {previewUrl ? (
              <section className="col-span-2 w-full max-w-sm" aria-label="广告卡片预览">
                <NativeAdCard ad={{ ...draft, imageUrl: previewUrl }} preview />
              </section>
            ) : previewKey ? (
              <p className="col-span-2 text-ink-2 text-sm" role="status">
                {preview.isError ? '无法预览这张原图，请确认原图仍可公开使用。' : '正在核验原图…'}
              </p>
            ) : null}
            {error ? (
              <p className="col-span-2 text-danger text-sm" role="alert">
                {error}
              </p>
            ) : null}
            <div className="col-span-2 flex items-center gap-2.5">
              <Button disabled={saving}>
                {saving ? '正在保存…' : editingAd ? '保存修改' : '创建广告'}
              </Button>
              {editingAd ? (
                <Button
                  onClick={() => {
                    if (!submission.current) resetForm()
                  }}
                  type="button"
                  variant="outline"
                >
                  取消编辑
                </Button>
              ) : null}
            </div>
          </fieldset>
        </form>
      </Card>

      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-semibold text-lg">广告列表</h2>
          <Button
            disabled={ads.isFetching}
            onClick={() => void ads.refetch()}
            type="button"
            variant="outline"
          >
            刷新广告列表
          </Button>
        </div>
        {listError ? (
          <p className="text-danger text-sm" role="alert">
            {listError}
          </p>
        ) : null}
        {ads.isPending ? <p className="text-ink-2 text-sm">正在加载广告…</p> : null}
        {ads.isError ? <p className="text-danger text-sm">广告列表加载失败</p> : null}
        <div className="grid grid-cols-2 gap-5 xl:grid-cols-3">
          {ads.data?.map((ad) => (
            <Card
              className="overflow-hidden border border-white/75 bg-white/85 p-4 shadow-[0_18px_50px_rgba(53,85,126,.1)]"
              key={ad.id}
            >
              <NativeAdCard ad={ad} />
              <Button
                className="mt-3 w-full"
                disabled={saving}
                onClick={() => editAd(ad)}
                type="button"
                variant="outline"
              >
                编辑广告
              </Button>
              <div className="mt-4 flex items-center justify-between gap-3 text-xs">
                <div>
                  <p className="font-medium">{placementLabels[ad.placement]}</p>
                  <p className="mt-1 text-ink-2">
                    {ad.status} · 优先级 {ad.priority}
                  </p>
                </div>
                <select
                  aria-label={`设置 ${ad.title} 状态`}
                  className="h-9 rounded-lg border border-line bg-white px-2"
                  disabled={changeStatus.isPending}
                  onChange={(event) => {
                    const status = event.target.value as AdStatus
                    setListError(null)
                    void changeStatus.mutateAsync({ id: ad.id, status }).catch((cause) => {
                      setListError(cause instanceof Error ? cause.message : '状态切换失败，请重试')
                    })
                  }}
                  value={ad.status}
                >
                  {(['DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED'] as const).map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              </div>
              <p className="mt-3 text-ink-3 text-[11px]">
                排期 {ad.startsAt ? new Date(ad.startsAt).toLocaleString() : '立即'} –{' '}
                {ad.endsAt ? new Date(ad.endsAt).toLocaleString() : '不限'}
              </p>
            </Card>
          ))}
        </div>
      </section>
    </div>
  )
}
