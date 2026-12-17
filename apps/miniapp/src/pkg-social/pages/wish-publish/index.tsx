import { Image, Input, ScrollView, Text, Textarea, View } from '@tarojs/components'
import Taro, { usePageScroll, useRouter } from '@tarojs/taro'
import { useRef, useState } from 'react'
import { HOME_CATEGORY_ICONS } from '@/assets/home-icons'
import { ICONS } from '@/assets/lib-icons'
import AuthRequired from '@/components/auth-required'
import NavBar from '@/components/nav-bar'
import PhoneBindSheet from '@/components/phone-bind-sheet'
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
import { POOL_MIN_COUNT } from '@/lib/wish-pool'
import type { MockWish } from '@/mock/types'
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

type FieldErrors = {
  keyword?: string
  budget?: string
}

export default function WishPublish() {
  /**
   * 顶栏两态（#386 批次 2）：返回键常驻吸顶，滚过阈值后玻璃底 + 标题「许个愿」
   * 浮现在返回键隔壁（Owner 2026-10-01 拍板，同 `pages/settings`）。
   * 表单不长，多数时候停在阈值之前 —— 玻璃底只在真的滚起来后出现。
   * 阈值 40 设备 px，与 `pages/user` 的 `GLASS_AT` 同值。
   */
  const REVEAL_AT = 40
  const [revealed, setRevealed] = useState(false)
  usePageScroll(({ scrollTop }) => setRevealed(scrollTop > REVEAL_AT))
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
  const [errors, setErrors] = useState<FieldErrors>({})
  /** ref 同步拦截连点，state 负责按钮反馈。 */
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
    const next: FieldErrors = {}

    const trimmed = keyword.trim()
    /**
     * 长度按**码点**数（`[...str].length`），与契约一致：`z.string().min/max` 数的是
     * 码点，不是 UTF-16 code unit —— 一个 emoji 算 1 个字符。用 `trimmed.length` 的话，
     * 单个 emoji 前端会放过（2 个 code unit）、服务端会拒（1 个码点），16 个 emoji
     * 则反过来。`maxlength={30}` 是 code unit 口径，只会**更严**（截断在 30 个 code unit），
     * 不会放过服务端会拒的输入。
     */
    const keywordLength = [...trimmed].length
    if (keywordLength < 2 || keywordLength > 30) {
      next.keyword = '关键词需要 2–30 个字'
    } else if (!/[^\s\p{P}]/u.test(trimmed)) {
      next.keyword = '关键词不能只有空白或标点'
    }

    // 最低可空 = 0；两个都必须是非负/正整数（与契约的 .int() 一致，小数与空串都拦下）
    const minYuan = budgetMin.trim() === '' ? 0 : Number(budgetMin.trim())
    const maxYuan = Number(budgetMax.trim())
    if (!Number.isInteger(minYuan) || minYuan < 0) {
      next.budget = '最低价需为 0 或正整数'
    } else if (!Number.isInteger(maxYuan) || maxYuan <= 0) {
      next.budget = '最高价需为正整数'
    } else if (maxYuan < minYuan) {
      next.budget = '最高价不能低于最低价'
    }

    setErrors(next)
    if (next.keyword || next.budget) return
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
        // 契约的 `keywordSchema` 会 trim + 转小写；这里先做一遍，与真实入库一致
        keyword: trimmed.toLowerCase(),
        category,
        budgetMinCents: minYuan * 100,
        budgetMaxCents: maxYuan * 100,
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

      <NavBar fixed glass={revealed} title={revealed ? '许个愿' : undefined} />

      <View className="wp__body">
        {/* ---------------- 想要什么 ---------------- */}
        <View className="wp__field">
          <View className="wp__frow">
            <Text className="wp__label">
              想要什么 <Text className="wp__req">*</Text>
            </Text>
          </View>
          <Input
            className={`wp__input${errors.keyword ? ' is-err' : ''}`}
            value={keyword}
            maxlength={30}
            placeholder="例如：机械键盘"
            onInput={(event) => setKeyword(event.detail.value)}
          />
          {errors.keyword ? (
            <View className="wp__err">
              <Image className="wp__err-ic" src={ICONS.warnFg} mode="aspectFit" />
              <Text className="wp__err-tx">{errors.keyword}</Text>
            </View>
          ) : null}
        </View>

        {/* ---------------- 哪一类 ---------------- */}
        <View className="wp__field">
          <View className="wp__frow">
            <Text className="wp__label">
              哪一类 <Text className="wp__req">*</Text>
            </Text>
          </View>
          <ScrollView className="wp__cats" scrollX enableFlex>
            <View className="wp__cats-inner">
              {WISH_CATEGORIES.map((key) => (
                <View
                  key={key}
                  className={`wp__cat${key === category ? ' is-on' : ''}`}
                  hoverClass="is-pressed"
                  aria-pressed={key === category}
                  onClick={() => setCategory(key)}
                >
                  <Image className="wp__cat-ic" src={HOME_CATEGORY_ICONS[key]} mode="aspectFit" />
                  <Text>{categoryLabel(key)}</Text>
                </View>
              ))}
            </View>
          </ScrollView>
        </View>

        {/* ---------------- 预算区间 ---------------- */}
        <View className="wp__field">
          <View className="wp__frow">
            <Text className="wp__label">
              预算区间 <Text className="wp__req">*</Text>
            </Text>
          </View>
          <View className="wp__row2">
            <Input
              className={`wp__input wp__input--money${errors.budget ? ' is-err' : ''}`}
              value={budgetMin}
              type="number"
              placeholder="最低价（选填）"
              onInput={(event) => setBudgetMin(event.detail.value)}
            />
            <Input
              className={`wp__input wp__input--money${errors.budget ? ' is-err' : ''}`}
              value={budgetMax}
              type="number"
              placeholder="最高价"
              onInput={(event) => setBudgetMax(event.detail.value)}
            />
          </View>
          {errors.budget ? (
            <View className="wp__err">
              <Image className="wp__err-ic" src={ICONS.warnFg} mode="aspectFit" />
              <Text className="wp__err-tx">{errors.budget}</Text>
            </View>
          ) : null}
        </View>

        {/* ---------------- 具体要求 ---------------- */}
        <View className="wp__field">
          <View className="wp__frow">
            <Text className="wp__label">具体要求</Text>
            <Text className="wp__fhint">{`${description.length}/500`}</Text>
          </View>
          <Textarea
            className="wp__input wp__input--area"
            value={description}
            maxlength={500}
            disableDefaultPadding
            placeholder="成色要求、可接受的替代型号、面交时间…"
            onInput={(event) => setDescription(event.detail.value)}
          />
        </View>

        <View className="wp__field">
          <Text className="wp__sw-sub">
            同一关键词和分类至少有 {POOL_MIN_COUNT} 位同学求购时，会以汇总形式公开展示。
          </Text>
        </View>

        {/* ---------------- 匹配偏好 ---------------- */}
        <View className="wp__field">
          <View className="wp__frow">
            <Text className="wp__label">匹配偏好</Text>
          </View>
          <View className="wp__sw">
            <View className="wp__sw-tx">
              <Text className="wp__sw-title">接受相似商品</Text>
              <Text className="wp__sw-sub">关闭后只匹配完全命中的商品</Text>
            </View>
            <View
              className={`wp__track${acceptSimilar ? ' is-on' : ''}`}
              onClick={() => setAcceptSimilar((value) => !value)}
            >
              <View className="wp__knob" />
            </View>
          </View>
        </View>
      </View>

      <View className="wp__bar">
        <View className="wp__cancel" onClick={back}>
          <Text>取消</Text>
        </View>
        <View
          className={`wp__submit${submitting ? ' is-loading' : ''}`}
          hoverClass="is-pressed"
          aria-disabled={submitting}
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
