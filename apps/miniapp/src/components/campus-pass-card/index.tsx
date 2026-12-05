import { Image, Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import { BADGE } from '@/assets/badge'
import { BRAND } from '@/assets/brand'
import { ICONS } from '@/assets/lib-icons'
import { CAMPUS_ASSETS } from '@/assets/page-illustrations/campus'
import CosmeticAvatar from '@/components/cosmetic-avatar'
import UserAvatar from '@/components/user-avatar'
import type { ProfileView } from '@/features/fetchers'
import type { CampusPassView } from '@/features/profile/campus-pass'

type CardProps = {
  user: ProfileView['user']
  pass: CampusPassView
  equippedFrame?: string | null | undefined
  sigText: string
  children: ReactNode
  hasGrowth?: boolean
  openPassInfo?: () => void
  openVerify?: () => void
  editSignature?: () => void
  openEditProfile?: () => void
  copyUid?: (uid: string) => Promise<void>
}
export default function CampusPassCard({
  user,
  pass,
  equippedFrame,
  sigText,
  children,
  hasGrowth,
  openPassInfo,
  openVerify,
  openEditProfile,
  editSignature,
  copyUid,
}: CardProps) {
  const verified = user.authStatus === 'VERIFIED'
  const visualTier = pass.skinTier ?? pass.tier
  return (
    <View
      className={`profile__panel profile__identity profile__pass profile__pass--lv${visualTier}${pass.commemorativeSkin ? ' profile__pass--campus' : ''}`}
    >
      <View
        className="profile__pass-top"
        aria-role={openPassInfo ? 'button' : undefined}
        aria-label={hasGrowth ? '进入成长中心' : '查看通行证等级'}
        onClick={openPassInfo}
      >
        <View className="profile__pass-brand">
          <Image className="profile__pass-logo" src={BRAND.mark} mode="aspectFit" />
          <Text className="profile__pass-title">鱼小应</Text>
        </View>
        <View
          className="profile__auth"
          aria-role={openVerify ? 'button' : undefined}
          aria-label={verified ? '广应科认证' : '前往校园认证'}
          onClick={(event) => {
            event.stopPropagation()
            openVerify?.()
          }}
        >
          {verified ? (
            <Image className="profile__auth-badge" src={BADGE.verified} mode="aspectFit" />
          ) : (
            <Text className="profile__auth-badge--pending">待校园认证 ›</Text>
          )}
        </View>
      </View>

      <View className="profile__head">
        <View
          className={
            equippedFrame || pass.avatarFrame
              ? 'profile__avatar-frame profile__avatar-frame--equipped'
              : `profile__avatar-frame profile__avatar-frame--lv${pass.tier}`
          }
        >
          {/* 契约 `MeSchema.avatarUrl` 可为 null：空就画统一默认头像，不拿别人的头像顶上 */}
          {equippedFrame ? (
            <CosmeticAvatar
              className="profile__avatar-artwork"
              avatarUrl={user.avatarUrl}
              frame={equippedFrame}
              onClick={openEditProfile}
            />
          ) : (
            <UserAvatar
              className="profile__avatar"
              src={user.avatarUrl}
              frame={pass.avatarFrame}
              frameSize="full"
              onClick={openEditProfile}
            />
          )}
        </View>
        <View className="profile__info">
          <View className="profile__name-row">
            <Text className="profile__name" onClick={openEditProfile}>
              {user.nickname}
            </Text>
            {/* 昵称可点的提示：与头像同一个入口 */}
            <Image
              className="profile__name-chev"
              src={ICONS.chevronRightMuted}
              mode="aspectFit"
              onClick={openEditProfile}
            />
            <View
              className="profile__tier-pill"
              aria-role={openPassInfo ? 'button' : undefined}
              onClick={openPassInfo}
            >
              <Text className="profile__tier-txt">
                {pass.hasStarPrefix ? '✦ ' : ''}
                {pass.levelCode} {pass.title}
              </Text>
            </View>
          </View>
          {/* 签名行（3版稿 .psig）：**点击可编辑**，真值在服务端（`PATCH /profile` 的
                `signature` 字段），本页弹窗保存成功后即时回显。
                只展示**首行** —— 多行输入的其余行不显示，过长由 CSS 省略号收尾；
                没设置过渲染占位文案（`.is-ph`）。
                ⚠️ 他人视角的用户主页（页面尚未落地）要按同一口径只显首行，并额外给一个
                「点击展开全部」的入口；该页后续再改，这里先留提示 —— 本页**不加**展开 */}
          <View className="profile__sig" onClick={editSignature}>
            <Image className="profile__sig-ic" src={ICONS.editBrand} mode="aspectFit" />
            <Text className={`profile__sig-txt${sigText ? '' : ' is-ph'}`}>
              {sigText || '设置个性签名'}
            </Text>
          </View>
        </View>
      </View>

      <View className="profile__pass-progress">
        <View className="profile__pass-credential">
          <View
            className="profile__uid"
            aria-role={copyUid ? 'button' : undefined}
            aria-label={copyUid ? `UID ${user.uid}，点击复制` : undefined}
            onClick={() => void copyUid?.(user.uid)}
          >
            <Text className="profile__uid-label">UID</Text>
            <Text className="profile__uid-txt">{user.uid}</Text>
          </View>
          <View
            className={`profile__pass-status${!verified || pass.progressHint ? ' is-clickable' : ''}`}
            onClick={!verified ? openVerify : pass.progressHint ? openPassInfo : undefined}
          >
            <Text className="profile__pass-stxt">{verified ? pass.statusText : '去认证 ›'}</Text>
          </View>
        </View>
        {pass.progressPercent !== null ? (
          <View className="profile__exp-track">
            <View className="profile__exp-fill" style={{ width: `${pass.progressPercent}%` }} />
          </View>
        ) : null}
        {pass.hasWatermark ? (
          <Image className="profile__pass-wm" src={CAMPUS_ASSETS.crest} mode="aspectFit" />
        ) : null}
      </View>

      {/* 资料与四项数字同卡；保留原有真实数据和跳转。 */}
      <View className="profile__panel--stats">
        <View className="profile__grid profile__grid--4">{children}</View>
      </View>
    </View>
  )
}
