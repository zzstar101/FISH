import type { NativeAdSlot } from '@fish/contracts/ads/schema'
import { Button, Image, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import './index.scss'

const tabs = ['/pages/home/index', '/pages/wish/index', '/pages/chat/index', '/pages/profile/index']

async function openAd(target: string) {
  try {
    if (target.toLowerCase().startsWith('https://')) {
      const decision = await Taro.showModal({
        title: '打开推广链接',
        content: '复制链接后，可在浏览器打开。',
        confirmText: '复制链接',
      })
      if (decision.confirm) await Taro.setClipboardData({ data: target })
      return
    }
    const page = target.split('?')[0] ?? target
    if (tabs.includes(page)) await Taro.switchTab({ url: page })
    else await Taro.navigateTo({ url: target })
  } catch {
    void Taro.showToast({ title: '暂时无法打开推广链接', icon: 'none' })
  }
}

export default function NativeGlassAdSlot({
  ad,
  hero,
  variant,
  onDismiss,
}: {
  ad: NativeAdSlot
  hero?: boolean
  variant?: 'feed' | 'hero' | 'strip'
  onDismiss?: (id: NativeAdSlot['id']) => Promise<void>
}) {
  const layout = variant ?? (hero ? 'hero' : 'feed')
  const [dismissing, setDismissing] = useState(false)
  const dismiss = async () => {
    if (!onDismiss || dismissing) return
    setDismissing(true)
    try {
      await onDismiss(ad.id)
    } finally {
      setDismissing(false)
    }
  }
  return (
    <View className={`native-ad native-ad--${layout}`}>
      <Button
        className="native-ad__link"
        aria-label={`${ad.sponsorLabel}，${ad.title}，查看详情`}
        onClick={() => void openAd(ad.targetUrl)}
      >
        <Image className="native-ad__image" src={ad.imageUrl} mode="aspectFill" />
        <Text
          className={`native-ad__sponsor${layout === 'strip' ? ' native-ad__sponsor--strip' : ''}`}
        >
          {ad.sponsorLabel}
        </Text>
        <View className="native-ad__copy">
          <Text className="native-ad__title">{ad.title}</Text>
          <Text className="native-ad__subtitle">{ad.subtitle}</Text>
          {layout === 'strip' ? null : <Text className="native-ad__benefit">{ad.benefitText}</Text>}
        </View>
        {layout === 'strip' ? (
          <View className="native-ad__aside">
            <Text className="native-ad__benefit">{ad.benefitText}</Text>
          </View>
        ) : null}
      </Button>
      {ad.dismissible && onDismiss ? (
        <Button
          className="native-ad__dismiss"
          aria-label={`关闭广告，${ad.title}`}
          disabled={dismissing}
          onClick={() => void dismiss()}
        >
          <Image
            className="native-ad__dismiss-ic"
            mode="aspectFit"
            src={layout === 'strip' ? ICONS.closeFg : ICONS.closeWhite}
          />
        </Button>
      ) : null}
    </View>
  )
}
