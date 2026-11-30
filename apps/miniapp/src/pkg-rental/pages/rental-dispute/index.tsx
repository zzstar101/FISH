import type { MessageDto } from '@fish/contracts/chat/schema'
import {
  MAX_RENTAL_DISPUTE_ATTACHMENTS,
  type RentalDisputeDetail,
} from '@fish/contracts/rentals/disputes'
import { Button, Image, ScrollView, Text, View } from '@tarojs/components'
import Taro, { usePullDownRefresh, useRouter } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import AuthRequired from '@/components/auth-required'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { loadEvidenceCandidates } from '@/features/disputes/load'
import { EVIDENCE_TYPE_LABEL } from '@/features/disputes/meta'
import { evidenceMessageText } from '@/features/disputes/view'
import {
  addRentalDisputeEvidence,
  fetchRentalDisputeDetail,
  withdrawRentalDispute,
} from '@/features/rental/disputes-api'
import { findRentalDisputeConversation } from '@/features/rental/disputes-conversation'
import {
  rentalDisputeCandidateSenderName,
  rentalDisputeEvidenceCandidates,
} from '@/features/rental/disputes-evidence'
import {
  RENTAL_DISPUTE_EVIDENCE_EXPIRED,
  RENTAL_DISPUTE_RESOLUTION_LABEL,
  RENTAL_DISPUTE_STATUS_META,
  RENTAL_DISPUTE_TYPE_META,
  rentalDisputeFailureText,
} from '@/features/rental/disputes-meta'
import { uploadRentalDisputeAttachment } from '@/features/rental/upload'
import { UploadAbortedError } from '@/features/upload/active'
import { type PickedPhoto, pickPhotos } from '@/features/upload/api'
import { formatYuan } from '@/lib/money'
import { isApiError } from '@/lib/request'
import './index.scss'

/**
 * 租赁争议详情（#710 RNT-06）。
 *
 * 三块内容：陈述（类型 / 说明 / 订单上下文）→ 证据（图片 + 聊天引用）→ 结论 / 操作。
 * 附件 `url` 为 `null` 表示**已过 90 天保存期**（对象被清、元数据行保留），此时渲染一句
 * 说明而不是破损图 —— 给一个必然 404 的地址比不给更糟。
 */
export default function RentalDisputePage() {
  const id = useRouter().params.id ?? ''
  const status = useAuthGuard()
  const { user } = useAuth()
  if (status !== 'authed' || !user) return <AuthRequired restoring={status === 'unknown'} />
  return (
    <View className="rdp">
      <TopBar
        variant="glass"
        spacer
        back
        center={<Text className="rdp__nav-title">租赁争议详情</Text>}
      />
      <Detail key={`${user.id}/${id}`} id={id} viewerId={user.id} />
    </View>
  )
}

function Detail({ id, viewerId }: { id: string; viewerId: string }) {
  const [dispute, setDispute] = useState<RentalDisputeDetail | null>(null)
  const [viaRoutes] = useState(() => ({ detail: id }))
  const [failed, setFailed] = useState(false)
  const [notFound, setNotFound] = useState(false)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [withdrawing, setWithdrawing] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [failedPickedPhoto, setFailedPickedPhoto] = useState<PickedPhoto | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [evidenceState, setEvidenceState] = useState<'idle' | 'loading' | 'ok' | 'failed'>('idle')
  const [evidenceHint, setEvidenceHint] = useState('')
  const [messages, setMessages] = useState<MessageDto[]>([])
  const [evidenceCursor, setEvidenceCursor] = useState<string | null>(null)
  const [loadingOlderEvidence, setLoadingOlderEvidence] = useState(false)
  const [addingMessageId, setAddingMessageId] = useState<string | null>(null)
  const revision = useRef(0)
  const alive = useRef(true)
  const evidenceLoading = useRef(false)
  const conversationIdRef = useRef<string | null>(null)

  const load = useCallback(async () => {
    const request = ++revision.current
    setFailed(false)
    setNotFound(false)
    setLoading(true)
    try {
      const result = await fetchRentalDisputeDetail(viaRoutes.detail)
      if (revision.current === request) setDispute(result)
    } catch (error) {
      if (revision.current !== request) return
      if (isApiError(error) && error.status === 404) setNotFound(true)
      else setFailed(true)
    } finally {
      if (revision.current === request) setLoading(false)
    }
  }, [viaRoutes.detail])

  useEffect(() => {
    alive.current = true
    if (viaRoutes.detail) void load()
    return () => {
      alive.current = false
      revision.current += 1
    }
  }, [viaRoutes.detail, load])

  usePullDownRefresh(async () => {
    await load()
    await Taro.stopPullDownRefresh()
  })

  async function withdraw() {
    if (!dispute || withdrawing) return
    const confirmed = await Taro.showModal({
      title: '撤回争议',
      content: '撤回后不能再补充材料，确定撤回吗？',
      confirmText: '撤回',
      confirmColor: '#ff5f6d',
    })
    if (!confirmed.confirm) return
    setWithdrawing(true)
    setMessage('')
    try {
      const result = await withdrawRentalDispute(dispute.id)
      setDispute(result)
    } catch (error) {
      setMessage(rentalDisputeFailureText(error))
    } finally {
      setWithdrawing(false)
    }
  }

  async function addAttachments(retryPhoto: PickedPhoto | null = null) {
    if (!dispute || uploading || dispute.status !== 'PENDING' || !dispute.isInitiator) return
    const slots = MAX_RENTAL_DISPUTE_ATTACHMENTS - dispute.attachments.length
    if (slots <= 0 && retryPhoto === null) {
      void Taro.showToast({
        title: `图片最多 ${MAX_RENTAL_DISPUTE_ATTACHMENTS} 张`,
        icon: 'none',
      })
      return
    }
    setUploading(true)
    setMessage('')
    try {
      let picked: Awaited<ReturnType<typeof pickPhotos>>
      try {
        picked = retryPhoto ? { photos: [retryPhoto], rejected: null } : await pickPhotos(slots)
      } catch (error) {
        void Taro.showToast({
          title: error instanceof Error ? error.message : '无法选择图片，请稍后重试',
          icon: 'none',
        })
        return
      }
      if (!alive.current || !dispute || dispute.status !== 'PENDING' || !dispute.isInitiator) return
      if (picked.rejected !== null) {
        void Taro.showToast({ title: picked.rejected, icon: 'none' })
      }
      if (picked.photos.length === 0) return
      setFailedPickedPhoto(null)

      for (const photo of picked.photos) {
        if (!alive.current) break
        try {
          const attachment = await uploadRentalDisputeAttachment(dispute.id, photo, {
            isActive: () => alive.current,
            currentUserId: () => viewerId,
          })
          if (!alive.current) break
          // 服务端已落库：让上传期间发起的旧刷新失效，避免它回来用旧快照覆盖本地追加。
          revision.current += 1
          setDispute((prev) => {
            if (prev === null) return prev
            if (prev.attachments.some((item) => item.id === attachment.id)) return prev
            return { ...prev, attachments: [...prev.attachments, attachment] }
          })
        } catch (error) {
          if (error instanceof UploadAbortedError) break
          if (!alive.current) break
          const resync =
            isApiError(error) &&
            (error.code === 'RENTAL_DISPUTE_NOT_PENDING' ||
              error.code === 'RENTAL_DISPUTE_CONFLICT' ||
              error.code === 'RENTAL_DISPUTE_ATTACHMENT_LIMIT')
          if (resync) {
            // 争议已结束或别的端已补满：本地计数/按钮都过期了，直接拉服务端真相。
            setFailedPickedPhoto(null)
            void load()
          } else {
            setFailedPickedPhoto(photo)
          }
          void Taro.showToast({
            title: isApiError(error) ? rentalDisputeFailureText(error) : '图片上传失败，请重试',
            icon: 'none',
          })
          break
        }
      }
    } finally {
      if (alive.current) setUploading(false)
    }
  }

  async function loadMessages() {
    if (!dispute || evidenceLoading.current) return
    evidenceLoading.current = true
    setEvidenceState('loading')
    setEvidenceHint('')
    try {
      const found = await findRentalDisputeConversation(dispute.order, viewerId)
      if (!alive.current) return
      if (found.failed) {
        setEvidenceState('failed')
        setEvidenceHint('本单会话没读出来，请稍后重试。')
        return
      }
      if (found.conversationId === null) {
        setEvidenceState('failed')
        setEvidenceHint('没有找到本单的聊天会话。')
        return
      }
      conversationIdRef.current = found.conversationId
      const result = await loadEvidenceCandidates(found.conversationId)
      if (!alive.current) return
      setMessages(result.messages)
      setEvidenceCursor(result.nextCursor)
      setEvidenceState(result.failed ? 'failed' : 'ok')
      if (result.failed) setEvidenceHint('最近消息没读出来，请稍后重试。')
    } finally {
      evidenceLoading.current = false
    }
  }

  async function loadOlderEvidence() {
    const conversationId = conversationIdRef.current
    if (!dispute || conversationId === null || evidenceCursor === null || loadingOlderEvidence)
      return
    setLoadingOlderEvidence(true)
    try {
      const result = await loadEvidenceCandidates(conversationId, evidenceCursor)
      if (!alive.current) return
      if (result.failed) {
        void Taro.showToast({ title: '更早的消息没读出来，再试一次', icon: 'none' })
        return
      }
      setMessages((prev) => {
        const known = new Set(prev.map((message) => message.id))
        return [...result.messages.filter((message) => !known.has(message.id)), ...prev]
      })
      setEvidenceCursor(result.nextCursor)
    } finally {
      if (alive.current) setLoadingOlderEvidence(false)
    }
  }

  function openEvidenceSheet() {
    setSheetOpen(true)
    // 每次打开都重新拉最新一页：首次成功后的消息可能已经变化。
    if (evidenceState !== 'loading') void loadMessages()
  }

  async function addEvidence(messageId: string) {
    if (
      !dispute ||
      addingMessageId !== null ||
      dispute.status !== 'PENDING' ||
      !dispute.isInitiator
    )
      return
    setAddingMessageId(messageId)
    try {
      const result = await addRentalDisputeEvidence(dispute.id, messageId)
      if (!alive.current) return
      // 服务端已落库：让添加期间发起的旧刷新失效。
      revision.current += 1
      setDispute((prev) => {
        if (prev === null) return prev
        if (prev.evidence.some((item) => item.message.id === result.evidence.message.id))
          return prev
        return { ...prev, evidence: [...prev.evidence, result.evidence] }
      })
      setSheetOpen(false)
      void Taro.showToast({
        title: result.created ? '已添加为证据' : '这条消息已经是证据',
        icon: 'none',
      })
    } catch (error) {
      if (!alive.current) return
      void Taro.showToast({
        title: isApiError(error) ? rentalDisputeFailureText(error) : '添加证据失败，请重试',
        icon: 'none',
      })
      if (
        isApiError(error) &&
        (error.code === 'RENTAL_DISPUTE_NOT_PENDING' || error.code === 'RENTAL_DISPUTE_CONFLICT')
      ) {
        setSheetOpen(false)
        void load()
      } else if (isApiError(error) && error.code === 'RENTAL_DISPUTE_MESSAGE_NOT_FOUND') {
        // 候选已过期（消息撤回/会话变化）：关掉弹层，下次打开会重新拉。
        setSheetOpen(false)
      }
    } finally {
      if (alive.current) setAddingMessageId(null)
    }
  }

  if (loading && !dispute) {
    return (
      <View className="rdp__body">
        <Text className="rdp__muted">加载中…</Text>
      </View>
    )
  }
  if (notFound) {
    return (
      <View className="rdp__body">
        <Text className="rdp__muted">争议不存在，或你无权查看</Text>
      </View>
    )
  }
  if (failed && !dispute) {
    return (
      <View className="rdp__body">
        <LoadError onRetry={() => void load()} />
      </View>
    )
  }
  if (!dispute) return null

  const statusMeta = RENTAL_DISPUTE_STATUS_META[dispute.status]
  const typeMeta = RENTAL_DISPUTE_TYPE_META[dispute.type]
  const canWrite = dispute.status === 'PENDING' && dispute.isInitiator
  const candidates = rentalDisputeEvidenceCandidates(messages, dispute.evidence)

  return (
    <View className="rdp__body">
      <View className="rdp__card rdp__card--ticket">
        <View className="rdp__top">
          <Text className={`rdp__chip is-${statusMeta.tone}`}>{statusMeta.label}</Text>
          <Text className="rdp__type">{typeMeta.label}</Text>
          <Text className="rdp__role">{dispute.isInitiator ? '我发起' : '我被诉'}</Text>
        </View>
        <Text className="rdp__title">{dispute.order.listingTitle}</Text>
        <Text className="rdp__line">
          租期 {dispute.order.startDate} ~ {dispute.order.endDateExclusive}
        </Text>
        <Text className="rdp__line">
          租金 {formatYuan(dispute.order.rentCents)} · 约定押金{' '}
          {formatYuan(dispute.order.depositCents)}
        </Text>
        <Text className="rdp__line">
          发起人 {dispute.initiator.nickname} · 被诉方 {dispute.respondent.nickname}
        </Text>
        <View className="rdp__statement">
          <Text className="rdp__section">争议说明</Text>
          {dispute.detailText ? (
            <Text className="rdp__detail">{dispute.detailText}</Text>
          ) : (
            <Text className="rdp__muted">未填写补充说明</Text>
          )}
        </View>
        <Text className="rdp__notice">押金与赔付由双方线下协商，平台仅记录争议与处理结论。</Text>
      </View>

      <View className="rdp__card">
        <View className="rdp__card-head">
          <Text className="rdp__section">证据图片（{dispute.attachments.length}）</Text>
          <Text className="rdp__card-count">
            {dispute.attachments.length} / {MAX_RENTAL_DISPUTE_ATTACHMENTS}
          </Text>
        </View>
        {dispute.attachments.length === 0 ? (
          <Text className="rdp__muted">暂无图片</Text>
        ) : (
          <View className="rdp__images">
            {dispute.attachments.map((attachment) =>
              attachment.url ? (
                <Image
                  key={attachment.id}
                  className="rdp__image"
                  mode="aspectFill"
                  src={attachment.url}
                />
              ) : (
                // `url === null` = 已过 90 天保存期：对象文件已删、元数据保留。
                <View key={attachment.id} className="rdp__image is-expired">
                  <Text className="rdp__expired">{RENTAL_DISPUTE_EVIDENCE_EXPIRED}</Text>
                </View>
              ),
            )}
          </View>
        )}
        {canWrite ? (
          <View className="rdp__inline-actions">
            <Button
              className="rdp__button is-sec"
              disabled={uploading}
              loading={uploading}
              onClick={() => void addAttachments()}
            >
              {uploading ? '上传中…' : '补充图片'}
            </Button>
            {failedPickedPhoto !== null ? (
              <Button
                className="rdp__button is-sec"
                disabled={uploading}
                onClick={() => void addAttachments(failedPickedPhoto)}
              >
                重试上次图片
              </Button>
            ) : null}
          </View>
        ) : null}
      </View>

      <View className="rdp__card">
        <View className="rdp__card-head">
          <Text className="rdp__section">聊天证据（{dispute.evidence.length}）</Text>
          <Text className="rdp__card-count">{dispute.evidence.length} 条</Text>
        </View>
        {dispute.evidence.length === 0 ? (
          <Text className="rdp__muted">暂无聊天证据</Text>
        ) : (
          dispute.evidence.map((item) => (
            <View key={item.message.id} className="rdp__evidence">
              <Text className="rdp__evidence-who">
                {EVIDENCE_TYPE_LABEL[item.message.type]} · {item.message.senderNickname ?? '系统'} ·{' '}
                {item.message.createdAt.slice(0, 16)}
              </Text>
              <Text className="rdp__evidence-text">{evidenceMessageText(item.message)}</Text>
            </View>
          ))
        )}
        {canWrite ? (
          <View className="rdp__inline-actions">
            <Button className="rdp__button is-sec" onClick={openEvidenceSheet}>
              选聊天证据
            </Button>
          </View>
        ) : null}
      </View>

      {dispute.status === 'PENDING' && !dispute.isInitiator ? (
        <Text className="rdp__note">
          你是被诉方：可以查看全部材料与结论，材料只能由发起人提交。
        </Text>
      ) : null}

      {dispute.status === 'PENDING' ? (
        <View className="rdp__card rdp__card--pending">
          <Text className="rdp__section">处理中</Text>
          <Text className="rdp__muted">管理员正在核实双方材料，结论出来后双方都会收到通知。</Text>
          {dispute.isInitiator ? (
            <Button
              className="rdp__button is-ghost"
              disabled={withdrawing}
              loading={withdrawing}
              onClick={() => void withdraw()}
            >
              撤回争议
            </Button>
          ) : null}
        </View>
      ) : null}

      {dispute.status === 'RESOLVED' ? (
        <View className="rdp__card rdp__card--resolved">
          <Text className="rdp__section">
            处理结论 ·{' '}
            {dispute.resolution ? RENTAL_DISPUTE_RESOLUTION_LABEL[dispute.resolution] : ''}
          </Text>
          <Text className="rdp__detail">{dispute.resolutionNote ?? ''}</Text>
          <Text className="rdp__muted">
            处理人 {dispute.handledBy?.nickname ?? '管理员'}
            {dispute.handledAt ? ` · ${dispute.handledAt.slice(0, 16)}` : ''}
          </Text>
          <Text className="rdp__muted">该结论为最终结论，不能再次申诉。</Text>
        </View>
      ) : null}

      {dispute.status === 'WITHDRAWN' ? (
        <View className="rdp__card">
          <Text className="rdp__section">已撤回</Text>
          <Text className="rdp__muted">
            {dispute.withdrawnAt ? `${dispute.withdrawnAt.slice(0, 16)} 撤回` : '发起人已撤回'}
          </Text>
        </View>
      ) : null}

      {message ? <Text className="rdp__error">{message}</Text> : null}
      {failed && dispute ? <LoadError onRetry={() => void load()} /> : null}

      {sheetOpen ? (
        <View className="rdp__sheetanchor">
          <View className="rdp__scrim" onClick={() => setSheetOpen(false)} />
          <View className="rdp__sheet">
            <View className="rdp__sheet-head">
              <Text className="rdp__sheet-title">选一条聊天消息</Text>
              <Text className="rdp__sheet-close" onClick={() => setSheetOpen(false)}>
                关闭
              </Text>
            </View>
            <Text className="rdp__sheet-note">仅文本/系统消息；聊天图片证据暂不支持。</Text>
            {evidenceState === 'loading' ? (
              <Text className="rdp__sheet-hint">正在读取最近消息…</Text>
            ) : evidenceState === 'failed' ? (
              <View className="rdp__sheet-fail">
                <Text className="rdp__sheet-hint">{evidenceHint || '最近消息没读出来。'}</Text>
                <Button className="rdp__button is-sec" onClick={() => void loadMessages()}>
                  重试
                </Button>
              </View>
            ) : candidates.length === 0 ? (
              <Text className="rdp__sheet-hint">
                已加载的消息都已经是证据了，或这段会话还没有文字消息。
              </Text>
            ) : (
              <ScrollView scrollY className="rdp__sheet-list">
                {candidates.map((item) => (
                  <View
                    key={item.id}
                    className={`rdp__cand${addingMessageId === item.id ? ' is-busy' : ''}`}
                    onClick={() => void addEvidence(item.id)}
                  >
                    <View className="rdp__cand-top">
                      <Text className="rdp__cand-sender">
                        {rentalDisputeCandidateSenderName(item)}
                      </Text>
                      <Text className="rdp__cand-time">{item.createdAt.slice(0, 16)}</Text>
                    </View>
                    <Text className="rdp__cand-text">{item.content}</Text>
                    {addingMessageId === item.id ? (
                      <Text className="rdp__cand-busy">正在添加…</Text>
                    ) : null}
                  </View>
                ))}
              </ScrollView>
            )}
            {evidenceState === 'ok' && evidenceCursor !== null ? (
              <Button
                className="rdp__button is-sec rdp__sheet-more"
                disabled={loadingOlderEvidence}
                loading={loadingOlderEvidence}
                onClick={() => void loadOlderEvidence()}
              >
                {loadingOlderEvidence ? '正在加载…' : '加载更早的消息'}
              </Button>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  )
}
