import type { RentalDisputeDetail } from '@fish/contracts/rentals/disputes'
import { Button, Image, Text, View } from '@tarojs/components'
import Taro, { usePullDownRefresh, useRouter } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import AuthRequired from '@/components/auth-required'
import LoadError from '@/components/load-error'
import TopBar from '@/components/top-bar'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { fetchRentalDisputeDetail, withdrawRentalDispute } from '@/features/rental/disputes-api'
import {
  RENTAL_DISPUTE_EVIDENCE_EXPIRED,
  RENTAL_DISPUTE_RESOLUTION_LABEL,
  RENTAL_DISPUTE_STATUS_META,
  RENTAL_DISPUTE_TYPE_META,
  rentalDisputeFailureText,
} from '@/features/rental/disputes-meta'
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
      <Detail key={`${user.id}/${id}`} id={id} />
    </View>
  )
}

function Detail({ id }: { id: string }) {
  const [dispute, setDispute] = useState<RentalDisputeDetail | null>(null)
  const [viaRoutes] = useState(() => ({ detail: id }))
  const [failed, setFailed] = useState(false)
  const [notFound, setNotFound] = useState(false)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [withdrawing, setWithdrawing] = useState(false)
  const revision = useRef(0)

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
    if (viaRoutes.detail) void load()
    return () => {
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
        <Text className="rdp__section">证据图片（{dispute.attachments.length}）</Text>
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
      </View>

      <View className="rdp__card">
        <Text className="rdp__section">聊天证据（{dispute.evidence.length}）</Text>
        {dispute.evidence.length === 0 ? (
          <Text className="rdp__muted">暂无聊天证据</Text>
        ) : (
          dispute.evidence.map((item) => (
            <View key={item.message.id} className="rdp__evidence">
              <Text className="rdp__evidence-who">
                {item.message.senderNickname ?? '系统'} · {item.message.createdAt.slice(0, 16)}
              </Text>
              <Text className="rdp__evidence-text">{item.message.content}</Text>
            </View>
          ))
        )}
      </View>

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
    </View>
  )
}
