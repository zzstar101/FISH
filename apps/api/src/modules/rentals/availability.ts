import { rentalDateOccupancies } from '@fish/db/schema/rental-orders'
import { rentalPausedDates } from '@fish/db/schema/rentals'
import { type SQL, sql } from 'drizzle-orm'

export function unavailableRentalDates(listing: SQL, start: SQL, end: SQL) {
  return sql`
    SELECT ${rentalDateOccupancies.rentalDate} AS rental_date, true AS booked
    FROM ${rentalDateOccupancies}
    WHERE ${rentalDateOccupancies.listingId} = ${listing}
      AND ${rentalDateOccupancies.rentalDate} >= ${start}
      AND ${rentalDateOccupancies.rentalDate} < ${end}
    UNION ALL
    SELECT ${rentalPausedDates.rentalDate} AS rental_date, false AS booked
    FROM ${rentalPausedDates}
    WHERE ${rentalPausedDates.listingId} = ${listing}
      AND ${rentalPausedDates.rentalDate} >= ${start}
      AND ${rentalPausedDates.rentalDate} < ${end}
  `
}
