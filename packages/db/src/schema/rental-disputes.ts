import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { createdAt, primaryKey, timestamps, timestamptz } from './common'
import { messages } from './messages'
import { rentalOrders } from './rental-orders'
import { users } from './users'

/**
 * 租赁争议（#710 RNT-06）。
 *
 * ## 为什么不能复用 `disputes`（交易争议）表
 *
 * 交易争议的 `transaction_id` 是 `transactions` 的**真外键**，一张表只能指向一种业务对象；
 * 而租赁争议要挂的是 `rental_orders`。两者共享的只有「结论四件套 + 终态」这一形状，
 * 枚举（损坏 / 失联 / 押金）、附件与证据关联都不同（见 #704 M0 第 5、7、8 条）。
 * 硬塞进 `disputes` 要么把 `transaction_id` 改成多态裸 uuid（丢掉存在性兜底），
 * 要么给一张表加两套互斥外键 —— 两条都比独立表差。
 *
 * ## 争议**不改变履约事实**
 *
 * 票面验收第一条：已完成订单仍可保有开放争议，争议流转不改变实际履约状态或订单快照。
 * 因此本表**没有任何写 `rental_orders` 的路径**：订单状态、日期占用、金额快照都不因争议变化。
 * 数据损坏 / 押金纠纷由线下自行处理，平台只记录与裁决「本次反馈是否成立」。
 */
export const rentalDisputeTypeEnum = pgEnum('rental_dispute_type', [
  /** 归还的物品有损坏。 */
  'ITEM_DAMAGE',
  /** 物品失联 / 逾期不还（与 RNT-07 的逾期提醒互补：提醒是催促，争议是定责）。 */
  'ITEM_LOST',
  /** 线下押金结算纠纷（平台不代收、不托管，只记录双方陈述）。 */
  'DEPOSIT_DISPUTE',
  /** 不属于以上三类。必须填文字说明（DB CHECK 兜底）。 */
  'OTHER',
])

/** `PENDING → RESOLVED`（管理员）/ `→ WITHDRAWN`（发起人）；后两者均为终态。 */
export const rentalDisputeStatusEnum = pgEnum('rental_dispute_status', [
  'PENDING',
  'RESOLVED',
  'WITHDRAWN',
])

/** 结论只描述「本次反馈是否成立」，不等同于处罚（与交易争议同口径）。 */
export const rentalDisputeResolutionEnum = pgEnum('rental_dispute_resolution', [
  'UPHELD',
  'DISMISSED',
  'INCONCLUSIVE',
])

export const rentalDisputes = pgTable(
  'rental_disputes',
  {
    ...primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => rentalOrders.id),
    /** 发起人 = 该订单的出租人或承租人（服务层按订单参与人校验）。 */
    initiatorId: uuid('initiator_id')
      .notNull()
      .references(() => users.id),
    /** 被诉方 = 订单的另一方（由订单**推导**，不从请求体读，见 service）。 */
    respondentId: uuid('respondent_id')
      .notNull()
      .references(() => users.id),
    type: rentalDisputeTypeEnum('type').notNull(),
    detailText: text('detail_text'),
    status: rentalDisputeStatusEnum('status').notNull().default('PENDING'),
    resolution: rentalDisputeResolutionEnum('resolution'),
    resolutionNote: text('resolution_note'),
    handledBy: uuid('handled_by').references(() => users.id),
    handledAt: timestamptz('handled_at'),
    withdrawnAt: timestamptz('withdrawn_at'),
    ...timestamps(),
  },
  (table) => [
    // 同一订单同一发起方向至多一条未决争议；终态行不占用约束（驳回后可再发起）。
    uniqueIndex('rental_disputes_pending_order_initiator_uq')
      .on(table.orderId, table.initiatorId)
      .where(sql`${table.status} = 'PENDING'`),
    check('rental_disputes_parties_differ', sql`${table.initiatorId} <> ${table.respondentId}`),
    // OTHER 是兜底类型，必须留下文字，否则管理员无从处理（与交易争议同一条约束）。
    check(
      'rental_disputes_other_requires_detail',
      sql`${table.type} <> 'OTHER'
        OR (${table.detailText} IS NOT NULL AND length(btrim(${table.detailText})) > 0)`,
    ),
    // 结论四件套同生同灭（NULL-safe 相等判定）。
    check(
      'rental_disputes_resolution_matches_status',
      sql`(${table.status} = 'RESOLVED') = (${table.resolution} IS NOT NULL)
        AND (${table.status} = 'RESOLVED') = (${table.resolutionNote} IS NOT NULL)
        AND (${table.status} = 'RESOLVED') = (${table.handledBy} IS NOT NULL)
        AND (${table.status} = 'RESOLVED') = (${table.handledAt} IS NOT NULL)`,
    ),
    check(
      'rental_disputes_withdrawn_at_matches_status',
      sql`(${table.status} = 'WITHDRAWN') = (${table.withdrawnAt} IS NOT NULL)`,
    ),
    // 「我的租赁争议」= 我发起的 + 我被诉的；两条独立索引避免 OR 退化。
    index('rental_disputes_initiator_created_idx').on(table.initiatorId, table.createdAt, table.id),
    index('rental_disputes_respondent_created_idx').on(
      table.respondentId,
      table.createdAt,
      table.id,
    ),
    // 管理端队列：按状态 + 时间倒序。
    index('rental_disputes_status_created_idx').on(table.status, table.createdAt, table.id),
    // 订单详情要能列出「本单的争议」。
    index('rental_disputes_order_idx').on(table.orderId),
  ],
)

/**
 * 租赁争议附件（#710）。私有前缀 `rental-dispute-media/`，与交易争议附件**同级但独立**：
 * 键里编码的是 `rdp_`（租赁争议）id，读取令牌的派生串也不同，两者互不可重放。
 *
 * ## 90 天证据保留（#704 M0 第 5 条）
 *
 * **结案后**由 worker 删对象文件、**保留 DB 元数据行**（`objectRemovedAt` 标记）：
 * - 未结案的争议永不清理（结案是唯一触发点）；
 * - 清理只删对象，行留着 —— 管理端仍能回答「这条争议当时提交过几张证据」；
 * - 端上对已清理的附件显示「证据已过保存期」，不渲染破损图。
 *
 * `contentDigest` 与交易争议附件同理：预签名 PUT 在有效期内可重复使用，读侧只下发与确认时刻
 * 摘要相符的字节，对不上就拒（`rental-dispute-media` 读代理重算 sha256）。
 */
export const rentalDisputeAttachments = pgTable(
  'rental_dispute_attachments',
  {
    ...primaryKey(),
    disputeId: uuid('dispute_id')
      .notNull()
      .references(() => rentalDisputes.id, { onDelete: 'cascade' }),
    uploaderId: uuid('uploader_id')
      .notNull()
      .references(() => users.id),
    objectKey: text('object_key').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    contentDigest: text('content_digest').notNull(),
    /** 保留期到期后的对象回收：非空 = 对象文件已删除，行保留供审计。 */
    objectRemovedAt: timestamptz('object_removed_at'),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('rental_dispute_attachments_object_key_uq').on(table.objectKey),
    check('rental_dispute_attachments_size_positive', sql`${table.sizeBytes} > 0`),
    // 上界与 `rental_handover_evidence` 同口径（5 MB）：服务层已按 `MAX_IMAGE_BYTES` 校验，
    // 这条是 DB 兜底 —— 绕过 service 的写路径也造不出超大行（审查 P2-7）。
    check('rental_dispute_attachments_size_max', sql`${table.sizeBytes} <= 5242880`),
    check(
      'rental_dispute_attachments_dimensions_positive',
      sql`${table.width} > 0 AND ${table.height} > 0`,
    ),
    // 前缀写死在 DB：任何绕过 service 的写入方也造不出跨前缀的键。
    check(
      'rental_dispute_attachments_key_prefix',
      sql`${table.objectKey} LIKE 'rental-dispute-media/%'`,
    ),
    check(
      'rental_dispute_attachments_digest_sha256',
      sql`${table.contentDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'rental_dispute_attachments_mime_allowed',
      sql`${table.mimeType} IN ('image/jpeg','image/png','image/webp')`,
    ),
    index('rental_dispute_attachments_dispute_created_idx').on(
      table.disputeId,
      table.createdAt,
      table.id,
    ),
  ],
)

/**
 * 租赁争议 ↔ 聊天证据（#710）。与交易争议同口径：**只存引用，不复制正文**。
 *
 * `message_id` 级联删除：会话 / 消息被删时引用行随之消失，避免历史争议卡住删除流程。
 */
export const rentalDisputeEvidenceMessages = pgTable(
  'rental_dispute_evidence_messages',
  {
    ...primaryKey(),
    disputeId: uuid('dispute_id')
      .notNull()
      .references(() => rentalDisputes.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    addedBy: uuid('added_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('rental_dispute_evidence_dispute_message_uq').on(table.disputeId, table.messageId),
    index('rental_dispute_evidence_dispute_created_idx').on(
      table.disputeId,
      table.createdAt,
      table.id,
    ),
  ],
)

export type RentalDisputeRow = typeof rentalDisputes.$inferSelect
export type RentalDisputeAttachmentRow = typeof rentalDisputeAttachments.$inferSelect
