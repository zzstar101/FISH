import { Input, Text, View } from '@tarojs/components'
import { MEETUP_CODE_LEN } from '@/features/transaction/meetup-code'
import './index.scss'

const slots = Array.from({ length: MEETUP_CODE_LEN }, (_, index) => ({
  id: `code-${index}`,
  index,
}))

type Props = {
  value: string
  error: boolean
  focus?: boolean
  onInput: (value: string) => void
}

export default function TradeCodeInput({ value, error, focus = false, onInput }: Props) {
  return (
    <View className="trade-code-input">
      {slots.map(({ index, id }) => (
        <View
          key={id}
          className={`trade-code-input__cell${error ? ' is-bad' : value.length === index ? ' is-next' : ''}`}
        >
          <Text className="num">{value[index] ?? ''}</Text>
        </View>
      ))}
      <Input
        className="trade-code-input__field"
        type="number"
        maxlength={MEETUP_CODE_LEN}
        focus={focus}
        value={value}
        cursorSpacing={100}
        aria-label="卖家出示的六位交易码"
        onInput={(event) => onInput(event.detail.value)}
      />
    </View>
  )
}
