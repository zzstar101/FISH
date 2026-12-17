import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import './index.scss'

export default function OrderReference({ id }: { id: string }) {
  const copy = async () => {
    try {
      await Taro.setClipboardData({ data: id })
    } catch {
      void Taro.showToast({ title: '订单号复制失败，请重试', icon: 'none' })
    }
  }

  return (
    <View
      className="order-reference"
      aria-role="button"
      aria-label={`复制订单号 ${id}`}
      onClick={copy}
    >
      <Text>订单号</Text>
      <Text className="order-reference__id">{id}</Text>
      <Text className="order-reference__copy">复制</Text>
    </View>
  )
}
