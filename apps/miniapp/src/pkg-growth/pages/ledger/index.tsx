import type { GrowthLedgerResponse } from '@fish/contracts/growth/schema'
import { Button, Text, View } from '@tarojs/components'
import { useRef, useState } from 'react'
import { fetchLedger } from '../../api'
import { GrowthPageShell, GrowthReadState } from '../../page-shell'
import { errorMessage, useGrowthData } from '../../use-growth-data'
import { groupLedgerByDay } from './group-ledger'

const reasons: Record<GrowthLedgerResponse['items'][number]['sourceType'], string> = {
  CAMPUS_VERIFY: '校园认证',
  TX_COMPLETED: '买卖成交',
  RENTAL_COMPLETED: '租赁归还',
  TX_REVIEW_CREATED: '交易评价',
  DAILY_CHECKIN: '每日签到',
  CHECKIN_STREAK_BONUS: '连续签到奖励',
  ADMIN_ADJUST: '成长经验调整',
  BACKFILL: '存量成长经验',
}
function shanghaiTime(value: string) {
  const utc = new Date(value.replace(/(\.\d{3})\d+(?=Z$)/, '$1')).getTime()
  if (Number.isNaN(utc)) return '-- --:--'
  return new Date(utc + 8 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ')
}

function Ledger({ userId }: { userId: string }) {
  const { data, setData, error, pending, reload, current } = useGrowthData(userId, fetchLedger)
  const [paging, setPaging] = useState(false)
  const [pagingError, setPagingError] = useState<string | null>(null)
  const inFlight = useRef(false)

  async function loadMore() {
    const cursor = data?.nextCursor
    if (!cursor || inFlight.current || !current()) return
    inFlight.current = true
    setPaging(true)
    setPagingError(null)
    try {
      const page = await fetchLedger(cursor)
      if (current())
        setData(
          (currentPage) =>
            currentPage && {
              items: [...currentPage.items, ...page.items],
              nextCursor: page.nextCursor,
            },
        )
    } catch (caught) {
      if (current()) setPagingError(errorMessage(caught, '下一页加载失败'))
    } finally {
      inFlight.current = false
      if (current()) setPaging(false)
    }
  }

  if (!data) return <GrowthReadState pending={pending} error={error} retry={() => void reload()} />
  if (!data.items.length)
    return (
      <View className="growth-page__panel growth-page__state">
        <Text>暂时没有 EXP 记录</Text>
      </View>
    )

  const groups = groupLedgerByDay(data.items)

  return (
    <>
      {groups.map((group) => (
        <View className="growth-page__panel growth-page__ledger-day" key={group.day}>
          <Text className="growth-page__ledger-date">{group.label}</Text>
          <View className="growth-page__ledger-list">
            {group.items.map((item) => (
              <View className="growth-page__record" key={item.id}>
                <View
                  className={`growth-page__ledger-dot growth-page__ledger-dot--${item.sourceType.toLowerCase()}`}
                />
                <View className="growth-page__stack growth-page__ledger-main">
                  <Text
                    className={`growth-page__ledger-source growth-page__ledger-source--${item.sourceType.toLowerCase()}`}
                  >
                    {reasons[item.sourceType]}
                  </Text>
                  <Text className="growth-page__hint">
                    {shanghaiTime(item.createdAt).slice(11)}
                  </Text>
                </View>
                <View className="growth-page__stack growth-page__stack--right">
                  <Text
                    className={`growth-page__record-title num${item.deltaExp > 0 ? ' growth-page__gain' : ''}`}
                  >
                    {item.deltaExp > 0 ? '+' : ''}
                    {item.deltaExp} EXP
                  </Text>
                  <Text className="growth-page__hint">余额 {item.balanceAfter}</Text>
                </View>
              </View>
            ))}
          </View>
        </View>
      ))}
      {data.nextCursor ? (
        <Button
          className="growth-page__button growth-page__button--quiet"
          disabled={paging}
          onClick={() => void loadMore()}
        >
          {paging ? '正在加载…' : pagingError ? '重试加载' : '加载更多'}
        </Button>
      ) : (
        <Text className="growth-page__end">已显示全部记录</Text>
      )}
      {pagingError ? (
        <Text aria-role="status" className="growth-page__end">
          {pagingError}
        </Text>
      ) : null}
    </>
  )
}

export default function LedgerPage() {
  return (
    <GrowthPageShell title="EXP 账本">{(id) => <Ledger key={id} userId={id} />}</GrowthPageShell>
  )
}
