import { Alert, AlertDescription, AlertTitle } from '@fish/ui/alert'
import { Button } from '@fish/ui/button'
import { Link } from '@tanstack/react-router'
import { ShieldCheck } from 'lucide-react'

/**
 * 「需要校园认证」内联引导（#797）。
 * 引导未认证用户前往 `/verify` 完成广应科校园邮箱认证。
 */
export function CampusVerifyNotice({
  actionLabel = '使用该功能',
  className,
}: {
  actionLabel?: string
  className?: string
}) {
  return (
    <Alert className={className}>
      <ShieldCheck />
      <AlertTitle>需要完成校园认证</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        <span>完成广应科校园邮箱认证后即可{actionLabel}，目前可继续浏览校内商品。</span>
        <Button asChild size="sm" variant="outline">
          <Link to="/verify">去校园认证</Link>
        </Button>
      </AlertDescription>
    </Alert>
  )
}
