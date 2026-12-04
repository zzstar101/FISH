import type { AdminAuditAction, AdminAuditTargetType } from '@fish/contracts/admin/schema'
import type {
  RentalDisputeResolution,
  RentalDisputeStatus,
  RentalDisputeType,
} from '@fish/contracts/rentals/disputes'
import type { RentalOrderStatusSchema } from '@fish/contracts/rentals/orders'
import type { Db } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import { jsonParam } from '@fish/db/json'
import { adminAuditLogs } from '@fish/db/schema/admin'
import { type SQL, sql } from 'drizzle-orm'
import { createdAtCursorText, cursorCondition } from '../admin/cursor'
import { recordGrowthCreditEvent } from '../growth/store'

/**
 * 租赁争议 store（#710 RNT-06）。
 *
 * 与交易争议 store 同一姿态（裸 SQL + `rowsOf` 归一 + 条件更新处理并发），但**不复用它的表**：
 * 关联对象是 `rental_orders`，证据会话由 (listing_id, renter_id) 推导（租赁会话的买家就是
 * 承租人，见 `conversations` 的唯一键 `(listing_id, buyer_id)`）。
 *
 * 与交易争议的关键差异：
 * - **证据保留期**：`rental_dispute_attachments.object_removed_at` 非空表示对象文件已被 90 天
 *   保留期清理；行保留，读侧据此返回 `expired: true`（票面「证据已过保存期」）。
 * - **审计动作多两个**：`RENTAL_EVIDENCE_VIEWED`（只记首次）与 `RENTAL_ORDER_OVERRIDE`，
 *   见 #704 M0 第 7 条。
 * - **争议不写订单**：本文件没有任何更新 `rental_orders` 的语句（票面验收第 1 条）。
 */

export type RentalDisputeDbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0]

/** 通知事件：与 `notificationDisputeEventSchema` 同值域（复用同一个 DISPUTE 通知类型）。 */
export type RentalDisputeNotificationEvent = 'FILED' | 'WITHDRAWN' | 'RESOLVED'

export type RentalDisputeNotificationInput = {
  userId: string
  disputeId: string
  rentalOrderId: string
  event: RentalDisputeNotificationEvent
  resolution?: RentalDisputeResolution
}

/**
 * 通知写入器：**在状态变更的同一个事务里**被调用。
 *
 * 与交易争议同一理由：结论提交后若写通知失败，当事人会**永久**收不到结论（库里没有 outbox）。
 */
export type RentalDisputeNotificationWriter = (
  executor: RentalDisputeDbTransaction,
  input: RentalDisputeNotificationInput,
) => Promise<void>

/** 订单状态：契约里只有 schema、没有单独导出的类型别名，这里派生一次。 */
type RentalDisputeOrderStatus = (typeof RentalOrderStatusSchema)['_output']

export type RentalDisputeUserRow = { id: string; nickname: string }

export type RentalDisputeOrderRow = {
  id: string
  listingId: string
  listingTitle: string
  status: RentalDisputeOrderStatus
  startDate: string
  endDateExclusive: string
  rentCents: number
  depositCents: number
  owner: RentalDisputeUserRow
  renter: RentalDisputeUserRow
  createdAt: Date
}

export type RentalDisputeRow = {
  id: string
  orderId: string
  initiatorId: string
  respondentId: string
  type: RentalDisputeType
  detailText: string | null
  status: RentalDisputeStatus
  resolution: RentalDisputeResolution | null
  resolutionNote: string | null
  handledBy: string | null
  handledAt: Date | null
  withdrawnAt: Date | null
  createdAt: Date
  updatedAt: Date
  createdAtCursor: string
}

export type RentalDisputeJoinedRow = {
  dispute: RentalDisputeRow
  initiator: RentalDisputeUserRow
  respondent: RentalDisputeUserRow
  handler: RentalDisputeUserRow | null
  order: RentalDisputeOrderRow
}

export type RentalDisputeAttachmentRow = {
  id: string
  disputeId: string
  uploaderId: string
  uploaderNickname: string
  objectKey: string
  mimeType: string
  sizeBytes: number
  width: number
  height: number
  contentDigest: string
  /** 非空 = 对象文件已被保留期清理（端上显示「证据已过保存期」）。 */
  objectRemovedAt: Date | null
  createdAt: Date
}

export type RentalDisputeEvidenceRow = {
  id: string
  disputeId: string
  messageId: string
  addedBy: string
  adderNickname: string
  createdAt: Date
  messageType: string
  messageSenderId: string | null
  messageSenderNickname: string | null
  messageContent: string
  messageRecalledAt: Date | null
  messageCreatedAt: Date
}

export type RentalDisputeAdminRow = RentalDisputeJoinedRow & {
  attachmentCount: number
  evidenceCount: number
}

export type RentalDisputeAdminListCriteria = {
  status?: RentalDisputeStatus
  type?: RentalDisputeType
  q?: string
  createdFrom?: Date
  createdTo?: Date
  cursor: { createdAt: string; id: string } | null
  limit: number
}

export type RentalDisputeOrderEligibility = {
  id: string
  listingId: string
  ownerId: string
  renterId: string
  firstPickupConfirmedAt: Date | null
  status: RentalDisputeOrderStatus
}

export type CreateRentalDisputeInput = {
  orderId: string
  initiatorId: string
  respondentId: string
  type: RentalDisputeType
  detailText: string | null
}

export type InsertAttachmentInput = {
  id: string
  disputeId: string
  uploaderId: string
  objectKey: string
  mimeType: string
  sizeBytes: number
  width: number
  height: number
  contentDigest: string
}

export interface RentalDisputeStore {
  /** 订单及其参与人（发起争议前的可见性与资格判定）。不是参与人 → null。 */
  findOrderForViewer(
    orderId: string,
    viewerId: string,
  ): Promise<RentalDisputeOrderEligibility | null>
  findPendingDisputeId(orderId: string, initiatorId: string): Promise<string | null>
  insertDispute(
    input: CreateRentalDisputeInput,
  ): Promise<{ kind: 'created' | 'duplicate'; disputeId: string }>
  findDispute(
    disputeId: string,
    viewerId: string,
    options?: { admin?: boolean },
  ): Promise<RentalDisputeJoinedRow | null>
  listMine(criteria: {
    viewerId: string
    cursor: { createdAt: string; id: string } | null
    limit: number
  }): Promise<RentalDisputeJoinedRow[]>
  listAttachments(disputeId: string): Promise<RentalDisputeAttachmentRow[]>
  listEvidence(disputeId: string): Promise<RentalDisputeEvidenceRow[]>
  countAttachments(disputeId: string): Promise<number>
  countEvidence(disputeId: string): Promise<number>
  findAttachmentById(attachmentId: string): Promise<RentalDisputeAttachmentRow | null>
  findAttachmentByObjectKey(objectKey: string): Promise<RentalDisputeAttachmentRow | null>
  insertAttachment(
    input: InsertAttachmentInput,
    limit: number,
  ): Promise<
    | { kind: 'created' | 'duplicate'; attachmentId: string }
    | { kind: 'limit' }
    | { kind: 'not-pending' }
    | { kind: 'not-found' }
  >
  findEvidenceCandidate(
    disputeId: string,
    messageId: string,
  ): Promise<{
    messageId: string
    messageType: string
    messageSenderId: string | null
    messageSenderNickname: string | null
    messageContent: string
    messageRecalledAt: Date | null
    messageCreatedAt: Date
  } | null>
  findEvidenceRow(disputeId: string, messageId: string): Promise<RentalDisputeEvidenceRow | null>
  insertEvidence(input: { disputeId: string; messageId: string; addedBy: string }): Promise<{
    kind: 'created' | 'duplicate' | 'not-found' | 'not-pending'
    evidenceId: string | null
  }>
  withdrawDispute(input: {
    disputeId: string
    initiatorId: string
  }): Promise<'applied' | 'conflict'>
  listAdminDisputes(criteria: RentalDisputeAdminListCriteria): Promise<RentalDisputeAdminRow[]>
  listRelatedPending(
    orderId: string,
    excludeDisputeId: string,
    limit: number,
  ): Promise<RentalDisputeJoinedRow[]>
  countDisputesByOrder(orderId: string): Promise<number>
  resolveDispute(input: {
    disputeId: string
    actorUserId: string
    resolution: RentalDisputeResolution
    reason: string
  }): Promise<'applied' | 'not-found' | 'conflict'>
  /**
   * 管理员查看证据的首次审计（#704 M0 第 7 条：同一管理员 + 同一争议只记一次）。
   *
   * 返回 `true` 表示这次调用确实写了审计行（首次），`false` 表示已记录过。
   * 「读」不该因为写审计失败而失败，所以调用方吞掉异常（见 router）。
   */
  recordEvidenceViewed(adminId: string, disputeId: string): Promise<boolean>
}

function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  if (result && typeof result === 'object' && Array.isArray((result as { rows?: unknown }).rows)) {
    return (result as { rows: Record<string, unknown>[] }).rows
  }
  return []
}

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value))
}

function toNullableDate(value: unknown): Date | null {
  return value === null || value === undefined ? null : toDate(value)
}

/**
 * `date` 列 → `YYYY-MM-DD`。
 *
 * bun-sql 对 `date` 列返回的是 **`Date`**（驱动按 timestamptz 解析），`String(date)` 会得到
 * 「Mon Nov 23」这种不可解析的串。这里统一转回 ISO 日期的前 10 位。
 */
function toDateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function toNullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

/**
 * 争议行 + 双方 + 处理人 + 订单 的选择列与 JOIN。
 *
 * 订单侧取 `title_snapshot`（订单创建时的标题）而不是商品的当前标题：争议是**当时那笔交易**的
 * 事，商品后来改名、改价甚至被删都不该改变争议里的上下文（票面「可追溯」）。
 */
const disputeSelectSql = sql`
  d.id AS dispute_id, d.order_id AS order_id,
  d.initiator_id AS initiator_id, d.respondent_id AS respondent_id,
  d.type::text AS dispute_type, d.detail_text AS detail_text,
  d.status::text AS dispute_status, d.resolution::text AS resolution,
  d.resolution_note AS resolution_note, d.handled_by AS handled_by,
  d.handled_at AS handled_at, d.withdrawn_at AS withdrawn_at,
  d.created_at AS created_at, d.updated_at AS updated_at,
  ${createdAtCursorText(sql`d.created_at`)} AS created_at_cursor,
  iu.nickname AS initiator_nickname, ru.nickname AS respondent_nickname,
  hu.nickname AS handler_nickname,
  o.listing_id AS listing_id, o.title_snapshot AS listing_title,
  o.status::text AS order_status, o.start_date AS start_date,
  o.end_date_exclusive AS end_date_exclusive, o.rent_cents AS rent_cents,
  o.deposit_cents AS deposit_cents, o.created_at AS order_created_at,
  ou.id AS owner_id, ou.nickname AS owner_nickname,
  cu.id AS renter_id, cu.nickname AS renter_nickname
`

const disputeJoinSql = sql`
  FROM rental_disputes d
  JOIN users iu ON iu.id = d.initiator_id
  JOIN users ru ON ru.id = d.respondent_id
  LEFT JOIN users hu ON hu.id = d.handled_by
  JOIN rental_orders o ON o.id = d.order_id
  JOIN users ou ON ou.id = o.owner_id
  JOIN users cu ON cu.id = o.renter_id
`

function joinedFromRow(row: Record<string, unknown>): RentalDisputeJoinedRow {
  return {
    dispute: {
      id: String(row.dispute_id),
      orderId: String(row.order_id),
      initiatorId: String(row.initiator_id),
      respondentId: String(row.respondent_id),
      // 三个 pgEnum 列在这里一次性断言成契约枚举：只允许在解析边界断言，不散落到业务分支。
      type: String(row.dispute_type) as RentalDisputeType,
      detailText: toNullableString(row.detail_text),
      status: String(row.dispute_status) as RentalDisputeStatus,
      resolution: toNullableString(row.resolution) as RentalDisputeResolution | null,
      resolutionNote: toNullableString(row.resolution_note),
      handledBy: toNullableString(row.handled_by),
      handledAt: toNullableDate(row.handled_at),
      withdrawnAt: toNullableDate(row.withdrawn_at),
      createdAt: toDate(row.created_at),
      updatedAt: toDate(row.updated_at),
      createdAtCursor: String(row.created_at_cursor),
    },
    initiator: { id: String(row.initiator_id), nickname: String(row.initiator_nickname) },
    respondent: { id: String(row.respondent_id), nickname: String(row.respondent_nickname) },
    handler:
      row.handled_by === null || row.handled_by === undefined
        ? null
        : { id: String(row.handled_by), nickname: String(row.handler_nickname) },
    order: {
      id: String(row.order_id),
      listingId: String(row.listing_id),
      listingTitle: String(row.listing_title),
      status: String(row.order_status) as RentalDisputeOrderStatus,
      startDate: toDateOnly(row.start_date),
      endDateExclusive: toDateOnly(row.end_date_exclusive),
      rentCents: Number(row.rent_cents),
      depositCents: Number(row.deposit_cents),
      owner: { id: String(row.owner_id), nickname: String(row.owner_nickname) },
      renter: { id: String(row.renter_id), nickname: String(row.renter_nickname) },
      createdAt: toDate(row.order_created_at),
    },
  }
}

const ATTACHMENT_SELECT = sql`
  a.id AS id, a.dispute_id AS dispute_id, a.uploader_id AS uploader_id,
  u.nickname AS uploader_nickname, a.object_key AS object_key,
  a.mime_type AS mime_type, a.size_bytes AS size_bytes,
  a.width AS width, a.height AS height, a.content_digest AS content_digest,
  a.object_removed_at AS object_removed_at, a.created_at AS created_at
`

function attachmentFromRow(row: Record<string, unknown>): RentalDisputeAttachmentRow {
  return {
    id: String(row.id),
    disputeId: String(row.dispute_id),
    uploaderId: String(row.uploader_id),
    uploaderNickname: String(row.uploader_nickname),
    objectKey: String(row.object_key),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes),
    width: Number(row.width),
    height: Number(row.height),
    contentDigest: String(row.content_digest),
    objectRemovedAt: toNullableDate(row.object_removed_at),
    createdAt: toDate(row.created_at),
  }
}

const EVIDENCE_SELECT = sql`
  e.id AS id, e.dispute_id AS dispute_id, e.message_id AS message_id,
  e.added_by AS added_by, au.nickname AS adder_nickname, e.created_at AS created_at,
  m.type::text AS message_type, m.sender_id AS message_sender_id,
  ms.nickname AS message_sender_nickname, m.content AS message_content,
  m.recalled_at AS message_recalled_at, m.created_at AS message_created_at
`

function evidenceFromRow(row: Record<string, unknown>): RentalDisputeEvidenceRow {
  return {
    id: String(row.id),
    disputeId: String(row.dispute_id),
    messageId: String(row.message_id),
    addedBy: String(row.added_by),
    adderNickname: String(row.adder_nickname),
    createdAt: toDate(row.created_at),
    messageType: String(row.message_type),
    messageSenderId: toNullableString(row.message_sender_id),
    messageSenderNickname: toNullableString(row.message_sender_nickname),
    messageContent: String(row.message_content),
    messageRecalledAt: toNullableDate(row.message_recalled_at),
    messageCreatedAt: toDate(row.message_created_at),
  }
}

/** 管理端关键词检索：只有双方昵称与商品标题（争议没有「标题」字段，`detailText` 不参与 ——
 *  它是当事人陈述，按它检索等于把私密描述当索引）。 */
function disputeSearchCondition(q: string): SQL {
  const pattern = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`
  return sql`(iu.nickname ILIKE ${pattern} OR ru.nickname ILIKE ${pattern} OR o.title_snapshot ILIKE ${pattern})`
}

export function createSqlRentalDisputeStore(
  db: Db,
  notify?: RentalDisputeNotificationWriter,
): RentalDisputeStore {
  const store: RentalDisputeStore = {
    async findOrderForViewer(orderId, viewerId) {
      const result = await db.execute(sql`
        SELECT id::text AS id, listing_id AS listing_id, owner_id AS owner_id,
               renter_id AS renter_id, first_pickup_confirmed_at AS first_pickup_confirmed_at,
               status::text AS status
        FROM rental_orders
        WHERE id = ${orderId}
          AND (owner_id = ${viewerId} OR renter_id = ${viewerId})
      `)
      const row = rowsOf(result)[0]
      if (!row) return null
      return {
        id: String(row.id),
        listingId: String(row.listing_id),
        ownerId: String(row.owner_id),
        renterId: String(row.renter_id),
        firstPickupConfirmedAt: toNullableDate(row.first_pickup_confirmed_at),
        status: String(row.status) as RentalDisputeOrderStatus,
      }
    },

    async findPendingDisputeId(orderId, initiatorId) {
      const result = await db.execute(sql`
        SELECT id::text AS id FROM rental_disputes
        WHERE order_id = ${orderId} AND initiator_id = ${initiatorId} AND status = 'PENDING'
        LIMIT 1
      `)
      const row = rowsOf(result)[0]
      return row ? String(row.id) : null
    },

    async insertDispute(input) {
      // 与交易争议同取舍：`ON CONFLICT … DO NOTHING` 而不是捕唯一键异常（异常路径会污染
      // bun-sql 连接池）。冲突分支重读既有未决行；读不到说明对方刚撤回/被处理，再试一次。
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = await db.transaction(async (tx) => {
          const inserted = await tx.execute(sql`
            INSERT INTO rental_disputes (id, order_id, initiator_id, respondent_id, type, detail_text)
            VALUES (${newId()}, ${input.orderId}, ${input.initiatorId}, ${input.respondentId},
                    ${input.type}::rental_dispute_type, ${input.detailText})
            ON CONFLICT (order_id, initiator_id) WHERE status = 'PENDING' DO NOTHING
            RETURNING id::text AS id
          `)
          const row = rowsOf(inserted)[0]
          if (!row) return null
          const disputeId = String(row.id)
          // 通知与插入同事务：发起成功后被诉方立刻有一条可查的通知；写通知失败则整条回滚。
          await notify?.(tx, {
            userId: input.respondentId,
            disputeId,
            rentalOrderId: input.orderId,
            event: 'FILED',
          })
          return disputeId
        })
        if (result) return { kind: 'created' as const, disputeId: result }
        const existing = await store.findPendingDisputeId(input.orderId, input.initiatorId)
        if (existing) return { kind: 'duplicate' as const, disputeId: existing }
      }
      throw new Error('租赁争议重复但未找到未决争议（唯一索引异常）')
    },

    async findDispute(disputeId, viewerId, options) {
      const participantCondition = options?.admin
        ? sql``
        : sql`AND (d.initiator_id = ${viewerId} OR d.respondent_id = ${viewerId})`
      const result = await db.execute(sql`
        SELECT ${disputeSelectSql} ${disputeJoinSql}
        WHERE d.id = ${disputeId} ${participantCondition}
      `)
      const row = rowsOf(result)[0]
      return row ? joinedFromRow(row) : null
    },

    async listMine(criteria) {
      const conditions = [
        sql`(d.initiator_id = ${criteria.viewerId} OR d.respondent_id = ${criteria.viewerId})`,
      ]
      if (criteria.cursor) {
        conditions.push(cursorCondition(sql`d.created_at`, sql`d.id`, criteria.cursor))
      }
      const result = await db.execute(sql`
        SELECT ${disputeSelectSql} ${disputeJoinSql}
        WHERE ${sql.join(conditions, sql` AND `)}
        ORDER BY d.created_at DESC, d.id DESC
        LIMIT ${criteria.limit}
      `)
      return rowsOf(result).map(joinedFromRow)
    },

    async listAttachments(disputeId) {
      const result = await db.execute(sql`
        SELECT ${ATTACHMENT_SELECT}
        FROM rental_dispute_attachments a
        JOIN users u ON u.id = a.uploader_id
        WHERE a.dispute_id = ${disputeId}
        ORDER BY a.created_at ASC, a.id ASC
      `)
      return rowsOf(result).map(attachmentFromRow)
    },

    async listEvidence(disputeId) {
      const result = await db.execute(sql`
        SELECT ${EVIDENCE_SELECT}
        FROM rental_dispute_evidence_messages e
        JOIN users au ON au.id = e.added_by
        JOIN messages m ON m.id = e.message_id
        LEFT JOIN users ms ON ms.id = m.sender_id
        WHERE e.dispute_id = ${disputeId}
        ORDER BY e.created_at ASC, e.id ASC
      `)
      return rowsOf(result).map(evidenceFromRow)
    },

    async countAttachments(disputeId) {
      const result = await db.execute(sql`
        SELECT count(*)::int AS c FROM rental_dispute_attachments WHERE dispute_id = ${disputeId}
      `)
      return Number(rowsOf(result)[0]?.c ?? 0)
    },

    async countEvidence(disputeId) {
      const result = await db.execute(sql`
        SELECT count(*)::int AS c FROM rental_dispute_evidence_messages WHERE dispute_id = ${disputeId}
      `)
      return Number(rowsOf(result)[0]?.c ?? 0)
    },

    async findAttachmentById(attachmentId) {
      const result = await db.execute(sql`
        SELECT ${ATTACHMENT_SELECT}
        FROM rental_dispute_attachments a
        JOIN users u ON u.id = a.uploader_id
        WHERE a.id = ${attachmentId}
      `)
      const row = rowsOf(result)[0]
      return row ? attachmentFromRow(row) : null
    },

    async findAttachmentByObjectKey(objectKey) {
      const result = await db.execute(sql`
        SELECT ${ATTACHMENT_SELECT}
        FROM rental_dispute_attachments a
        JOIN users u ON u.id = a.uploader_id
        WHERE a.object_key = ${objectKey}
      `)
      const row = rowsOf(result)[0]
      return row ? attachmentFromRow(row) : null
    },

    async insertAttachment(input, limit) {
      return db.transaction(async (tx) => {
        // 锁争议行：状态与张数配额都必须在同一把锁内判定，否则并发 confirm 能突破 6 张上限。
        const locked = await tx.execute(sql`
          SELECT status::text AS status FROM rental_disputes WHERE id = ${input.disputeId} FOR UPDATE
        `)
        const row = rowsOf(locked)[0]
        if (!row) return { kind: 'not-found' as const }
        if (String(row.status) !== 'PENDING') return { kind: 'not-pending' as const }

        const counted = await tx.execute(sql`
          SELECT count(*)::int AS c FROM rental_dispute_attachments WHERE dispute_id = ${input.disputeId}
        `)
        if (Number(rowsOf(counted)[0]?.c ?? 0) >= limit) return { kind: 'limit' as const }

        const inserted = await tx.execute(sql`
          INSERT INTO rental_dispute_attachments
            (id, dispute_id, uploader_id, object_key, mime_type, size_bytes, width, height, content_digest)
          VALUES (${input.id}, ${input.disputeId}, ${input.uploaderId}, ${input.objectKey},
                  ${input.mimeType}, ${input.sizeBytes}, ${input.width}, ${input.height},
                  ${input.contentDigest})
          ON CONFLICT (object_key) DO NOTHING
          RETURNING id::text AS id
        `)
        const insertedRow = rowsOf(inserted)[0]
        if (!insertedRow) {
          // 冲突 = 同一对象键已登记（幂等重放）。确认路径会重读并核对摘要。
          return { kind: 'duplicate' as const, attachmentId: input.id }
        }
        return { kind: 'created' as const, attachmentId: String(insertedRow.id) }
      })
    },

    async findEvidenceCandidate(disputeId, messageId) {
      // 租赁会话由 (listing_id, renter_id) 推导 —— 与 `conversations` 的唯一键
      // `(listing_id, buyer_id)` 同义（租赁里买家就是承租人）。这条 JOIN 就是「只能关联
      // 本订单的聊天」的全部实现。
      const result = await db.execute(sql`
        SELECT m.id AS message_id, m.type::text AS message_type,
               m.sender_id AS message_sender_id, ms.nickname AS message_sender_nickname,
               m.content AS message_content, m.recalled_at AS message_recalled_at,
               m.created_at AS message_created_at
        FROM messages m
        JOIN conversations c ON c.id = m.conversation_id
        JOIN rental_disputes d ON d.id = ${disputeId}
        JOIN rental_orders o ON o.id = d.order_id
        LEFT JOIN users ms ON ms.id = m.sender_id
        WHERE m.id = ${messageId}
          AND m.visibility = 'DELIVERED'
          AND c.listing_id = o.listing_id
          AND c.buyer_id = o.renter_id
          -- #694 M1：待审 / 被拒消息对接收者不可见，不能升格为双方可见的争议证据。
          AND (m.sender_id IN (o.owner_id, o.renter_id) OR m.sender_id IS NULL)
      `)
      const row = rowsOf(result)[0]
      if (!row) return null
      return {
        messageId: String(row.message_id),
        messageType: String(row.message_type),
        messageSenderId: toNullableString(row.message_sender_id),
        messageSenderNickname: toNullableString(row.message_sender_nickname),
        messageContent: String(row.message_content),
        messageRecalledAt: toNullableDate(row.message_recalled_at),
        messageCreatedAt: toDate(row.message_created_at),
      }
    },

    async findEvidenceRow(disputeId, messageId) {
      const result = await db.execute(sql`
        SELECT ${EVIDENCE_SELECT}
        FROM rental_dispute_evidence_messages e
        JOIN users au ON au.id = e.added_by
        JOIN messages m ON m.id = e.message_id
        LEFT JOIN users ms ON ms.id = m.sender_id
        WHERE e.dispute_id = ${disputeId} AND e.message_id = ${messageId}
      `)
      const row = rowsOf(result)[0]
      return row ? evidenceFromRow(row) : null
    },

    async insertEvidence(input) {
      return db.transaction(async (tx) => {
        const locked = await tx.execute(sql`
          SELECT status::text AS status FROM rental_disputes WHERE id = ${input.disputeId} FOR UPDATE
        `)
        const row = rowsOf(locked)[0]
        if (!row) return { kind: 'not-found' as const, evidenceId: null }
        if (String(row.status) !== 'PENDING')
          return { kind: 'not-pending' as const, evidenceId: null }

        const inserted = await tx.execute(sql`
          INSERT INTO rental_dispute_evidence_messages (id, dispute_id, message_id, added_by)
          VALUES (${newId()}, ${input.disputeId}, ${input.messageId}, ${input.addedBy})
          ON CONFLICT (dispute_id, message_id) DO NOTHING
          RETURNING id::text AS id
        `)
        const insertedRow = rowsOf(inserted)[0]
        if (!insertedRow) return { kind: 'duplicate' as const, evidenceId: null }
        return { kind: 'created' as const, evidenceId: String(insertedRow.id) }
      })
    },

    async withdrawDispute(input) {
      const result = await db.transaction(async (tx) => {
        const updated = await tx.execute(sql`
          UPDATE rental_disputes
          SET status = 'WITHDRAWN', withdrawn_at = now(), updated_at = now()
          WHERE id = ${input.disputeId} AND initiator_id = ${input.initiatorId} AND status = 'PENDING'
          RETURNING order_id AS order_id, respondent_id AS respondent_id
        `)
        const row = rowsOf(updated)[0]
        if (!row) return 'conflict' as const
        await notify?.(tx, {
          userId: String(row.respondent_id),
          disputeId: input.disputeId,
          rentalOrderId: String(row.order_id),
          event: 'WITHDRAWN',
        })
        return 'applied' as const
      })
      return result
    },

    async listAdminDisputes(criteria) {
      const conditions: SQL[] = []
      if (criteria.status)
        conditions.push(sql`d.status = ${criteria.status}::rental_dispute_status`)
      if (criteria.type) conditions.push(sql`d.type = ${criteria.type}::rental_dispute_type`)
      if (criteria.q) conditions.push(disputeSearchCondition(criteria.q))
      if (criteria.createdFrom) conditions.push(sql`d.created_at >= ${criteria.createdFrom}`)
      if (criteria.createdTo) conditions.push(sql`d.created_at < ${criteria.createdTo}`)
      if (criteria.cursor) {
        conditions.push(cursorCondition(sql`d.created_at`, sql`d.id`, criteria.cursor))
      }
      const where = conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``
      // 两个计数在独立别名上算：队列筛选不应缩小计数（与交易争议队列同口径）。
      // 计数必须排在 `disputeJoinSql` 之前 —— 后者自带 `FROM … JOIN …`。
      const result = await db.execute(sql`
        SELECT ${disputeSelectSql},
          (SELECT count(*)::int FROM rental_dispute_attachments a WHERE a.dispute_id = d.id)
            AS attachment_count,
          (SELECT count(*)::int FROM rental_dispute_evidence_messages e WHERE e.dispute_id = d.id)
            AS evidence_count
        ${disputeJoinSql}
        ${where}
        ORDER BY d.created_at DESC, d.id DESC
        LIMIT ${criteria.limit}
      `)
      return rowsOf(result).map((row) => ({
        ...joinedFromRow(row),
        attachmentCount: Number(row.attachment_count),
        evidenceCount: Number(row.evidence_count),
      }))
    },

    async listRelatedPending(orderId, excludeDisputeId, limit) {
      const result = await db.execute(sql`
        SELECT ${disputeSelectSql} ${disputeJoinSql}
        WHERE d.order_id = ${orderId} AND d.status = 'PENDING' AND d.id <> ${excludeDisputeId}
        ORDER BY d.created_at ASC, d.id ASC
        LIMIT ${limit}
      `)
      return rowsOf(result).map(joinedFromRow)
    },

    async countDisputesByOrder(orderId) {
      const result = await db.execute(sql`
        SELECT count(*)::int AS c FROM rental_disputes WHERE order_id = ${orderId}
      `)
      return Number(rowsOf(result)[0]?.c ?? 0)
    },

    async resolveDispute(input) {
      return db.transaction(async (tx) => {
        // 条件更新：只有仍 PENDING 的单子能被处理。另一个管理员已处理 → 0 行 → 重读区分。
        const updated = await tx.execute(sql`
          UPDATE rental_disputes
          SET status = 'RESOLVED',
              resolution = ${input.resolution}::rental_dispute_resolution,
              resolution_note = ${input.reason},
              handled_by = ${input.actorUserId},
              handled_at = now(),
              updated_at = now()
          WHERE id = ${input.disputeId} AND status = 'PENDING'
          RETURNING order_id AS order_id, initiator_id AS initiator_id,
                    respondent_id AS respondent_id
        `)
        const row = rowsOf(updated)[0]
        if (!row) {
          const existing = await tx.execute(sql`
            SELECT id FROM rental_disputes WHERE id = ${input.disputeId}
          `)
          return rowsOf(existing).length > 0 ? ('conflict' as const) : ('not-found' as const)
        }

        // 审计与业务同事务。**不**写 `rental_orders`、**不**触发治理 —— 争议结论不改变履约事实。
        await tx.insert(adminAuditLogs).values({
          id: newId(),
          actorUserId: input.actorUserId,
          action: 'RENTAL_DISPUTE_DECISION' satisfies AdminAuditAction,
          targetType: 'RENTAL_DISPUTE' satisfies AdminAuditTargetType,
          targetId: input.disputeId,
          before: jsonParam({ status: 'PENDING' }),
          after: jsonParam({
            status: 'RESOLVED',
            resolution: input.resolution,
            // 键名用 `rentalOrderId` 而不是 `orderId`：审计快照的公开 ID 投影按**键名**白名单
            // （`admin/audit-public-id.ts`），用没投影的名字会让管理端看到 36 位裸 UUID。
            rentalOrderId: String(row.order_id),
            initiatorId: String(row.initiator_id),
            respondentId: String(row.respondent_id),
          }),
          reason: input.reason,
        })

        // 结论双方都要知道（管理员不是当事人），与状态变更同事务。
        if (input.resolution === 'UPHELD') {
          await recordGrowthCreditEvent(tx, String(row.respondent_id), 'upheldDisputeCount')
        }
        for (const userId of [String(row.initiator_id), String(row.respondent_id)]) {
          await notify?.(tx, {
            userId,
            disputeId: input.disputeId,
            rentalOrderId: String(row.order_id),
            event: 'RESOLVED',
            resolution: input.resolution,
          })
        }
        return 'applied' as const
      })
    },

    async recordEvidenceViewed(adminId, disputeId) {
      /*
       * 「同一管理员 + 同一争议只记首次」必须**原子**完成（#710 审查 P2-8）。
       *
       * 先 `SELECT` 再 `INSERT` 会让两个并发详情请求各自读到空集、各写一行，审计里出现重复
       * 「首次查看」。`admin_audit_logs` 是只增表、没有 (actor, action, target) 唯一约束
       * （其它动作本就允许重复），所以用 `INSERT ... SELECT ... WHERE NOT EXISTS` 把判据与
       * 写入压成一条条件插入：只有真正插入成功的那一次返回 `true`。
       */
      return db.transaction(async (tx) => {
        /*
         * 先取一把**事务级 advisory lock**（键 = 管理员 + 争议），把「判重 + 插入」串行化。
         *
         * 光靠 `INSERT ... WHERE NOT EXISTS` 在 READ COMMITTED 下不够：两个并发事务各自
         * 的快照里都还没有对方的行，于是都通过 NOT EXISTS、都插入（实测 3 个并发请求写 2 行）。
         * 拿锁后第二个事务会等第一个提交，再求值 NOT EXISTS 就能看到已存在的行。
         */
        await tx.execute(sql`
          SELECT pg_advisory_xact_lock(hashtextextended(${`rental-evidence-view:${adminId}:${disputeId}`}, 0))
        `)
        const inserted = await tx.execute(sql`
          INSERT INTO admin_audit_logs
            (id, actor_user_id, action, target_type, target_id, after, reason)
          SELECT ${newId()}, ${adminId}, 'RENTAL_EVIDENCE_VIEWED', 'RENTAL_DISPUTE', ${disputeId},
                 ${jsonParam({ viewed: 'EVIDENCE' })}::jsonb, NULL
          WHERE NOT EXISTS (
            SELECT 1 FROM admin_audit_logs
            WHERE action = 'RENTAL_EVIDENCE_VIEWED'
              AND actor_user_id = ${adminId}
              AND target_type = 'RENTAL_DISPUTE'
              AND target_id = ${disputeId}
          )
          RETURNING id
        `)
        return rowsOf(inserted).length > 0
      })
    },
  }
  return store
}
