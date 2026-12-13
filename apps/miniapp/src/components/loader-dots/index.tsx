/**
 * 三点「颜色深度波」加载指示器（纯 UI，自绘）。
 *
 * 为什么自绘：微信原生下拉刷新只会画它自己的转菊花，样式不可控；要做出稿里
 * 「三颗点轮流变深、一道波从左扫到右」的效果，就得用 `ScrollView` 的 `refresher`
 * 自绘（`refresherDefaultStyle="none"`）把指示器塞进 refresher 插槽。
 * 本组件只负责三点的视觉与动画，**不管下拉手势与显隐时机**——什么时候出现、什么时候
 * 收起，由页面自己的 `refresherTriggered` / loading 状态控制（与 `back-top` 同一套
 * 「纯 UI、页面持有滚动机制」的约定，见 `components/back-top/index.tsx`）。
 *
 * 动画：三颗圆点共用一条 `opacity` 深度波（0.32 → 1 → 0.6），靠依次递增的
 * `animation-delay`（0 / .2s / .4s）错开，形成从左扫到右的「变深 → 回浅」。
 * 颜色不写死：默认吃设计令牌 `--brand`（品牌蓝，`_token-vars.scss`），页面可用
 * `--loader-dots-color` 覆盖 —— 换底色（浅底品牌蓝 / 品牌填充面白点）都不用改组件。
 */
import { View } from '@tarojs/components'
import './index.scss'

type Props = {
  /** 额外类名：给外层定位 / 尺寸微调用（组件本身不创建定位上下文） */
  className?: string
}

/** 三点「颜色深度波」加载指示器。 */
export default function LoaderDots({ className }: Props) {
  return (
    <View
      className={`loader-dots${className ? ` ${className}` : ''}`}
      role="status"
      aria-label="加载中"
    >
      <View className="loader-dots__dot loader-dots__dot--1" />
      <View className="loader-dots__dot loader-dots__dot--2" />
      <View className="loader-dots__dot loader-dots__dot--3" />
    </View>
  )
}
