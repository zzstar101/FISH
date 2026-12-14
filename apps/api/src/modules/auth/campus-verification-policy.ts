import { ACCOUNT_DELETION_ROUTES } from '@fish/contracts/account-deletion/routes'
import { INVITATION_ROUTES } from '@fish/contracts/invitations/routes'

/**
 * 未完成校园认证用户的写操作拦截判据（Issue #797）。
 *
 * 与账号注销冷静期（`account-deletion/write-policy.ts`）同构：
 * 1. 读请求（GET / HEAD / OPTIONS）全部放行，保证浏览商品、看评论、看历史会话正常可用；
 * 2. 非安全写方法默认拒绝，仅白名单放行（账号认证/绑定/合规、历史会话已读与撤回、历史非交易态安全收尾）；
 * 3. 判据挂在 `requireAuth` 唯一咽喉，零额外 SQL 查询，新路由天然受控、不会漏挂。
 */
export const CAMPUS_VERIFICATION_REQUIRED_MESSAGE = '完成校园认证后即可使用该功能'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

type WriteRule = {
  methods?: readonly string[]
  path: string | RegExp
}

const ALLOWED_WRITE_RULES: readonly WriteRule[] = [
  // 校园认证自身 & 手机号绑定 & 扫码登录确认 & 接受好友邀请（新用户认证前可填码/链接绑定）
  { methods: ['POST'], path: '/auth/verification/code' },
  { methods: ['POST'], path: '/auth/verification/verify' },
  { methods: ['POST'], path: '/auth/phone/bind' },
  { methods: ['POST'], path: /^\/auth\/wechat\/scan\/ticket\/[^/]+\/confirm$/ },
  { methods: ['POST'], path: INVITATION_ROUTES.accept },

  // 账号注销冷静期 / 撤回、清理足迹、关闭广告、订阅消息授权、意见反馈
  { methods: ['POST', 'DELETE'], path: ACCOUNT_DELETION_ROUTES.status },
  { methods: ['DELETE'], path: '/me/view-history' },
  { methods: ['POST'], path: /^\/ads\/[^/]+\/dismiss$/ },
  { methods: ['POST'], path: '/me/subscribe-messages/grants' },
  { methods: ['POST'], path: '/feedback' },

  // 2.A：历史会话与通知只读状态推进 / 撤回自己的历史消息
  { methods: ['POST'], path: /^\/conversations\/[^/]+\/read$/ },
  { methods: ['POST'], path: /^\/conversations\/[^/]+\/messages\/[^/]+\/recall$/ },
  { methods: ['POST'], path: /^\/notifications\/[^/]+\/read$/ },

  // 历史非交易态数据安全收尾（下架 / 删不过审 / 关愿望 / 租赁归还 / 取消收藏·关注·拉黑）
  { methods: ['POST'], path: /^\/listings\/[^/]+\/offline$/ },
  { methods: ['DELETE'], path: /^\/listings\/[^/]+$/ },
  { methods: ['POST'], path: /^\/wishes\/[^/]+\/close$/ },
  {
    methods: ['POST'],
    path: /^\/rental-orders\/[^/]+\/handover\/return\/(?:start|confirm|evidence)$/,
  },
  { methods: ['DELETE'], path: /^\/listings\/[^/]+\/favorite$/ },
  { methods: ['DELETE'], path: /^\/users\/[^/]+\/follow$/ },
  { methods: ['DELETE'], path: /^\/users\/[^/]+\/block$/ },
]

function matchesRule(rule: WriteRule, method: string, path: string): boolean {
  if (rule.methods && !rule.methods.includes(method)) return false
  if (typeof rule.path === 'string') return rule.path === path
  return rule.path.test(path)
}

/**
 * 未完成校园认证（`authStatus === 'UNVERIFIED'`）时，该请求是否应被拒
 * （403 `CAMPUS_VERIFICATION_REQUIRED`）。
 */
export function isUnverifiedBlockedWrite(input: { method: string; path: string }): boolean {
  const method = input.method.toUpperCase()
  if (SAFE_METHODS.has(method)) return false

  // 管理后台路由交由 admin router 内部的 requireAdmin 守卫校验角色，避免提权管理员被学生邮箱锁死
  if (input.path === '/admin' || input.path.startsWith('/admin/')) return false

  return !ALLOWED_WRITE_RULES.some((rule) => matchesRule(rule, method, input.path))
}
