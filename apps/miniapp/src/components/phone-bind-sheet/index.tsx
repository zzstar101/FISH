/**
 * 手机号绑定与隐私保护指引同意底部弹层（#514，出物页 / 许愿页 / 设置页共用）。
 *
 * 只负责画：授权回调、隐私同意状态机与绑定编排都在 `@/features/auth/use-phone-bind`，
 * 由页面把 `phoneBind` 透传进来 —— 那个 hook 依赖页面生命周期，必须在页面组件里调用。
 *
 * 关键微信约束：
 * - 未同意《用户隐私保护指引》时，必须经原生 `<Button openType="agreePrivacyAuthorization">`
 *   让用户显式点击同意，并提供可打开官方指引页（`openPrivacyContract`）的入口；
 * - 同意后再点原生 `<Button openType="getPhoneNumber">` 拿一次性 code，自绘 `View` 拿不到 code。
 */
import { Button, Text, View } from '@tarojs/components'
import type { PhoneBind } from '@/features/auth/use-phone-bind'
import './index.scss'

function PrivacyConsentBody({ phoneBind }: { phoneBind: PhoneBind }) {
  return (
    <>
      <Text className="pbs__title">用户隐私保护提示</Text>
      <Text className="pbs__text">
        绑定手机号前，请先阅读并同意
        <Text className="pbs__link" onClick={phoneBind.openPrivacyGuide}>
          {phoneBind.privacyContractName}
        </Text>
        。同意后即可继续通过微信授权绑定手机号。
      </Text>
      <View className="pbs__acts">
        <View className="pbs__cancel" onClick={phoneBind.declinePrivacy}>
          <Text>暂不同意</Text>
        </View>
        <Button
          id="fish-phone-privacy-agree"
          key="privacy-agree"
          className="pbs__ok"
          openType="agreePrivacyAuthorization"
          onAgreePrivacyAuthorization={phoneBind.onAgreePrivacy}
        >
          同意并继续
        </Button>
      </View>
    </>
  )
}

type PhoneBindSheetProps = {
  open: boolean
  phoneBind: PhoneBind
  onClose: () => void
}

/** 发布前绑定手机号弹层（出物页 / 许愿页）：未同意隐私时原地切到隐私同意步，避免双层弹窗叠层。 */
export default function PhoneBindSheet({ open, phoneBind, onClose }: PhoneBindSheetProps) {
  if (!open) return null
  const close = () => {
    if (phoneBind.binding) return
    phoneBind.closePrivacySheet()
    onClose()
  }
  return (
    <>
      <View className="pbs__scrim" onClick={close} />
      <View className="pbs">
        {phoneBind.privacyStep === 'consent' ? (
          <PrivacyConsentBody phoneBind={phoneBind} />
        ) : (
          <>
            <Text className="pbs__title">发布前需绑定手机号</Text>
            <Text className="pbs__text">
              为保障交易安全，发布前需要先绑定手机号。点下方按钮通过微信授权即可完成，绑定后再点一次发布。
            </Text>
            <View className="pbs__acts">
              <View className="pbs__cancel" onClick={close}>
                <Text>暂不绑定</Text>
              </View>
              {phoneBind.needPrivacyAuth ? (
                <Button
                  key="phone-privacy-gate"
                  className={`pbs__ok${phoneBind.binding ? ' is-off' : ''}`}
                  disabled={phoneBind.binding}
                  onClick={phoneBind.openPrivacyConsent}
                >
                  {phoneBind.binding ? '绑定中…' : '绑定手机号'}
                </Button>
              ) : (
                <Button
                  key="phone-auth-direct"
                  className={`pbs__ok${phoneBind.binding ? ' is-off' : ''}`}
                  openType="getPhoneNumber"
                  disabled={phoneBind.binding}
                  onGetPhoneNumber={phoneBind.onGetPhoneNumber}
                >
                  {phoneBind.binding ? '绑定中…' : '绑定手机号'}
                </Button>
              )}
            </View>
          </>
        )}
      </View>
    </>
  )
}

type PhonePrivacySheetProps = {
  phoneBind: PhoneBind
}

/**
 * 独立隐私同意 + 续绑弹层（设置页使用）：
 * 1. `consent`：展示官方《用户隐私保护指引》链接 + 原生 `agreePrivacyAuthorization` 按钮；
 * 2. `ready-to-bind`：同意后停留在同一弹层提供原生 `getPhoneNumber` 按钮，拇指原地即可完成绑定。
 */
export function PhonePrivacySheet({ phoneBind }: PhonePrivacySheetProps) {
  if (phoneBind.privacyStep === 'closed') return null
  return (
    <>
      <View className="pbs__scrim" onClick={phoneBind.closePrivacySheet} />
      <View className="pbs">
        {phoneBind.privacyStep === 'consent' ? (
          <PrivacyConsentBody phoneBind={phoneBind} />
        ) : (
          <>
            <Text className="pbs__title">继续绑定手机号</Text>
            <Text className="pbs__text">
              已同意隐私保护指引，点击下方按钮通过微信授权即可完成手机号绑定。
            </Text>
            <View className="pbs__acts">
              <View className="pbs__cancel" onClick={phoneBind.closePrivacySheet}>
                <Text>暂不绑定</Text>
              </View>
              <Button
                key="phone-auth-confirm"
                className={`pbs__ok${phoneBind.binding ? ' is-off' : ''}`}
                openType="getPhoneNumber"
                disabled={phoneBind.binding}
                onGetPhoneNumber={phoneBind.onGetPhoneNumber}
              >
                {phoneBind.binding ? '绑定中…' : '授权绑定手机号'}
              </Button>
            </View>
          </>
        )}
      </View>
    </>
  )
}
