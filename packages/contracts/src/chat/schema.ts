import { z } from 'zod'
import { ListingSellerSchema, ListingStatusSchema, ListingTypeSchema } from '../listings/schema'
import { rentalMessageSchema } from '../rentals/messaging'
import {
  ConversationIdSchema,
  ListingIdSchema,
  MediaIdSchema,
  MessageIdSchema,
  UserIdSchema,
} from '../system/public-id'
import { UserPresenceSchema } from '../users/schema'

/** Chat Domain Contract（Issue #9）。前端和 API 只依赖本目录的字段定义。 */

/**
 * #359 起多一个 LISTING（商品卡）：`MessageDto.content` 存被分享商品的**公开 id**（`lst_…`，
 * 引用而不是用户正文），可渲染字段由服务端富化的 `listing` 投射携带（前端零 N+1）。
 * 媒体仍是独立通道（见下），不在本枚举内。
 */
export const messageTypeSchema = z.enum(['TEXT', 'SYSTEM', 'LISTING'])
export type MessageType = z.infer<typeof messageTypeSchema>

/**
 * 消息投递可见性（#694 M1）。
 *
 * - `DELIVERED`：已通过审核并投递，接收者可读；
 * - `PENDING_REVIEW`：机器判 REVIEW，仅发送者可见（历史、引用摘录、实时事件都不给接收者）；
 * - `REJECTED`：人工复核判 BLOCK，同样只对发送者保留可读状态。
 *
 * 机器判 BLOCK 的文本不会落消息行（发送直接 422），所以本枚举只描述「已落库」的行。
 */
export const messageVisibilitySchema = z.enum(['DELIVERED', 'PENDING_REVIEW', 'REJECTED'])
export type MessageVisibility = z.infer<typeof messageVisibilitySchema>

/**
 * 引用块（#359 3c）的服务端投射：前端拿它直接画「引用条 / 气泡内摘引」，
 * 不需要再回查被引用消息。`excerpt` 由服务端按被引用行的类型合成（TEXT 原文截断、
 * MEDIA `[媒体]`、LISTING `[商品]`、已撤回 `[消息已撤回]`），与会话行摘要同一套可读口径。
 */
export const messageReplySchema = z.object({
  id: MessageIdSchema,
  /** 被引用消息的发送者；SYSTEM 不可被引用，因此运行期恒非 null（仍按可空建模防御）。 */
  senderId: UserIdSchema.nullable(),
  excerpt: z.string().min(1).max(120, '引用摘要最多 120 个字符'),
})
export type MessageReply = z.infer<typeof messageReplySchema>

/**
 * 撤回窗口（#359 3c）：发出后 2 分钟内可撤回，与微信的产品惯例一致。
 * 只约束用户消息（TEXT / LISTING / MEDIA）；SYSTEM 是服务端写入的交易事实，不可撤回。
 */
export const MESSAGE_RECALL_WINDOW_MS = 120_000

/** #67 媒体消息不扩展旧 MessageDto，避免破坏现有文本/交易消息链路。 */
export const mediaKindSchema = z.enum(['IMAGE', 'VOICE'])
export const MEDIA_MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const MEDIA_MAX_VOICE_BYTES = 10 * 1024 * 1024
export const MEDIA_MAX_VOICE_DURATION_MS = 60_000
export const MEDIA_MAX_IMAGE_DIMENSION = 4096
export const MEDIA_IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const
// B1 服务端解析真实时长：仅支持可解析容器的 WebM/MP4/WAV；MP3 无可靠容器时长，从白名单移除。
// WAV（#359 3b）：微信 RecorderManager 的原生输出之一（真机与开发者工具均可），
// RIFF 头里有 fmt.byteRate 与 data.size，服务端可精确解析时长——这是它比 aac/mp3 适合进
// 白名单的原因（aac 的 ADTS 裸流没有可靠容器头）。
export const MEDIA_VOICE_MIME = ['audio/webm', 'audio/mp4', 'audio/wav'] as const
export type MediaKind = z.infer<typeof mediaKindSchema>

export const mediaPresignInputSchema = z.strictObject({
  kind: mediaKindSchema,
  contentType: z.string().min(1),
  // 上限按 kind 在 service 里再收一次；这里用全局最大（VOICE）做 schema 级硬上限，
  // 与服务端的 `stat.size` 复核形成 defense in depth（评审 blocker 1）。
  sizeBytes: z.number().int().positive().max(MEDIA_MAX_VOICE_BYTES),
})
export type MediaPresignInput = z.infer<typeof mediaPresignInputSchema>

export const mediaPresignResponseSchema = z.strictObject({
  uploadUrl: z.url(),
  objectKey: z.string().min(1),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.iso.datetime(),
})
export type MediaPresignResponse = z.infer<typeof mediaPresignResponseSchema>

export const imageMediaMessageInputSchema = z.strictObject({
  kind: z.literal('IMAGE'),
  objectKey: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().positive().max(MEDIA_MAX_IMAGE_BYTES),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** #67 发送幂等键；语义同 `messageSendInputSchema.clientRequestId`。 */
  clientRequestId: z.uuid().optional(),
  /** 引用某条消息（#359 3c）：被引用行必须属于同一会话、可引用类型且未撤回。 */
  replyToId: MessageIdSchema.optional(),
})
export type ImageMediaMessageInput = z.infer<typeof imageMediaMessageInputSchema>

export const voiceMediaMessageInputSchema = z.strictObject({
  kind: z.literal('VOICE'),
  objectKey: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().positive().max(MEDIA_MAX_VOICE_BYTES),
  durationMs: z.number().int().positive(),
  /** #67 发送幂等键；语义同 `messageSendInputSchema.clientRequestId`。 */
  clientRequestId: z.uuid().optional(),
  /** 引用某条消息（#359 3c）；语义同图片。 */
  replyToId: MessageIdSchema.optional(),
})
export type VoiceMediaMessageInput = z.infer<typeof voiceMediaMessageInputSchema>

export const mediaMessageInputSchema = z.discriminatedUnion('kind', [
  imageMediaMessageInputSchema,
  voiceMediaMessageInputSchema,
])
export type MediaMessageInput = z.infer<typeof mediaMessageInputSchema>

/**
 * 媒体消息 DTO。**不扩展** `MessageDto`（媒体正文不在消息流里，见文件顶部注释），
 * 因此撤回/引用这两件事必须在两处各自表达：这里与 `messageDtoSchema`。
 *
 * 撤回后 `url` 为空串、`sizeBytes` 归零、尺寸/时长为 null —— 客户端按 `recalledAt`
 * 渲染撤回碑，不下载、不播放（字节仍在存储里，审计与「对方可能已缓存」的事实不变）。
 */
export const mediaMessageDtoSchema = z.strictObject({
  id: MessageIdSchema,
  conversationId: ConversationIdSchema,
  senderId: UserIdSchema,
  kind: mediaKindSchema,
  mediaId: MediaIdSchema,
  url: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  durationMs: z.number().int().positive().nullable(),
  /** 撤回时间（#359 3c）；未撤回为 null。 */
  recalledAt: z.iso.datetime().nullable(),
  /** 引用块投射（#359 3c）；无引用为 null。 */
  replyTo: messageReplySchema.nullable(),
  /** #694 M1：DELIVERED 对双方可见；PENDING_REVIEW 仅发送者可见。 */
  visibility: messageVisibilitySchema,
  createdAt: z.iso.datetime(),
})
export type MediaMessageDto = z.infer<typeof mediaMessageDtoSchema>

/**
 * 媒体历史查询（`GET /conversations/:id/media`）。
 * `cursor` 与列表其他接口一致：不透明字符串，前端只原样回传（不得解析或构造）。
 */
export const mediaListQuerySchema = z.object({
  /** 上一页返回的 `nextCursor`；缺省从最新一页开始。 */
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})
export type MediaListQuery = z.infer<typeof mediaListQuerySchema>

export const mediaListResponseSchema = z.strictObject({
  items: z.array(mediaMessageDtoSchema),
  nextCursor: z.string().nullable(),
})
export type MediaListResponse = z.infer<typeof mediaListResponseSchema>

/** #67 独立媒体实时事件；不并入旧 realtimeServerEventSchema，兼容未接入媒体的客户端。 */
export const mediaRealtimeEventSchema = z.strictObject({
  type: z.literal('media.new'),
  conversationId: ConversationIdSchema,
  media: mediaMessageDtoSchema,
})
export type MediaRealtimeEvent = z.infer<typeof mediaRealtimeEventSchema>

/** 查看者在会话中的角色。会话严格双人（买家 + 卖家），角色决定未读列与可见性判定。 */
export const conversationRoleSchema = z.enum(['buyer', 'seller'])
export type ConversationRole = z.infer<typeof conversationRoleSchema>

/** 聊天顶部商品卡的最小字段；取值规则与 #6 的商品卡片一致（脏数据不 500）。 */
export const conversationListingSchema = z.object({
  id: ListingIdSchema,
  title: z.string(),
  priceCents: z.number().int(),
  status: ListingStatusSchema,
  coverUrl: z.url().nullable(),
})
export type ConversationListing = z.infer<typeof conversationListingSchema>

export const conversationUserSchema = z.object({
  id: UserIdSchema,
  nickname: z.string(),
  /** users.avatar_url 可空（DB 同款）；聊天列表/详情的头像位需要它，冻结前与前端确认。 */
  avatarUrl: z.url().nullable(),
})
export type ConversationUser = z.infer<typeof conversationUserSchema>

/**
 * 会话列表摘要的消息类型：比 `messageTypeSchema` 多一个 `MEDIA`。
 *
 * 媒体消息刻意不进 `MessageDto`（见文件顶部注释），但**必须**能作为会话行摘要出现：
 * 否则对方只发了图片/语音时，列表既没有预览、红点也不会亮（#67 第四步）。
 * `LISTING`（#359）同理：正文是商品公开 id 不是可读文本，服务端把摘要翻成 `[商品]`
 * （`conversationLastMessageSchema.content` 与 MEDIA 的 `[图片]`/`[语音]` 同一口径）。
 */
export const conversationLastMessageTypeSchema = z.enum(['TEXT', 'SYSTEM', 'MEDIA', 'LISTING'])
export type ConversationLastMessageType = z.infer<typeof conversationLastMessageTypeSchema>

/**
 * 会话行内直接可渲染的「最后一条消息」摘要，由服务端组装——前端拿它渲染列表行，
 * 不必对每个会话再拉一次消息页（N+1）。content 是原文：TEXT 即文本，
 * SYSTEM 为 `tx.*` JSON 原文，由前端按既有解析规则处理。
 *
 * `MEDIA` 是例外：媒体正文不在消息流里（客户端拿不到消息行推断是图还是语音），
 * 所以服务端直接把 `content` 填成可读文案（`[图片]` / `[语音]`），前端原样渲染。
 */
export const conversationLastMessageSchema = z.object({
  type: conversationLastMessageTypeSchema,
  content: z.string(),
  /** SYSTEM 消息没有发送者；与 MessageDto.senderId 同口径。 */
  senderId: UserIdSchema.nullable(),
  createdAt: z.iso.datetime(),
})
export type ConversationLastMessage = z.infer<typeof conversationLastMessageSchema>

export const conversationDtoSchema = z.object({
  id: ConversationIdSchema,
  listingId: ListingIdSchema,
  /** 同一会话对买卖双方输出不同的 role，前端据此渲染「我发出的 / 对方发出的」。 */
  role: conversationRoleSchema,
  listing: conversationListingSchema,
  listingType: ListingTypeSchema.optional(),
  /** 会话对面的用户；SYSTEM 消息没有发送者，但会话必有双方。 */
  counterpart: conversationUserSchema,
  /**
   * 对方的在线态（#359 第五点）。会话页顶部栏在昵称旁渲染它。
   *
   * 为什么是 `ConversationDto` 的**兄弟字段**而不是塞进 `counterpart`：`conversationUserSchema`
   * 被 `MessageDto.sender` 复用，塞进去会让每条消息的发送者都背上一次在线态查询（N+1），
   * 而这里只需要「会话对方」这一个用户的值。
   *
   * 口径与 `PublicUserProfileSchema.presence` 同源（同一个 `UserPresenceSchema`、
   * 同一个进程内登记表），端上两处不会各说各话。
   */
  counterpartPresence: UserPresenceSchema,
  /** 查看者的未读数；调用 read 端点后归 0。 */
  unreadCount: z.number().int().nonnegative(),
  /**
   * **对方那一侧**的 `last_read_at`（ISO；对方从未读过为 null）。
   *
   * 不复用 `unreadCount`：它只表达「我」的未读，推不出对方读到了哪一条。
   * 查看者据此渲染自己消息的「已读」：`message.createdAt <= counterpartLastReadAt`
   * 即对方已读到该条（服务端 read 端点推进的是**读写者自己**那一侧，两者的
   * `last_read_at` 是 conversations 表的两个独立列）。
   */
  counterpartLastReadAt: z.iso.datetime().nullable(),
  /** 最新一条消息；会话刚建立还没有任何消息时为 null（此时行内渲染占位文案）。 */
  lastMessage: conversationLastMessageSchema.nullable(),
  lastMessageAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
})
export type ConversationDto = z.infer<typeof conversationDtoSchema>

export const messageDtoSchema = z
  .object({
    id: MessageIdSchema,
    conversationId: ConversationIdSchema,
    /** SYSTEM 消息可为 null；TEXT 必有（DB CHECK messages_text_requires_sender 同源收紧）。 */
    senderId: UserIdSchema.nullable(),
    sender: conversationUserSchema.nullable(),
    type: messageTypeSchema,
    content: z.string(),
    /**
     * LISTING 消息（#359）的可渲染投射，由服务端在历史端点与 `message.new` 推送里**同源**
     * 组装（前端拿它直接画卡片，零 N+1）：字段与会话头商品卡 `conversationListingSchema` 一致。
     *
     * TEXT / SYSTEM 恒 `null`；LISTING 的商品被物理删除后也为 `null`（客户端按失效卡渲染）。
     * `.optional()` 沿袭 `listingNo` 先例（#191）：老客户端手里的 DTO 可以省字段，
     * 服务端恒携带 —— 缺省与 `null` 同义。
     */
    listing: conversationListingSchema.nullable().optional(),
    /** 租赁系统卡。旧客户端可直接显示 content 中的事件文案。 */
    rental: rentalMessageSchema.optional(),
    /**
     * 撤回时间（#359 3c）；未撤回为 null。撤回后正文在 DB 保留（审计），但客户端
     * 必须按「撤回碑」渲染，不得再展示 `content`。
     */
    recalledAt: z.iso.datetime().nullable(),
    /** 引用块投射（#359 3c）；无引用为 null。被引用行已撤回时 excerpt 为 `[消息已撤回]`。 */
    replyTo: messageReplySchema.nullable(),
    /** #694 M1 投递可见性：接收者只会拿到 DELIVERED，发送者还可拿到自己的待审/被拒消息。 */
    visibility: messageVisibilitySchema,
    createdAt: z.iso.datetime(),
  })
  // DB 的 CHECK 只保证「TEXT ⟹ sender_id 非空」；这里同步收紧到联合完整性，
  // 实现 bug 把违约行发出去时在此炸掉，而不是把残缺 DTO 交给前端。
  .refine((m) => m.type === 'SYSTEM' || (m.senderId !== null && m.sender !== null), {
    path: ['senderId'],
    error: 'TEXT 消息必须有发送者',
  })
export type MessageDto = z.infer<typeof messageDtoSchema>

// ---------------------------------------------------------------------------
// 请求
// ---------------------------------------------------------------------------

/** `.strict()`：多余字段直接 422，而不是静默丢弃（与 auth/listings 一致）。 */
export const conversationCreateInputSchema = z.strictObject({ listingId: ListingIdSchema })
export type ConversationCreateInput = z.infer<typeof conversationCreateInputSchema>

/**
 * TEXT 发送体；SYSTEM 由 #11 的交易流程在服务端写入，不接受客户端提交。
 *
 * `type` 可选：本端点在 #359 之前只收 `{ content }`，升级后的客户端可以显式带判别值
 * `type: 'TEXT'`（与 LISTING 体同风格）。两种形态都接受，避免「加一种消息类型」变成
 * 「所有 TEXT 发送方必须同步升级」的破坏性变更。
 */
export const messageSendInputSchema = z.strictObject({
  type: z.literal('TEXT').optional(),
  content: z.string().trim().min(1, '消息不能为空').max(2000, '消息最多 2000 个字符'),
  /**
   * #67 发送幂等键：客户端为「一次新发送」生成的 UUID，重试同一条消息时**沿用同一个值**。
   *
   * 服务端以 `(senderId, conversationId, clientRequestId)` 唯一约束去重：命中同键且内容
   * 指纹一致 → 返回已创建的消息；同键但内容不同 → 409 `IDEMPOTENCY_KEY_REUSED`。
   *
   * 可选是为了不打断尚未升级的旧客户端：缺省时退化为非幂等发送（与升级前行为一致）。
   * 新客户端必须始终携带。
   */
  clientRequestId: z.uuid().optional(),
  /** 引用某条消息（#359 3c）：被引用行必须属于同一会话、可引用类型且未撤回。 */
  replyToId: MessageIdSchema.optional(),
})
export type MessageSendInput = z.infer<typeof messageSendInputSchema>

/**
 * LISTING（#359）发送体：分享一条商品卡消息。
 *
 * `listingId` 是商品的公开 id，落库进 `messages.content`；`type` 必填（新形态没有旧客户端
 * 负担），让「文本 / 商品卡」在路由处一眼可辨。商品不存在 / 非在售 / 未过审（即公开不可见）
 * → 404 `LISTING_NOT_FOUND`。
 */
export const listingMessageSendInputSchema = z.strictObject({
  type: z.literal('LISTING'),
  listingId: ListingIdSchema,
  /** 幂等键语义与 TEXT 完全同源（同一 `sendKey` 通道，同键不同商品 → 409）。 */
  clientRequestId: z.uuid().optional(),
})
export type ListingMessageSendInput = z.infer<typeof listingMessageSendInputSchema>

/**
 * `POST /conversations/:id/messages` 的请求体。
 *
 * 用 `z.union` 而不是 `z.discriminatedUnion`：TEXT 的 `type` 必须可选（见上），判别式联合
 * 要求判别键在两侧都必填。两个成员都是 `.strict()` 且字段不重叠（`content` / `listingId`），
 * 因此不存在歧义输入。
 */
export const messageSendBodySchema = z.union([
  listingMessageSendInputSchema,
  messageSendInputSchema,
])
export type MessageSendBody = z.infer<typeof messageSendBodySchema>

export const conversationListQuerySchema = z.strictObject({
  listingType: ListingTypeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  /**
   * 不透明字符串：服务端对 `(lastMessageAt, id)` 编码，前端禁止解析或构造，只能原样回传。
   * 用 cursor 而不是 offset：每条新消息都会 bump lastMessageAt（conversations 表的排序键），
   * offset 翻页必然重复/漏项——与 #6 冻结契约对商品 feed 的同一结论一致。
   */
  cursor: z.string().min(1).optional(),
})
export type ConversationListQuery = z.infer<typeof conversationListQuerySchema>

/**
 * 不另给 `hasMore` / `total`：与 #6 商品 feed 的冻结契约同一结论——
 * `nextCursor !== null` 已表达"还有下一页"，`total` 需要额外一次 COUNT 且无限滚动用不到。
 */
export const conversationListResponseSchema = z.object({
  /** 按 lastMessageAt 降序，DB 两个 (role, lastMessageAt) 索引支撑。 */
  items: z.array(conversationDtoSchema),
  nextCursor: z.string().nullable(),
})
export type ConversationListResponse = z.infer<typeof conversationListResponseSchema>

/** #74「想要的人」以该商品已建立会话的买家为源；仅商品卖家有权查看。 */
export const chatWatchersQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).optional(),
})
export type ChatWatchersQuery = z.infer<typeof chatWatchersQuerySchema>

export const chatWatchersResponseSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      user: ListingSellerSchema,
      startedAt: z.iso.datetime(),
      /**
       * 该买家与**本商品**的那条会话。一人一条（`conversations_listing_id_buyer_id_uq`
       * 在 DB 层保证），所以名单上的每一行都对应一条确定的会话，卖家点名字就是打开它 ——
       * 不必再按「商品 + 买家」去会话列表里找 id。
       */
      conversationId: ConversationIdSchema,
    }),
  ),
  nextCursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
})
export type ChatWatchersResponse = z.infer<typeof chatWatchersResponseSchema>

/**
 * 未读总数（#67）。**独立端点**，与通知域 `GET /notifications/unread-count` 同款：
 * 底部导航红点只要一个数字，不该为它拉一整页会话。
 *
 * 与列表行 `ConversationDto.unreadCount` 共用同一套 SQL 未读判据（store），
 * 因此它**恒等于**「把全部会话的 unreadCount 相加」，不受 `limit` / 游标分页影响。
 */
export const conversationUnreadCountSchema = z.object({
  unreadCount: z.number().int().nonnegative(),
})
export type ConversationUnreadCount = z.infer<typeof conversationUnreadCountSchema>

export const messageListQuerySchema = z.object({
  /** 游标分页：上一页最早一条消息的 id；缺省从最新一页开始。 */
  before: MessageIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
})
export type MessageListQuery = z.infer<typeof messageListQuerySchema>

export const messageListResponseSchema = z.object({
  /** 按 (createdAt, id) 升序返回，与 DB 索引 messages_conversation_id_created_at_id_idx 一致。 */
  items: z.array(messageDtoSchema),
  /** null = 已到最早一页；否则作为下一次请求的 before 原样回传。 */
  nextCursor: MessageIdSchema.nullable(),
})
export type MessageListResponse = z.infer<typeof messageListResponseSchema>

// ---------------------------------------------------------------------------
// WebSocket 实时协议（apps/api/src/modules/realtime）
// ---------------------------------------------------------------------------
//
// 冻结的三条连接语义（前端据此实现连接/重连）：
// ① 鉴权：upgrade 握手用 session cookie（浏览器同源 WS 自动携带），与 HTTP 同一身份。
// ② 失败：未认证时服务端在 upgrade 前拒绝（HTTP 401，连接不会建立），
//    客户端处理 onerror/onclose 即可，不存在「连上后再收错误帧」的状态。
// ③ 推送范围：服务端把「当前用户参与的全部会话」的新消息推给该连接，
//    没有 subscribe 帧——客户端不需要（也无法）选择订阅某个会话。

/** 服务端 → 客户端。消息先落库再推送；离线端重连后用历史端点补齐，推送不保证不重不漏。 */
export const realtimeServerEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message.new'),
    conversationId: ConversationIdSchema,
    message: messageDtoSchema,
  }),
  /**
   * 会话读位被推进：`POST /conversations/:id/read` 落库成功后推送（与 message.new
   * 同一「先落库再推送」语义）。
   *
   * 推给会话双方而不是只推给对方：同一个人可能有多个连接 / 多台设备，其它连接也要
   * 同步读位。客户端按 `readerId` 与自己比对 —— 只有 `readerId !== me` 才把自己发的
   * 消息翻成「已读」，否则本人这次读操作会被误当成「对方已读」。
   */
  z.object({
    type: z.literal('conversation.read'),
    conversationId: ConversationIdSchema,
    /** 读位被推进的那一方（即调用 read 端点的用户）。 */
    readerId: UserIdSchema,
    /** 推进到的时刻（ISO，服务端权威）；`createdAt <= readAt` 的消息算已读。 */
    readAt: z.iso.datetime(),
  }),
  /**
  /**
   * 某个用户的在线态变了（#359 第五点）。
   *
   * **推给谁**：与该用户有会话的其它用户（对方），不是全站 —— 广播范围由
   * `ConversationStore.listCounterpartUserIds` 收口，与 `message.new` 的
   * `pushToUsers` 语义同源。
   *
   * **只推「变在线」**：在线态的口径是「最近一次已认证活动在 `PRESENCE_ONLINE_TTL_MS`
   * 窗口内」（见 `users/schema.ts` 的 `UserPresenceSchema`）。服务端能观察到的**转变**
   * 只有离线→在线（`touch` 的那一刻）；在线→离线没有对应的服务端事件（TTL 到期的瞬间
   * 没有任何请求），所以**由客户端按同一个 TTL 常量在本地过期**，服务端的 HTTP 读模型
   * （`ConversationDto.counterpartPresence.online`）也已在读取那一刻算好了同一个结论。
   * 收方拿到 `presence.online === false` 是可能的（读到已被 TTL 过期的值），照常渲染。
   */
  z.object({
    type: z.literal('presence.changed'),
    /** 在线态发生变化的那个用户（公开 id）。 */
    userId: UserIdSchema,
    presence: UserPresenceSchema,
  }),
  /**
   * 消息被撤回（#359 3c）：推给会话双方（同一人多连接/多设备也要同步）。
   * 客户端按 `messageId` 把本地那条翻成「撤回碑」；离线端重连后由历史端点
   * 的 `recalledAt` 兜底（与 message.new 的「不保证不重不漏」同一语义）。
   */
  z.object({
    type: z.literal('message.recalled'),
    conversationId: ConversationIdSchema,
    messageId: MessageIdSchema,
    /** 撤回时间（ISO，服务端权威）。 */
    recalledAt: z.iso.datetime(),
    /** 撤回者（即消息发送者本人；SYSTEM 不可撤回）。 */
    recalledBy: UserIdSchema,
  }),
  z.object({ type: z.literal('pong') }),
])
export type RealtimeServerEvent = z.infer<typeof realtimeServerEventSchema>

/** 客户端 → 服务端。P0 只有保活；typing / 已读回执不在本 Issue 范围。 */
export const realtimeClientEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
])
export type RealtimeClientEvent = z.infer<typeof realtimeClientEventSchema>

// ---------------------------------------------------------------------------
// 错误码：本 domain 新增的部分。其余复用 `auth` 的 `UNAUTHENTICATED`（401）
// 与 `system` 的 `VALIDATION_FAILED` / `INTERNAL_ERROR`。
// ---------------------------------------------------------------------------

export const ChatErrorCodeSchema = z.enum([
  /** 404：会话 id 不存在，或查看者不是会话双方（404 而非 403，不泄漏存在性）。 */
  'CONVERSATION_NOT_FOUND',
  /** 404：创建会话时 listingId 不存在；#359 起也覆盖商品卡发送（商品不存在 / 非在售 / 未过审）。 */
  'LISTING_NOT_FOUND',
  /** 409：买家 = 卖家（与 DB CHECK conversations_buyer_id_differs_from_seller_id 同源）。 */
  'CANNOT_CHAT_WITH_SELF',
  'MEDIA_OBJECT_NOT_FOUND',
  'MEDIA_OBJECT_INVALID',
  'MEDIA_DURATION_EXCEEDED',
  'MEDIA_DIMENSION_EXCEEDED',
  'MEDIA_NOT_FOUND',
  /**
   * 409：同一个 `clientRequestId` 被用来发送**内容不同**的消息（幂等键复用）。
   * 服务端拒绝而不是静默返回旧消息，否则调用方会以为新内容已送达。
   */
  'IDEMPOTENCY_KEY_REUSED',
  /** 404：消息不存在，或不在当前会话里（撤回/引用共用，不泄漏跨会话存在性）。 */
  'MESSAGE_NOT_FOUND',
  /** 422：被引用的消息不可用（类型不可引用——SYSTEM、已撤回）。 */
  'MESSAGE_REPLY_INVALID',
  /**
   * 422：消息被内容安全策略判 BLOCK（#694 M1，文字与聊天图片共用）。不落可见消息行，
   * 客户端按失败气泡渲染并允许用户修改后重发（同一个 clientRequestId 不应重试同一段内容）。
   */
  'MESSAGE_CONTENT_BLOCKED',
  /**
   * 422：语音消息的音频审核上游尚未接入（#694 M1 v1）。服务端显式关闭新语音发送而不是
   * 未审核直发；历史语音仍可读。接入音频审核后移除本码。
   */
  'VOICE_SEND_DISABLED',
  /** 503：审核上游不可用/超时（#694 M1 fail-closed），消息未落库，可原样重试。 */
  'CONTENT_MODERATION_UNAVAILABLE',
  /** 403：撤回者不是消息发送者本人（SYSTEM 不可撤回）。 */
  'MESSAGE_RECALL_FORBIDDEN',
  /**
   * 403：会话当前不可用（#466 拉黑守卫）。**中性码**：拉黑关系建立后，既有会话双方
   * 与新建会话的尝试都得到同一个码与同一条文案——报错不区分「谁拉黑了谁」，
   * 也不与其它失败区分，避免把拉黑状态变成可探测的信息（Issue #466 验收原话
   * 「报错不暴露对方黑名单」）。守卫实现见 `blocks` store 的 `existsBlockBetween`。
   */
  'CONVERSATION_UNAVAILABLE',
  /** 409：超出撤回窗口（`MESSAGE_RECALL_WINDOW_MS`）。 */
  'MESSAGE_RECALL_WINDOW_EXCEEDED',
  'MESSAGE_RATE_LIMITED',
  'MEDIA_RATE_LIMITED',
  'CONVERSATION_RATE_LIMITED',
])
export type ChatErrorCode = z.infer<typeof ChatErrorCodeSchema>
