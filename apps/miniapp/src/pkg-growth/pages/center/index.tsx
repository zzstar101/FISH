import { COSMETIC_CATALOG } from '@fish/contracts/growth/cosmetics'
import { Button, Image, Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { CAMPUS_ASSETS } from '@/assets/page-illustrations/campus'
import UserAvatar from '@/components/user-avatar'
import { useAuth } from '@/features/auth/store'
import { creditLabel } from '@/features/growth/presentation'
import { GROWTH_PAGES } from '@/features/growth/routes'
import { campusPassSkin } from '@/features/profile/campus-pass'
import { checkIn, fetchGrowth } from '../../api'
import { GrowthPageShell, GrowthReadState } from '../../page-shell'
import { errorMessage, useGrowthData } from '../../use-growth-data'
import {
  checkinWeek,
  currentCheckinReceipt,
  millisecondsUntilNextCheckinDay,
  type SavedCheckin,
  shanghaiCheckinDay,
} from './checkin-week'
import '@/components/campus-pass-card/index.scss'

async function fetchCheckinOverview() {
  const day = shanghaiCheckinDay(Date.now())
  const overview = await fetchGrowth()
  return { day, overview }
}

function Center({ userId }: { userId: string }) {
  const {
    data: snapshot,
    error,
    pending,
    reload,
    current,
  } = useGrowthData(userId, fetchCheckinOverview)
  const data = snapshot?.overview ?? null
  const [today, setToday] = useState(() => shanghaiCheckinDay(Date.now()))
  const { user: authUser } = useAuth()
  const dataRef = useRef(data)
  dataRef.current = data
  const [saved, setSaved] = useState<SavedCheckin | null>(null)
  const receipt = currentCheckinReceipt(saved, data, Date.now())
  const hidden = useRef(false)
  useDidHide(() => {
    hidden.current = true
  })
  useDidShow(() => {
    setToday(shanghaiCheckinDay(Date.now()))
    if (!hidden.current) return
    hidden.current = false
    void reload()
  })
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      timer = setTimeout(
        () => {
          setToday(shanghaiCheckinDay(Date.now()))
          if (!hidden.current) void reload()
          schedule()
          // Recheck while visible in case the device clock crossed midnight before the database.
        },
        Math.min(millisecondsUntilNextCheckinDay(Date.now()), 60_000),
      )
    }
    schedule()
    return () => clearTimeout(timer)
  }, [reload])
  const [checking, setChecking] = useState(false)
  const checkRunning = useRef(false)
  const navRunning = useRef(false)

  async function submit() {
    if (!dataRef.current || checkRunning.current || !current()) return
    const day = shanghaiCheckinDay(Date.now())
    checkRunning.current = true
    setChecking(true)
    try {
      const result = await checkIn()
      if (!current()) return
      if (dataRef.current) setSaved({ basedOn: dataRef.current, receipt: result, day })
      void Taro.showToast({
        title: result.alreadyCheckedIn
          ? '今日已签到'
          : result.leveledUp
            ? `签到成功 · +${result.awardedExp + result.streakBonusExp} EXP · 升至 LV.${result.tier}`
            : `签到成功 · +${result.awardedExp + result.streakBonusExp} EXP`,
        icon: 'none',
      })
      await reload()
    } catch (caught) {
      if (current())
        void Taro.showToast({ title: errorMessage(caught, '签到失败，请重试'), icon: 'none' })
    } finally {
      checkRunning.current = false
      if (current()) setChecking(false)
    }
  }

  if (!data) return <GrowthReadState pending={pending} error={error} retry={() => void reload()} />
  const freshCheckin = snapshot?.day === today ? data.checkin : null
  const checked = Boolean(freshCheckin?.checkedInToday) || receipt !== null
  const { totalExp, tier } = receipt?.progress ? receipt : data
  const { progressPercent, lockedByVerification, nextTierMinExp } = receipt?.progress ?? data
  const open = (url: string) => {
    if (navRunning.current) return
    navRunning.current = true
    void Taro.navigateTo({ url })
      .catch(() => {
        void Taro.showToast({ title: '页面打开失败，请重试', icon: 'none' })
      })
      .finally(() => {
        navRunning.current = false
      })
  }
  const streak = receipt?.streakDays ?? data.checkin.streakDays
  const equippedTitle = COSMETIC_CATALOG.find(
    (item) => item.code === data.appearance.equippedTitle && item.slot === 'title',
  )
  const { cardName, skinTier, commemorativeSkin } = campusPassSkin(
    tier,
    data.appearance.equippedCardSkin,
  )
  const tierNames = ['小鱼苗', '冒泡鱼', '跃浪鱼', '珊瑚鲸', '鎏金鲲', '星海龙鱼']
  const tierThresholds = ['未认证', '校园认证', '250 EXP', '600 EXP', '1300 EXP', '2500 EXP']

  return (
    <>
      <View
        className={`growth-page__crest profile__pass--lv${skinTier}${commemorativeSkin ? ' profile__pass--campus' : ''}`}
      >
        <Image src={CAMPUS_ASSETS.crest} className="growth-page__crest-image" mode="aspectFit" />
        <UserAvatar
          className="growth-page__avatar"
          src={authUser?.avatarUrl ?? null}
          frame={data.appearance.equippedAvatarFrame ?? `frame_lv${tier}`}
          frameSize="full"
        />
        <Text className="growth-page__eyebrow">校园通行证 · LV.{tier}</Text>
        <Text className="growth-page__appearance">
          {equippedTitle?.name ?? tierNames[tier - 1]} · {cardName}
        </Text>
        <Text className="growth-page__exp">
          <Text className="num">{totalExp}</Text> EXP
        </Text>
        <View className="growth-page__progress">
          <View className="growth-page__fill" style={{ width: `${progressPercent}%` }} />
        </View>
        <Text className="growth-page__crest-caption">
          {lockedByVerification
            ? '认证后解锁进阶 · +100 EXP'
            : nextTierMinExp === null
              ? '已达最高阶'
              : `下一阶 · ${nextTierMinExp} EXP`}
        </Text>
        {lockedByVerification ? (
          <Button
            className="growth-page__button growth-page__button--quiet"
            onClick={() => open('/pkg-auth/pages/verify/index')}
          >
            去校园认证
          </Button>
        ) : null}
      </View>

      <View className="growth-page__panel">
        <View className="growth-page__line">
          <View className="growth-page__stack">
            <Text className="growth-page__heading">每日签到</Text>
            <Text className="growth-page__hint">连续 {streak} 天</Text>
          </View>
          <Button
            className="growth-page__button"
            disabled={checking || checked}
            onClick={() => void submit()}
          >
            {checking
              ? '签到中…'
              : checked
                ? '今日已签到'
                : freshCheckin
                  ? `签到 +${freshCheckin.todayRewardExp} EXP`
                  : '签到'}
          </Button>
        </View>
        <View className="growth-page__week">
          {freshCheckin
            ? checkinWeek(streak, checked).map(({ day, complete, bonus, label }) => (
                <View
                  className={`growth-page__day${complete ? ' is-complete' : ''}${bonus ? ' is-bonus' : ''}`}
                  key={day}
                >
                  <Text className="growth-page__day-dot">{complete ? '✓' : day}</Text>
                  <Text className="growth-page__day-label">{label}</Text>
                </View>
              ))
            : null}
        </View>
      </View>

      <View className="growth-page__panel">
        <Text className="growth-page__heading">{creditLabel[data.credit.level]}</Text>
        {!data.credit.sampleSufficient ? (
          <Text className="growth-page__hint">完成 3 笔交易后解锁完整信用参考</Text>
        ) : null}
        <View className="growth-page__stats">
          <View className="growth-page__stack">
            <Text className="growth-page__stat num">
              {data.credit.fulfillmentRate === null ? '—' : `${data.credit.fulfillmentRate}%`}
            </Text>
            <Text className="growth-page__hint">履约率</Text>
          </View>
          <View className="growth-page__stack">
            <Text className="growth-page__stat num">
              {data.credit.goodRate === null ? '—' : `${data.credit.goodRate}%`}
            </Text>
            <Text className="growth-page__hint">好评率</Text>
          </View>
          <View className="growth-page__stack">
            <Text className="growth-page__stat num">{data.credit.completedCount}</Text>
            <Text className="growth-page__hint">已履约</Text>
          </View>
        </View>
      </View>

      <View className="growth-page__panel">
        <Text className="growth-page__heading">通行证成长图鉴</Text>
        {[1, 2, 3, 4, 5, 6].map((level) => (
          <View className={`growth-page__record${level === tier ? ' is-current' : ''}`} key={level}>
            <Text className="growth-page__record-title">
              LV.{level} · {tierNames[level - 1]}
            </Text>
            <Text className="growth-page__hint">{tierThresholds[level - 1]}</Text>
          </View>
        ))}
        <Text className="growth-page__hint">
          {data.featuredSeller
            ? '已达到名仕严选资格'
            : 'LV.5 及以上、信用达到高信誉或信用优秀且当前无账号限制，可获得名仕严选资格。'}
        </Text>
      </View>

      <View className="growth-page__actions">
        <Button
          className="growth-page__button growth-page__button--quiet"
          onClick={() => open(GROWTH_PAGES.ledger)}
        >
          EXP 账本
        </Button>
        <Button
          className="growth-page__button growth-page__button--quiet"
          onClick={() => open(GROWTH_PAGES.cosmetics)}
        >
          装扮馆
        </Button>
      </View>
      {error ? (
        <GrowthReadState pending={pending} error={error} retry={() => void reload()} />
      ) : null}
    </>
  )
}

export default function CenterPage() {
  return (
    <GrowthPageShell title="成长中心">{(id) => <Center key={id} userId={id} />}</GrowthPageShell>
  )
}
