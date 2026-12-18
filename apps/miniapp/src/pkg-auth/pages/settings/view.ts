import { NOTIFY_KEYS, type NotifyKey, type NotifyPrefs } from '@/features/settings/preferences'

export const NOTIFY_LABELS: Record<NotifyKey, string> = {
  notifyChat: '新消息',
  notifyWish: '许愿命中',
  notifyDeal: '交易提醒',
  notifyNews: '活动与公告',
}

export function notificationControls(prefs: NotifyPrefs) {
  const count = NOTIFY_KEYS.filter((key) => prefs[key]).length
  const patch: Partial<NotifyPrefs> = {}
  for (const key of NOTIFY_KEYS) patch[key] = count === 0
  return {
    summary: count ? `已开启 ${count} 项` : '已关闭',
    action: count ? '全部关闭' : '全部开启',
    patch,
  }
}
