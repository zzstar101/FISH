import { Image, Text, Textarea, View } from '@tarojs/components'
import { useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import './index.scss'

type CaseFieldsProps<Key extends string> = {
  label: string
  choices: readonly { key: Key; label: string; icon?: string }[]
  selected: Key | null
  onSelect: (key: Key) => void
  detailLabel: string
  detail: string
  placeholder: string
  hint?: string | undefined
  minimum: number
  maximum: number
  inputLimit?: number
  onInput: (text: string) => void
  errors: { type?: string; detail?: string }
  busy: boolean
}

export function CaseFields<Key extends string>(props: CaseFieldsProps<Key>) {
  const [focused, setFocused] = useState(false)
  const { errors, minimum, maximum, detail, busy } = props
  const requirement = minimum === 0 ? '选填' : minimum === 1 ? '必填' : `至少 ${minimum} 个字`
  return (
    <View className="case-fields">
      <View className="case-fields__group" id="field-type">
        <View className="case-fields__head">
          <Text className="case-fields__title">{props.label}</Text>
          <Text className="case-fields__meta">单选</Text>
        </View>
        <View className="case-fields__options">
          {props.choices.map((choice) => {
            const active = props.selected === choice.key
            return (
              <View
                key={choice.key}
                className={`case-fields__choice${active ? ' is-on' : ''}`}
                aria-role="radio"
                aria-checked={active}
                onClick={busy ? undefined : () => props.onSelect(choice.key)}
              >
                {choice.icon ? (
                  <Image className="case-fields__icon" src={choice.icon} mode="aspectFit" />
                ) : null}
                <Text>{choice.label}</Text>
                {active ? (
                  <Image className="case-fields__check" src={ICONS.checkBrand} mode="aspectFit" />
                ) : null}
              </View>
            )
          })}
        </View>
        {errors.type ? <Text className="case-fields__error">{errors.type}</Text> : null}
        {props.hint ? <Text className="case-fields__meta">{props.hint}</Text> : null}
      </View>
      <View className="case-fields__group" id="field-detail">
        <View className="case-fields__head">
          <Text className="case-fields__title">{props.detailLabel}</Text>
          <Text className="case-fields__meta">{requirement}</Text>
        </View>
        <View
          className={`case-fields__editor${focused ? ' is-focus' : ''}${errors.detail || detail.length > maximum ? ' is-err' : ''}`}
        >
          <Textarea
            className="case-fields__text"
            aria-label={`${props.detailLabel}，${requirement}`}
            disabled={busy}
            disableDefaultPadding
            cursorSpacing={110}
            maxlength={props.inputLimit ?? maximum}
            value={detail}
            placeholder={props.placeholder}
            onInput={(event) => props.onInput(event.detail.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
          />
          <Text className={`case-fields__count${detail.length > maximum ? ' is-over' : ''}`}>
            {detail.length} / {maximum}
          </Text>
        </View>
        {errors.detail ? <Text className="case-fields__error">{errors.detail}</Text> : null}
      </View>
    </View>
  )
}

type ActionsProps = {
  label: string
  busy: boolean
  onSubmit: () => void
  history?: { label: string; open: () => void }
}

export function CaseActions({ label, busy, onSubmit, history }: ActionsProps) {
  return (
    <View className="case-actions">
      {history ? (
        <View
          className="case-actions__history"
          aria-role="button"
          onClick={busy ? undefined : history.open}
        >
          <Image className="case-fields__icon" src={ICONS.docMuted} mode="aspectFit" />
          <Text>{history.label}</Text>
        </View>
      ) : null}
      <View
        className={`case-actions__submit${busy ? ' is-off' : ''}`}
        aria-role="button"
        onClick={busy ? undefined : onSubmit}
      >
        <Text>{busy ? '提交中…' : label}</Text>
      </View>
    </View>
  )
}
