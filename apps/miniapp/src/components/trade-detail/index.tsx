import type { AuthStatus } from '@fish/contracts/auth/user'
import { Button, Image, Swiper, SwiperItem, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { type ReactNode, useState } from 'react'
import { BADGE } from '@/assets/badge'
import { ICONS } from '@/assets/lib-icons'
import TopBar from '@/components/top-bar'
import UserAvatar from '@/components/user-avatar'
import { galleryHeight, galleryIndex } from './gallery'
import './index.scss'

export function DetailHeader({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <View className="market__header">
      <TopBar
        back
        spacer
        center={children || <Text className="market__title">{label}详情</Text>}
        actions={
          children ? (
            <Button className="market__share" openType="share" aria-label={`分享${label}`}>
              <Image className="market__share-icon" src={ICONS.shareFg} mode="aspectFit" />
            </Button>
          ) : null
        }
      />
    </View>
  )
}

type PublisherProps = {
  user: { id: string; nickname: string; avatarUrl: string | null; authStatus: AuthStatus }
  frame?: string | undefined
  summary: string
}

export function DetailPublisher({ user, frame, summary }: PublisherProps) {
  return (
    <View
      className="market__publisher"
      aria-role="button"
      aria-label={`查看${user.nickname}的主页，${summary}`}
      onClick={() =>
        void Taro.navigateTo({
          url: `/pkg-browse/pages/user/index?id=${encodeURIComponent(user.id)}`,
        })
      }
    >
      <UserAvatar className="market__avatar" src={user.avatarUrl} frame={frame} frameSize="full" />
      <View className="market__identity">
        <View className="market__name-row">
          <Text className="market__nickname">{user.nickname}</Text>
          {user.authStatus === 'VERIFIED' ? (
            <Image
              className="market__verified"
              src={BADGE.verified}
              mode="aspectFit"
              aria-label="同校认证"
            />
          ) : null}
          <Image className="market__chevron" src={ICONS.chevronRightMuted} mode="aspectFit" />
        </View>
        {summary ? <Text className="market__summary">{summary}</Text> : null}
      </View>
    </View>
  )
}

type GalleryProps = {
  urls: readonly string[]
  title: string
  onView?: (index: number) => void
  onChange?: (index: number) => void
}

export function DetailGallery({ urls, title, onView, onChange }: GalleryProps) {
  const [slide, setSlide] = useState(0)
  const [height, setHeight] = useState(90)
  const [viewing, setViewing] = useState(false)
  const count = urls.length
  const current = galleryIndex(slide, count)
  const photo = urls[current]
  if (!photo) return <View className="market__no-image">暂无商品图</View>

  const select = (index: number) => {
    if (index === current || !urls[index]) return
    setSlide(index)
    onChange?.(index)
  }
  const close = () => setViewing(false)
  const renderPhotos = (expanded: boolean) => (
    <Swiper
      className="market__swiper"
      current={current}
      circular={count > 1}
      onChange={(event) => select(event.detail.current)}
    >
      {urls.map((url, index) => (
        <SwiperItem key={url}>
          <Image
            className="market__image"
            src={url}
            mode="aspectFit"
            showMenuByLongpress={expanded}
            aria-label={`${title}，第 ${index + 1} 张，共 ${count} 张，点击${expanded ? '关闭' : '查看'}大图`}
            onLoad={(event) => {
              if (!expanded && index === 0) {
                setHeight(galleryHeight(Number(event.detail.width), Number(event.detail.height)))
              }
            }}
            onClick={(event) => {
              event.stopPropagation()
              if (expanded) close()
              else if (onView) onView(index)
              else setViewing(true)
            }}
          />
        </SwiperItem>
      ))}
    </Swiper>
  )

  return (
    <>
      <View className="market__gallery" style={{ height: `${height}vw` }}>
        <Image className="market__backdrop" src={photo} mode="aspectFill" aria-hidden />
        {renderPhotos(false)}
        {count > 1 ? (
          <Text className="market__photo-count" aria-hidden>
            {current + 1} / {count}
          </Text>
        ) : null}
      </View>
      {viewing ? (
        <View className="market__overlay" catchMove onClick={close}>
          {renderPhotos(true)}
          {count > 1 ? (
            <Text className="market__viewer-count">
              {current + 1} / {count}
            </Text>
          ) : null}
        </View>
      ) : null}
    </>
  )
}
