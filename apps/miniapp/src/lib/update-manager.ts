import { CLIENT_UPGRADE_REQUIRED_MESSAGE } from '@fish/contracts/system/client'
import Taro from '@tarojs/taro'

type UpdateManagerLike = {
  onUpdateReady(callback: () => void): void
  onUpdateFailed?(callback: () => void): void
  applyUpdate(): void
}

let started = false
let modalOpen = false
let readyManager: UpdateManagerLike | null = null

function openUpdateModal(
  title: string,
  content: string,
  options: { showCancel: boolean; confirmText: string; onConfirm?: () => void },
): void {
  if (modalOpen) return
  if (typeof Taro.showModal !== 'function') return
  modalOpen = true
  try {
    void Promise.resolve(
      Taro.showModal({
        title,
        content,
        showCancel: options.showCancel,
        confirmText: options.confirmText,
        cancelText: '稍后再说',
        success: (res) => {
          modalOpen = false
          if (res.confirm) options.onConfirm?.()
        },
        fail: () => {
          modalOpen = false
        },
      }),
    ).catch(() => {
      modalOpen = false
    })
  } catch {
    modalOpen = false
  }
}

/**
 * 监听微信小程序后台新版本下载完成事件（幂等注册）。
 *
 * 正式版过审发布后，微信客户端会异步拉取新包；默认要等用户彻底杀掉小程序重新打开才会生效，
 * 容易导致旧版正式包残留数天。这里在 `onUpdateReady` 触发时弹窗引导立即 `applyUpdate()`，
 * 把旧包长尾期压到几小时内。
 */
export function startMiniappUpdateCheck(): void {
  if (started) return
  started = true
  if (typeof Taro.getUpdateManager !== 'function') return

  let manager: UpdateManagerLike | null = null
  try {
    manager = Taro.getUpdateManager()
  } catch {
    return
  }
  if (!manager || typeof manager.onUpdateReady !== 'function') return

  manager.onUpdateReady(() => {
    readyManager = manager
    openUpdateModal('发现新版本', '新版本已准备好，是否立即重启更新？', {
      showCancel: true,
      confirmText: '立即更新',
      onConfirm: () => {
        try {
          manager.applyUpdate()
        } catch {
          // 宿主不支持或重启被取消时不抛出未捕获异常
        }
      },
    })
  })

  manager.onUpdateFailed?.(() => {
    // 静默忽略弱网下载失败，下次冷启动微信会自动重试
  })
}

/**
 * 收到服务端 `426 CLIENT_UPGRADE_REQUIRED` 时弹出防重入的升级引导弹窗。
 * 若后台新包已经下载就绪，点击确认可直接重启应用新版本；否则引导用户退出重进。
 */
export function promptClientUpgradeRequired(message?: string): void {
  const manager = readyManager
  const content = message?.trim() || CLIENT_UPGRADE_REQUIRED_MESSAGE
  if (manager) {
    openUpdateModal('需要更新版本', content, {
      showCancel: false,
      confirmText: '立即更新',
      onConfirm: () => {
        try {
          manager.applyUpdate()
        } catch {
          // 忽略宿主异常
        }
      },
    })
    return
  }

  openUpdateModal('需要更新版本', content, {
    showCancel: false,
    confirmText: '我知道了',
  })
}

/** 仅供单测重置模块状态。 */
export function resetUpdateManagerForTests(): void {
  started = false
  modalOpen = false
  readyManager = null
}
