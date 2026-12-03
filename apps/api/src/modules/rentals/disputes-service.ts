import { MAX_IMAGE_BYTES } from '@fish/contracts/listings/schema'
import {
  type AdminRentalDisputeDetail,
  AdminRentalDisputeDetailSchema,
  type AdminRentalDisputeItem,
  AdminRentalDisputeItemSchema,
  type AdminRentalDisputeListResponse,
  AdminRentalDisputeListResponseSchema,
  type AdminRentalDisputeQueueQuery,
  type AdminRentalDisputeResolveInput,
  MAX_RENTAL_DISPUTE_ATTACHMENTS,
  type RentalDispute,
  type RentalDisputeAttachment,
  type RentalDisputeAttachmentConfirmRequest,
  type RentalDisputeAttachmentConfirmResponse,
  RentalDisputeAttachmentConfirmResponseSchema,
  type RentalDisputeAttachmentPresignRequest,
  type RentalDisputeAttachmentPresignResponse,
  type RentalDisputeCreateResponse,
  RentalDisputeCreateResponseSchema,
  type RentalDisputeDetail,
  RentalDisputeDetailSchema,
  type RentalDisputeErrorCode,
  type RentalDisputeEvidence,
  type RentalDisputeEvidenceResponse,
  RentalDisputeEvidenceResponseSchema,
  type RentalDisputeListResponse,
  RentalDisputeListResponseSchema,
  type RentalDisputeMineQuery,
  RentalDisputeSchema,
  type RentalDisputeType,
  type RentalDisputeUserSummary,
} from '@fish/contracts/rentals/disputes'
import type { SystemErrorCode } from '@fish/contracts/system/error'
import { newId } from '@fish/db/ids'
import { sniffImageMime } from '@fish/shared/image-mime'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { decodeCursor, encodeCursor } from '../admin/cursor'
import { probeImage } from '../messages/media-probe'
import { rentalSystemContent } from '../messages/system-content'
import { contentDigestOf } from '../uploads/dispute-media'
import {
  parseRentalDisputeMediaKey,
  rentalDisputeMediaObjectKey,
  rentalDisputeMediaPrefix,
} from '../uploads/rental-dispute-media'
import type { MediaStorage } from '../uploads/storage'
import type {
  RentalDisputeAttachmentRow,
  RentalDisputeEvidenceRow,
  RentalDisputeJoinedRow,
  RentalDisputeStore,
  RentalDisputeUserRow,
} from './disputes-store'

/**
 * 租赁争议 service（#710 RNT-06）：权限校验之后 + 数据层之前的业务编排。
 *
 * ## 边界（票面 + #704 M0）
 *
 * - 处理争议**只写争议行与审计行**：不改 `rental_orders.status`、不改金额快照、不触发治理
 *   （封禁 / 下架）。履约事实与争议结论彻底解耦。
 * - 没有申诉：`RESOLVED` / `WITHDRAWN` 都是终态，行不可复活。
 * - 不做平台支付 / 押金托管 / 自动赔付 —— 押金本就线下自结（见 `RENTAL_DEPOSIT_NOTICE`）。
 * - **只有发起人能补材料**（被诉方可看、不可写），否则被诉方能占用双方共享的 6 张额度。
 */

export class RentalDisputeServiceError extends Error {
  constructor(
    readonly code: RentalDisputeErrorCode | SystemErrorCode,
    readonly status: 404 | 409 | 422,
    message: string,
  ) {
    super(message)
    this.name = 'RentalDisputeServiceError'
  }
}

/** 管理端详情里「同订单其它未决争议」的上限。 */
const RELATED_PENDING_LIMIT = 20

export type CreateRentalDisputeCommand = {
  orderId: string
  type: RentalDisputeType
  detailText: string | null
}

export interface RentalDisputeService {
  createDispute(
    viewerId: string,
    input: CreateRentalDisputeCommand,
  ): Promise<RentalDisputeCreateResponse>
  listMine(viewerId: string, query: RentalDisputeMineQuery): Promise<RentalDisputeListResponse>
  getDispute(viewerId: string, disputeId: string): Promise<RentalDisputeDetail>
  withdrawDispute(viewerId: string, disputeId: string): Promise<RentalDisputeDetail>
  presignAttachment(
    viewerId: string,
    disputeId: string,
    input: RentalDisputeAttachmentPresignRequest,
  ): Promise<RentalDisputeAttachmentPresignResponse>
  confirmAttachment(
    viewerId: string,
    disputeId: string,
    input: RentalDisputeAttachmentConfirmRequest,
  ): Promise<RentalDisputeAttachmentConfirmResponse>
  addEvidence(
    viewerId: string,
    disputeId: string,
    input: { messageId: string },
  ): Promise<RentalDisputeEvidenceResponse>
  listAdminDisputes(query: AdminRentalDisputeQueueQuery): Promise<AdminRentalDisputeListResponse>
  getAdminDispute(adminId: string, disputeId: string): Promise<AdminRentalDisputeDetail>
  resolveDispute(input: {
    disputeId: string
    actorUserId: string
    resolution: AdminRentalDisputeResolveInput['resolution']
    reason: string
  }): Promise<void>
}

function notFound(): never {
  // 「不存在」与「无权看」同一个 404：否则越权探测能通过错误码区分出「这条争议存在」。
  throw new RentalDisputeServiceError('RENTAL_DISPUTE_NOT_FOUND', 404, '租赁争议不存在')
}

function invalidCursor(): never {
  throw new RentalDisputeServiceError('VALIDATION_FAILED', 422, 'cursor 无效')
}

function attachmentInvalid(message: string): never {
  throw new RentalDisputeServiceError('RENTAL_DISPUTE_ATTACHMENT_INVALID', 422, message)
}

function attachmentLimit(): never {
  throw new RentalDisputeServiceError(
    'RENTAL_DISPUTE_ATTACHMENT_LIMIT',
    422,
    `最多上传 ${MAX_RENTAL_DISPUTE_ATTACHMENTS} 张图片`,
  )
}

function notPending(): never {
  throw new RentalDisputeServiceError(
    'RENTAL_DISPUTE_NOT_PENDING',
    409,
    '租赁争议已处理或已撤回，不能再补充材料',
  )
}

function toUserSummary(row: RentalDisputeUserRow): RentalDisputeUserSummary {
  return { id: encodePublicId(PUBLIC_ID_PREFIX.user, row.id), nickname: row.nickname }
}

function toDisputeDto(row: RentalDisputeJoinedRow, viewerId: string): RentalDispute {
  return RentalDisputeSchema.parse({
    id: encodePublicId(PUBLIC_ID_PREFIX.rentalDispute, row.dispute.id),
    type: row.dispute.type,
    status: row.dispute.status,
    detailText: row.dispute.detailText,
    initiator: toUserSummary(row.initiator),
    respondent: toUserSummary(row.respondent),
    order: {
      id: encodePublicId(PUBLIC_ID_PREFIX.rentalOrder, row.order.id),
      listingId: encodePublicId(PUBLIC_ID_PREFIX.listing, row.order.listingId),
      listingTitle: row.order.listingTitle,
      status: row.order.status,
      startDate: row.order.startDate,
      endDateExclusive: row.order.endDateExclusive,
      rentCents: row.order.rentCents,
      depositCents: row.order.depositCents,
      owner: toUserSummary(row.order.owner),
      renter: toUserSummary(row.order.renter),
      createdAt: row.order.createdAt.toISOString(),
    },
    resolution: row.dispute.resolution,
    resolutionNote: row.dispute.resolutionNote,
    handledBy: row.handler ? toUserSummary(row.handler) : null,
    handledAt: row.dispute.handledAt ? row.dispute.handledAt.toISOString() : null,
    withdrawnAt: row.dispute.withdrawnAt ? row.dispute.withdrawnAt.toISOString() : null,
    isInitiator: row.dispute.initiatorId === viewerId,
    createdAt: row.dispute.createdAt.toISOString(),
    updatedAt: row.dispute.updatedAt.toISOString(),
  })
}

/** 证据里的系统消息按聊天页同一口径转中文；非租赁系统消息保持原文。 */
export function projectEvidenceContent(messageType: string, content: string): string {
  if (messageType !== 'SYSTEM') return content
  return rentalSystemContent(content)?.label ?? content
}

function toEvidenceDto(row: RentalDisputeEvidenceRow): RentalDisputeEvidence {
  return {
    message: {
      id: encodePublicId(PUBLIC_ID_PREFIX.message, row.messageId),
      type: row.messageType as RentalDisputeEvidence['message']['type'],
      senderId: row.messageSenderId
        ? encodePublicId(PUBLIC_ID_PREFIX.user, row.messageSenderId)
        : null,
      senderNickname: row.messageSenderNickname,
      // 撤回只影响聊天读侧；已固定为证据的这一份仍可读（否则可以撤回证据）。
      // 租赁系统卡在聊天页由 projector 转成中文；证据接口同样要转，不能把协议 JSON 端给用户。
      content: projectEvidenceContent(row.messageType, row.messageContent),
      recalledAt: row.messageRecalledAt ? row.messageRecalledAt.toISOString() : null,
      createdAt: row.messageCreatedAt.toISOString(),
    },
    addedBy: {
      id: encodePublicId(PUBLIC_ID_PREFIX.user, row.addedBy),
      nickname: row.adderNickname,
    },
    createdAt: row.createdAt.toISOString(),
  }
}

/**
 * 争议资格：必须有**履约事实**（首次取物确认）。
 *
 * 与 M0 第 6 条同源：「首次取物确认之后，单方不可取消，只能走归还或争议」。反过来，从未取物的
 * 订单（`REQUESTED` 未接单、`ACCEPTED` 但没交接）没有「损坏 / 失联 / 押金」的事实前提。
 * **已完成（`COMPLETED`）仍然可以**发起 —— 票面验收第 1 条要求已完成订单能保有开放争议。
 */
function assertOrderDisputable(order: { firstPickupConfirmedAt: Date | null }): void {
  if (!order.firstPickupConfirmedAt) {
    throw new RentalDisputeServiceError(
      'RENTAL_DISPUTE_ORDER_INELIGIBLE',
      409,
      '订单尚未开始履约，无法发起争议',
    )
  }
}

export function createRentalDisputeService(options: {
  store: RentalDisputeStore
  storage: MediaStorage
}): RentalDisputeService {
  const { store, storage } = options

  function toAttachmentDto(row: RentalDisputeAttachmentRow): RentalDisputeAttachment {
    const expired = row.objectRemovedAt !== null
    return {
      id: encodePublicId(PUBLIC_ID_PREFIX.media, row.id),
      // 已过保留期（对象被清）时给 `null`：端上显示「证据已过保存期」，不渲染破损图。
      url: expired ? null : storage.publicUrl(row.objectKey, { contentDigest: row.contentDigest }),
      mimeType: row.mimeType as RentalDisputeAttachment['mimeType'],
      sizeBytes: row.sizeBytes,
      width: row.width,
      height: row.height,
      uploadedBy: {
        id: encodePublicId(PUBLIC_ID_PREFIX.user, row.uploaderId),
        nickname: row.uploaderNickname,
      },
      createdAt: row.createdAt.toISOString(),
      expired,
    }
  }

  async function loadDetail(
    row: RentalDisputeJoinedRow,
    viewerId: string,
  ): Promise<RentalDisputeDetail> {
    // 详情是唯一的附件 / 证据出口（列表不内联，否则每行多两次查询）。
    const [attachments, evidence] = await Promise.all([
      store.listAttachments(row.dispute.id),
      store.listEvidence(row.dispute.id),
    ])
    return RentalDisputeDetailSchema.parse({
      ...toDisputeDto(row, viewerId),
      attachments: attachments.map(toAttachmentDto),
      evidence: evidence.map(toEvidenceDto),
    })
  }

  /** 可见性 + 存在性的唯一入口：不可见与不存在都是 404。 */
  async function requireVisible(
    disputeId: string,
    viewerId: string,
  ): Promise<RentalDisputeJoinedRow> {
    const row = await store.findDispute(disputeId, viewerId)
    if (!row) notFound()
    return row
  }

  /** 只有发起人能往争议里补材料（presign 行、确认、证据关联）。 */
  function requireInitiator(row: RentalDisputeJoinedRow, viewerId: string): void {
    if (row.dispute.initiatorId !== viewerId) notFound()
  }

  /** 附件与证据只允许在未决阶段追加：结论出来之后材料不再变化，避免事后翻案。 */
  function requirePending(row: RentalDisputeJoinedRow): void {
    if (row.dispute.status !== 'PENDING') notPending()
  }

  function toAdminItem(
    row: { attachmentCount: number; evidenceCount: number } & RentalDisputeJoinedRow,
    viewerId: string,
  ): AdminRentalDisputeItem {
    return AdminRentalDisputeItemSchema.parse({
      dispute: toDisputeDto(row, viewerId),
      attachmentCount: row.attachmentCount,
      evidenceCount: row.evidenceCount,
    })
  }

  return {
    async createDispute(viewerId, input) {
      // ① 订单必须真实存在，且调用者是参与人。非参与人与不存在同码：否则 `rno_` id 可以被
      //    外人用来枚举「这笔订单是否存在」。
      const order = await store.findOrderForViewer(input.orderId, viewerId)
      if (!order) {
        throw new RentalDisputeServiceError(
          'RENTAL_DISPUTE_ORDER_NOT_FOUND',
          404,
          '租赁订单不存在或你不是该订单的参与人',
        )
      }

      // ② 资格：必须有履约事实（见 `assertOrderDisputable`）。
      assertOrderDisputable(order)

      // ③ 被诉方由订单**推导**，请求体里没有这个字段 —— 「把争议指向别人」在协议层不可表达。
      const respondentId = order.ownerId === viewerId ? order.renterId : order.ownerId

      const result = await store.insertDispute({
        orderId: order.id,
        initiatorId: viewerId,
        respondentId,
        type: input.type,
        detailText: input.detailText,
      })

      // ④ 新建与命中既有未决争议返回同一形状（重复提交对客户端无感）。
      const row = await requireVisible(result.disputeId, viewerId)
      return RentalDisputeCreateResponseSchema.parse({
        dispute: await loadDetail(row, viewerId),
        created: result.kind === 'created',
      })
    },

    async listMine(viewerId, query) {
      const cursor = query.cursor
        ? decodeCursor(query.cursor, PUBLIC_ID_PREFIX.rentalDispute)
        : null
      if (query.cursor && !cursor) invalidCursor()

      // 多取一条判断 hasMore（与其它列表同一口径，避免额外 count 查询）。
      const rows = await store.listMine({ viewerId, cursor, limit: query.limit + 1 })
      const hasMore = rows.length > query.limit
      const page = hasMore ? rows.slice(0, query.limit) : rows
      const last = page.at(-1)
      const nextCursor =
        hasMore && last
          ? encodeCursor(
              last.dispute.createdAtCursor,
              last.dispute.id,
              PUBLIC_ID_PREFIX.rentalDispute,
            )
          : null

      return RentalDisputeListResponseSchema.parse({
        items: page.map((row) => toDisputeDto(row, viewerId)),
        nextCursor,
      })
    },

    async getDispute(viewerId, disputeId) {
      return loadDetail(await requireVisible(disputeId, viewerId), viewerId)
    },

    async withdrawDispute(viewerId, disputeId) {
      const row = await requireVisible(disputeId, viewerId)
      // 撤回是发起人独有动作。对被诉方来说这个动作不存在（不是「被拒绝」），同样 404。
      if (row.dispute.initiatorId !== viewerId) notFound()
      if (row.dispute.status !== 'PENDING') notPending()

      const result = await store.withdrawDispute({ disputeId, initiatorId: viewerId })
      if (result === 'conflict') {
        // 条件更新 0 行 = 并发中已被处理 / 已被另一个标签页撤回。先到先得。
        throw new RentalDisputeServiceError(
          'RENTAL_DISPUTE_NOT_PENDING',
          409,
          '该争议已处理或已撤回',
        )
      }
      return loadDetail(await requireVisible(disputeId, viewerId), viewerId)
    },

    async presignAttachment(viewerId, disputeId, input) {
      const row = await requireVisible(disputeId, viewerId)
      requireInitiator(row, viewerId)
      requirePending(row)

      const count = await store.countAttachments(disputeId)
      if (count >= MAX_RENTAL_DISPUTE_ATTACHMENTS) attachmentLimit()

      // 存储侧配额：只数台账挡不住「反复 presign + PUT、从不 confirm」。
      const outstanding = await storage.countObjects?.(
        rentalDisputeMediaPrefix(disputeId, viewerId),
      )
      if (
        outstanding !== null &&
        outstanding !== undefined &&
        outstanding >= MAX_RENTAL_DISPUTE_ATTACHMENTS
      ) {
        attachmentLimit()
      }

      // 键由服务端生成：第三段就是附件行主键，确认时能反解（幂等）。
      const attachmentId = newId()
      const objectKey = rentalDisputeMediaObjectKey(
        disputeId,
        viewerId,
        attachmentId,
        input.contentType,
      )
      const presigned = storage.presignPut({ key: objectKey, contentType: input.contentType })
      return {
        uploadUrl: presigned.url,
        objectKey,
        headers: presigned.headers,
        expiresAt: presigned.expiresAt,
      }
    },

    async confirmAttachment(viewerId, disputeId, input) {
      const row = await requireVisible(disputeId, viewerId)
      requireInitiator(row, viewerId)

      // 键归属校验：键里的争议与上传者都必须是本次请求的这两个人。
      const parts = parseRentalDisputeMediaKey(input.objectKey)
      if (!parts || parts.disputeId !== disputeId || parts.uploaderId !== viewerId) {
        attachmentInvalid('附件对象键不属于本次争议')
      }

      // 幂等路径：同一对象键已登记过。仍需读一次字节核对摘要 —— 预签名 URL 可重复 PUT。
      const existing = await store.findAttachmentById(parts.attachmentId)
      if (existing) {
        if (existing.disputeId !== disputeId || existing.uploaderId !== viewerId) {
          attachmentInvalid('附件已被占用')
        }
        // 已过保留期（对象被清）的附件不可能再被「重新确认」成可用证据。
        if (existing.objectRemovedAt !== null) attachmentInvalid('附件已过保存期')
        const bytes = await storage.readMediaBytes?.(input.objectKey, MAX_IMAGE_BYTES)
        if (!bytes || contentDigestOf(bytes) !== existing.contentDigest) {
          attachmentInvalid('附件内容已被替换')
        }
        return RentalDisputeAttachmentConfirmResponseSchema.parse({
          attachment: toAttachmentDto(existing),
          created: false,
        })
      }

      try {
        requirePending(row)

        const count = await store.countAttachments(disputeId)
        if (count >= MAX_RENTAL_DISPUTE_ATTACHMENTS) attachmentLimit()

        const stat = await storage.stat(input.objectKey)
        if (!stat) attachmentInvalid('图片尚未上传完成')
        if (stat.size > MAX_IMAGE_BYTES || stat.size <= 0) attachmentInvalid('图片大小不符合要求')

        const bytes = await storage.readMediaBytes?.(input.objectKey, MAX_IMAGE_BYTES)
        if (!bytes || bytes.length === 0) attachmentInvalid('图片尚未上传完成')
        if (bytes.length > MAX_IMAGE_BYTES) attachmentInvalid('图片大小不符合要求')
        if (bytes.length !== stat.size) attachmentInvalid('图片内容与元数据不一致，请重新上传')

        const sniffed = sniffImageMime(bytes)
        if (!sniffed || sniffed !== parts.mimeType) attachmentInvalid('图片格式不符合要求')
        const probed = probeImage(bytes, sniffed)
        if (!probed) attachmentInvalid('图片格式不符合要求')

        const inserted = await store.insertAttachment(
          {
            id: parts.attachmentId,
            disputeId,
            uploaderId: viewerId,
            objectKey: input.objectKey,
            mimeType: sniffed,
            sizeBytes: bytes.length,
            width: probed.width,
            height: probed.height,
            contentDigest: contentDigestOf(bytes),
          },
          MAX_RENTAL_DISPUTE_ATTACHMENTS,
        )

        if (inserted.kind === 'limit') attachmentLimit()
        if (inserted.kind === 'not-pending') notPending()
        if (inserted.kind === 'not-found') notFound()

        const stored = await store.findAttachmentById(inserted.attachmentId)
        if (!stored) {
          if (inserted.kind === 'duplicate') throw new Error('附件重复但未找到既有行')
          throw new Error('附件写入后无法读回')
        }
        return RentalDisputeAttachmentConfirmResponseSchema.parse({
          attachment: toAttachmentDto(stored),
          created: inserted.kind === 'created',
        })
      } catch (error) {
        // 无台账行时失败要把刚 PUT 的对象删掉：`rental-dispute-media/` 没有其它 GC，
        // 除了「结案 90 天」这条（只处理已登记的附件）。
        const registered = await store.findAttachmentByObjectKey(input.objectKey).catch(() => null)
        if (!registered) await storage.delete?.(input.objectKey).catch(() => undefined)
        throw error
      }
    },

    async addEvidence(viewerId, disputeId, input) {
      const row = await requireVisible(disputeId, viewerId)
      requireInitiator(row, viewerId)
      requirePending(row)

      // 候选校验：消息必须属于**本订单推导出的那段会话**（(listing_id, buyer=renter)）。
      const candidate = await store.findEvidenceCandidate(disputeId, input.messageId)
      if (!candidate) {
        throw new RentalDisputeServiceError(
          'RENTAL_DISPUTE_MESSAGE_NOT_FOUND',
          404,
          '消息不存在或不属于本订单的会话',
        )
      }

      const inserted = await store.insertEvidence({
        disputeId,
        messageId: input.messageId,
        addedBy: viewerId,
      })
      // 读消息、校验会话归属之间有窗口，状态在写入前于行锁内复核。
      if (inserted.kind === 'not-pending') notPending()
      if (inserted.kind === 'not-found') notFound()
      const stored = await store.findEvidenceRow(disputeId, input.messageId)
      if (!stored) throw new Error('证据写入后无法读回')
      return RentalDisputeEvidenceResponseSchema.parse({
        evidence: toEvidenceDto(stored),
        created: inserted.kind === 'created',
      })
    },

    async listAdminDisputes(query) {
      const cursor = query.cursor
        ? decodeCursor(query.cursor, PUBLIC_ID_PREFIX.rentalDispute)
        : null
      if (query.cursor && !cursor) invalidCursor()

      const rows = await store.listAdminDisputes({
        status: query.status,
        type: query.type,
        q: query.q,
        createdFrom: query.createdFrom ? new Date(query.createdFrom) : undefined,
        createdTo: query.createdTo ? new Date(query.createdTo) : undefined,
        cursor,
        limit: query.limit + 1,
      })
      const hasMore = rows.length > query.limit
      const page = hasMore ? rows.slice(0, query.limit) : rows
      const last = page.at(-1)
      const nextCursor =
        hasMore && last
          ? encodeCursor(
              last.dispute.createdAtCursor,
              last.dispute.id,
              PUBLIC_ID_PREFIX.rentalDispute,
            )
          : null

      return AdminRentalDisputeListResponseSchema.parse({
        // 管理端不区分「我是谁」：`isInitiator` 恒 false（管理员不是当事人）。
        items: page.map((row) => toAdminItem(row, '')),
        nextCursor,
      })
    },

    async getAdminDispute(adminId, disputeId) {
      // 管理员看全量：跳过参与人谓词。
      const row = await store.findDispute(disputeId, '', { admin: true })
      if (!row) notFound()

      // 读证据 = 一次「管理访问」：按 M0 第 7 条记首次审计（同一管理员 + 同一争议一行）。
      // 审计失败不阻断读取：管理员看得见证据比「审计写失败就看不到」更符合职责；
      // 失败本身记进服务日志，运营侧可回查。
      try {
        await store.recordEvidenceViewed(adminId, disputeId)
      } catch (error) {
        console.error('[rental-dispute] 证据查看审计写入失败', {
          disputeId,
          reason: error instanceof Error ? error.message : String(error),
        })
      }

      const [attachments, evidence, related] = await Promise.all([
        store.listAttachments(disputeId),
        store.listEvidence(disputeId),
        store.listRelatedPending(row.dispute.orderId, disputeId, RELATED_PENDING_LIMIT),
      ])
      const counts = await Promise.all([
        store.countAttachments(disputeId),
        store.countEvidence(disputeId),
      ])

      return AdminRentalDisputeDetailSchema.parse({
        item: AdminRentalDisputeItemSchema.parse({
          dispute: toDisputeDto(row, ''),
          attachmentCount: counts[0],
          evidenceCount: counts[1],
        }),
        attachments: attachments.map(toAttachmentDto),
        evidence: evidence.map(toEvidenceDto),
        related: related.map((item) => toDisputeDto(item, '')),
      })
    },

    async resolveDispute(input) {
      // 处理前先确认争议存在（管理员可见性跳过参与人校验），否则审计里会出现指向空气的行。
      const row = await store.findDispute(input.disputeId, '', { admin: true })
      if (!row) notFound()

      const result = await store.resolveDispute({
        disputeId: input.disputeId,
        actorUserId: input.actorUserId,
        resolution: input.resolution,
        reason: input.reason,
      })
      if (result === 'not-found') notFound()
      if (result === 'conflict') {
        throw new RentalDisputeServiceError(
          'RENTAL_DISPUTE_CONFLICT',
          409,
          '该争议已被处理或已撤回',
        )
      }
      // 结论双方都要知道（管理员不是当事人）：两条 RESOLVED 通知由 store 在处理事务里写。
    },
  }
}
