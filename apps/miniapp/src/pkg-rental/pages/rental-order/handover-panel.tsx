import {
  RENTAL_HANDOVER_EVIDENCE_PER_PARTICIPANT,
  type RentalHandover,
  type RentalHandoverEvidence,
  type RentalHandoverPhase,
} from '@fish/contracts/rentals/handover'
import type { RentalOrder } from '@fish/contracts/rentals/orders'
import { Button, Text, View } from '@tarojs/components'
import Taro, { useUnload } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import LoadError from '@/components/load-error'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { useAuth } from '@/features/auth/store'
import {
  actOnRentalHandover,
  downloadRentalEvidence,
  fetchRentalHandover,
  type RentalHandoverAction,
  uploadRentalEvidence,
} from '@/features/rental/handover-api'
import { pickPhotos } from '@/features/upload/api'
import { ensurePrivacyAuthorized } from '@/lib/privacy'
import { isApiError } from '@/lib/request'
import { sessionCookieHeader } from '@/lib/session'

const labels: Record<RentalHandoverAction, { title: string; confirmation: string }> = {
  pickup: { title: '确认取物', confirmation: '请在双方当面完成取物后确认。' },
  startReturn: { title: '发起归还', confirmation: '发起后，双方可分别确认物品归还。' },
  confirmReturn: { title: '确认物品已归还', confirmation: '请在物品实际归还后确认。' },
}

const phaseLabels: Record<RentalHandoverPhase, string> = { PICKUP: '取物', RETURN: '归还' }

function ConfirmationStatus({ title, value }: { title: string; value: RentalHandover['pickup'] }) {
  return (
    <View
      className={`rental-order__handover-phase${value.ownerConfirmedAt && value.renterConfirmedAt ? ' is-complete' : ''}`}
    >
      <Text className="rental-order__subtitle">{title}</Text>
      <View className="rental-order__handover-parties">
        <Text className={`rental-order__status is-${value.ownerConfirmedAt ? 'ok' : 'warn'}`}>
          出租人{value.ownerConfirmedAt ? '已确认' : '待确认'}
        </Text>
        <Text className={`rental-order__status is-${value.renterConfirmedAt ? 'ok' : 'warn'}`}>
          承租人{value.renterConfirmedAt ? '已确认' : '待确认'}
        </Text>
      </View>
    </View>
  )
}

export default function RentalHandoverPanel({
  order,
  disabled,
  onChange,
  onBusyChange,
}: {
  order: RentalOrder
  disabled: boolean
  onChange: (handover: RentalHandover) => void
  onBusyChange: (busy: boolean) => void
}) {
  const { user } = useAuth()
  const [view, setView] = useState<RentalHandover | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [pending, setPending] = useState<RentalHandoverAction | 'upload' | 'preview' | null>(null)
  const active = useRef(true)
  const busy = useRef(false)
  const readSequence = useRef(0)
  useUnload(() => {
    active.current = false
  })

  const refresh = useCallback(
    async (id: string) => {
      const seq = ++readSequence.current
      setLoadFailed(false)
      setLoading(true)
      try {
        const result = await fetchRentalHandover(id)
        if (seq === readSequence.current && active.current) {
          setView(result)
          onChange(result)
        }
      } catch {
        if (seq === readSequence.current) setLoadFailed(true)
      } finally {
        if (seq === readSequence.current) setLoading(false)
      }
    },
    [onChange],
  )

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      readSequence.current += 1
      onBusyChange(false)
    }
  }, [onBusyChange])

  useEffect(() => {
    void refresh(order.id)
  }, [order, refresh])

  async function run(
    operation: NonNullable<typeof pending>,
    action: (isActive: () => boolean) => Promise<void>,
  ) {
    if (disabled || busy.current || loading || loadFailed) return
    const cookie = sessionCookieHeader()
    const isActive = () => active.current && sessionCookieHeader() === cookie
    busy.current = true
    onBusyChange(true)
    setPending(operation)
    setError('')
    try {
      await action(isActive)
    } catch (failure) {
      if (!isActive()) return
      if (handleCampusVerificationError(failure, '操作租赁交接')) return
      setError(
        failure instanceof Error || isApiError(failure) ? failure.message : '操作失败，请稍后重试',
      )
      if (operation !== 'preview') await refresh(order.id)
    } finally {
      if (active.current) {
        onBusyChange(false)
        setPending(null)
      }
      busy.current = false
    }
  }

  function act(action: RentalHandoverAction) {
    if (action === 'pickup' && !guardCampusVerified(user, labels.pickup.title)) return
    return run(action, async (isActive) => {
      const { title, confirmation } = labels[action]
      const result = await Taro.showModal({ title, content: confirmation })
      if (!result.confirm || !isActive()) return
      const updated = await actOnRentalHandover(order.id, action)
      if (!isActive()) return
      setView(updated)
      onChange(updated)
    })
  }

  function upload(phase: RentalHandoverPhase) {
    if (phase === 'PICKUP' && !guardCampusVerified(user, '上传取物凭证')) return
    return run('upload', async (isActive) => {
      if (!(await ensurePrivacyAuthorized()) || !isActive()) return
      const picked = await pickPhotos(1)
      if (!isActive()) return
      const photo = picked.photos[0]
      if (!photo) {
        if (picked.rejected) setError(picked.rejected)
        return
      }
      const saved = await uploadRentalEvidence(order.id, phase, photo.path, isActive)
      if (!saved || !isActive()) return
      await refresh(order.id)
    })
  }

  function preview(photo: RentalHandoverEvidence) {
    return run('preview', async (isActive) => {
      const path = await downloadRentalEvidence(order.id, photo.id)
      if (isActive()) await Taro.previewImage({ urls: [path], current: path })
    })
  }

  if (!view && order.status === 'CANCELLED' && !loadFailed) return null

  if (!view)
    return (
      <View className="rental-order__card">
        <Text className="rental-order__title">取物与归还</Text>
        {loadFailed ? (
          <LoadError onRetry={() => void refresh(order.id)} />
        ) : (
          <Text className="rental-order__muted">正在加载交接记录…</Text>
        )}
      </View>
    )

  const cancelled = order.status === 'CANCELLED' || view.status === 'CANCELLED'
  if (cancelled && !view.evidence.length && !loadFailed) return null

  const controlsDisabled = disabled || pending !== null || loading || loadFailed
  const actorId = order.role === 'owner' ? order.ownerId : order.renterId
  const uploadPhase = cancelled ? null : view.evidenceUploadPhase
  const uploadsInPhase = view.evidence.filter(
    (photo) => photo.phase === uploadPhase && photo.uploaderId === actorId,
  ).length
  const actions: RentalHandoverAction[] = []
  if (!cancelled && view.canConfirmPickup) actions.push('pickup')
  if (!cancelled && view.canStartReturn) actions.push('startReturn')
  if (!cancelled && view.canConfirmReturn) actions.push('confirmReturn')

  return (
    <View className="rental-order__card">
      <Text className="rental-order__title">{cancelled ? '交接证据' : '取物与归还'}</Text>
      {cancelled ? null : <ConfirmationStatus title="取物" value={view.pickup} />}
      {!cancelled &&
      view.status === 'ACCEPTED' &&
      !view.canConfirmPickup &&
      !view.pickup.ownerConfirmedAt &&
      !view.pickup.renterConfirmedAt ? (
        <Text className="rental-order__muted">
          首次取物确认须在租期内，归还日当天无法首次确认取物。
        </Text>
      ) : null}
      {view.returnStartedAt ? <ConfirmationStatus title="归还" value={view.return} /> : null}
      {view.returnedOn ? (
        <Text className="rental-order__body">实际归还日 {view.returnedOn}</Text>
      ) : null}
      {view.overdueDays > 0 ? (
        <Text className="rental-order__error">归还逾期 {view.overdueDays} 天</Text>
      ) : null}

      {view.evidence.map((photo, index) => (
        <Button
          key={photo.id}
          className="rental-order__button"
          disabled={controlsDisabled}
          onClick={() => void preview(photo)}
        >
          查看{phaseLabels[photo.phase]}证据 {index + 1}
        </Button>
      ))}
      {uploadPhase && uploadsInPhase < RENTAL_HANDOVER_EVIDENCE_PER_PARTICIPANT ? (
        <Button
          className="rental-order__button"
          disabled={controlsDisabled}
          loading={pending === 'upload'}
          onClick={() => void upload(uploadPhase)}
        >
          添加{phaseLabels[uploadPhase]}照片
        </Button>
      ) : null}
      {actions.map((action) => (
        <Button
          key={action}
          className={`rental-order__button${action === 'startReturn' ? '' : ' is-primary'}`}
          disabled={controlsDisabled}
          loading={pending === action}
          onClick={() => void act(action)}
        >
          {labels[action].title}
        </Button>
      ))}
      {loadFailed ? <LoadError onRetry={() => void refresh(order.id)} /> : null}
      {error ? <Text className="rental-order__error">{error}</Text> : null}
    </View>
  )
}
