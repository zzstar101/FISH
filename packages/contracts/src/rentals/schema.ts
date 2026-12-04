import { z } from 'zod'
import { CompactPassSummarySchema, CreditLevelSchema } from '../growth/schema'
import { ListingConditionSchema, PriceCentsSchema } from '../listings/schema'
import { ListingIdSchema, UserIdSchema } from '../system/public-id'

/**
 * 租赁域 Contract（#706 RNT-02，租赁 V1 第 2 单）。
 *
 * 本文件只承担**出租商品**的发布 / 编辑 / 详情 / 广场协议。预约、档期占用、交接、争议
 * 分别由 #707 / #708 / #710 追加；它们在同一个目录下按文件拆开，不建 barrel `index.ts`。
 *
 * 冻结口径（Epic #704 的 M0，2026-11-20 Owner 拍板）见各常量注释。
 */

// ---------------------------------------------------------------------------
// 平台边界（M0 冻结值，端上与服务端共用；改动必须同步 #704 的 M0 记录）
// ---------------------------------------------------------------------------

/** 平台绝对最短租期（自然日，Asia/Shanghai）。 */
export const RENTAL_MIN_DAYS = 1
/** 平台绝对最长租期（自然日）。商家只能在 `[RENTAL_MIN_DAYS, RENTAL_MAX_DAYS]` 内自定。 */
export const RENTAL_MAX_DAYS = 90

/** 押金说明（发布页 / 详情页 / 订单页共用；措辞经 Owner 2026-11-20 冻结）。 */
export const RENTAL_DEPOSIT_NOTICE = {
  /**
   * 完整版，用于详情页与订单页。**详情页必须默认可见、不得折叠** —— 它是免责声明的核心，
   * 小程序审核会看这一段。
   */
  full: '本平台仅记录双方约定的押金金额，不代收、不托管、不垫付、不赔付。押金请当面结清，双方自行留存转账或现金凭证。发生争议时，平台只依据双方提交的证据记录处理，不承担资金责任。',
  /** 短版，用于发布页表单下方的说明位。 */
  short: '押金由双方线下面交时自行结清，平台不代收、不托管、不赔付。',
} as const

/** 押金输入框的标签（含「线下自行结算」这一句，避免用户以为平台代收）。 */
export const RENTAL_DEPOSIT_LABEL = '约定押金（元，线下自行结算）'

/** 出租规则文字长度上限（DB 层有同一数字的 CHECK 兜底）。 */
export const RENTAL_RULES_MAX = 2000

/**
 * 出租规则的可选预置条目（端上以可点选的 chip 呈现，也允许完全自定义文字）。
 *
 * 为什么给预置而不是纯自由文本：V1 不做结构化规则，但「押金退还条件」「损坏赔付」这类
 * 高频条款如果全靠手写，商家会漏写，争议时无据可依。预置只是**文本模板**，
 * 选中后拼进 `rules` 自由文本，不引入新的数据模型。
 */
export const RENTAL_RULE_PRESETS = [
  '取物时请当场验机，确认无损后离场即视为验收通过',
  '请勿擅自拆机、刷机或转借他人',
  '归还时电量不低于 30%',
  '人为损坏按实际维修费用赔付，从押金中扣除',
] as const

// ---------------------------------------------------------------------------
// 值域
// ---------------------------------------------------------------------------

/** 出租价格 = **日租单价**（整数分）。语义与 `PriceCentsSchema` 相同，只是单位是「每天」。 */
export const RentalDailyPriceCentsSchema = PriceCentsSchema

/** 押金（整数分）。允许 0（不收押金）。 */
export const DepositCentsSchema = z
  .number()
  .int('押金必须整数分')
  .nonnegative('押金不能为负')
  .max(100_000_00, '押金不得超过 100000 元')

/** 商家自定的最短租期（自然日）。 */
export const RentalMinDaysSchema = z
  .number()
  .int('最短租期必须是整数天')
  .min(RENTAL_MIN_DAYS, `最短租期不得少于 ${RENTAL_MIN_DAYS} 天`)
  .max(RENTAL_MAX_DAYS, `最短租期不得超过 ${RENTAL_MAX_DAYS} 天`)

/** 商家自定的最长租期（自然日）。与最短租期的相对关系在对象级 refine 里判。 */
export const RentalMaxDaysSchema = z
  .number()
  .int('最长租期必须是整数天')
  .min(RENTAL_MIN_DAYS, `最长租期不得少于 ${RENTAL_MIN_DAYS} 天`)
  .max(RENTAL_MAX_DAYS, `最长租期不得超过 ${RENTAL_MAX_DAYS} 天`)

/**
 * 出租规则（自由文本，可空）。
 *
 * 空白串归一为 `null`：契约里 `null` 的含义是「没写规则」，而 `"   "` trim 后是 `""` ——
 * 两者在端上长得一样但语义不同（`""` 会渲染成一个空的规则区块）。审查实测过这个洞。
 */
export const RentalRulesSchema = z
  .string()
  .trim()
  .max(RENTAL_RULES_MAX)
  .transform((value) => (value.length === 0 ? null : value))
  .nullable()

// ---------------------------------------------------------------------------
// 读模型：条款
// ---------------------------------------------------------------------------

export const RentalTermsSchema = z.object({
  /** 日租单价（整数分）。端上展示为 `¥xx/天`。 */
  dailyPriceCents: RentalDailyPriceCentsSchema,
  /** 约定押金（整数分）；0 = 不收押金。 */
  depositCents: DepositCentsSchema,
  /** 商家填写的规则文字；`null` = 没写。 */
  rules: RentalRulesSchema,
  minDays: RentalMinDaysSchema,
  maxDays: RentalMaxDaysSchema,
  /**
   * 条款版本（从 1 起）。日租价 / 押金 / 规则任一变化都 +1。
   *
   * #707 的预约单会持久化**当时的**条款快照；接单时比对版本，不一致返回
   * `409 RENTAL_TERMS_CHANGED` 并让买家看差异重确认。
   */
  termsVersion: z.number().int().min(1),
  /** 条款最近一次变更时刻（ISO）。列表可据此显示「刚刚更新」。 */
  updatedAt: z.iso.datetime(),
})

export type RentalTerms = z.infer<typeof RentalTermsSchema>

// ---------------------------------------------------------------------------
// 读模型：卡片 / 详情
// ---------------------------------------------------------------------------

/**
 * 广场卡片。**不复用 `ListingCardSchema`**：那张卡片的 `priceCents` / `free` / `negotiable`
 * 都是出售语义，出租的价格是日租单价、没有「免费送」和「可议价」的概念。
 * 强行复用会让端上每个字段都要判一次类型，且日租价会被当作售价渲染。
 */
export const RentalCardSchema = z.object({
  id: ListingIdSchema,
  listingNo: z.string().regex(/^[1-9][0-9]{11}$/),
  title: z.string(),
  /** 日租单价（整数分）。 */
  dailyPriceCents: RentalDailyPriceCentsSchema,
  depositCents: DepositCentsSchema,
  category: z.literal('DIGITAL'),
  condition: ListingConditionSchema,
  status: z.enum(['ACTIVE', 'OFFLINE']),
  /** 本人列表才返回，用于区分待审、主动下架和治理下架。 */
  ownerStatus: z.enum(['ACTIVE', 'OFFLINE', 'REVIEW', 'BLOCKED', 'DELISTED']).optional(),
  minDays: RentalMinDaysSchema,
  maxDays: RentalMaxDaysSchema,
  coverUrl: z.url().nullable(),
  createdAt: z.iso.datetime(),
  /** 出租人公开子集。与 `ListingCardSellerSchema` 同形状，但独立定义以免跨域耦合。 */
  owner: z.object({
    id: UserIdSchema,
    nickname: z.string(),
    avatarUrl: z.url().nullable(),
    authStatus: z.enum(['UNVERIFIED', 'VERIFIED']),
    pass: CompactPassSummarySchema.optional(),
  }),
  /** 从北京时间今天起，满足最短租期的最早取物日。商品不可公开预约时为 null。 */
  nextAvailableDate: z.iso.date().nullable(),
})

export type RentalCard = z.infer<typeof RentalCardSchema>

/** 详情在卡片上追加：描述、图片、规则全文、是否本人。 */
export const RentalDetailSchema = RentalCardSchema.extend({
  ownerCredit: z
    .object({
      level: CreditLevelSchema,
      fulfillmentRate: z.number().int().min(0).max(100).nullable(),
    })
    .optional(),
  description: z.string(),
  /**
   * 图片。与 `ListingImageSchema` 字段对齐，但**不暴露** `objectKey` 之外的审核细节：
   * 出租详情对非本人只给 URL（与出售详情同一取舍）。
   */
  images: z.array(
    z.object({
      id: z.string(),
      url: z.url(),
      sortOrder: z.number().int().nonnegative(),
    }),
  ),
  /** 完整规则文字；`null` = 商家没写。端上在押金说明**上方**展示。 */
  rules: RentalRulesSchema,
  /** 服务端计算；匿名恒 `false`。前端据此显示「编辑 / 下架」。 */
  isOwner: z.boolean(),
  /**
   * 审核态。**只有卖家本人**看得到真实值，他人视角恒 `null`（与出售详情同一取舍：
   * 平台内部审核态不是租客该看到的信息）。
   *
   * 为什么详情必须带它：`REVIEW` 与「卖家自己下架」在库里都是 `status = 'OFFLINE'`，
   * 但前者不能「重新上架」（服务端要求 `moderation_status = 'APPROVED'`）。
   * 不带这个字段，端上只能给一个按下去必然 409 的按钮，并把「审核中」误报成「已下架」。
   */
  moderationStatus: z.enum(['APPROVED', 'REVIEW', 'BLOCKED']).nullable(),
  /**
   * 是否被**平台治理下架**（只有本人视角给真值，他人恒 `false`）。
   *
   * 与 `moderationStatus` 分开：治理下架会写 `status='OFFLINE'` + `moderation_status='BLOCKED'`
   * + `governance_delisted_at`，而引擎屏蔽只写后两者中的一个。两者在端上都是 OFFLINE，
   * 但**只有治理下架**该显示「已被平台下架，请联系客服」并禁用上下架 —— 否则卖家会看到一个
   * 按下去必然 409 的「重新上架」按钮，页面只弹一句「操作失败」（出售侧有同名字段）。
   */
  governanceDelisted: z.boolean(),
  updatedAt: z.iso.datetime(),
})

export type RentalDetail = z.infer<typeof RentalDetailSchema>

// ---------------------------------------------------------------------------
// 写模型
// ---------------------------------------------------------------------------

/** 至少 1 张图，与出售发布的图片下限一致（复用同一套 `objectKeys` 约定）。 */
const RENTAL_OBJECT_KEYS = z
  .array(z.string().min(1))
  .min(1, '至少上传 1 张图片')
  .max(9, '最多上传 9 张图片')
  .refine((keys) => new Set(keys).size === keys.length, {
    error: '同一张图片不能重复',
  })

/**
 * 出租发布输入。
 *
 * `.strictObject()`：多余字段 422 而不是静默丢弃（与 `ListingCreateInputSchema` 同一取舍）。
 * **刻意不含 `category` / `listingType`**：
 * - 品类由 M0 冻结为 `DIGITAL`，客户端不能指定（否则「仅数码」这条规则可被绕过）；
 * - `listingType` 由服务端按端点决定，创建后不可互转。
 *
 * 同样**不含** `urgent` / `negotiable` / `free`：那是出售语义，出租没有这三个概念。
 */
export const RentalCreateInputSchema = z
  .strictObject({
    title: z.string().trim().min(2).max(60),
    description: z.string().trim().min(1).max(2000),
    /** 日租单价（整数分）。 */
    dailyPriceCents: RentalDailyPriceCentsSchema,
    depositCents: DepositCentsSchema,
    rules: RentalRulesSchema.optional(),
    minDays: RentalMinDaysSchema,
    maxDays: RentalMaxDaysSchema,
    condition: ListingConditionSchema,
    objectKeys: RENTAL_OBJECT_KEYS,
  })
  .refine((value) => value.maxDays >= value.minDays, {
    path: ['maxDays'],
    error: '最长租期不能短于最短租期',
  })

export type RentalCreateInput = z.infer<typeof RentalCreateInputSchema>

/**
 * 出租编辑（部分更新）。
 *
 * 与出售编辑的关键差异：**不含 `category`**（创建后不可改）、不含 `listingType`。
 * `dailyPriceCents` / `depositCents` / `rules` 任一出现都会让 `termsVersion + 1`。
 */
export const RentalUpdateInputSchema = z
  .strictObject({
    title: z.string().trim().min(2).max(60).optional(),
    description: z.string().trim().min(1).max(2000).optional(),
    dailyPriceCents: RentalDailyPriceCentsSchema.optional(),
    depositCents: DepositCentsSchema.optional(),
    rules: RentalRulesSchema.optional(),
    minDays: RentalMinDaysSchema.optional(),
    maxDays: RentalMaxDaysSchema.optional(),
    condition: ListingConditionSchema.optional(),
    objectKeys: RENTAL_OBJECT_KEYS.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { error: '至少提供一个要修改的字段' })

export type RentalUpdateInput = z.infer<typeof RentalUpdateInputSchema>

// ---------------------------------------------------------------------------
// 查询
// ---------------------------------------------------------------------------

export const RentalSortSchema = z.enum(['newest', 'priceAsc', 'priceDesc'])
export type RentalSort = z.infer<typeof RentalSortSchema>

/**
 * 广场查询。品类**不在查询参数里** —— M0 冻结为仅 `DIGITAL`，给一个恒为 `DIGITAL` 的
 * 筛选项只会误导客户端。
 */
export const RentalFeedQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().optional(),
    sort: RentalSortSchema.default('newest'),
    /** 关键词，匹配标题与描述（与出售 Feed 同一范围）。 */
    q: z.string().trim().min(1).max(50).optional(),
    /** 只列出「能租满 N 天」的商品（`minDays <= N <= maxDays`）。 */
    days: z.coerce.number().int().min(RENTAL_MIN_DAYS).max(RENTAL_MAX_DAYS).optional(),
  })
  .strict()

export type RentalFeedQuery = z.infer<typeof RentalFeedQuerySchema>

export const RentalFeedResponseSchema = z.object({
  items: z.array(RentalCardSchema),
  nextCursor: z.string().nullable(),
})

export type RentalFeedResponse = z.infer<typeof RentalFeedResponseSchema>

// ---------------------------------------------------------------------------
// 错误码
// ---------------------------------------------------------------------------

export const RentalErrorCodeSchema = z.enum([
  /** 403：未通过教育邮箱认证（M0 冻结的出租资格）。 */
  'RENTAL_NOT_ELIGIBLE',
  /** 422：品类不是 DIGITAL（M0 冻结的品类限制）；正常客户端不会触发，是防绕过的兜底。 */
  'RENTAL_CATEGORY_UNSUPPORTED',
  /** 404：出租商品不存在，或对当前查看者不可见（不泄漏存在性）。 */
  'RENTAL_NOT_FOUND',
  /** 403：不是该出租商品的所有者。 */
  'NOT_RENTAL_OWNER',
  /** 409：存在履约中的订单，该字段不可修改（日租价 / 押金）。 */
  'RENTAL_TERMS_LOCKED',
  /** 409：条款已被卖家修改，请重新确认（#707 引入，本单先占位）。 */
  'RENTAL_TERMS_CHANGED',
  /** 422：请求内容未通过审核。 */
  'RENTAL_CONTENT_BLOCKED',
  /**
   * 422：图片尚未上传完成（对象存储里还查不到这个键）。
   *
   * 与 `RENTAL_CONTENT_BLOCKED` 分开：#706 之前出租把图片/上传类问题一律压成「内容否则未通过
   * 审核」，用户会被引导去改文案 —— 而实际问题是他没等 presign→PUT 完成就提交了。客户端据
   * 这个码提示「图片还在上传，请稍候」。
   */
  'RENTAL_IMAGE_NOT_UPLOADED',
  /**
   * 422：图片引用无效（没走完 confirm / 不属于本人 / 已被摘除，或格式、大小不合规）。
   *
   * 与 `RENTAL_IMAGE_NOT_UPLOADED` 分开：一个是「等一等就好」，一个是「这张图不能用，回去重选」。
   */
  'RENTAL_IMAGE_INVALID',
  // —— 订单域（#707 RNT-03）——
  // 每个码都注明 HTTP 状态与触发条件：客户端按 code 直接分支，不必解析 message。
  /** 404：订单不存在，或对当前查看者不可见（不泄漏存在性）。 */
  'RENTAL_ORDER_NOT_FOUND',
  /** 409：所选日期已被占用（含并发接单只赢一笔时的败者）。事务已回滚，无部分占用。 */
  'RENTAL_DATES_OCCUPIED',
  /** 409：申请已过期；服务端在返回前已提交 `EXPIRED` 状态与事件。 */
  'RENTAL_REQUEST_EXPIRED',
  /** 403：当前角色不能执行该操作（如承租人接单、出租人撤回申请）。 */
  'RENTAL_ORDER_ACTION_FORBIDDEN',
  /** 409：订单当前状态不允许该操作（如重复接单、取消非 ACCEPTED 单）。 */
  'RENTAL_ORDER_STATUS_CONFLICT',
  /** 422：不能预约自己发布的出租。 */
  'RENTAL_SELF_REQUEST',
  /** 409：同一 `clientRequestId` 被用于不同的预约内容（幂等键复用）。 */
  'IDEMPOTENCY_KEY_REUSED',
  /** 422：商品当前不可预约（未过审 / 已下架 / 被治理下架 / 非 RENTAL）。 */
  'RENTAL_NOT_BOOKABLE',
  /** 409：已开始取物确认，不能取消预约（#704 M0 冻结：取物确认后取消须 409）。 */
  'RENTAL_PICKUP_STARTED',
  /** 422：取物日期早于今天（Asia/Shanghai 自然日）。 */
  'RENTAL_DATE_PASSED',
  /** 422：所选租期超出该商品允许的 `[minDays, maxDays]`。 */
  'RENTAL_DURATION_INVALID',
  /** 503：账号状态校验暂时拿不到锁，可重试（非业务失败）。 */
  'USER_GUARD_BUSY',
  /** 403：账号被治理限制（发布限制 / 封禁），当前不能执行该动作。 */
  'USER_RESTRICTED',
  // —— 交接与证据（#708 RNT-04）——
  /** 409：交接阶段冲突（顺序错乱、重复确认，或与当前订单状态不符）。 */
  'RENTAL_HANDOVER_STAGE_CONFLICT',
  /** 404：证据不存在，或对当前查看者不可见（不泄漏存在性）。 */
  'RENTAL_EVIDENCE_NOT_FOUND',
  /** 422：证据图片不合法（类型 / 大小 / 前缀不在允许范围）。 */
  'RENTAL_EVIDENCE_INVALID_IMAGE',
  /** 409：证据内容摘要与已登记的不一致（上传后被替换或损坏）。 */
  'RENTAL_EVIDENCE_INTEGRITY',
  /** 409：证据数量超出该阶段上限（每阶段每人最多 3 张）。 */
  'RENTAL_EVIDENCE_LIMIT',
  /** 409：上一单物品尚未归还，当前预约不能取物（预约本身保留，可在前单归还后重试）。 */
  'RENTAL_ITEM_NOT_RETURNED',
  /** 409：取物时间不在租期内（早于 start_date 或晚于 end_date_exclusive）。 */
  'RENTAL_PICKUP_OUTSIDE_PERIOD',
  /** 413：单张证据图片超出大小上限（5 MB）。 */
  'RENTAL_EVIDENCE_TOO_LARGE',
  /**
   * 403：双方之间存在拉黑关系，无法提交或继续该租赁预约。
   *
   * 与商品域的会话阻断同义（拉黑者不能被未拉黑一方继续触达），码名沿用聊天域的既有叫法。
   */
  'CONVERSATION_UNAVAILABLE',
])

export type RentalErrorCode = z.infer<typeof RentalErrorCodeSchema>
