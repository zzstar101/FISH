import { RENTAL_MESSAGING_TITLES, rentalMessageSchema } from '@fish/contracts/rentals/messaging'
import { TX_ACCEPTED_UNRESOLVED_TEXT } from '@fish/contracts/transactions/schema'
import type { Db } from '@fish/db/client'
import { encodePublicId, isPublicId, PUBLIC_ID_PREFIX } from '@fish/shared/public-id'
import { sql } from 'drizzle-orm'

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function rentalSystemContent(content: string) {
  if (!content.startsWith('{"type":"rental",')) return null
  const fallback = { label: '租赁订单有更新', card: undefined }
  try {
    const parsed = rentalMessageSchema.safeParse(JSON.parse(content))
    return parsed.success
      ? { label: RENTAL_MESSAGING_TITLES[parsed.data.event], card: parsed.data }
      : fallback
  } catch {
    return fallback
  }
}

/** Produce a readable summary for rentals and resolve legacy tx.accepted references. */
export async function projectSystemContent(
  type: string,
  content: string,
  resolveOldTransaction: (oldId: string) => Promise<string | null>,
): Promise<string> {
  if (type !== 'SYSTEM') return content
  const rental = rentalSystemContent(content)
  if (rental) return rental.label
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch {
    return content
  }
  if (!raw || typeof raw !== 'object' || !('type' in raw) || raw.type !== 'tx.accepted') {
    return content
  }
  const transactionId = 'transactionId' in raw ? raw.transactionId : null
  const amountCents = 'amountCents' in raw ? raw.amountCents : null
  if (
    typeof transactionId !== 'string' ||
    typeof amountCents !== 'number' ||
    !Number.isSafeInteger(amountCents) ||
    amountCents < 0
  ) {
    return TX_ACCEPTED_UNRESOLVED_TEXT
  }
  if (isPublicId(PUBLIC_ID_PREFIX.transaction, transactionId)) return content
  const resolved = UUID_V7.test(transactionId)
    ? transactionId
    : UUID.test(transactionId)
      ? await resolveOldTransaction(transactionId)
      : null
  if (!resolved || !UUID_V7.test(resolved)) return TX_ACCEPTED_UNRESOLVED_TEXT
  return JSON.stringify({
    type: 'tx.accepted',
    transactionId: encodePublicId(PUBLIC_ID_PREFIX.transaction, resolved),
    amountCents,
  })
}

export function createSystemContentProjector(db: Db) {
  return (type: string, content: string) =>
    projectSystemContent(type, content, async (oldId) => {
      const result = await db.execute(sql`
        SELECT new_id FROM id_rekeys
        WHERE resource_table = 'transactions' AND old_id = ${oldId}::uuid
        LIMIT 1
      `)
      const row = result[0]
      return row?.new_id ? String(row.new_id) : null
    })
}
