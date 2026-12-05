import type { RentalDetail } from '@fish/contracts/rentals/schema'
import { Button, Image, ScrollView, Swiper, SwiperItem, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useState } from 'react'
import rentalStore from '@/assets/page-illustrations/home-rental.png'

export default function RentalGallery({
  images,
  title,
  badgeTopPx,
}: {
  images: RentalDetail['images']
  title: string
  badgeTopPx?: number
}) {
  const [slide, setSlide] = useState(0)
  const urls = images.map(({ url }) => url)

  if (!images.length) {
    return (
      <View className="rd__gallery rd__cover--empty">
        <Image className="rd__placeholder" src={rentalStore} mode="aspectFit" />
        <Text>暂无图片</Text>
      </View>
    )
  }

  return (
    <View>
      <View className="rd__gallery">
        {badgeTopPx !== undefined ? (
          <View className="rd__gallery-pill" style={{ top: `${badgeTopPx}px` }}>
            <Text>校园数码租赁</Text>
          </View>
        ) : null}
        <Swiper
          className="rd__swiper"
          current={slide}
          onChange={(event) => setSlide(event.detail.current)}
        >
          {images.map((photo, index) => (
            <SwiperItem key={photo.id}>
              <Image
                className="rd__cover"
                src={photo.url}
                mode="aspectFill"
                aria-label={`${title}，第 ${index + 1} 张图片，点击查看大图`}
                onClick={() => void Taro.previewImage({ current: photo.url, urls })}
              />
            </SwiperItem>
          ))}
        </Swiper>
        {images.length > 1 ? (
          <Text className="rd__photo-count">
            {slide + 1}/{images.length}
          </Text>
        ) : null}
      </View>
      {images.length > 1 ? (
        <ScrollView
          className="rd__thumbnails"
          scrollX
          scrollIntoView={`rental-photo-${slide}`}
          scrollWithAnimation
          showScrollbar={false}
        >
          <View className="rd__thumbnail-list">
            {images.map((photo, index) => (
              <Button
                id={`rental-photo-${index}`}
                key={photo.id}
                className={`rd__thumbnail${index === slide ? ' is-on' : ''}`}
                aria-label={`第 ${index + 1} 张图片`}
                aria-pressed={index === slide}
                onClick={() => setSlide(index)}
              >
                <Image src={photo.url} mode="aspectFill" />
              </Button>
            ))}
          </View>
        </ScrollView>
      ) : null}
    </View>
  )
}
