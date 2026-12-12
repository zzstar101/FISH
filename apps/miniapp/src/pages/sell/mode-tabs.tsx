import { Text, View } from '@tarojs/components'
import type { SellMode } from './mode'

type SellModeTabsProps = {
  value: SellMode
  locked: boolean
  onChange: (mode: SellMode) => void
}

export default function SellModeTabs({ value, locked, onChange }: SellModeTabsProps) {
  return (
    <View className={`sell__mode${locked ? ' is-locked' : ''}`}>
      <View
        aria-role="tab"
        aria-selected={value === 'sell'}
        className={`sell__mode-item${value === 'sell' ? ' is-on' : ''}`}
        onClick={() => {
          if (!locked) onChange('sell')
        }}
      >
        <Text>出售</Text>
      </View>
      <View
        aria-role="tab"
        aria-selected={value === 'rent'}
        className={`sell__mode-item${value === 'rent' ? ' is-on' : ''}`}
        onClick={() => {
          if (!locked) onChange('rent')
        }}
      >
        <Text>出租</Text>
      </View>
    </View>
  )
}
