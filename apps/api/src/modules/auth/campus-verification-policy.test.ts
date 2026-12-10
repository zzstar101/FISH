import { describe, expect, test } from 'bun:test'
import { isUnverifiedBlockedWrite } from './campus-verification-policy'

describe('isUnverifiedBlockedWrite (#797)', () => {
  test('读请求（GET / HEAD / OPTIONS）全部放行', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'get']) {
      expect(isUnverifiedBlockedWrite({ method, path: '/listings' })).toBe(false)
      expect(isUnverifiedBlockedWrite({ method, path: '/conversations' })).toBe(false)
      expect(isUnverifiedBlockedWrite({ method, path: '/conversations/cnv_123/messages' })).toBe(
        false,
      )
    }
  })

  test('认证自身、绑手机、注销、足迹清理、广告关闭、订阅授权与反馈放行', () => {
    const allowed: Array<{ method: string; path: string }> = [
      { method: 'POST', path: '/auth/verification/code' },
      { method: 'POST', path: '/auth/verification/verify' },
      { method: 'POST', path: '/auth/phone/bind' },
      { method: 'POST', path: '/auth/wechat/scan/ticket/tkt_1/confirm' },
      { method: 'POST', path: '/invites/accept' },
      { method: 'POST', path: '/me/account-deletion' },
      { method: 'DELETE', path: '/me/account-deletion' },
      { method: 'DELETE', path: '/me/view-history' },
      { method: 'POST', path: '/ads/ad_1/dismiss' },
      { method: 'POST', path: '/me/subscribe-messages/grants' },
      { method: 'POST', path: '/feedback' },
    ]
    for (const entry of allowed) {
      expect(isUnverifiedBlockedWrite(entry)).toBe(false)
    }
  })

  test('2.A 历史会话已读/撤回、通知已读与历史非交易态收尾放行', () => {
    const allowed: Array<{ method: string; path: string }> = [
      { method: 'POST', path: '/conversations/cnv_1/read' },
      { method: 'POST', path: '/conversations/cnv_1/messages/msg_1/recall' },
      { method: 'POST', path: '/notifications/ntf_1/read' },
      { method: 'POST', path: '/listings/lst_1/offline' },
      { method: 'DELETE', path: '/listings/lst_1' },
      { method: 'POST', path: '/wishes/wsh_1/close' },
      { method: 'POST', path: '/rental-orders/ord_1/handover/return/start' },
      { method: 'POST', path: '/rental-orders/ord_1/handover/return/confirm' },
      { method: 'POST', path: '/rental-orders/ord_1/handover/return/evidence' },
      { method: 'DELETE', path: '/listings/lst_1/favorite' },
      { method: 'DELETE', path: '/users/usr_1/follow' },
      { method: 'DELETE', path: '/users/usr_1/block' },
    ]
    for (const entry of allowed) {
      expect(isUnverifiedBlockedWrite(entry)).toBe(false)
    }
  })

  test('交流、留言、发布、交易（含确认/取消）、举报与社交互动全部拦截', () => {
    const blocked: Array<{ method: string; path: string }> = [
      { method: 'POST', path: '/conversations' },
      { method: 'POST', path: '/conversations/cnv_1/messages' },
      { method: 'POST', path: '/conversations/cnv_1/media/presign' },
      { method: 'POST', path: '/conversations/cnv_1/media' },
      { method: 'POST', path: '/listings/lst_1/comments' },
      { method: 'POST', path: '/comments/cmt_1/replies' },
      { method: 'DELETE', path: '/comments/cmt_1' },
      { method: 'POST', path: '/listings' },
      { method: 'PATCH', path: '/listings/lst_1' },
      { method: 'POST', path: '/listings/lst_1/online' },
      { method: 'POST', path: '/listings/lst_1/relist' },
      { method: 'POST', path: '/wishes' },
      { method: 'PATCH', path: '/wishes/wsh_1' },
      { method: 'POST', path: '/wishes/wsh_1/fulfill' },
      { method: 'POST', path: '/transactions/proposals' },
      { method: 'POST', path: '/transactions/proposals/reject' },
      { method: 'POST', path: '/transactions' },
      { method: 'POST', path: '/transactions/tx_1/confirm' },
      { method: 'POST', path: '/transactions/tx_1/cancel' },
      { method: 'POST', path: '/transactions/tx_1/meetup-token' },
      { method: 'POST', path: '/transactions/tx_1/review' },
      { method: 'POST', path: '/listings/lst_1/favorite' },
      { method: 'POST', path: '/users/usr_1/follow' },
      { method: 'POST', path: '/users/usr_1/block' },
      { method: 'POST', path: '/reports' },
      { method: 'PATCH', path: '/profile' },
      { method: 'POST', path: '/uploads/presign' },
      { method: 'POST', path: '/ai/polish-candidates' },
      { method: 'POST', path: '/growth/checkin' },
      { method: 'POST', path: '/rentals' },
      { method: 'POST', path: '/rentals/lst_1/orders' },
      { method: 'POST', path: '/disputes' },
      { method: 'POST', path: '/rental-disputes' },
    ]
    for (const entry of blocked) {
      expect(isUnverifiedBlockedWrite(entry)).toBe(true)
    }
  })

  test('管理后台路径不在此层拦截（由 admin router 的 requireAdmin 守卫控制）', () => {
    expect(isUnverifiedBlockedWrite({ method: 'POST', path: '/admin/listings/lst_1/delist' })).toBe(
      false,
    )
  })
})
