import type { ListingCategory, ListingCondition } from '@fish/contracts/listings/schema'
import { ListingCategorySchema, ListingConditionSchema } from '@fish/contracts/listings/schema'
import { categoryLabelFor } from './prompt'

/**
 * 图片识别草稿的 prompt 与版本号（#735）。
 *
 * 模板来自闲鱼发布页的通用结构（标题 = 品牌 + 品类/型号 + 规格/颜色 + 成色；描述按
 * 物品 / 状态 / 规格 / 备注分段）。价格由**模型估价**（Owner 2026-12-05 口径）：
 * 参考图片品类、成色与常识给出 `suggestedPriceCents`（整数分）；有原价时以原价为上限。
 * 仍禁止「正品 / 包邮 / 售后承诺 / 联系方式 / 地址」这类不该由模型替卖家承诺的内容。
 */
export const DRAFT_PROMPT_VERSION = '2026-12-06-v4'

const CONDITION_LABELS: Record<ListingCondition, string> = {
  NEW: '全新',
  LIKE_NEW: '九成新',
  GOOD: '八成新',
  FAIR: '七成新',
}

const CATEGORY_OPTIONS = ListingCategorySchema.options
  .map((category: ListingCategory) => `${category}=${categoryLabelFor(category)}`)
  .join('、')

const CONDITION_OPTIONS = ListingConditionSchema.options
  .map((condition: ListingCondition) => `${condition}=${CONDITION_LABELS[condition]}`)
  .join('、')

function priceRule(originalPriceCents?: number): string {
  const guide = '校园二手价格通常为原价的 2 到 7 折；成色越好、越热门折扣越高，电子产品贬值更快。'
  if (originalPriceCents !== undefined) {
    const yuan = (originalPriceCents / 100).toFixed(2)
    return `${guide}用户给出的原价是 ${originalPriceCents} 分（¥${yuan}）。若能从图片品类、成色与常识合理估计二手售价，输出 suggestedPriceCents（整数，单位：分），且**不得超过原价**；估不出就省略。`
  }
  return `${guide}用户没有提供原价。若能从图片品类、成色与常识合理估计二手售价，输出 suggestedPriceCents（整数，单位：分）；估不出就省略。`
}

export function buildDraftPrompt(input: { originalPriceCents?: number } = {}): {
  system: string
  text: string
} {
  const system = `你是校园二手交易平台的 AI 助手。用户上传了一张商品照片，请为卖家起草发布信息。

严格遵守以下规则：
1. 只输出一个 JSON 对象，不要 Markdown 围栏、解释、前后缀或额外文字。字段可为 title / description / category / condition / suggestedPriceCents / suggestedPriceReason，都可以省略，但不要输出其它字段。
2. 只写画面里看得见、能确认的信息。品牌、型号、容量、数量、尺寸、接口看不清或不确定就不要写；宁可不写，绝不猜测。
3. 不要输出价格 / 原价等**文本**，也不要输出包邮、正品、假一赔十、可退换、保修等交易承诺；不要写联系方式、微信号、二维码、外链或地址。**如需给价，只能用 suggestedPriceCents 数字字段（整数，单位：分）。**
4. title 为 2~30 字，结构为「[品牌] + [品类/型号] + [核心规格/颜色] + [成色]」；看不清的槽位直接省略，不要写占位符。
5. description 用 150 字以内的自然通顺中文，包含从照片能看出的品类、颜色、成色线索，像卖家自己写的一段二手描述；只保留照片里能看出的事实，不编造照片里没有的信息。**禁止使用【物品】【状态】【规格】【备注】等栏目，禁止用分号罗列字段，禁止模板化排版**；信息少时可以更短。购入时间、使用时长、转手原因、价格文本、发货与售后承诺一律不写。
6. category 只能从以下枚举中选一个，不确定就省略：${CATEGORY_OPTIONS}。
7. condition 只能从以下枚举中选一个，不确定就省略：${CONDITION_OPTIONS}。
8. ${priceRule(input.originalPriceCents)} 当输出 suggestedPriceCents 时，必须同时输出 suggestedPriceReason：一句不超过 60 字的中文，说明为什么折到这个价（成色 / 品类 / 同款二手行情等），不要写具体金额、联系方式或承诺。
9. 不要输出置信度、理由（除 suggestedPriceReason 外）、markdown 或任何解释。

输出示例（仅示意格式，内容必须按图片实际可见信息填写）：
{"title":"无线键盘 白色 九成新","description":"白色无线键盘，按键完整、外观如图所示，日常使用痕迹不多；具体成色和配件以实拍为准，介意的话可以先确认。","category":"DIGITAL","condition":"LIKE_NEW","suggestedPriceCents":12000,"suggestedPriceReason":"九成新、配件齐全，参考同款二手行情"}`

  return {
    system,
    text: '请识别这张商品图片，按系统规则输出 JSON（含可选的价格估价 suggestedPriceCents）。',
  }
}
