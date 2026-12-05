import { Image, Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import { RENTAL_ENTRY_ENABLED } from '@/features/rental/flag'
import {
  PUBLISH_SHEET_EVENT,
  type PublishSheetRequest,
  shouldAcceptPublishSheet,
} from '@/lib/publish-sheet-bus'
import { currentTabRoute } from '@/lib/tabbar-sync'
import './index.scss'

type PublishSheetProps = {
  /** 所属 Tab 页路由（用于隔离后台重挂载的 Tab 页，避免误响应其它页面的 `+` 点击） */
  route?: string
}

/**
 * 底栏居中「+」触发的「晴光白琉璃 × 03 深海黑金」双材质发布分流浮层。
 *
 * 挂载在 4 个 Tab 页内（不在 `custom-tab-bar/` 里渲染，避开微信自定义底栏的容器裁剪与高度限制），
 * 仅当前可见页面响应点击事件，统一收口「发布闲置 / 发布出租 / 管理我发布的出租」。
 */
export default function PublishSheet({ route }: PublishSheetProps) {
  const [open, setOpen] = useState(false)
  const visibleRef = useRef(
    shouldAcceptPublishSheet({ route, activeRoute: currentTabRoute(), visible: true }),
  )
  const navigatingRef = useRef(false)

  useDidShow(() => {
    visibleRef.current = true
  })

  useDidHide(() => {
    visibleRef.current = false
    setOpen(false)
  })

  useEffect(() => {
    if (!RENTAL_ENTRY_ENABLED) return
    const onRequest = (req?: PublishSheetRequest) => {
      if (
        !shouldAcceptPublishSheet({
          route,
          activeRoute: currentTabRoute(),
          visible: visibleRef.current,
        })
      ) {
        return
      }
      if (req) req.handled = true
      setOpen(true)
    }
    Taro.eventCenter.on(PUBLISH_SHEET_EVENT, onRequest)
    return () => {
      Taro.eventCenter.off(PUBLISH_SHEET_EVENT, onRequest)
    }
  }, [route])

  const go = (url: string) => {
    if (navigatingRef.current) return
    navigatingRef.current = true
    setOpen(false)
    void Taro.navigateTo({ url })
      .catch(() => {
        void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
      })
      .finally(() => {
        navigatingRef.current = false
      })
  }

  if (!RENTAL_ENTRY_ENABLED || !open) return null

  return (
    <View className="psheet" catchMove onClick={() => setOpen(false)}>
      <View className="psheet__panel" onClick={(e) => e.stopPropagation()}>
        <View className="psheet__grabber" />
        <View className="psheet__head">
          <View>
            <Text className="psheet__title">发布到鱼小应</Text>
            <Text className="psheet__sub">选择出物或按天出租</Text>
          </View>
          <View
            className="psheet__close"
            aria-role="button"
            aria-label="关闭"
            onClick={() => setOpen(false)}
          >
            <Image className="psheet__close-ic" src={ICONS.closeFg} mode="aspectFit" />
          </View>
        </View>

        <View className="psheet__grid">
          <View
            className="psheet__card psheet__card--idle"
            aria-role="button"
            onClick={() => go('/pages/sell/index')}
          >
            <View className="psheet__card-badge psheet__card-badge--idle">
              <Image className="psheet__card-ic" src={ICONS.plusBrand} mode="aspectFit" />
            </View>
            <Text className="psheet__card-title">发布闲置</Text>
            <Text className="psheet__card-desc">AI 识图填单 · 面交出物</Text>
          </View>

          <View
            className="psheet__card psheet__card--obsidian"
            aria-role="button"
            onClick={() => go('/pkg-rental/pages/rental-publish/index')}
          >
            <View className="psheet__card-badge psheet__card-badge--gold">
              <Image className="psheet__card-ic" src={ICONS.keyWhite} mode="aspectFit" />
            </View>
            <Text className="psheet__card-title psheet__card-title--light">发布出租</Text>
            <Text className="psheet__card-desc psheet__card-desc--gold">
              设置日租与档期 · 按天收租
            </Text>
          </View>
        </View>

        <View
          className="psheet__manage"
          aria-role="button"
          onClick={() => go('/pkg-rental/pages/rental-mine/index')}
        >
          <View className="psheet__manage-left">
            <View className="psheet__manage-dot" />
            <Text className="psheet__manage-title">管理我发布的出租</Text>
          </View>
          <View className="psheet__manage-right">
            <Text className="psheet__manage-hint">档期与上下架</Text>
            <Image className="psheet__manage-ic" src={ICONS.chevronRightMuted} mode="aspectFit" />
          </View>
        </View>
      </View>
    </View>
  )
}
