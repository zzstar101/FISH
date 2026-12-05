import {
  RENTAL_HANDOVER_EVIDENCE_PER_PARTICIPANT,
  RENTAL_HANDOVER_MAX_EVIDENCE_BYTES,
  type RentalHandover,
  type RentalHandoverEvidence,
  RentalHandoverEvidenceSchema,
  type RentalHandoverPhase,
} from '@fish/contracts/rentals/handover'
import { rentalDays, shanghaiRentalDate } from '@fish/contracts/rentals/orders'
import type { Db } from '@fish/db/client'
import { newId } from '@fish/db/ids'
import {
  type RentalOrderRow,
  rentalDateOccupancies,
  rentalHandoverConfirmations,
  rentalHandoverEvidence,
  rentalOrderEvents,
  rentalOrders,
} from '@fish/db/schema/rental-orders'
import { sniffImageMime } from '@fish/shared/image-mime'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, asc, eq, gt, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import { recordTradeCompletion } from '../growth/store'
import { probeImage } from '../messages/media-probe'
import { contentDigestOf } from '../uploads/dispute-media'
import type { MediaStorage } from '../uploads/storage'
import { removePendingRentalEvidence, rentalEvidenceObjectKey } from './handover-evidence-cleanup'
import {
  addEvent,
  findVisibleRentalOrder,
  type LockedRentalOrder,
  RentalOrderError,
  readRentalClock,
  updateOrder,
  withLockedRentalOrder,
} from './order-store'

type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0]
type Confirmation = typeof rentalHandoverConfirmations.$inferSelect
type EvidenceRow = typeof rentalHandoverEvidence.$inferSelect
type Action = 'pickup' | 'startReturn' | 'confirmReturn'

const phaseConflict = () =>
  new RentalOrderError(409, 'RENTAL_HANDOVER_STAGE_CONFLICT', '当前订单状态无法执行此交接操作')
const evidenceNotFound = () =>
  new RentalOrderError(404, 'RENTAL_EVIDENCE_NOT_FOUND', '证据不存在或不可见')
const invalidImage = () =>
  new RentalOrderError(
    422,
    'RENTAL_EVIDENCE_INVALID_IMAGE',
    '请选择不超过 5 MB 的 JPEG、PNG 或 WebP 图片',
  )
const evidenceLimit = () =>
  new RentalOrderError(409, 'RENTAL_EVIDENCE_LIMIT', '当前阶段的证据照片已达上限')

function activePhase(order: RentalOrderRow): RentalHandoverPhase | null {
  if (order.status !== 'ACCEPTED' && order.status !== 'IN_USE') return null
  if (order.returnStartedAt && !order.returnedAt) return 'RETURN'
  return order.status === 'ACCEPTED' ? 'PICKUP' : null
}

/**
 * 能否发起归还。
 *
 * 要求**双方取物确认都已存在** —— 这不是「状态必须是 IN_USE」的同义改写，而是把归还资格
 * 钉在「交接事实」上：`firstPickupConfirmedAt` 只记录**任一方**首次确认的时刻，用它当判据
 * 会让「出租人单方确认取物 → 承租人直接发起归还 → 双方确认归还」跳过 `IN_USE` 直接
 * `COMPLETED`，而 `pickup.renterConfirmedAt` 永远是 null（审查 D1 实测可复现）。
 *
 * 为什么不用 `status === 'IN_USE'`：既有单在账号状态恶化（注销冷静期 / 封禁）后必须仍能
 * 完成归还，那类单据的 `status` 可能停在 `ACCEPTED` 而双方取物确认都已齐备。用交接事实
 * 判定同时满足两条 —— 单方取物拒绝、双方已确认则允许，与 `status` 无关。
 */
function mayStartReturn(order: RentalOrderRow, bothPickupConfirmed: boolean) {
  return (
    (order.status === 'ACCEPTED' || order.status === 'IN_USE') &&
    bothPickupConfirmed &&
    order.returnStartedAt === null
  )
}

function evidenceDto(row: EvidenceRow): RentalHandoverEvidence {
  return RentalHandoverEvidenceSchema.parse({
    id: encodePublicId(PUBLIC_ID_PREFIX.media, row.id),
    phase: row.phase,
    uploaderId: encodePublicId(PUBLIC_ID_PREFIX.user, row.uploaderId),
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt.toISOString(),
  })
}

function confirmedAt(confirmations: Confirmation[], phase: RentalHandoverPhase, actorId: string) {
  return (
    confirmations.find((row) => row.phase === phase && row.actorId === actorId)?.createdAt ?? null
  )
}

async function loadConfirmations(tx: Transaction, orderId: string) {
  return tx
    .select()
    .from(rentalHandoverConfirmations)
    .where(eq(rentalHandoverConfirmations.orderId, orderId))
}

function overdueDays(order: RentalOrderRow, today: string) {
  return order.firstPickupConfirmedAt
    ? Math.max(
        0,
        rentalDays(
          order.endDateExclusive,
          order.returnedAt ? shanghaiRentalDate(order.returnedAt) : today,
        ),
      )
    : 0
}

async function state(
  tx: Transaction,
  order: RentalOrderRow,
  actorId: string,
  today: string,
): Promise<RentalHandover> {
  const confirmations = await loadConfirmations(tx, order.id)
  const evidence = await tx
    .select()
    .from(rentalHandoverEvidence)
    .where(
      and(
        eq(rentalHandoverEvidence.orderId, order.id),
        isNotNull(rentalHandoverEvidence.uploadedAt),
      ),
    )
    .orderBy(asc(rentalHandoverEvidence.createdAt), asc(rentalHandoverEvidence.id))
  const phase = activePhase(order)
  const firstPickupInWindow = today >= order.startDate && today < order.endDateExclusive

  return {
    status: order.status,
    canCancel: order.status === 'ACCEPTED' && order.firstPickupConfirmedAt === null,
    canConfirmPickup:
      phase === 'PICKUP' &&
      !confirmedAt(confirmations, 'PICKUP', actorId) &&
      (order.firstPickupConfirmedAt !== null || firstPickupInWindow),
    canStartReturn: mayStartReturn(
      order,
      confirmedAt(confirmations, 'PICKUP', order.ownerId) !== null &&
        confirmedAt(confirmations, 'PICKUP', order.renterId) !== null,
    ),
    canConfirmReturn: phase === 'RETURN' && !confirmedAt(confirmations, 'RETURN', actorId),
    evidenceUploadPhase: phase,
    pickup: {
      ownerConfirmedAt: confirmedAt(confirmations, 'PICKUP', order.ownerId)?.toISOString() ?? null,
      renterConfirmedAt:
        confirmedAt(confirmations, 'PICKUP', order.renterId)?.toISOString() ?? null,
    },
    return: {
      ownerConfirmedAt: confirmedAt(confirmations, 'RETURN', order.ownerId)?.toISOString() ?? null,
      renterConfirmedAt:
        confirmedAt(confirmations, 'RETURN', order.renterId)?.toISOString() ?? null,
    },
    returnStartedAt: order.returnStartedAt?.toISOString() ?? null,
    returnedAt: order.returnedAt?.toISOString() ?? null,
    returnedOn: order.returnedAt ? shanghaiRentalDate(order.returnedAt) : null,
    overdueDays: overdueDays(order, today),
    evidence: evidence.map(evidenceDto),
  }
}

async function findCustodyHolder(tx: Transaction, order: RentalOrderRow) {
  const [holder] = await tx
    .select({ id: rentalOrders.id, due: rentalOrders.endDateExclusive })
    .from(rentalOrders)
    .where(
      and(
        eq(rentalOrders.listingId, order.listingId),
        ne(rentalOrders.id, order.id),
        isNotNull(rentalOrders.firstPickupConfirmedAt),
        isNull(rentalOrders.returnedAt),
      ),
    )
    .limit(1)
  return holder
}

type Storage = Pick<MediaStorage, 'writeMediaBytesIfAbsent' | 'readMediaBytes' | 'delete'>
export function createRentalHandoverStore(db: Db, storage: Storage) {
  async function checkedEvidence(row: EvidenceRow) {
    if (!storage.readMediaBytes) throw new Error('Rental evidence storage cannot read')
    const bytes = await storage.readMediaBytes(row.objectKey, RENTAL_HANDOVER_MAX_EVIDENCE_BYTES)
    if (!bytes) throw evidenceNotFound()
    if (bytes.length !== row.sizeBytes || contentDigestOf(bytes) !== row.contentDigest) {
      throw new RentalOrderError(409, 'RENTAL_EVIDENCE_INTEGRITY', '证据内容与保存记录不符')
    }
    return bytes
  }

  return {
    async get(actorId: string, orderId: string) {
      return db.transaction(
        async (tx) => {
          const order = await findVisibleRentalOrder(tx, actorId, orderId)
          const { today } = await readRentalClock(tx)
          return state(tx, order, actorId, today)
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      )
    },

    async act(
      actorId: string,
      orderId: string,
      action: Action,
      signal?: AbortSignal,
    ): Promise<RentalHandover> {
      const result = await withLockedRentalOrder(
        db,
        actorId,
        orderId,
        async ({ tx, order, requireEligibleActor }) => {
          const { today, now } = await readRentalClock(tx)
          if (action === 'startReturn') {
            if (order.returnStartedAt) return { state: await state(tx, order, actorId, today) }
            // 归还资格钉在交接事实上（见 `mayStartReturn`）：单方取物不能发起归还。
            const pickupConfirmations = await loadConfirmations(tx, order.id)
            const bothPickupConfirmed =
              confirmedAt(pickupConfirmations, 'PICKUP', order.ownerId) !== null &&
              confirmedAt(pickupConfirmations, 'PICKUP', order.renterId) !== null
            if (!mayStartReturn(order, bothPickupConfirmed)) throw phaseConflict()
            // Existing custody can be ended even when the actor is no longer eligible for a new pickup.
            const next = await updateOrder(
              tx,
              order,
              { returnStartedAt: now },
              'RETURN_STARTED',
              actorId,
              now,
            )
            return { state: await state(tx, next, actorId, today) }
          }

          const phase = action === 'pickup' ? 'PICKUP' : 'RETURN'
          const confirmations = await loadConfirmations(tx, order.id)
          if (confirmedAt(confirmations, phase, actorId))
            return { state: await state(tx, order, actorId, today) }
          if (activePhase(order) !== phase) throw phaseConflict()

          if (phase === 'PICKUP') {
            await requireEligibleActor()
            if (order.firstPickupConfirmedAt === null) {
              if (today < order.startDate || today >= order.endDateExclusive) {
                throw new RentalOrderError(
                  409,
                  'RENTAL_PICKUP_OUTSIDE_PERIOD',
                  '首次取物确认须在预约租期内',
                )
              }
              const holder = await findCustodyHolder(tx, order)
              if (holder) {
                const inserted = await tx
                  .insert(rentalOrderEvents)
                  .values({
                    orderId: order.id,
                    blockedByOrderId: holder.id,
                    actorId,
                    type: 'PICKUP_BLOCKED',
                    termsVersion: order.termsVersion,
                    createdAt: now,
                  })
                  .onConflictDoNothing({
                    target: [rentalOrderEvents.orderId, rentalOrderEvents.blockedByOrderId],
                  })
                  .returning({ id: rentalOrderEvents.id })
                return {
                  blocked: true as const,
                  recorded: inserted.length > 0,
                  overdueDays: Math.max(0, rentalDays(holder.due, today)),
                }
              }
            }
          }

          const otherId = actorId === order.ownerId ? order.renterId : order.ownerId
          const both = confirmedAt(confirmations, phase, otherId) !== null
          await tx
            .insert(rentalHandoverConfirmations)
            .values({ orderId: order.id, actorId, phase, createdAt: now })

          if (phase === 'PICKUP') {
            const next = await updateOrder(
              tx,
              order,
              {
                firstPickupConfirmedAt: order.firstPickupConfirmedAt ?? now,
                ...(both ? { status: 'IN_USE' } : {}),
              },
              'PICKUP_CONFIRMED',
              actorId,
              now,
            )
            if (both) await addEvent(tx, next, 'PICKUP_COMPLETED', actorId, now)
            return { state: await state(tx, next, actorId, today), completed: both, phase }
          }

          if (both) {
            await tx
              .delete(rentalDateOccupancies)
              .where(
                and(
                  eq(rentalDateOccupancies.orderId, order.id),
                  gt(rentalDateOccupancies.rentalDate, today),
                ),
              )
          }
          const next = await updateOrder(
            tx,
            order,
            both ? { status: 'COMPLETED', returnedAt: now } : {},
            'RETURN_CONFIRMED',
            actorId,
            now,
          )
          if (both) {
            await addEvent(tx, next, 'RETURN_COMPLETED', actorId, now)
            await recordTradeCompletion(
              tx,
              'RENTAL_COMPLETED',
              order.id,
              order.ownerId,
              order.renterId,
            )
          }
          return { state: await state(tx, next, actorId, today), completed: both, phase }
        },
        signal,
      )

      if (result.blocked) {
        if (result.recorded)
          console.info('[rental-handover] custody conflict recorded', {
            overdueDays: result.overdueDays,
          })
        throw new RentalOrderError(
          409,
          'RENTAL_ITEM_NOT_RETURNED',
          '上一单的物品尚未归还，此预约仍有效',
        )
      }
      if (result.completed) {
        const times = result.phase === 'PICKUP' ? result.state.pickup : result.state.return
        const first = Math.min(
          Date.parse(times.ownerConfirmedAt ?? ''),
          Date.parse(times.renterConfirmedAt ?? ''),
        )
        const last = Math.max(
          Date.parse(times.ownerConfirmedAt ?? ''),
          Date.parse(times.renterConfirmedAt ?? ''),
        )
        console.info('[rental-handover] phase completed', {
          phase: result.phase,
          confirmationDelayMs: last - first,
          overdueDays: result.state.overdueDays,
        })
      }
      return result.state
    },

    async uploadEvidence(
      actorId: string,
      orderId: string,
      phase: RentalHandoverPhase,
      bytes: Uint8Array,
      signal?: AbortSignal,
    ) {
      await findVisibleRentalOrder(db, actorId, orderId)
      const mime = sniffImageMime(bytes)
      if (
        !mime ||
        !bytes.length ||
        bytes.length > RENTAL_HANDOVER_MAX_EVIDENCE_BYTES ||
        !probeImage(bytes, mime)
      )
        throw invalidImage()
      if (!storage.writeMediaBytesIfAbsent || !storage.delete)
        throw new Error('Rental evidence storage cannot write and clean up')

      const contentDigest = contentDigestOf(bytes)
      async function checkUpload({ tx, order, requireEligibleActor }: LockedRentalOrder) {
        const matching = await tx
          .select()
          .from(rentalHandoverEvidence)
          .where(
            and(
              eq(rentalHandoverEvidence.orderId, orderId),
              eq(rentalHandoverEvidence.phase, phase),
              eq(rentalHandoverEvidence.uploaderId, actorId),
              isNotNull(rentalHandoverEvidence.uploadedAt),
            ),
          )
        const duplicate = matching.find((row) => row.contentDigest === contentDigest)
        if (duplicate) return duplicate
        if (activePhase(order) !== phase) throw phaseConflict()
        if (phase === 'PICKUP') await requireEligibleActor()
        if (matching.length >= RENTAL_HANDOVER_EVIDENCE_PER_PARTICIPANT) throw evidenceLimit()
        return null
      }

      const reservation = await withLockedRentalOrder(
        db,
        actorId,
        orderId,
        async (locked) => {
          const duplicate = await checkUpload(locked)
          if (duplicate) return duplicate
          const id = newId()
          const [pending] = await locked.tx
            .insert(rentalHandoverEvidence)
            .values({
              id,
              orderId,
              phase,
              uploaderId: actorId,
              objectKey: rentalEvidenceObjectKey(orderId, id),
              mimeType: mime,
              sizeBytes: bytes.length,
              contentDigest,
              createdAt: sql`clock_timestamp()`,
            })
            .returning()
          if (!pending) throw new Error('Rental evidence reservation did not return a row')
          return pending
        },
        signal,
      )
      if (reservation.uploadedAt !== null) {
        await checkedEvidence(reservation)
        return evidenceDto(reservation)
      }

      let evidence: EvidenceRow
      let storageWriteConfirmed = false
      try {
        // The private key is durable before storage receives bytes. A slow write holds no order lock.
        const stored = await storage.writeMediaBytesIfAbsent(reservation.objectKey, bytes, mime)
        if (!stored) throw new Error('Rental evidence object key already exists')
        storageWriteConfirmed = true
        evidence = await withLockedRentalOrder(
          db,
          actorId,
          orderId,
          async (locked) => {
            const duplicate = await checkUpload(locked)
            if (duplicate) return duplicate
            const { now } = await readRentalClock(locked.tx)
            const [updated] = await locked.tx
              .update(rentalHandoverEvidence)
              .set({ uploadedAt: now })
              .where(
                and(
                  eq(rentalHandoverEvidence.id, reservation.id),
                  isNull(rentalHandoverEvidence.uploadedAt),
                  isNull(rentalHandoverEvidence.cleanupRequestedAt),
                ),
              )
              .returning()
            if (!updated) throw new Error('Rental evidence reservation disappeared')
            return updated
          },
          signal,
        )
      } catch (error) {
        // A timed-out storage write may still land. Its reservation remains for a later sweep.
        if (storageWriteConfirmed) await removePendingRentalEvidence(db, storage, reservation.id)
        throw error
      }
      if (evidence.id !== reservation.id) {
        await removePendingRentalEvidence(db, storage, reservation.id)
        await checkedEvidence(evidence)
      }
      return evidenceDto(evidence)
    },

    async readEvidence(actorId: string, orderId: string, evidenceId: string) {
      await findVisibleRentalOrder(db, actorId, orderId)
      const [row] = await db
        .select()
        .from(rentalHandoverEvidence)
        .where(
          and(
            eq(rentalHandoverEvidence.orderId, orderId),
            eq(rentalHandoverEvidence.id, evidenceId),
            isNotNull(rentalHandoverEvidence.uploadedAt),
          ),
        )
      if (!row) throw evidenceNotFound()
      return { bytes: await checkedEvidence(row), mimeType: row.mimeType }
    },
  }
}

export type RentalHandoverStore = ReturnType<typeof createRentalHandoverStore>
