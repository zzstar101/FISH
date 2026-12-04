import { CAMPUS_COMMEMORATIVE } from '@fish/contracts/growth/cosmetics'
import { Image, View } from '@tarojs/components'
import UserAvatar from '@/components/user-avatar'
import { cosmeticTier } from '@/features/growth/presentation'
import ice from './art/frame-1.png'
import mint from './art/frame-2.png'
import enamel from './art/frame-3.png'
import coral from './art/frame-4.png'
import gold from './art/frame-5.png'
import aurora from './art/frame-6.png'
import campus from './art/frame-7.png'
import './index.scss'

const frames = {
  1: { art: ice, portrait: 76 },
  2: { art: mint, portrait: 72 },
  3: { art: enamel, portrait: 72 },
  4: { art: coral, portrait: 66 },
  5: { art: gold, portrait: 60 },
  6: { art: aurora, portrait: 60 },
  campus: { art: campus, portrait: 60 },
} as const

export default function CosmeticAvatar({
  avatarUrl,
  frame,
  className,
  onClick,
}: {
  avatarUrl: string | null
  frame: string
  className: string
  onClick?: (() => void) | undefined
}) {
  const tier = frame === CAMPUS_COMMEMORATIVE.avatarFrame ? 'campus' : cosmeticTier(frame, 'frame')
  const material = tier && frames[tier]
  return (
    <View className={`cosmetic-avatar ${className}`} onClick={onClick}>
      <View
        className="cosmetic-avatar__portrait"
        style={{ width: `${material ? material.portrait : 100}%` }}
      >
        <UserAvatar className="cosmetic-avatar__image" src={avatarUrl} />
      </View>
      {material && <Image className="cosmetic-avatar__art" mode="aspectFit" src={material.art} />}
    </View>
  )
}
