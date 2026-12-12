import type { ListingCondition } from '@fish/contracts/listings/schema'
import {
  RENTAL_DEPOSIT_LABEL,
  RENTAL_DEPOSIT_NOTICE,
  RENTAL_MAX_DAYS,
  RENTAL_MIN_DAYS,
  RENTAL_RULE_PRESETS,
} from '@fish/contracts/rentals/schema'
import { Button, Image, Input, Text, Textarea, View } from '@tarojs/components'
import { ICONS } from '@/assets/lib-icons'
import TopBar from '@/components/top-bar'
import type { RentalPublishFormController } from './use-form'
import './index.scss'

/**
 * 出租发布表单（#706 RNT-02 / #739）。
 *
 * 表单状态在 `./use-form` 的 `useRentalPublishForm`，本文件只负责画 —— 出物页要把控制器
 * 提到页面级（条件渲染切换时草稿不能丢），独立「出租发布」页则可以原地用。
 *
 * ## 与出物页（`pages/sell`）的关系
 *
 * 本组件是出租表单的唯一实现：独立「出租发布」页和出物页的「出租」分段都用它。
 * 出售表单仍由 `pages/sell` 自己维护，不复用本组件，因为字段集不同：
 * - 出售有「免费送 / 可议价 / 急出」三个布尔位、分类选择、售价；
 * - 出租没有那三个位，品类由 M0 冻结为数码（不给选择器），价格是**日租单价**，
 *   另外多出押金、最短 / 最长租期、规则。
 *
 * 强行把出售字段也塞进来会让每个字段都带「这个类型下是否适用」的分支，比两份独立表单更难读。
 * 共用的是**出租表单本身**与**上传 / 审核流程**（`uploadListingImage` + 服务端共享内核）。
 *
 * ## 押金文案
 *
 * `RENTAL_DEPOSIT_NOTICE.short` 常驻在押金输入框下方（不是 tooltip）：它是「平台不碰钱」
 * 这一事实的唯一告知点，藏起来等于没写。完整版在详情页常驻。
 *
 * ## 资格门
 *
 * 未通过教育邮箱认证的用户点发布 → 403 `RENTAL_NOT_ELIGIBLE`。这里**不预先查一次**资格：
 * 多一次请求换一个可能过期的结论，不如让服务端在提交时给权威答案；失败后引导去认证页。
 *
 * 本组件同时服务两个入口：
 * - 独立「出租发布」页（`pkg-rental/pages/rental-publish`）：自带 TopBar，登录守卫由页面负责；
 * - 出物页顶部「出售 / 出租」分段：`embedded` 模式不渲染 TopBar，登录守卫由出物页统一负责。
 */
type RentalPublishFormProps = {
  form: RentalPublishFormController
  embedded?: boolean
}

export default function RentalPublishForm({ form, embedded = false }: RentalPublishFormProps) {
  const {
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
    canSubmit,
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
  } = form

  return (
    <View className={`rp${embedded ? ' rp--embedded' : ''}`}>
      {embedded ? null : (
        <TopBar variant="glass" spacer back center={<Text className="rp__title">出租发布</Text>} />
      )}

      <View className="rp__body">
        <View className="rp__intro">
          <Text className="rp__heading">发布你的数码好物</Text>
          <Text className="rp__hint">适用于手机、电脑、相机、耳机等数码产品</Text>
        </View>
        {/* —— 图片 —— */}
        <View className="rp__card">
          <View className="rp__section">
            <Text className="rp__section-title">物品照片</Text>
            <Text className="rp__hint">{images.length}/9</Text>
          </View>
          <View className="rp__grid">
            {images.map((item, index) => (
              <View key={item.objectKey} className="rp__thumb">
                <Image className="rp__thumb-img" src={item.preview} mode="aspectFill" />
                {index === 0 ? <Text className="rp__cover-label">封面</Text> : null}
                <View className="rp__thumb-del" onClick={() => removeImage(item.objectKey)}>
                  ×
                </View>
              </View>
            ))}
            {/* 占位不用数组下标做 key：上传完成后数量会变，下标 key 会让 React 复用错节点。 */}
            {uploading > 0 ? (
              <View key="uploading-placeholder" className="rp__thumb rp__thumb--busy">
                上传中
              </View>
            ) : null}
            {images.length + uploading < 9 ? (
              <View className="rp__thumb rp__thumb--add" onClick={pickAndUpload}>
                <Image className="rp__add-icon" src={ICONS.plusBrand} mode="aspectFit" />
                <Text>添加照片</Text>
              </View>
            ) : null}
          </View>
          {fieldErrors.images ? <Text className="rp__err">{fieldErrors.images}</Text> : null}
        </View>

        {/* —— 基本信息 —— */}
        <View className="rp__card">
          <View className="rp__section">
            <Text className="rp__section-title">物品信息</Text>
          </View>
          <Text className="rp__label">标题</Text>
          <Input
            className="rp__input"
            value={title}
            maxlength={60}
            placeholder="例如：iPad Air 5 出租，含保护壳"
            onInput={(event) => setTitle(String(event.detail.value))}
          />
          {fieldErrors.title ? <Text className="rp__err">{fieldErrors.title}</Text> : null}

          <Text className="rp__label">描述</Text>
          <Textarea
            className="rp__textarea"
            value={description}
            maxlength={2000}
            placeholder="成色、配件、取物地点等"
            onInput={(event) => setDescription(String(event.detail.value))}
          />
          {fieldErrors.description ? (
            <Text className="rp__err">{fieldErrors.description}</Text>
          ) : null}

          <Text className="rp__label">成色</Text>
          <View className="rp__chips">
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
            <View className="rp__row-item">
              <Text className="rp__label">日租价（元/天）</Text>
              <Input
                className="rp__input rp__input--number"
                type="digit"
                value={dailyPrice}
                placeholder="0.00"
                onInput={(event) => setDailyPrice(String(event.detail.value))}
              />
              {fieldErrors.dailyPrice ? (
                <Text className="rp__err">{fieldErrors.dailyPrice}</Text>
              ) : null}
            </View>
            <View className="rp__row-item">
              <Text className="rp__label">{RENTAL_DEPOSIT_LABEL}</Text>
              <Input
                className="rp__input rp__input--number"
                type="digit"
                value={deposit}
                placeholder="0"
                onInput={(event) => setDeposit(String(event.detail.value))}
              />
              {fieldErrors.deposit ? <Text className="rp__err">{fieldErrors.deposit}</Text> : null}
            </View>
          </View>
          {/* 押金说明常驻在输入框下方 —— 它是「平台不碰钱」的唯一告知点。 */}
          <Text className="rp__notice">{RENTAL_DEPOSIT_NOTICE.short}</Text>

          <View className="rp__row">
            <View className="rp__row-item">
              <Text className="rp__label">最短租期（天）</Text>
              <Input
                className="rp__input"
                type="number"
                value={minDays}
                placeholder={String(RENTAL_MIN_DAYS)}
                onInput={(event) => setMinDays(String(event.detail.value))}
              />
            </View>
            <View className="rp__row-item">
              <Text className="rp__label">最长租期（天）</Text>
              <Input
                className="rp__input"
                type="number"
                value={maxDays}
                placeholder={String(RENTAL_MAX_DAYS)}
                onInput={(event) => setMaxDays(String(event.detail.value))}
              />
            </View>
          </View>
          <Text className="rp__hint">
            平台允许 {RENTAL_MIN_DAYS}–{RENTAL_MAX_DAYS} 天，由你在这段范围内自行设定
          </Text>
          {fieldErrors.minDays ? <Text className="rp__err">{fieldErrors.minDays}</Text> : null}
          {fieldErrors.maxDays ? <Text className="rp__err">{fieldErrors.maxDays}</Text> : null}
        </View>

        {/* —— 出租规则 —— */}
        <View className="rp__card">
          <View className="rp__section">
            <Text className="rp__section-title">出租规则</Text>
            <Text className="rp__hint">选填</Text>
          </View>
          <Textarea
            className="rp__textarea"
            value={rules}
            maxlength={2000}
            placeholder="取物验机、损坏赔付等约定"
            onInput={(event) => setRules(String(event.detail.value))}
          />
          {/* 预置条目：点一下追加到规则文本，减少「漏写关键条款」的情况。 */}
          <View className="rp__chips">
            {RENTAL_RULE_PRESETS.map((preset) => (
              <Button
                key={preset}
                className="rp__chip rp__chip--preset"
                onClick={() =>
                  setRules(rules.includes(preset) ? rules : `${rules}${rules ? '\n' : ''}${preset}`)
                }
              >
                {preset.length > 12 ? `${preset.slice(0, 12)}…` : preset}
              </Button>
            ))}
          </View>
          {fieldErrors.rules ? <Text className="rp__err">{fieldErrors.rules}</Text> : null}
        </View>
      </View>

      <View className="rp__bar">
        <Button className="rp__submit" disabled={!canSubmit} loading={submitting} onClick={submit}>
          {submitting ? '提交中…' : '发布出租'}
        </Button>
      </View>
    </View>
  )
}

const CONDITION_OPTIONS: { value: ListingCondition; label: string }[] = [
  { value: 'NEW', label: '全新' },
  { value: 'LIKE_NEW', label: '几乎全新' },
  { value: 'GOOD', label: '成色良好' },
  { value: 'FAIR', label: '有明显使用痕迹' },
]
