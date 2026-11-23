import type { RealtimeServerEvent } from '@fish/contracts/chat/schema'
import { rentalMessagingEventSchema } from '@fish/contracts/rentals/messaging'
import type { Db } from '@fish/db/client'
import { rentalOrderEvents, rentalOrders } from '@fish/db/schema/rental-orders'
import { encodePublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { and, eq, isNotNull, lt, lte, notExists, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { createSqlConversationStore } from '../conversations/store'
import { toMessageDto } from '../messages/service'
import { insertSystemWithin } from '../messages/store'
import { writeNotification } from '../notifications/writer'

const BATCH_SIZE = 25
export const RENTAL_MESSAGING_POLL_MS = 2_000

/** Committed order events are the durable delivery source, including commits that returned HTTP 409. */
export function createRentalMessagingDelivery(
  db: Db,
  push: (users: readonly string[], event: RealtimeServerEvent) => void,
) {
  const prior = alias(rentalOrderEvents, 'prior_rental_event')

  return async function deliverPending() {
    for (let index = 0; index < BATCH_SIZE; index += 1) {
      const result = await db.transaction(async (tx) => {
        const [pending] = await tx
          .select({
            id: rentalOrderEvents.id,
            event: rentalOrderEvents.type,
            actorId: rentalOrderEvents.actorId,
            orderId: rentalOrders.id,
            listingId: rentalOrders.listingId,
            ownerId: rentalOrders.ownerId,
            renterId: rentalOrders.renterId,
            startDate: rentalOrders.startDate,
            endDateExclusive: rentalOrders.endDateExclusive,
          })
          .from(rentalOrderEvents)
          .innerJoin(rentalOrders, eq(rentalOrders.id, rentalOrderEvents.orderId))
          .where(
            and(
              lte(rentalOrderEvents.messagingAvailableAt, sql`now()`),
              // Other orders can progress while this order's earlier event is being delivered or retried.
              notExists(
                tx
                  .select({ id: prior.id })
                  .from(prior)
                  .where(
                    and(
                      eq(prior.orderId, rentalOrderEvents.orderId),
                      lt(prior.id, rentalOrderEvents.id),
                      isNotNull(prior.messagingAvailableAt),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(rentalOrderEvents.messagingAvailableAt, rentalOrderEvents.id)
          .limit(1)
          .for('update', { of: rentalOrderEvents, skipLocked: true })

        if (!pending) return null

        try {
          // Keep the event lock while a savepoint can roll back a partial projection.
          return await tx.transaction(async (projection) => {
            const {
              id,
              orderId,
              listingId,
              renterId,
              ownerId,
              actorId,
              startDate,
              endDateExclusive,
            } = pending
            const event = rentalMessagingEventSchema.safeParse(pending.event)
            const parties = [renterId, ownerId]
            let message: ReturnType<typeof toMessageDto> | null = null
            if (event.success) {
              const conversations = createSqlConversationStore(projection)
              const conversationId =
                (await conversations.insertIfAbsent(listingId, renterId, ownerId))?.id ??
                (await conversations.findIdByListingAndBuyer(listingId, renterId))
              if (!conversationId) throw new Error('Could not open rental conversation')

              message = toMessageDto(
                await insertSystemWithin(
                  projection,
                  conversationId,
                  JSON.stringify({
                    type: 'rental',
                    orderId: encodePublicId(PUBLIC_ID_PREFIX.rentalOrder, orderId),
                    event: event.data,
                    startDate,
                    endDateExclusive,
                  }),
                ),
              )

              for (const userId of parties) {
                // A failed pickup concerns both parties of this order. The prior order stays private.
                if (userId === actorId && event.data !== 'PICKUP_BLOCKED') continue
                await writeNotification(projection, {
                  userId,
                  type: 'RENTAL',
                  payload: { rentalOrderId: orderId, rentalEvent: event.data },
                })
              }
            }
            await projection
              .update(rentalOrderEvents)
              .set({ messagingAvailableAt: null })
              .where(eq(rentalOrderEvents.id, id))
            return { message, parties }
          })
        } catch {
          await tx
            .update(rentalOrderEvents)
            .set({ messagingAvailableAt: sql`clock_timestamp() + interval '30 seconds'` })
            .where(eq(rentalOrderEvents.id, pending.id))
          console.error('[rental-messaging] projection deferred', {
            eventId: pending.id,
            event: pending.event,
          })
          return { message: null, parties: [] }
        }
      })

      if (!result) break
      const { message, parties } = result
      if (message) {
        try {
          push(parties, { type: 'message.new', conversationId: message.conversationId, message })
        } catch {
          console.error('[rental-messaging] realtime push failed')
        }
      }
    }
  }
}
