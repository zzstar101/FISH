import { Image, Input, Text, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useRef, useState } from 'react'
import { HOME_CATEGORY_ICONS } from '@/assets/home-icons'
import AuthRequired from '@/components/auth-required'
import PhoneBindSheet from '@/components/phone-bind-sheet'
import { PublishEditor } from '@/components/publish-editor'
import TopBar from '@/components/top-bar'
import {
  guardCampusVerified,
  handleCampusVerificationError,
} from '@/features/auth/campus-verify-modal'
import { useAuthGuard } from '@/features/auth/guard'
import { isPhoneRequiredError, needsPhoneBeforePublish } from '@/features/auth/phone'
import { useAuth } from '@/features/auth/store'
import { usePhoneBind } from '@/features/auth/use-phone-bind'
import { createWish } from '@/features/wish/api'
import { markWishesDirty } from '@/features/wish/refresh'
import { categoryLabel, WISH_CATEGORIES } from '@/lib/listing-labels'
import { isApiError } from '@/lib/request'
import { routeParam } from '@/lib/route-param'
import { useFormErrors } from '@/lib/use-form-errors'
import { POOL_MIN_COUNT } from '@/lib/wish-pool'
import type { MockWish } from '@/mock/types'
import { validateWishForm } from './form'
import './index.scss'

/**
 * 我要许愿（二级页，设计稿 `许愿墙-改版设计-按契约.html` 的屏③）。
 *
 * 表单字段与校验逐条对齐契约 `wishCreateInputSchema`
 * （`packages/contracts/src/wishes/schema.ts`）：
 * - `keyword`：trim 后 2–30 字，且不能只有空白或标点，入库前**转小写**；
 * - `category`：`wishCategorySchema` 的 8 个枚举值之一；
 * - `budgetMinCents` 非负整数、`budgetMaxCents` 正整数且 ≥ 最低（界面收**元**，提交时 ×100）；
 * - `description` 选填 ≤ 500 字；`acceptSimilar` 默认 true。
 *
 * 提交走真实接口 `POST /wishes`（`features/wish/api.ts`）：**不回退 mock**，
 * 服务端错误（409 上限 / 400 校验）按服务端给的中文原样提示。
 * 页面上的本地校验只为更快反馈，真实判定仍在服务端。
 *
 * 曾在页面上展示、现只留在这里的两条服务端事实（前端无分支依赖，
 * 真源 `apps/api/src/modules/wishes/service.ts`）：同 keyword+category
 * `DUPLICATE_WINDOW_MS`（5 秒）内软幂等返回已有记录；提交成功后投递
 * MATCH_WISH job，匹配由 Worker 异步完成。
 */

const WISH_FIELDS = ['title', 'budgetMin', 'budgetMax'] as const

export default function WishPublish() {
  // 发布是登录态写操作（POST /wishes 挂 requireAuth）；二级页由守卫 redirectTo 登录页
  const authStatus = useAuthGuard()
  const { params } = useRouter()
  const [keyword, setKeyword] = useState(() => routeParam(params.keyword))
  const [category, setCategory] = useState<MockWish['category']>(
    () => WISH_CATEGORIES.find((key) => key === params.category) ?? WISH_CATEGORIES[0] ?? 'DIGITAL',
  )
  /** 预算两个输入框收的都是「元」的字符串，提交时才转分 */
  const [budgetMin, setBudgetMin] = useState('')
  const [budgetMax, setBudgetMax] = useState('')
  const [description, setDescription] = useState('')
  const [acceptSimilar, setAcceptSimilar] = useState(true)
  const { fieldErrors, clearError, showErrors } = useFormErrors(WISH_FIELDS)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  /**
   * 发布前绑定手机号（#514）。绑好只关 sheet + 提示再点一次，**不**自动重发、不清表单。
   */
  const { user } = useAuth()
  const [phoneSheetOpen, setPhoneSheetOpen] = useState(false)
  const phoneBind = usePhoneBind({
    onBound: () => setPhoneSheetOpen(false),
    boundToast: '手机号已绑定，请再次点击发布',
  })

  const back = () => {
    const pages = Taro.getCurrentPages()
    if (pages.length > 1) {
      void Taro.navigateBack()
    } else {
      // 预览里直接打开本页时没有上一页，回许愿页（与 `nav-bar` 的兜底一致）
      void Taro.switchTab({ url: '/pages/wish/index' })
    }
  }

  const submit = async () => {
    if (submittingRef.current) return
    const { errors, ...values } = validateWishForm(keyword, budgetMin, budgetMax)
    if (showErrors(errors)) return
    if (!guardCampusVerified(user, '发布许愿')) return
    // #514：没绑手机号就先弹绑定 sheet，不发 POST /wishes（许愿只有新建，没有编辑态）
    if (needsPhoneBeforePublish({ phoneBound: user?.phoneBound, editing: false })) {
      setPhoneSheetOpen(true)
      return
    }

    submittingRef.current = true
    setSubmitting(true)
    try {
      const created = await createWish({
        ...values,
        category,
        description: description.trim() === '' ? undefined : description.trim(),
        acceptSimilar,
      })
      void Taro.showToast({
        title:
          created.moderationStatus === 'PENDING_REVIEW'
            ? '已提交审核，通过后展示'
            : '已发布愿望，等卖家来找你',
        icon: 'none',
      })
      // 让许愿页回来时重拉，并切回「我的愿望」——刚发的愿望不会出现在 k-匿名愿望池里，
      // 留在愿望池 tab 会让用户以为发布失败（见 `features/wish/refresh.ts`）。
      markWishesDirty(created.id)
      back()
    } catch (error) {
      if (handleCampusVerificationError(error, '发布许愿')) return
      // 端上 `phoneBound` 可能过期：以服务端 403 PHONE_REQUIRED 为准，弹绑定 sheet 而不是 toast
      if (isPhoneRequiredError(error)) {
        setPhoneSheetOpen(true)
        return
      }
      // 「同时 ACTIVE 最多 10 条」由服务端判定（409）；本地不再预检，避免两套口径
      void Taro.showToast({
        title: isApiError(error) ? error.message : '发布失败，请重试',
        icon: 'none',
      })
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  if (authStatus !== 'authed') return <AuthRequired restoring={authStatus === 'unknown'} />

  return (
    <View className="wp">
      <View className="wp__topbg" />

      <TopBar back spacer onBack={back} title="许个" titleEm="愿" />
      <View className="wp__body">
        <View className="wp__card">
          <PublishEditor
            title={keyword}
            titleHint="想要什么？例如机械键盘"
            titleLimit={30}
            titleError={fieldErrors.title}
            onTitle={(value) => {
              setKeyword(value)
              clearError('title')
            }}
            description={description}
            descriptionLimit={500}
            descriptionHint="补充型号、成色、面交时间等要求（选填）"
            onDescription={setDescription}
          />
        </View>

        <View className="wp__card">
          <Text className="wp__label">商品分类</Text>
          <View className="wp__cats">
            {WISH_CATEGORIES.map((key) => (
              <View
                key={key}
                className={`wp__cat${key === category ? ' is-on' : ''}`}
                aria-role="button"
                aria-pressed={key === category}
                onClick={() => setCategory(key)}
              >
                <Image className="wp__cat-ic" src={HOME_CATEGORY_ICONS[key]} mode="aspectFit" />
                <Text>{categoryLabel(key)}</Text>
              </View>
            ))}
          </View>
          <View className="wp__budget-title">
            <Text className="wp__label">预算区间</Text>
            <Text className="wp__hint">单位：元，填整数</Text>
          </View>
          <View className="wp__budgets">
            <View className="wp__amount" id="field-budgetMin">
              <Text>最低价（选填）</Text>
              <Input
                className={`wp__input${fieldErrors.budgetMin ? ' is-err' : ''}`}
                aria-label="最低价（元，选填）"
                value={budgetMin}
                type="number"
                placeholder="不限"
                cursorSpacing={100}
                onInput={(event) => {
                  const value = event.detail.value
                  setBudgetMin(value)
                  clearError('budgetMin')
                  if (
                    fieldErrors.budgetMax &&
                    !validateWishForm(keyword, value, budgetMax).errors.budgetMax
                  ) {
                    clearError('budgetMax')
                  }
                }}
              />
              {fieldErrors.budgetMin ? (
                <Text className="wp__err">{fieldErrors.budgetMin}</Text>
              ) : null}
            </View>
            <View className="wp__amount" id="field-budgetMax">
              <Text>最高价（必填）</Text>
              <Input
                className={`wp__input${fieldErrors.budgetMax ? ' is-err' : ''}`}
                aria-label="最高价（元，必填）"
                value={budgetMax}
                type="number"
                placeholder="例如 200"
                cursorSpacing={100}
                onInput={(event) => {
                  setBudgetMax(event.detail.value)
                  clearError('budgetMax')
                }}
              />
              {fieldErrors.budgetMax ? (
                <Text className="wp__err">{fieldErrors.budgetMax}</Text>
              ) : null}
            </View>
          </View>
        </View>

        <View className="wp__card">
          <View
            className="wp__sw"
            aria-role="switch"
            aria-checked={acceptSimilar}
            onClick={() => setAcceptSimilar((value) => !value)}
          >
            <View className="wp__sw-tx">
              <Text className="wp__label">接受相似商品</Text>
              <Text className="wp__hint">关闭后只匹配完全命中的商品</Text>
            </View>
            <View className={`wp__track${acceptSimilar ? ' is-on' : ''}`}>
              <View className="wp__knob" />
            </View>
          </View>
        </View>
        <Text className="wp__hint">
          同一关键词和分类至少有 {POOL_MIN_COUNT} 位同学求购时，会以汇总形式公开展示。
        </Text>
      </View>

      <View className="wp__bar">
        <View className="wp__cancel" aria-role="button" onClick={submitting ? undefined : back}>
          <Text>取消</Text>
        </View>
        <View
          className={`wp__submit${submitting ? ' is-off' : ''}`}
          aria-role="button"
          onClick={submit}
        >
          <Text>{submitting ? '发布中…' : '发布愿望'}</Text>
        </View>
      </View>

      <PhoneBindSheet
        open={phoneSheetOpen}
        binding={phoneBind.binding}
        onGetPhoneNumber={phoneBind.onGetPhoneNumber}
        onClose={() => setPhoneSheetOpen(false)}
      />
    </View>
  )
}
