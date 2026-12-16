/**
 * Lessons are listed in the order they were added (oldest first), so lessons that build on
 * one another stay in the order they were uploaded. Lessons with no date go last; equal or
 * missing dates fall back to title.
 */
export interface OrderableResource {
  title: string
  importedAt?: string
}

function addedTime(value: string | undefined): number {
  if (!value) return Number.POSITIVE_INFINITY

  // Older records have no time zone (they were written in UTC); newer ones end in "Z".
  const hasZone = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(value)
  const parsed = Date.parse(hasZone ? value : `${value}Z`)

  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY
}

export function compareByAddedOrder(
  a: OrderableResource,
  b: OrderableResource,
): number {
  const timeA = addedTime(a.importedAt)
  const timeB = addedTime(b.importedAt)

  if (timeA !== timeB) return timeA < timeB ? -1 : 1

  return a.title.localeCompare(b.title)
}
