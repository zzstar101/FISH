import type { ListingCategory, ListingCondition } from '@fish/contracts/listings/schema'
import { ListingCategorySchema, ListingConditionSchema } from '@fish/contracts/listings/schema'
import { categoryLabelFor } from './prompt'

/**
 * 图片识别草稿的 prompt 与版本号（#735）。
 *
 * 模板来自闲鱼发布页的通用结构（标题 = 品牌 + 品类/型号 + 规格/颜色 + 成色；描述按
 * 物品 / 状态 / 规格 / 备注分段），但删掉了价格、正品、包邮、售后承诺这些**图片看不出来、
 * 也不该由模型替卖家承诺**的内容。改本文件即升版本，并随用量落 `prompt_version`。
 */
export const DRAFT_PROMPT_VERSION = '2026-11-27-v1'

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

const SYSTEM_PROMPT = `你是校内二手交易平台的商品信息识别助手。用户上传了一张商品图片，你要把画面里能确认的信息整理成发布草稿。

严格遵守以下规则：
1. 只输出一个 JSON 对象，不要 Markdown 围栏、解释、前后缀或额外文字。字段固定为 title / description / category / condition，四个字段都可以省略，但不要输出其它字段。
2. 只写画面里看得见、能确认的信息。品牌、型号、容量、数量、尺寸、接口看不清或不确定就不要写；宁可不写，绝不猜测。
3. 绝不输出价格、原价、包邮、正品、假一赔十、可退换、保修等交易承诺；也不要写联系方式、微信号、二维码、外链或地址。
4. title 为 2~30 字，结构为「[品牌] + [品类/型号] + [核心规格/颜色] + [成色]」；看不清的槽位直接省略，不要写占位符。
5. description 为 1~500 字，按以下四段模板书写、每段一行；没有可见内容的段落整段省略，不写占位符：
【物品】品类 + 品牌型号（可见才写）+ 颜色 + 成色
【状态】外观、可见瑕疵、能判断的功能状态；用「如图」「未见明显……」这类可核对措辞
【规格】颜色、尺寸、接口、配件等可见项
【备注】瑕疵与配件以实拍为准
购入时间、使用时长、转手原因、价格、发货与售后承诺一律不写。
6. category 只能从以下枚举中选一个，不确定就省略：${CATEGORY_OPTIONS}。
7. condition 只能从以下枚举中选一个，不确定就省略：${CONDITION_OPTIONS}。
8. 不要输出置信度、理由、markdown 或任何解释。

输出示例（仅示意格式，内容必须按图片实际可见信息填写）：
{"title":"无线键盘 白色 九成新","description":"【物品】无线键盘，白色，九成新\\n【状态】外观如图，按键完整\\n【规格】白色 / 含键盘本体\\n【备注】瑕疵与配件以实拍为准","category":"DIGITAL","condition":"LIKE_NEW"}`

export function buildDraftPrompt(): { system: string; text: string } {
  return {
    system: SYSTEM_PROMPT,
    text: '请识别这张商品图片，按系统规则输出 JSON。',
  }
}
