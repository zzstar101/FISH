/**
 * 邀请好友域路由常量（根级路径，Web 端由 Vite / Caddy 代理去 `/api` 前缀）。
 */
export const INVITATION_ROUTES = {
  /** GET：匿名预览邀请码对应的邀请人公开信息（邀请链接落地页使用）。 */
  resolve: (code: string) => `/invites/resolve/${code}`,
  /** POST：填写邀请码或通过链接登录后绑定邀请关系（未认证新用户白名单放行）。 */
  accept: '/invites/accept',
  /** GET：获取我的邀请码、分享链接、邀请统计与「谁邀请了我」。 */
  mySummary: '/me/invite',
  /** GET：分页查看我邀请的好友列表。 */
  myRecords: '/me/invite/records',
} as const
