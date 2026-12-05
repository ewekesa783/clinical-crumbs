import { databasePromise } from './database'
import { deviceIdentityRepository } from './device-identity'
import type { LessonHighlight } from '../library/highlights'

// Highlights travel through the same account sync as bookmarks. The record
// id is the highlight id, so every device agrees on which highlight is which.

export function highlightToPayload(
  highlight: LessonHighlight,
): Record<string, unknown> {
  const now = Date.now()
  return {
    schemaVersion: 1,
    uuid: highlight.id,
    resourceUuid: highlight.resourceUuid,
    quote: highlight.quote,
    prefix: highlight.prefix ?? '',
    suffix: highlight.suffix ?? '',
    startOffset: highlight.startOffset,
    endOffset: highlight.endOffset,
    color: highlight.color,
    createdAt: Number.isFinite(highlight.createdAt) ? highlight.createdAt : now,
    updatedAt: Number.isFinite(highlight.updatedAt) ? highlight.updatedAt : now,
  }
}

export function isHighlightPayload(payload: Record<string, unknown>): boolean {
  return (
    typeof payload.resourceUuid === 'string' &&
    typeof payload.quote === 'string' &&
    (payload.prefix === undefined || typeof payload.prefix === 'string') &&
    (payload.suffix === undefined || typeof payload.suffix === 'string') &&
    Number.isFinite(payload.startOffset) &&
    Number.isFinite(payload.endOffset) &&
    typeof payload.color === 'string' &&
    Number.isFinite(payload.createdAt) &&
    Number.isFinite(payload.updatedAt)
  )
}

export function payloadToHighlight(
  payload: Record<string, unknown>,
): LessonHighlight {
  return {
    id: String(payload.uuid),
    resourceUuid: String(payload.resourceUuid),
    quote: String(payload.quote),
    prefix: typeof payload.prefix === 'string' ? payload.prefix : '',
    suffix: typeof payload.suffix === 'string' ? payload.suffix : '',
    startOffset: Number(payload.startOffset),
    endOffset: Number(payload.endOffset),
    color: String(payload.color),
    createdAt: Number(payload.createdAt),
    updatedAt: Number(payload.updatedAt),
  }
}

// Syncing must never get in the way of highlighting, so every failure here
// is logged and swallowed.
export async function enqueueHighlight(
  highlight: LessonHighlight,
): Promise<void> {
  try {
    const { localSync } = await import('./local-sync')
    const identity = await deviceIdentityRepository.getOrCreate()
    await localSync.saveLocalRecord({
      entityType: 'highlight',
      entityUuid: highlight.id,
      payload: highlightToPayload(highlight),
      deviceUuid: identity.deviceId,
    })
  } catch (error) {
    console.warn('Could not queue a highlight for sync.', error)
  }
}

export async function enqueueHighlightDeletion(
  highlightId: string,
): Promise<void> {
  try {
    const { localSync } = await import('./local-sync')
    const identity = await deviceIdentityRepository.getOrCreate()
    await localSync.markLocalDeleted('highlight', highlightId, identity.deviceId)
  } catch (error) {
    console.warn('Could not queue a highlight deletion for sync.', error)
  }
}

// One-time pass for highlights made before highlight sync existed.
export async function backfillHighlights(): Promise<number> {
  const { localSync } = await import('./local-sync')
  const database = await databasePromise
  const highlights = (await database.getAll('highlights')) as LessonHighlight[]
  const known = new Set<string>([
    ...((await database.getAllKeys('sync_records')) as string[]),
    ...((await database.getAllKeys('sync_tombstones')) as string[]),
  ])
  const identity = await deviceIdentityRepository.getOrCreate()
  let queued = 0

  for (const highlight of highlights) {
    if (!highlight?.id || known.has(`highlight:${highlight.id}`)) continue
    await localSync.saveLocalRecord({
      entityType: 'highlight',
      entityUuid: highlight.id,
      payload: highlightToPayload(highlight),
      deviceUuid: identity.deviceId,
    })
    queued++
  }

  return queued
}
