import type { CosmeticSlot } from '@fish/contracts/growth/cosmetics'
import { Button, Image, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useRef, useState } from 'react'
import { BRAND } from '@/assets/brand'
import { ICONS } from '@/assets/lib-icons'
import CampusPassCard from '@/components/campus-pass-card'
import CosmeticAvatar from '@/components/cosmetic-avatar'
import { useAuth } from '@/features/auth/store'
import { loadProfile } from '@/features/fetchers'
import { campusPassSkin, deriveCampusPass } from '@/features/profile/campus-pass'
import { signatureFirstLine } from '@/features/profile/signature-text'
import { fetchCosmetics, saveAppearance } from '../../api'
import { GrowthPageShell, GrowthReadState } from '../../page-shell'
import { errorMessage, useGrowthData } from '../../use-growth-data'
import './index.scss'

const slots = [
  {
    id: 'cardSkin',
    field: 'equippedCardSkin',
    label: '通行证卡面',
    heading: '等级卡面',
  },
  {
    id: 'avatarFrame',
    field: 'equippedAvatarFrame',
    label: '头像框',
    heading: '等级头像框',
  },
  { id: 'title', field: 'equippedTitle', label: '称号', heading: '等级称号' },
] as const

type Item = Awaited<ReturnType<typeof fetchCosmetics>>['items'][number]
function Specimen({
  item,
  nickname,
  avatarUrl,
}: {
  item: Item
  nickname: string
  avatarUrl: string | null
}) {
  const tier = item.unlockMode === 'TIER' ? item.requiredTier : null
  const level = tier === null ? '' : `LV.${tier} `
  const material =
    tier === null ? 'profile__pass--lv2 profile__pass--campus' : `profile__pass--lv${tier}`
  if (item.slot === 'avatarFrame') {
    return <CosmeticAvatar className="wardrobe__frame" avatarUrl={avatarUrl} frame={item.code} />
  }
  if (item.slot === 'title') {
    return (
      <View className="wardrobe__nameplate">
        <Text className="wardrobe__nickname">{nickname}</Text>
        <Text className={`wardrobe__badge ${material}`}>
          {tier !== null && tier >= 3 ? '✦ ' : ''}
          {level}
          {item.name}
        </Text>
      </View>
    )
  }
  return (
    <View className={`wardrobe__sample ${material}`}>
      <Image className="wardrobe__fish" src={BRAND.mark} mode="aspectFit" />
      <View className="wardrobe__chip" />
    </View>
  )
}

function Cosmetics({ userId }: { userId: string }) {
  const { data, setData, error, pending, reload, current } = useGrowthData(userId, fetchCosmetics)
  const { data: loadedProfile } = useGrowthData(userId, loadProfile)
  const { user: authUser } = useAuth()
  const [active, setActive] = useState<CosmeticSlot>('cardSkin')
  const [preview, setPreview] = useState<Partial<Record<CosmeticSlot, string>>>({})
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)

  function clearPreview(slot: CosmeticSlot) {
    setPreview((previous) => {
      const next = { ...previous }
      delete next[slot]
      return next
    })
  }

  async function equip(slot: CosmeticSlot, code: string | null) {
    if (!current() || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    try {
      const equipped = await saveAppearance({ [slot]: code })
      if (!current()) return
      setData((previous) => previous && { ...previous, equipped })
      clearPreview(slot)
      void Taro.showToast({
        title:
          code === null
            ? slot === 'cardSkin'
              ? '已恢复默认卡面'
              : '已跟随当前等级'
            : '已更换装扮',
        icon: 'none',
      })
    } catch (caught) {
      if (current())
        void Taro.showToast({ title: errorMessage(caught, '装扮切换失败，请重试'), icon: 'none' })
    } finally {
      inFlight.current = false
      if (current()) setSaving(false)
    }
  }

  if (!data || !authUser)
    return <GrowthReadState pending={pending} error={error} retry={() => void reload()} />
  const profile = loadedProfile?.user.id === userId ? loadedProfile : null
  const user = profile?.user ?? authUser
  const slot = slots.find((entry) => entry.id === active) ?? slots[0]
  const equipped = data.equipped[slot.field]
  const worn = equipped ?? (active === 'title' ? `title_lv${data.tier}` : null)
  const resetLabel =
    active === 'cardSkin'
      ? equipped === null
        ? '默认卡面'
        : '恢复默认'
      : equipped === null
        ? '正在跟随等级'
        : '跟随等级'
  const appearance = {
    ...data.equipped,
    equippedCardSkin: preview.cardSkin ?? data.equipped.equippedCardSkin,
    equippedAvatarFrame: preview.avatarFrame ?? data.equipped.equippedAvatarFrame,
    equippedTitle: preview.title ?? data.equipped.equippedTitle,
  }
  const pass = deriveCampusPass({
    verified: user.authStatus === 'VERIFIED',
    completedTransactions: profile?.stats.completedTransactions ?? null,
    growth: profile?.growth && { ...profile.growth, tier: data.tier, appearance },
  })
  const titleCode = appearance.equippedTitle ?? `title_lv${data.tier}`
  const previewPass = {
    ...pass,
    ...campusPassSkin(data.tier, appearance.equippedCardSkin),
    tier: data.tier,
    levelCode: `LV.${data.tier}` as const,
    hasStarPrefix: data.tier >= 3,
    title: data.items.find((item) => item.code === titleCode)?.name ?? pass.title,
  }
  const items = data.items.filter((item) => item.slot === active)
  const stats = [
    ['收藏', profile?.favoritesCount],
    ['足迹', profile?.historyCount],
    ['关注', profile?.followCount],
    ['愿望', profile?.stats.activeWishes],
  ] as const

  function tile(item: Item) {
    const selected = item.code === worn
    const inspecting = preview[active] === item.code && !selected
    const limited = item.unlockMode === 'GRANT'
    const name =
      item.slot === 'cardSkin' ? campusPassSkin(previewPass.tier, item.code).cardName : item.name
    const label = item.unlockMode === 'TIER' ? `LV.${item.requiredTier} ${name}` : name
    return (
      <View
        key={item.code}
        className={`wardrobe__tile wardrobe__tile--${active}${selected ? ' is-worn' : ''}${inspecting ? ' is-preview' : ''}${limited ? ' is-limited' : ''}`}
      >
        <View
          className="wardrobe__pick"
          aria-role="button"
          aria-label={`预览${label}`}
          onClick={() => {
            if (inFlight.current) return
            if (selected) clearPreview(active)
            else setPreview((previous) => ({ ...previous, [active]: item.code }))
          }}
        >
          <Specimen item={item} nickname={user.nickname} avatarUrl={user.avatarUrl} />
          {active !== 'title' && <Text className="wardrobe__caption">{label}</Text>}
          {(selected || !item.unlocked) && (
            <View className={`wardrobe__corner${selected ? ' is-check' : ''}`}>
              {selected ? (
                '✓'
              ) : (
                <Image className="wardrobe__lock" src={ICONS.lockFg} mode="aspectFit" />
              )}
            </View>
          )}
          {selected || !item.unlocked ? (
            <Text className={`wardrobe__state${selected ? ' is-check' : ''}`}>
              {selected ? '穿戴中' : '未解锁 · 可预览'}
            </Text>
          ) : null}
        </View>
        {inspecting && item.unlocked && (
          <Button
            className="growth-page__button wardrobe__wear"
            disabled={saving}
            onClick={() => void equip(active, item.code)}
          >
            穿戴
          </Button>
        )}
      </View>
    )
  }
  return (
    <>
      <Text className="wardrobe__heading">通行证预览</Text>
      <CampusPassCard
        user={user}
        pass={previewPass}
        equippedFrame={appearance.equippedAvatarFrame}
        sigText={signatureFirstLine(user.signature ?? '')}
      >
        {stats.map(([label, count]) => (
          <View className="profile__cell" key={label}>
            <Text className="profile__cell-num num">{count ?? '—'}</Text>
            <Text className="profile__cell-label">{label}</Text>
          </View>
        ))}
      </CampusPassCard>
      <View className="wardrobe__tabs">
        {slots.map((entry) => (
          <View
            key={entry.id}
            aria-role="button"
            aria-label={entry.label}
            className={`wardrobe__tab${entry.id === active ? ' is-active' : ''}`}
            onClick={() => setActive(entry.id)}
          >
            {entry.label}
          </View>
        ))}
      </View>
      <View className="wardrobe__section">
        <Text className="wardrobe__heading">{slot.heading}</Text>
        <Button
          className="growth-page__button wardrobe__follow"
          disabled={saving || (equipped === null && !preview[active])}
          onClick={() => {
            if (preview[active]) clearPreview(active)
            else void equip(active, null)
          }}
        >
          {preview[active] ? '取消预览' : resetLabel}
        </Button>
      </View>
      <View className="wardrobe__grid">
        {items.filter((item) => item.unlockMode === 'TIER').map(tile)}
      </View>
      {items.some((item) => item.unlockMode === 'GRANT') && (
        <>
          <Text className="wardrobe__heading">活动限定</Text>
          <View className="wardrobe__limited">
            {items.filter((item) => item.unlockMode === 'GRANT').map(tile)}
          </View>
        </>
      )}
    </>
  )
}

export default function CosmeticsPage() {
  return (
    <GrowthPageShell title="装扮馆" wardrobe>
      {(id) => <Cosmetics key={id} userId={id} />}
    </GrowthPageShell>
  )
}
