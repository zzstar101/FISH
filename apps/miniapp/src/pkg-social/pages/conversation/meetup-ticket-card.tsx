import { Image, Text, View } from '@tarojs/components'
import { ICONS } from '@/assets/lib-icons'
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
  const isDoneStage = capsule?.tone === 'is-ok'
  const icon = isDoneStage
    ? ICONS.checkCircleBrand
    : capsule
      ? ICONS.shieldCheckBrand
      : ICONS.orderFg

  return (
    <View className="conv__ticket">
      <View className="conv__ticket-head">
        <View className="conv__ticket-icon">
          <Image className="conv__ticket-img" src={icon} mode="aspectFit" />
        </View>
        <View className="conv__ticket-status">
          <Text className="conv__ticket-headline">{headline}</Text>
          {bubble.detail ? <Text className="conv__ticket-detail">{bubble.detail}</Text> : null}
        </View>
        {bubble.amountCents === null ? null : (
          <Text className="conv__ticket-amount">{`¥${formatAmount(bubble.amountCents)}`}</Text>
        )}
      </View>

      {txId ? <Text className="conv__ticket-detail">交易单号 {shortTxId(txId)}</Text> : null}
      {!isDoneStage && (bubble.amountCents !== null || bubble.actions.length > 0) ? (
        <View className="conv__ticket-tip">
          <Image className="conv__ticket-shield" src={ICONS.shieldCheckBrand} mode="aspectFit" />
          <Text>请当面验货后再确认完成</Text>
        </View>
      ) : null}

      {bubble.actions.length > 0 ? (
        <View className="conv__ticket-acts">
          {bubble.actions.map((item: TxStageAction) => (
            <View
              key={`${item.action.kind}-${item.label}`}
              aria-role="button"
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
