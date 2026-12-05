import { Button, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { type ReactNode, useMemo } from 'react'
import AuthRequired from '@/components/auth-required'
import NavBar from '@/components/nav-bar'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { goBackOrTab } from '@/lib/nav-back'
import { readNavMetrics } from '@/lib/nav-metrics'
import './page.scss'

function backToProfile() {
  void goBackOrTab('/pages/profile/index').catch(() => {
    void Taro.showToast({ title: '返回失败，请重试', icon: 'none' })
  })
}

export function GrowthPageShell({
  title,
  children,
  wardrobe = false,
}: {
  wardrobe?: boolean
  title: string
  children: (userId: string) => ReactNode
}) {
  const status = useAuthGuard()
  const { user } = useAuth()
  const navHeight = useMemo(() => readNavMetrics().totalHeight, [])
  if (status !== 'authed' || !user) return <AuthRequired restoring={status === 'unknown'} />
  return (
    <View className={wardrobe ? 'growth-page wardrobe' : 'growth-page'}>
      <NavBar
        fixed
        glass={!wardrobe}
        titleAlign={wardrobe ? 'center' : 'start'}
        title={title}
        onBack={backToProfile}
      />
      <View className="growth-page__body" style={{ paddingTop: `${navHeight + 12}px` }}>
        {children(user.id)}
      </View>
    </View>
  )
}

export function GrowthReadState({
  error,
  pending,
  retry,
}: {
  error: string | null
  pending: boolean
  retry: () => void
}) {
  return (
    <View className="growth-page__panel growth-page__state" aria-role="status">
      <Text>{pending ? '正在加载…' : error}</Text>
      {pending ? null : (
        <Button className="growth-page__button growth-page__button--quiet" onClick={retry}>
          重试
        </Button>
      )}
    </View>
  )
}
