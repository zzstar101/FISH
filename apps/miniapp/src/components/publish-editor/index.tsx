import { Image, Input, Text, Textarea, View } from '@tarojs/components'
import { ICONS } from '@/assets/lib-icons'
import './index.scss'

type EditorProps = {
  title: string
  titleHint: string
  titleLimit: number
  titleError?: string | undefined
  titleGenerated?: boolean
  onTitle: (value: string) => void
  description: string
  descriptionHint: string
  descriptionLimit: number
  descriptionError?: string | undefined
  descriptionGenerated?: boolean
  onDescription: (value: string) => void
}

export function PublishEditor(props: EditorProps) {
  return (
    <View className="publish-editor">
      <View id="field-title">
        <View className={`publish-editor__title${props.titleError ? ' is-err' : ''}`}>
          <Input
            className="publish-editor__input"
            aria-label={props.titleHint}
            placeholder={props.titleHint}
            value={props.title}
            maxlength={props.titleLimit}
            cursorSpacing={100}
            onInput={(event) => props.onTitle(event.detail.value)}
          />
          {props.titleGenerated ? <Text className="publish-editor__ai">AI 生成</Text> : null}
          <Text className="publish-editor__count">
            {props.title.length}/{props.titleLimit}
          </Text>
        </View>
        {props.titleError ? (
          <Text className="publish-editor__error">{props.titleError}</Text>
        ) : null}
      </View>
      <View id="field-description">
        <Textarea
          className="publish-editor__description"
          aria-label={props.descriptionHint}
          placeholder={props.descriptionHint}
          value={props.description}
          maxlength={props.descriptionLimit}
          disableDefaultPadding
          cursorSpacing={100}
          onInput={(event) => props.onDescription(event.detail.value)}
        />
        <View className="publish-editor__meta">
          {props.descriptionGenerated ? <Text className="publish-editor__ai">AI 生成</Text> : null}
          {props.descriptionError ? (
            <Text className="publish-editor__error">{props.descriptionError}</Text>
          ) : null}
          <Text className="publish-editor__count">
            {props.description.length}/{props.descriptionLimit}
          </Text>
        </View>
      </View>
    </View>
  )
}

type PhotoButtonProps = {
  count: number
  limit: number
  hint: string
  onClick: () => void
}

export function PublishPhotoButton({ count, limit, hint, onClick }: PhotoButtonProps) {
  return (
    <View
      className={`publish-photo${count === 0 ? ' publish-photo--empty' : ''}`}
      aria-role="button"
      aria-label={`添加照片，已选 ${count} 张，最多 ${limit} 张`}
      onClick={onClick}
    >
      <View className="publish-photo__tile">
        <Image className="publish-photo__icon" src={ICONS.cameraMuted} mode="aspectFit" />
        <Text>{count ? `${count}/${limit}` : '添加照片'}</Text>
      </View>
      {count === 0 ? (
        <View className="publish-photo__tips">
          <Text className="publish-photo__title">{hint}</Text>
          <Text>首张为封面 · 1–{limit} 张 · 单张 ≤ 5 MB</Text>
        </View>
      ) : null}
    </View>
  )
}
