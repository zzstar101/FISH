import { Image, Text, View } from '@tarojs/components'
import { ICONS } from '@/assets/lib-icons'
import TradeCodeInput from '@/components/trade-code-input'

type Props = {
  title: string
  amount: string
  code: string | null
  error: string
  canSubmit: boolean
  onScan: () => void
  onChange: (value: string | null) => void
  onSubmit: () => void
}

export default function BuyerVerification({
  title,
  amount,
  code,
  error,
  canSubmit,
  onScan,
  onChange,
  onSubmit,
}: Props) {
  const close = () => onChange(null)
  return (
    <>
      <View className="meetup__codecard meetup__buyer">
        <View className="meetup__scan" onClick={onScan}>
          <Image className="meetup__scan-icon" src={ICONS.scanBrand} mode="aspectFit" />
          <Text>扫卖家交易码</Text>
        </View>
        {code === null && error ? <Text className="meetup__err-tx">{error}</Text> : null}
        <View className="meetup__manual-link" onClick={() => onChange('')}>
          <Text>手动输入交易码</Text>
          <Image className="meetup__chevron" src={ICONS.chevronRightMuted} mode="aspectFit" />
        </View>
      </View>
      {code !== null ? (
        <>
          <View className="meetup__scrim" catchMove onClick={close} />
          <View className="meetup__sheet">
            <View className="meetup__close" onClick={close} aria-label="关闭">
              <Image className="meetup__icon" src={ICONS.closeFg} mode="aspectFit" />
            </View>
            <Text className="meetup__ticket-title">输入交易码</Text>
            <View className="meetup__summary">
              <Text className="meetup__summary-title">{title}</Text>
              <Text className="meetup__summary-amount">{amount}</Text>
            </View>
            <Text className="meetup__instruction">验货付款后，输入卖家出示的 6 位交易码</Text>
            <TradeCodeInput focus value={code} error={Boolean(error)} onInput={onChange} />
            {error ? <Text className="meetup__err-tx">{error}</Text> : null}
            <View
              className={`meetup__manual meetup__btn--main${canSubmit ? '' : ' is-off'}`}
              onClick={onSubmit}
            >
              <Text>验证并确认收货</Text>
            </View>
          </View>
        </>
      ) : null}
    </>
  )
}
