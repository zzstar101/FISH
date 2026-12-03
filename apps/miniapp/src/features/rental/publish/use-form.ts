import type { ListingCondition } from '@fish/contracts/listings/schema'
import type { RentalCreateInput } from '@fish/contracts/rentals/schema'
import Taro from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRental } from '@/features/rental/api'
import { type PickResult, pickPhotos, uploadListingImage } from '@/features/upload/api'
import { goBackOrHome } from '@/lib/nav-back'
import {
  fieldErrorsFromDetails,
  isRentalEligibilityError,
  parseDays,
  parseMoneyToCents,
  RENTAL_FORM_DEFAULTS,
  type RentalFieldErrors,
  rentalPublishErrorText,
  validateRentalForm,
} from './form'

/**
 * 出租发布表单的状态与动作（#739 审查：状态提到组件外，展示层可以条件渲染）。
 *
 * 为什么要抽成 hook：出物页同时有「出售 / 出租」两段，原实现把两份表单一起挂载、用
 * `display: none` 切换。微信里 `Input` / `Textarea` / `Button` 有时不受父级 CSS 隐藏，
 * 会出现「出售分段看到发布出租浮钮」；改成条件渲染后表单会卸载，草稿就必须活在组件外，
 * 否则切回出租分段时已填内容、已上传图片全丢。
 *
 * 本 hook 由页面持有：出物页与独立「出租发布」页共用同一份状态实现，展示层
 * （`./index.tsx`）只负责画。
 *
 * ## 页面存活判据（#761 口径）
 *
 * 只认**挂载**，不跟页面显隐走：`Taro.chooseMedia` 拉起相册时页面会先收到 `onHide`，
 * 若把显隐当成上传存活判据，选完图会被静默丢弃。页面被盖住 ≠ 页面卸载，上传结果照写。
 *
 * ## 提交成功判据（#739 审查）
 *
 * 同理不能看显隐：请求在用户切到微信聊天时完成，成功结果必须照常 toast / 跳转，
 * 否则用户回到还填着的表单会再发一条。这里用「组件仍挂载 + 这是本次提交」两个条件
 * （`submitSeq`），既挡住卸载后的迟到回调，也不把暂时不可见当成失败。
 */
export function useRentalPublishForm() {
  const [title, setTitleState] = useState<string>(RENTAL_FORM_DEFAULTS.title)
  const [description, setDescriptionState] = useState<string>(RENTAL_FORM_DEFAULTS.description)
  const [dailyPrice, setDailyPriceState] = useState<string>(RENTAL_FORM_DEFAULTS.dailyPrice)
  const [deposit, setDepositState] = useState<string>(RENTAL_FORM_DEFAULTS.deposit)
  const [rules, setRulesState] = useState<string>(RENTAL_FORM_DEFAULTS.rules)
  const [minDays, setMinDaysState] = useState<string>(RENTAL_FORM_DEFAULTS.minDays)
  const [maxDays, setMaxDaysState] = useState<string>(RENTAL_FORM_DEFAULTS.maxDays)
  const [condition, setConditionState] = useState<ListingCondition>(RENTAL_FORM_DEFAULTS.condition)

  /**
   * 已上传的图片。`objectKey` 是 confirm 返回的 final 键（提交时用它），`preview` 是本地
   * 临时路径（只用于渲染缩略图）。两者必须成对保存：final 键是 `listings/<usr_...>/xxx.jpg`
   * 这样的对象键，**不能**直接当 `<Image src>` 用（它不是 URL）。
   */
  const [images, setImages] = useState<{ objectKey: string; preview: string }[]>([])
  /** 本地上传中的预览（与 `objectKeys` 一一对应地累加，成功后才进 objectKeys）。 */
  const [uploading, setUploading] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<RentalFieldErrors>({})

  const mountedRef = useRef(true)
  /** 本次提交的序号：只有它仍是最新一次提交时，回调才有资格改页面 / 跳转。 */
  const submitSeq = useRef(0)
  /**
   * 上传归属代次（#739 审查）：换号时 `reset()` 推进它，在途上传链每一步都拿它判归属
   * —— A 上传的图不许落进已经清空的 B 表单。与 `mountedRef` 分工不同：后者只挡卸载。
   */
  const uploadEpoch = useRef(0)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const setTitle = useCallback((value: string) => setTitleState(value), [])
  const setDescription = useCallback((value: string) => setDescriptionState(value), [])
  const setDailyPrice = useCallback((value: string) => setDailyPriceState(value), [])
  const setDeposit = useCallback((value: string) => setDepositState(value), [])
  const setRules = useCallback((value: string) => setRulesState(value), [])
  const setMinDays = useCallback((value: string) => setMinDaysState(value), [])
  const setMaxDays = useCallback((value: string) => setMaxDaysState(value), [])
  const setCondition = useCallback((value: ListingCondition) => setConditionState(value), [])

  const objectKeys = images.map((item) => item.objectKey)

  /**
   * 换账号时清空整份草稿（与出售表单同一口径，由页面在换号分支调用）。
   *
   * **同时作废在途任务**（#739 审查）：换号经常发生在页面被压住、组件仍挂载时，只清可见
   * 状态挡不住迟到回调 —— A 的 `createRental` 成功回来会在 B 的会话上 toast / 跳转，
   * A 正在上传的图也会把 `objectKey` 写进已经清空的 B 的表单。所以这里推进
   * `submitSeq`（所有旧提交的 `isCurrent()` 立刻变假）、并推进 `uploadEpoch`
   * （上传链每步都拿它做归属判据）。
   */
  const reset = useCallback(() => {
    submitSeq.current += 1
    uploadEpoch.current += 1
    setTitleState(RENTAL_FORM_DEFAULTS.title)
    setDescriptionState(RENTAL_FORM_DEFAULTS.description)
    setDailyPriceState(RENTAL_FORM_DEFAULTS.dailyPrice)
    setDepositState(RENTAL_FORM_DEFAULTS.deposit)
    setRulesState(RENTAL_FORM_DEFAULTS.rules)
    setMinDaysState(RENTAL_FORM_DEFAULTS.minDays)
    setMaxDaysState(RENTAL_FORM_DEFAULTS.maxDays)
    setConditionState(RENTAL_FORM_DEFAULTS.condition)
    setImages([])
    setUploading(0)
    setSubmitting(false)
    setFieldErrors({})
  }, [])

  const pickAndUpload = useCallback(async () => {
    const remaining = 9 - objectKeys.length - uploading
    if (remaining <= 0) {
      await Taro.showToast({ title: '最多 9 张图片', icon: 'none' })
      return
    }
    /**
     * 这一次选图任务的上传归属必须在**调用 `pickPhotos` 之前**定下来：选图 UI 会压住页面，
     * 换号（`reset()` 推进代次）常发生在这段等待里。等选图回来再读 `uploadEpoch.current`
     * 读到的已经是新代次，A 选中的图会被当成 B 的任务上传并写进已经清空的 B 表单。
     */
    const epoch = uploadEpoch.current
    const active = () => mountedRef.current && uploadEpoch.current === epoch
    let picked: PickResult
    try {
      picked = await pickPhotos(remaining)
    } catch (error) {
      // 选图期间换号 / 卸载：这批图属于上一个账号，连失败提示一并吞掉。
      if (!active()) return
      // 取消选图不提示；权限被拒 / 相机异常要告诉用户（`pickPhotos` 已把取消收敛成空数组）。
      await Taro.showToast({
        title: error instanceof Error ? error.message : '无法选择图片',
        icon: 'none',
      })
      return
    }
    // 选图期间换号 / 卸载：这批图属于上一个账号，整批丢掉（连提示也一并吞掉）。
    if (!active()) return
    // 本地校验挡下的原因（例如单张超 5MB）必须提示，否则用户只会看到「少选了一张」。
    if (picked.rejected) {
      await Taro.showToast({ title: picked.rejected, icon: 'none' })
    }
    if (picked.photos.length === 0) return

    for (const photo of picked.photos) {
      if (!active()) return
      setUploading((count) => count + 1)
      try {
        const objectKey = await uploadListingImage(photo, active)
        if (!active()) return
        setImages((current) =>
          current.some((item) => item.objectKey === objectKey)
            ? current
            : [...current, { objectKey, preview: photo.path }],
        )
      } catch {
        // 组件已卸载 / 已换号：不要在他刚到的那个页面上弹「上传失败」。
        if (!active()) return
        await Taro.showToast({ title: '图片上传失败，请重试', icon: 'none' })
      } finally {
        // 换号后这份计数已归新一代：旧链再减一次会把 B 的在途上传数算漏。
        if (active()) setUploading((count) => Math.max(0, count - 1))
      }
    }
  }, [objectKeys.length, uploading])

  const removeImage = useCallback((objectKey: string) => {
    setImages((current) => current.filter((item) => item.objectKey !== objectKey))
  }, [])

  const submit = useCallback(async () => {
    if (submitting || uploading > 0) return

    const dailyPriceCents = parseMoneyToCents(dailyPrice)
    const depositCents = parseMoneyToCents(deposit)
    const min = parseDays(minDays)
    const max = parseDays(maxDays)

    const localError = validateRentalForm({
      title,
      description,
      dailyPriceCents,
      depositCents,
      minDays: min,
      maxDays: max,
      imageCount: objectKeys.length,
    })
    if (localError) {
      await Taro.showToast({ title: localError, icon: 'none' })
      return
    }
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

    const seq = submitSeq.current + 1
    submitSeq.current = seq
    /** 组件还在、且这次提交仍是最新一次：迟到的旧回调不许再动页面 */
    const isCurrent = () => mountedRef.current && submitSeq.current === seq

    setSubmitting(true)
    setFieldErrors({})
    try {
      const detail = await createRental(input)
      if (!isCurrent()) return
      // REVIEW 时商品是 OFFLINE 且不公开：文案要说「已提交审核」而不是「已发布」。
      const pending = detail.status !== 'ACTIVE'
      await Taro.showToast({
        title: pending ? '已提交审核' : '发布成功',
        icon: pending ? 'none' : 'success',
      })
      // toast 也是异步窗口：期间换号（`reset()` 推进 submitSeq）就不能再把人跳到
      // 另一个账号的页面上去。
      if (!isCurrent()) return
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
        goBackOrHome()
      }
    } catch (error) {
      if (!isCurrent()) return
      if (isRentalEligibilityError(error)) {
        // 资格门：引导去认证页，而不是让用户对着一个改不动的表单反复提交。
        const { confirm } = await Taro.showModal({
          title: '需要校园认证',
          content: '发布出租需先完成教育邮箱认证，现在去认证？',
          confirmText: '去认证',
          cancelText: '稍后',
        })
        if (confirm) await Taro.navigateTo({ url: '/pkg-auth/pages/verify/index' })
        return
      }
      const details = (error as { details?: { field?: string; message: string }[] }).details
      setFieldErrors(fieldErrorsFromDetails(details))
      await Taro.showToast({ title: rentalPublishErrorText(error), icon: 'none' })
    } finally {
      // 只有仍挂载、且锁仍是本次提交的，才有资格解锁 —— 别人的在途提交不能被旧回调放掉。
      if (isCurrent()) setSubmitting(false)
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
  ])

  return {
    title,
    description,
    dailyPrice,
    deposit,
    rules,
    minDays,
    maxDays,
    condition,
    images,
    uploading,
    submitting,
    fieldErrors,
    canSubmit: objectKeys.length > 0 && uploading === 0 && !submitting,
    setTitle,
    setDescription,
    setDailyPrice,
    setDeposit,
    setRules,
    setMinDays,
    setMaxDays,
    setCondition,
    pickAndUpload,
    removeImage,
    submit,
    reset,
  }
}

export type RentalPublishFormController = ReturnType<typeof useRentalPublishForm>
