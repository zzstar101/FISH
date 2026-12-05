import { useAuthGuard } from '@/features/auth/guard'
import RentalPublishForm from '@/features/rental/publish'
import { useRentalPublishForm } from '@/features/rental/publish/use-form'

/**
 * 独立「出租发布」页。
 *
 * 表单本身在 `features/rental/publish`，出物页的「出租」分段复用同一个组件与控制器；
 * 这里只保留独立页的登录守卫和页面壳。
 */
export default function RentalPublishPage() {
  const guard = useAuthGuard()
  const form = useRentalPublishForm()

  // 登录态未知时先不渲染（guard 会在 anonymous 时跳登录页）。
  if (guard === 'unknown') return null

  return <RentalPublishForm form={form} />
}
