import type { ListingCondition } from '@fish/contracts/listings/schema'
import {
  RENTAL_DEPOSIT_LABEL,
  RENTAL_DEPOSIT_NOTICE,
  RENTAL_MAX_DAYS,
  RENTAL_MIN_DAYS,
  RENTAL_RULE_PRESETS,
  RENTAL_RULES_MAX,
  type RentalCreateInput,
} from '@fish/contracts/rentals/schema'
import { Button, Image, Input, Text, Textarea, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ICONS } from '@/assets/lib-icons'
import { PublishEditor, PublishPhotoButton } from '@/components/publish-editor'
import TopBar from '@/components/top-bar'
import {
  guardCampusVerified,
  handleCampusVerificationError,
  promptCampusVerify,
} from '@/features/auth/campus-verify-modal'
import { useAuthGuard } from '@/features/auth/guard'
import { useAuth } from '@/features/auth/store'
import { createRental, RENTAL_LISTING_STATUS_CHANGED } from '@/features/rental/api'
import { type PickResult, pickPhotos, uploadListingImage } from '@/features/upload/api'
import { useFormErrors } from '@/lib/use-form-errors'
import {
  fieldErrorsFromDetails,
  isRentalEligibilityError,
  parseDays,
  parseMoneyToCents,
  RENTAL_FORM_DEFAULTS,
  type RentalFieldErrors,
  rentalPublishErrorText,
  validateRentalDays,
  validateRentalForm,
} from './form'
import './index.scss'

const RENTAL_FIELDS = [
  'images',
  'title',
  'description',
  'dailyPrice',
  'deposit',
  'minDays',
  'maxDays',
  'rules',
] as const

/**
 * 出租发布（#706 RNT-02）。
 *
 * ## 与出物页（`pages/sell`）的关系
 *
 * 两个页面**不复用同一个表单组件**，因为字段集不同：
 * - 出售有「免费送 / 可议价 / 急出」三个布尔位、分类选择、售价；
 * - 出租没有那三个位，品类由 M0 冻结为数码（不给选择器），价格是**日租单价**，
 *   另外多出押金、最短 / 最长租期、规则。
 *
 * 强行复用一个组件会让每个字段都带「这个类型下是否适用」的分支，比两份独立表单更难读。
 * 共用的是**上传与审核流程**（`uploadListingImage` + 服务端共享内核），那才是真正该一致的部分。
 *
 * ## 押金文案
 *
 * `RENTAL_DEPOSIT_NOTICE.short` 常驻在押金输入框下方（不是 tooltip）：它是「平台不碰钱」
 * 这一事实的唯一告知点，藏起来等于没写。完整版在详情页常驻。
 *
 * ## 资格门
 *
 * 优先用已加载的身份状态在选图和提交前引导认证，服务端拒绝时沿用同一个认证入口。
 */
export default function RentalPublishPage() {
  const guard = useAuthGuard()
  const { user } = useAuth()
  const [title, setTitle] = useState<string>(RENTAL_FORM_DEFAULTS.title)
  const [description, setDescription] = useState<string>(RENTAL_FORM_DEFAULTS.description)
  const [dailyPrice, setDailyPrice] = useState<string>(RENTAL_FORM_DEFAULTS.dailyPrice)
  const [deposit, setDeposit] = useState<string>(RENTAL_FORM_DEFAULTS.deposit)
  const [rules, setRules] = useState<string>(RENTAL_FORM_DEFAULTS.rules)
  const [minDays, setMinDays] = useState<string>(RENTAL_FORM_DEFAULTS.minDays)
  const [maxDays, setMaxDays] = useState<string>(RENTAL_FORM_DEFAULTS.maxDays)
  const [condition, setCondition] = useState<ListingCondition>(RENTAL_FORM_DEFAULTS.condition)

  /**
   * 已上传的图片。`objectKey` 是 confirm 返回的 final 键（提交时用它），`preview` 是本地
   * 临时路径（只用于渲染缩略图）。两者必须成对保存：final 键是 `listings/<usr_...>/xxx.jpg`
   * 这样的对象键，**不能**直接当 `<Image src>` 用（它不是 URL）。
   */
  const [images, setImages] = useState<{ objectKey: string; preview: string }[]>([])
  /** 本地上传中的预览（与 `objectKeys` 一一对应地累加，成功后才进 objectKeys）。 */
  const [uploading, setUploading] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const { fieldErrors, clearError, showErrors } =
    useFormErrors<keyof RentalFieldErrors>(RENTAL_FIELDS)

  /**
   * 页面存活判据：只在本页卸载后作废，不跟页面显隐走。
   *
   * `Taro.chooseMedia` 拉起微信原生相册 / 相机时，本页会先收到 `onHide`；选图返回后
   * success 回调可能早于 `onShow`（iOS / Android 与机型版本的表现不一致）。若把页面
   * 显隐当作上传存活判据，选完图会在下面 `pickAndUpload` 的第一处 `aliveRef` 判断被
   * 静默丢弃 —— 用户看到的就是「选完图没有任何反应，也没有失败提示」。
   *
   * 页面被盖住不等于页面卸载：上传结果仍应写回 state，用户返回时能看到图片。
   */
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const objectKeys = images.map((item) => item.objectKey)

  const pickAndUpload = useCallback(async () => {
    if (!guardCampusVerified(user, '上传出租图片')) return
    const remaining = 9 - objectKeys.length - uploading
    if (remaining <= 0) {
      await Taro.showToast({ title: '最多 9 张图片', icon: 'none' })
      return
    }
    let picked: PickResult
    try {
      picked = await pickPhotos(remaining)
    } catch (error) {
      // 取消选图不提示；权限被拒 / 相机异常要告诉用户（`pickPhotos` 已把取消收敛成空数组）。
      await Taro.showToast({
        title: error instanceof Error ? error.message : '无法选择图片',
        icon: 'none',
      })
      return
    }
    // 本地校验挡下的原因（例如单张超 5MB）必须提示，否则用户只会看到「少选了一张」。
    if (picked.rejected) {
      await Taro.showToast({ title: picked.rejected, icon: 'none' })
    }
    if (picked.photos.length === 0) return

    for (const photo of picked.photos) {
      if (!aliveRef.current) return
      setUploading((count) => count + 1)
      try {
        const objectKey = await uploadListingImage(photo, () => aliveRef.current)
        if (!aliveRef.current) return
        clearError('images')
        setImages((current) =>
          current.some((item) => item.objectKey === objectKey)
            ? current
            : [...current, { objectKey, preview: photo.path }],
        )
      } catch (error) {
        // 页面已卸载（返回 / 换号跳转）：不要在他刚到的那个页面上弹「上传失败」。
        if (!aliveRef.current) return
        if (handleCampusVerificationError(error, '上传出租图片')) return
        await Taro.showToast({ title: '图片上传失败，请重试', icon: 'none' })
      } finally {
        setUploading((count) => Math.max(0, count - 1))
      }
    }
  }, [objectKeys.length, uploading, user, clearError])

  const removeImage = useCallback(
    (objectKey: string) => {
      clearError('images')
      setImages((current) => current.filter((item) => item.objectKey !== objectKey))
    },
    [clearError],
  )

  const submit = useCallback(async () => {
    if (submitting || uploading > 0) return
    if (!guardCampusVerified(user, '发布出租')) return

    const dailyPriceCents = parseMoneyToCents(dailyPrice)
    const depositCents = parseMoneyToCents(deposit)
    const min = parseDays(minDays)
    const max = parseDays(maxDays)

    const errors = validateRentalForm({
      title,
      description,
      dailyPriceCents,
      depositCents,
      minDays: min,
      maxDays: max,
      imageCount: objectKeys.length,
    })
    if (showErrors(errors)) return
    // 走到这里 `dailyPriceCents` / `depositCents` / `min` / `max` 必然非 null
    // （`validateRentalForm` 已逐项判定），但 TS 不知道，所以显式收口。
    if (dailyPriceCents === null || depositCents === null || min === null || max === null) return

    const input: RentalCreateInput = {
      title: title.trim(),
      description: description.trim(),
      dailyPriceCents,
      depositCents,
      minDays: min,
      maxDays: max,
      condition,
      objectKeys,
      // 空规则串不发字段（服务端契约把 `null` 与「没写」视为同一件事）。
      ...(rules.trim().length > 0 ? { rules: rules.trim() } : {}),
    }

    setSubmitting(true)
    try {
      const detail = await createRental(input)
      Taro.eventCenter.trigger(RENTAL_LISTING_STATUS_CHANGED, detail.id, detail.status)
      // REVIEW 时商品是 OFFLINE 且不公开：文案要说「已提交审核」而不是「已发布」。
      const pending = detail.status !== 'ACTIVE'
      await Taro.showToast({
        title: pending ? '已提交审核' : '发布成功',
        icon: pending ? 'none' : 'success',
      })
      /*
       * 跳转失败**不能**被当成发布失败：商品已经落库了。
       * 之前这段在同一个 try 里，`redirectTo` 一失败就走进 catch 弹「发布失败」，
       * 用户会以为没发出去而重新提交 —— 5 秒去重窗口挡不住，于是多出一条重复出租。
       * 所以跳转单独包一层，失败就退回上一页（页面栈里本来就有）。
       */
      try {
        await Taro.redirectTo({
          url: pending
            ? '/pkg-rental/pages/rental-mine/index'
            : `/pkg-rental/pages/rental-detail/index?id=${detail.id}`,
        })
      } catch {
        await Taro.navigateBack({ delta: 1 }).catch(() => undefined)
      }
    } catch (error) {
      if (!aliveRef.current) return
      if (handleCampusVerificationError(error, '发布出租')) return
      if (isRentalEligibilityError(error)) {
        await promptCampusVerify('发布出租')
        return
      }
      const details = (error as { details?: { field?: string; message: string }[] }).details
      if (!showErrors(fieldErrorsFromDetails(details))) {
        await Taro.showToast({ title: rentalPublishErrorText(error), icon: 'none' })
      }
    } finally {
      if (aliveRef.current) setSubmitting(false)
    }
  }, [
    submitting,
    uploading,
    dailyPrice,
    deposit,
    minDays,
    maxDays,
    title,
    description,
    rules,
    condition,
    objectKeys,
    user,
    showErrors,
  ])

  // 登录态未知时先不渲染（guard 会在 anonymous 时跳登录页）；
  // 已登录 / 未登录都要能进 —— 未认证的**登录用户**也要看到表单才能被引导去认证。
  if (guard === 'unknown') return null

  return (
    <View className="rp">
      <TopBar back spacer title="发布" titleEm="出租" />

      <View className="rp__body">
        <View className="rp__card" id="field-images">
          <View className="rp__grid">
            {images.map((item, index) => (
              <View key={item.objectKey} className="rp__thumb">
                <Image className="rp__thumb-img" src={item.preview} mode="aspectFill" />
                {index === 0 ? <Text className="rp__cover-label">封面</Text> : null}
                <View className="rp__thumb-del" onClick={() => removeImage(item.objectKey)}>
                  <Image className="rp__delete-icon" src={ICONS.closeWhite} mode="aspectFit" />
                </View>
              </View>
            ))}
            {/* 占位不用数组下标做 key：上传完成后数量会变，下标 key 会让 React 复用错节点。 */}
            {uploading > 0 ? (
              <View key="uploading-placeholder" className="rp__thumb rp__thumb--busy">
                上传中
              </View>
            ) : null}
            {objectKeys.length + uploading < 9 ? (
              <PublishPhotoButton
                count={objectKeys.length + uploading}
                limit={9}
                hint="拍下数码设备和配件"
                onClick={pickAndUpload}
              />
            ) : null}
          </View>
          {fieldErrors.images ? <Text className="rp__err">{fieldErrors.images}</Text> : null}
          <PublishEditor
            title={title}
            titleLimit={60}
            titleHint="标题，写清设备型号"
            titleError={fieldErrors.title}
            onTitle={(value) => {
              setTitle(value)
              clearError('title')
            }}
            description={description}
            descriptionLimit={2000}
            descriptionHint="介绍设备成色、随附配件和校内取还地点（必填）"
            descriptionError={fieldErrors.description}
            onDescription={(value) => {
              setDescription(value)
              clearError('description')
            }}
          />
          <Text className="rp__label">成色</Text>
          <View className="rp__conditions">
            {CONDITION_OPTIONS.map((option) => (
              <Button
                key={option.value}
                className={`rp__chip${condition === option.value ? ' is-on' : ''}`}
                aria-pressed={condition === option.value}
                onClick={() => setCondition(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </View>
        </View>

        {/* —— 价格与租期 —— */}
        <View className="rp__card">
          <View className="rp__section">
            <Text className="rp__section-title">费用与租期</Text>
          </View>
          <View className="rp__row rp__row--fees">
            <View className="rp__row-item" id="field-dailyPrice">
              <Text className="rp__label">日租价（元/天）</Text>
              <Input
                className={`rp__input rp__input--number${fieldErrors.dailyPrice ? ' is-err' : ''}`}
                type="digit"
                value={dailyPrice}
                placeholder="如 30"
                cursorSpacing={100}
                onInput={(event) => {
                  setDailyPrice(event.detail.value)
                  clearError('dailyPrice')
                }}
              />
              {fieldErrors.dailyPrice ? (
                <Text className="rp__err">{fieldErrors.dailyPrice}</Text>
              ) : null}
            </View>
            <View className="rp__row-item" id="field-deposit">
              <Text className="rp__label">{RENTAL_DEPOSIT_LABEL}</Text>
              <Input
                className={`rp__input rp__input--number${fieldErrors.deposit ? ' is-err' : ''}`}
                type="digit"
                value={deposit}
                placeholder="免押填 0"
                cursorSpacing={100}
                onInput={(event) => {
                  setDeposit(event.detail.value)
                  clearError('deposit')
                }}
              />
              {fieldErrors.deposit ? <Text className="rp__err">{fieldErrors.deposit}</Text> : null}
            </View>
          </View>
          {/* 押金说明常驻在输入框下方 —— 它是「平台不碰钱」的唯一告知点。 */}
          <Text className="rp__notice">{RENTAL_DEPOSIT_NOTICE.short}</Text>

          <View className="rp__row">
            <View className="rp__row-item" id="field-minDays">
              <Text className="rp__label">最短租期（天）</Text>
              <Input
                className={`rp__input${fieldErrors.minDays ? ' is-err' : ''}`}
                type="number"
                value={minDays}
                placeholder={String(RENTAL_MIN_DAYS)}
                cursorSpacing={100}
                onInput={(event) => {
                  const value = event.detail.value
                  setMinDays(value)
                  clearError('minDays')
                  if (
                    fieldErrors.maxDays &&
                    !validateRentalDays(parseDays(value), parseDays(maxDays)).maxDays
                  ) {
                    clearError('maxDays')
                  }
                }}
              />
              {fieldErrors.minDays ? <Text className="rp__err">{fieldErrors.minDays}</Text> : null}
            </View>
            <View className="rp__row-item" id="field-maxDays">
              <Text className="rp__label">最长租期（天）</Text>
              <Input
                className={`rp__input${fieldErrors.maxDays ? ' is-err' : ''}`}
                type="number"
                value={maxDays}
                placeholder={String(RENTAL_MAX_DAYS)}
                cursorSpacing={100}
                onInput={(event) => {
                  setMaxDays(event.detail.value)
                  clearError('maxDays')
                }}
              />
              {fieldErrors.maxDays ? <Text className="rp__err">{fieldErrors.maxDays}</Text> : null}
            </View>
          </View>
          <Text className="rp__hint">
            可租 {RENTAL_MIN_DAYS}–{RENTAL_MAX_DAYS} 天，最长租期不能短于最短租期
          </Text>
        </View>

        {/* —— 出租规则 —— */}
        <View className="rp__card">
          <View className="rp__section" id="field-rules">
            <Text className="rp__section-title">出租规则</Text>
            <Text className="rp__hint">选填</Text>
          </View>
          <Textarea
            className={`rp__textarea${fieldErrors.rules ? ' is-err' : ''}`}
            value={rules}
            maxlength={RENTAL_RULES_MAX}
            cursorSpacing={100}
            placeholder="取物验机、损坏赔付等约定"
            onInput={(event) => {
              setRules(event.detail.value)
              clearError('rules')
            }}
          />
          {/* 预置条目：点一下追加到规则文本，减少「漏写关键条款」的情况。 */}
          <View className="rp__chips">
            {RENTAL_RULE_PRESETS.map((preset) => (
              <Button
                key={preset}
                className="rp__chip rp__chip--preset"
                onClick={() => {
                  if (rules.includes(preset)) return
                  const next = rules ? `${rules}\n${preset}` : preset
                  if (next.length > RENTAL_RULES_MAX) {
                    void Taro.showToast({ title: '规则字数已达上限，请先精简内容', icon: 'none' })
                    return
                  }
                  setRules(next)
                  clearError('rules')
                }}
              >
                {preset.length > 12 ? `${preset.slice(0, 12)}…` : preset}
              </Button>
            ))}
          </View>
          {fieldErrors.rules ? <Text className="rp__err">{fieldErrors.rules}</Text> : null}
        </View>
      </View>

      <View className="rp__bar">
        <Button
          className="rp__submit"
          disabled={submitting || uploading > 0}
          loading={submitting}
          onClick={submit}
        >
          {submitting ? '提交中…' : uploading > 0 ? '照片上传中…' : '发布出租'}
        </Button>
      </View>
    </View>
  )
}

const CONDITION_OPTIONS: { value: ListingCondition; label: string }[] = [
  { value: 'NEW', label: '全新' },
  { value: 'LIKE_NEW', label: '几乎全新' },
  { value: 'GOOD', label: '成色良好' },
  { value: 'FAIR', label: '痕迹明显' },
]
