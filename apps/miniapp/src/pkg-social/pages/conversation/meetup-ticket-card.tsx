import { Text, View } from '@tarojs/components'
import { formatAmount } from '@/lib/money'
import type { TxBarAction, TxStageAction, TxStageView } from './view'

type MeetupTicketCardProps = {
  stage: TxStageView
  txId: string | null
  onAction: (event: { stopPropagation: () => void }, action: TxBarAction) => void
}

function shortTxId(txId: string): string {
  return txId.length <= 16 ? txId : `${txId.slice(0, 8)}…${txId.slice(-6)}`
}

/**
 * 会话流内原子锁定面交票券卡（04 屏定稿结构）：
 * 仅展示后端真实存在的金额、交易单号与确认进度，不编造线下地点/时间。
 */
export default function MeetupTicketCard({ stage, txId, onAction }: MeetupTicketCardProps) {
  const { bubble, capsule } = stage
  if (!bubble) return null

  const headline = capsule?.label ?? bubble.title ?? '面交进度'
  const isLockedStage = capsule?.tone === 'is-warn'
  const isDoneStage = capsule?.tone === 'is-ok'

  return (
    <View className="conv__ticket">
      <View className="conv__ticket-head">
        <View className="conv__ticket-status">
          <View
            className={`conv__ticket-dot${isDoneStage ? ' is-ok' : isLockedStage ? ' is-warn' : ''}`}
          />
          <Text className="conv__ticket-headline">{headline}</Text>
        </View>
        {bubble.amountCents === null ? null : (
          <Text className="conv__ticket-amount num">
            {'¥'}
            <Text className="conv__ticket-amount-n">{formatAmount(bubble.amountCents)}</Text>
          </Text>
        )}
      </View>

      <View className="conv__ticket-rows">
        {bubble.title && capsule ? (
          <View className="conv__ticket-row">
            <Text className="conv__ticket-key">当前状态</Text>
            <Text className="conv__ticket-val">{bubble.title}</Text>
          </View>
        ) : null}
        {txId ? (
          <View className="conv__ticket-row">
            <Text className="conv__ticket-key">交易单号</Text>
            <Text className="conv__ticket-val num">{shortTxId(txId)}</Text>
          </View>
        ) : null}
        {bubble.detail ? (
          <View className="conv__ticket-row">
            <Text className="conv__ticket-key">{isDoneStage ? '评价状态' : '确认进度'}</Text>
            <Text className="conv__ticket-val">{bubble.detail}</Text>
          </View>
        ) : null}
        <View className="conv__ticket-row">
          <Text className="conv__ticket-key">交易保障</Text>
          <Text className="conv__ticket-val conv__ticket-val--brand">当面验货后确认完成</Text>
        </View>
      </View>

      {bubble.actions.length > 0 ? (
        <View className="conv__ticket-acts">
          {bubble.actions.map((item: TxStageAction) => (
            <View
              key={`${item.action.kind}-${item.label}`}
              className={`conv__ticket-act${item.variant === 'ghost' ? ' is-ghost' : ''}`}
              onClick={(event: { stopPropagation: () => void }) => onAction(event, item.action)}
            >
              <Text>{item.label}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  )
}
