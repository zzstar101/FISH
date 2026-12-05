import Taro from '@tarojs/taro'

export const PUBLISH_SHEET_EVENT = 'fish:open-publish-sheet'

export type PublishSheetRequest = {
  handled: boolean
}

/** 校验当前页面实例是否应响应全局 `+` 弹窗请求（隔离后台重挂载的其它 Tab 页）。 */
export function shouldAcceptPublishSheet(input: {
  route?: string
  activeRoute?: string
  visible: boolean
}): boolean {
  const normalizedRoute = input.route?.replace(/^\//, '') ?? ''
  const normalizedActive = input.activeRoute?.replace(/^\//, '') ?? ''
  if (normalizedRoute && normalizedActive && normalizedActive !== normalizedRoute) {
    return false
  }
  return input.visible
}

/** 请求当前可见的 Tab 页打开「发布闲置 / 发布出租」双材质分流浮层。 */
export function requestPublishSheet(): boolean {
  const payload: PublishSheetRequest = { handled: false }
  Taro.eventCenter.trigger(PUBLISH_SHEET_EVENT, payload)
  return payload.handled
}
