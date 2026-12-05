/**
 * User Domain 公开读模型契约（Issue #122）。
 *
 * 这是**他人主页**的读模型：任何登录 / 匿名用户都能看某一个 userId 公开出来的那一层。
 * 它**不是**认证域的 `Me`（`@fish/contracts/auth/user`）：`Me` 是「当前登录用户自己的」
 * 私有模型，两者字段边界不同，直接复用会把私有字段带进公开响应。因此本域独立定义。
 *
 * ## 写进契约的隐私边界（本 Issue 的验收核心）
 *
 * 公开 DTO **只有** `id / uid / nickname / avatarUrl / authStatus / signature / joinedDays /
 * activeCount / soldCount / presence` 十个字段（`signature` 是 #179 新增的个性签名，
 * `presence` 是 #359 第五点新增的在线态；`uid` 是 #703 新增的人类可读标识，随机 10 位、
 * 不可顺序枚举，与公开主页同口径匿名可见）。
 * 以下字段**在任何情况下都不得出现在响应里**（不是"当前没有数据所以为空"，而是**契约里
 * 根本没有这个字段**）：
 *
 * - `campusEmail`（校园认证绑定）、`role` —— 表里有，但永远不进公开 DTO；
 *   `studentNo` / `passwordHash` 两列已随 #703 删除，不再存在；
 * - `campus`（校区）：#86（2026-09-22 产品冻结）后**产品整体不采集、不公开校区**，
 *   DB 列已删除，不存在任何「可见性偏好」语义——不是"暂缓公开"，是永久移除（#86 F 节）。
 * - `phone`（明文手机号）：服务端保存，任何 DTO 只出派生态（`auth/user.ts` 的
 *   `phoneBound` / `maskedPhone`），公开 DTO 两者皆不含。
 * - `goodRate`（好评率）：`transaction_reviews` 表（`packages/db/src/schema/transaction-reviews.ts`）
 *   与 `@fish/contracts/transaction-reviews/schema` 契约（#195 PR2）都已存在，但评价按交易参与方授权，
 *   聚合口径（分母取什么、样本量下限、是否展示）**尚未定义**，因此本公开 DTO 仍不出这个字段。
 *   `listing-detail` 对卖家好评率已经是「契约没有 → 传 null → 整行不渲染」的同款处理。
 * - `following`（是否已关注）：关注关系已按 #188 拆成独立的 follows Domain
 *   （`@fish/contracts/follows/schema`），但它**仍然不属于这份匿名公开读模型** ——
 *   关注状态随「看的人是谁」而变，塞进来就等于让一个匿名端点带视角，与 #122
 *   「同一响应给所有人」的口径冲突。本人视角走 `GET /users/:userId/follow`。
 *
 * `joinedAt` 也不出：它和 `joinedDays` 是同一事实的两种表达，两个字段必然漂移。
 * 口径由服务端固定，端上不再自己算（见 `joinedDays` 注释）。
 */
import { AuthStatusSchema, UidSchema } from '@fish/contracts/auth/user'
import {
  type ListingFeedResponse,
  ListingFeedResponseSchema,
} from '@fish/contracts/listings/schema'
import { z } from 'zod'
import { PublicPassSummarySchema } from '../growth/schema'
import { UserIdSchema } from '../system/public-id'

/**
 * 用户 id。路由层的路径参数校验也用它 —— 非法 uuid 在被绑到 `users.id`（uuid 列）之前
 * 就要挡住，否则驱动会抛 `invalid input syntax for type uuid` 变成 500，
 * 而本域的契约是「非法 uuid 与不存在都是 404」（与 `listings` 的 `ListingIdSchema` 同款用途）。
 */
export const PublicUserIdSchema = UserIdSchema

export type PublicUserId = z.infer<typeof PublicUserIdSchema>

/**
 * 在线判定窗口（#359 第五点）：`now - lastActiveAt < PRESENCE_ONLINE_TTL_MS` 即在线。
 *
 * 服务端按它算 `UserPresence.online`；**客户端也拿同一个常量**把在线态在本地过期
 * （实时事件只在「变在线」时推，见 `chat/schema.ts` 的 `presence.changed`），
 * 两端的窗口必须同源，否则会出现「服务端说离线、客户端还画着绿点」。
 */
export const PRESENCE_ONLINE_TTL_MS = 60_000

/**
 * 用户在线态（#359 第五点）。
 *
 * 口径：**已认证活动 + TTL**，不是「WebSocket 连接还在不在」—— 小程序端当前没有
 * 实时客户端（#213→#220 链未合入 main），若只认 WS 连接，端上永远没有人在线。
 * 所以服务端把「最近一次已认证活动」（HTTP 请求或 WS 心跳）记进进程内的登记表，
 * `online = 最近活动在 TTL 窗口内`。
 *
 * 两个字段的取值语义：
 * - `online`：服务端**读取这一刻**的判定结果（活动窗口内）；
 * - `lastActiveAt`：最后一次已认证活动的时刻（ISO，**在线时也照给**，客户端据此
 *   在本地越过 TTL 后自行翻成离线）；服务端自本次进程启动以来没见过该用户活动时为
 *   `null`（进程重启会丢掉登记表，见 `apps/api/src/modules/presence/presence.ts`），
 *   此时客户端的降级文案是「离线」，不编造一个「最后活跃」时刻。
 *
 * 隐私边界（Owner 2026-09-30 拍板）：在线态**给他人看**——他人主页与商品详情的卖家行
 * 都要显示（#359 第五点的三处展示位）。因此它是公开读模型的一部分，匿名访客也能读到。
 * 这一条是产品决策，不是实现泄漏；若要收回到「仅登录用户可见」，改动点是服务端在
 * 匿名视角把 `presence` 恒置 `{ online: false, lastActiveAt: null }` 并同步本注释。
 */
export const UserPresenceSchema = z.object({
  online: z.boolean(),
  lastActiveAt: z.iso.datetime().nullable(),
})

export type UserPresence = z.infer<typeof UserPresenceSchema>

/**
 * 公开用户资料。
 *
 * `avatarUrl` 与 `MeSchema` 同口径用 `z.url().nullable()`：库里是**无约束 text**，
 * 历史脏值由服务端降级为 `null`，不让一个人的脏头像把整页打成 500。
 */
export const PublicUserProfileSchema = z.object({
  pass: PublicPassSummarySchema.optional(),
  id: PublicUserIdSchema,
  /** 人类可读 UID（#703）：10 位数字字符串，展示为「UID 1234567890」；匿名可见。 */
  uid: UidSchema,
  nickname: z.string(),
  avatarUrl: z.url().nullable(),
  authStatus: AuthStatusSchema,
  /**
   * 个性签名（#179）：用户主动公开的自我介绍，`null` = 未填写或已清空。
   * 服务端存 trim 后的原文（可能多行），展示层自行取首行。
   * 这是用户自填的自述内容，不是平台侧资料——不属于下方「任何情况下不得出现」
   * 的隐私清单；该清单（学号 / 邮箱 / 手机号 / role / 评价 / 关注）不变。
   */
  signature: z.string().nullable(),
  /**
   * 加入天数（服务端算，下限 1）。
   *
   * 口径：`max(1, floor((now - created_at) / 86400000))`——按**已过的 24 小时整数倍**取整，
   * 而不是日历日差：仓库里既有的时间判断全是 elapsed 差值语义（`transactions` 的
   * `lockedUntil`、`wishes` 的 `poolCache.expiresAt`），没有任何服务端时区约定
   * （全仓无 `Asia/Shanghai` / `TZ`），按日历日算就必须先引入一个"服务端时区"。
   *
   * 下限 1 是刻意的：加入当天不能显示「加入 0 天」。
   * 副作用（明确接受）：满 24 小时不涨，满 48 小时才从 1 变 2，即「N 天」表示
   * `[ (N-1)*24h, N*24h )` 之外的滞后一天区间——它是"加入满几天"的保守下界，不会虚报。
   */
  joinedDays: z.number().int().min(1),
  /** 在售商品数（`listings.status = 'ACTIVE'` 且 seller 是 TA）；服务端 COUNT。 */
  activeCount: z.number().int().nonnegative(),
  /**
   * 已售出件数：`listings.status = 'SOLD'` 且 `governance_delisted_at IS NULL`、seller 是 TA，服务端 COUNT。
   *
   * 口径与 `GET /users/:id/listings?status=SOLD` 那个列表**逐字同源同条件**（#565 复核订正）：
   * 页头/分段头写「已售出 N 件」，点开必须正好是 N 件。原先取的是
   * `transactions.status = 'COMPLETED'` 的成交条数——那是另一个数据源，平台治理下架的商品
   * 成交后两个源各自一侧算、另一侧不算，段头与列表会自相矛盾。语义因此从「成交笔数」变成
   * 「公开可见的已售商品数」（被平台下架的商品不计入，因为它在列表里也不出现）。
   *
   * 注意与 `profile` 域「我发布的商品」不是同一个数：那边是**历史发布总数**。
   */
  soldCount: z.number().int().nonnegative(),
  /**
   * 在线态（#359 第五点）。他人主页的头像右侧要显示它；商品详情页的卖家行复用同一个
   * 端点（`GET /users/:id/public`）拿到的这份值，因此两屏不可能各说各话。
   *
   * 公开可见是刻意的（见 `UserPresenceSchema` 的隐私边界注记）。
   */
  presence: UserPresenceSchema,
})

export type PublicUserProfile = z.infer<typeof PublicUserProfileSchema>

/**
 * `GET /users/:userId/listings` 的查询参数。
 *
 * `sellerId` 由路径参数蕴含（**不允许**出现，`strictObject` 报 422）；除 `limit` / `cursor`
 * 外只多一个可选 `status`（#565）：
 *
 * - **缺省或 `ACTIVE`**：在售列表（`status = 'ACTIVE'` 且审核通过），即 #122 的原口径；
 * - **`SOLD`**：已售出列表，供他人主页的「已售出」分段使用。
 *
 * `OFFLINE` / `RESERVED` 一律 422。已下架（卖家自下架 / 审核中 / 不过审 / 平台下架）与
 * 已预定的商品不属于公开读模型，值域枚举把"静默忽略后再悄悄放宽过滤"堵在契约层。
 *
 * `status` **刻意不给 `default('ACTIVE')`**：让「没传」与「显式传 ACTIVE」在解析结果里
 * 可区分 —— 既有在售调用方（PC 他人主页、小程序首屏）不必改动，服务端把 `undefined`
 * 当作 `ACTIVE` 处理（`apps/api/src/modules/users/service.ts`）。
 *
 * `limit` 的边界与公开 Feed（`ListingFeedQuerySchema`）逐字相同：默认 20、上限 50。
 */
export const PublicUserListingsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  /** 不透明字符串：服务端对 `(created_at, id)` 编码，前端禁止解析或构造，只原样回传。 */
  cursor: z.string().min(1).optional(),
  /** 列表口径：缺省 = 在售；`SOLD` = 已售出。其余状态不存在于公开读模型。 */
  status: z.enum(['ACTIVE', 'SOLD']).optional(),
})

export type PublicUserListingsQuery = z.infer<typeof PublicUserListingsQuerySchema>

/**
 * 在售列表的响应体：**直接复用**公开 Feed 的 `ListingFeedResponseSchema`
 * （`{ items: ListingCard[], nextCursor }`），不另立一份同形 schema。
 *
 * 复用而不是自建的理由：`ListingCard` 的字段（含封面 URL 的拼法）与 feed 必须完全一致，
 * 两份 schema 会漂移；游标语义（`nextCursor !== null` 即还有下一页）也必须同源。
 * 本域只负责"查谁 + 取哪一段（在售 / 已售出）"，投影与分页口径归 listings 域。
 */
export const PublicUserListingsResponseSchema = ListingFeedResponseSchema

export type PublicUserListingsResponse = ListingFeedResponse

/**
 * 本域的错误码值域（路由层据此收窄，见 `UserServiceError`）。
 *
 * `USER_NOT_FOUND` 同时覆盖两种输入：**非法 uuid 的路径参数**与**合法但不存在 / 不可见
 * 的用户**。不区分是刻意的——与 `listings` 的 `LISTING_NOT_FOUND`（「商品不存在**或不可见**」）
 * 同一取舍：这条路径任何匿名请求都能稳定触发，区分「格式错」与「不存在」等于给出一份
 * 用户 id 空间的探针。
 */
export const UserErrorCodeSchema = z.enum(['USER_NOT_FOUND'])

export type UserErrorCode = z.infer<typeof UserErrorCodeSchema>
