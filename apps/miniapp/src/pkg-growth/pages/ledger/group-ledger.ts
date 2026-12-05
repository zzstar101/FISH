export type LedgerDayGroup<T extends { id: string; createdAt: string }> = {
  day: string
  label: string
  items: T[]
}

/** Group the API's newest-first ledger rows by calendar day in the app's Shanghai timezone. */
export function groupLedgerByDay<T extends { id: string; createdAt: string }>(
  items: T[],
): LedgerDayGroup<T>[] {
  const groups = new Map<string, LedgerDayGroup<T>>()

  for (const item of items) {
    const timestamp = Date.parse(
      item.createdAt.replace(/(\.\d{3})\d+(?=(?:Z|[+-]\d{2}:\d{2})$)/, '$1'),
    )
    const shifted = Number.isNaN(timestamp) ? null : new Date(timestamp + 8 * 60 * 60 * 1000)
    const year = shifted && !Number.isNaN(shifted.getTime()) ? shifted.getUTCFullYear() : -1
    const valid = shifted !== null && year >= 0 && year <= 9999
    const month = valid ? shifted.getUTCMonth() + 1 : 0
    const date = valid ? shifted.getUTCDate() : 0
    const day = valid
      ? `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`
      : 'unknown'
    let group = groups.get(day)

    if (!group) {
      const label = valid ? `${month}月${date}日` : '未知日期'
      group = { day, label, items: [] }
      groups.set(day, group)
    }

    group.items.push(item)
  }

  return [...groups.values()]
}
