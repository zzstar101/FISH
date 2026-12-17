import { Image, Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import { ICONS } from '@/assets/lib-icons'
import { EMPTY_ICONS } from '@/assets/page-illustrations/empty'
import './index.scss'

type EmptyStateProps = {
  title: string
  text: string
  /** 底部行动按钮文案；不传则不渲染按钮 */
  actionText?: string
  onAction?: () => void
  icon?: keyof typeof EMPTY_ICONS
  children?: ReactNode
}

export default function EmptyState({
  title,
  text,
  actionText,
  onAction,
  icon = 'box',
}: EmptyStateProps) {
  return (
    <View className="empty">
      <View className="empty__icon">
        <Image className="empty__icon-img" src={EMPTY_ICONS[icon]} mode="aspectFit" />
      </View>
      <Text className="empty__title">{title}</Text>
      <Text className="empty__text">{text}</Text>
      {actionText ? (
        <View className="empty__action" onClick={onAction}>
          <Text>{actionText}</Text>
          <Image className="empty__action-img" src={ICONS.chevronRightMuted} mode="aspectFit" />
        </View>
      ) : null}
    </View>
  )
}
