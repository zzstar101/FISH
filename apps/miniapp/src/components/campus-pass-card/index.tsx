import { Image, Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import { BADGE } from '@/assets/badge'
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
  checkin?: NonNullable<ProfileView['growth']>['checkin'] | undefined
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
  checkin,
  openPassInfo,
  openVerify,
  openEditProfile,
  editSignature,
  copyUid,
}: CardProps) {
  const verified = user.authStatus === 'VERIFIED'
  const visualTier = pass.skinTier ?? pass.tier
  return (
    <View className="profile__identity">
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
            <View
              className="profile__edit"
              aria-role={openEditProfile ? 'button' : undefined}
              aria-label={`${user.nickname}，编辑资料`}
              onClick={openEditProfile}
            >
              <Text className="profile__name">{user.nickname}</Text>
              {openEditProfile ? (
                <Image
                  className="profile__name-chev"
                  src={ICONS.chevronRightMuted}
                  mode="aspectFit"
                />
              ) : null}
            </View>
            <View
              className="profile__auth"
              aria-role={openVerify ? 'button' : undefined}
              aria-label={verified ? '广应科认证' : '前往校园认证'}
              onClick={openVerify}
            >
              {verified ? (
                <Image className="profile__auth-badge" src={BADGE.verified} mode="aspectFit" />
              ) : (
                <Text className="profile__auth-badge--pending">待校园认证 ›</Text>
              )}
            </View>
          </View>
          <View
            className="profile__uid"
            aria-role={copyUid ? 'button' : undefined}
            aria-label={copyUid ? `UID ${user.uid}，点击复制` : undefined}
            onClick={() => void copyUid?.(user.uid)}
          >
            <Text className="profile__uid-label">UID</Text>
            <Text className="profile__uid-txt">{user.uid}</Text>
            {copyUid ? (
              <Image className="profile__copy" src={ICONS.copyMuted} mode="aspectFit" />
            ) : null}
          </View>
          <View
            className="profile__sig"
            aria-role={editSignature ? 'button' : undefined}
            onClick={editSignature}
          >
            <Text className="profile__sig-txt">{sigText || '设置个性签名'}</Text>
            {editSignature ? (
              <Image className="profile__sig-ic" src={ICONS.editBrand} mode="aspectFit" />
            ) : null}
          </View>
        </View>
      </View>

      <View className="profile__grid profile__panel--stats">{children}</View>

      <View
        className={`profile__pass profile__pass--lv${visualTier}${pass.commemorativeSkin ? ' profile__pass--campus' : ''}`}
        aria-role={openPassInfo ? 'button' : undefined}
        aria-label={checkin ? '进入成长中心' : '查看通行证等级'}
        onClick={openPassInfo}
      >
        {pass.hasWatermark ? (
          <Image className="profile__pass-wm" src={CAMPUS_ASSETS.crest} mode="aspectFit" />
        ) : null}
        <View className="profile__pass-info">
          <View className="profile__pass-level">
            <Text className="profile__tier-txt">
              {pass.hasStarPrefix ? '✦ ' : ''}
              {pass.levelCode}
            </Text>
            <Text className="profile__tier-name">{pass.title}</Text>
          </View>
          <Text className="profile__pass-status">{pass.statusText}</Text>
          {pass.progressPercent !== null ? (
            <View className="profile__exp-track">
              <View className="profile__exp-fill" style={{ width: `${pass.progressPercent}%` }} />
            </View>
          ) : null}
        </View>
        {openPassInfo ? (
          <View className="profile__pass-action">
            {checkin && !checkin.checkedInToday ? (
              <Text className="profile__checkin">去签到 +{checkin.todayRewardExp} EXP</Text>
            ) : (
              <Text className="profile__pass-link">
                {checkin ? '已签到 · 成长中心' : '等级说明'} ›
              </Text>
            )}
          </View>
        ) : null}
      </View>
    </View>
  )
}
