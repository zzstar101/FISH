import { Image, View } from '@tarojs/components'
import typingStrip from '@/assets/assistant/anim-typing.webp'
import front from '@/assets/assistant/avatar-front.webp'
import './index.scss'

export type AssistantAvatarState = 'idle' | 'typing'

/**
 * 小应虚拟形象：只有两个状态，圆形徽章呈现（白圆盘 + 柔影）。
 *
 * - idle：正面形象静止在圆盘里。
 * - typing：回答生成中——她正面对着小电脑打字，打一会儿闭上嘴呆住，
 *   再回过神继续打。素材是同源人物图生成的动画视频逐帧抠图拼成的帧条
 *   （20 帧、单帧 200×200），打字段与发呆段之间、循环接缝处都做了
 *   帧间溶解，接缝帧差与正常帧间运动同级，循环不跳。
 *
 * 播放走 <Image> 整条帧图 + transform 逐帧位移：微信小程序的 CSS
 * background-image 不支持本地文件路径，本地图只能走 <Image> src。
 * 帧条位移用 translateX(-100%)（相对帧条自身宽度），与具体尺寸无关，
 * 所以 size 可由调用方定：悬浮窗收起时小、展开时大，切换带过渡。
 * 两个状态共用同一舞台与同一构图（人物底对齐），切态不跳版；
 * key={state} 让切态时元素重挂、动画从第一帧重播。
 *
 * 等美术产出 Lottie 后，只换本组件内部实现，接口（state）不动。
 */
export default function AssistantAvatar({
  state,
  size = 148,
}: {
  state: AssistantAvatarState
  /** 圆盘直径（rpx）。 */
  size?: number
}) {
  return (
    <View className="assistant-avatar" style={{ width: `${size}rpx`, height: `${size}rpx` }}>
      <View className="assistant-avatar__stage">
        {state === 'typing' ? (
          <Image
            key="typing"
            className="assistant-avatar__strip"
            style={{ width: `${size * 20}rpx`, height: `${size}rpx` }}
            src={typingStrip}
            mode="scaleToFill"
            {...({ 'aria-hidden': 'true' } as Record<string, string>)}
          />
        ) : (
          <Image
            key="idle"
            className="assistant-avatar__img"
            src={front}
            mode="scaleToFill"
            {...({ 'aria-hidden': 'true' } as Record<string, string>)}
          />
        )}
      </View>
    </View>
  )
}
