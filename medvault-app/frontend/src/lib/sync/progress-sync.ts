import { databasePromise } from './database'
import { deviceIdentityRepository } from './device-identity'
import type { LessonProgress } from '../question-bank/lesson-progress'
import type { OsceBookmark, OsceStationProgress } from '../osce/types'

// Question bank progress, OSCE progress and OSCE bookmarks.
//
// Progress is MERGED, never overwritten: two devices can answer different
// questions of the same paper and both sets of answers are kept. Where both
// changed the same thing, the more recently opened copy wins. An explicit
// reset (a higher resetRevision) wins over older answers.
// Scroll positions are in pixels and differ between devices, so they stay local.

export type ProgressEntityType =
  | 'qb_progress'
  | 'osce_progress'
  | 'osce_bookmark'
  | 'osce_experience'

export const PROGRESS_ENTITY_TYPES: readonly string[] = [
  'qb_progress',
  'osce_progress',
  'osce_bookmark',
  'osce_experience',
]

export function isProgressEntityType(value: string): value is ProgressEntityType {
  return PROGRESS_ENTITY_TYPES.includes(value)
}

export function progressStoreName(type: ProgressEntityType): string {
  if (type === 'qb_progress') return 'question_bank_progress'
  if (type === 'osce_progress') return 'osce_progress'
  if (type === 'osce_experience') return 'library_meta'
  return 'osce_bookmarks'
}

// ---------------------------------------------------------------- helpers

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function hash128(text: string): number[] {
  let h1 = 1779033703
  let h2 = 3144134277
  let h3 = 1013904242
  let h4 = 2773480762
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i)
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067)
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233)
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213)
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179)
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067)
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233)
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213)
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179)
  h1 ^= h2 ^ h3 ^ h4
  h2 ^= h1
  h3 ^= h1
  h4 ^= h1
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0]
}

/**
 * The server identifies a record by one id. A key made of several parts
 * (package::section::station) becomes a fixed UUID-shaped id, the same on
 * every device. A key that is already a UUID is used as it is.
 */
export function entityIdFor(key: string): string {
  if (UUID_SHAPE.test(key)) return key
  const hex = hash128('clinical-crumbs:' + key)
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('')
  return (
    hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-4' + hex.slice(13, 16) +
    '-a' + hex.slice(17, 20) + '-' + hex.slice(20, 32)
  )
}

export function stableStringify(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const object = value as Record<string, unknown>
  return (
    '{' +
    Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + stableStringify(object[key]))
      .join(',') +
    '}'
  )
}

function time(value: unknown): number {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? parsed : 0
}

function laterOf(a?: string | null, b?: string | null): string | undefined {
  if (!a) return b ?? undefined
  if (!b) return a
  const difference = time(a) - time(b)
  if (difference !== 0) return difference > 0 ? a : b
  return a > b ? a : b
}

function plainObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function mixedMap(value: unknown): Record<string, number> {
  // Paper state can hold numbers (choices) and strings (typed text).
  const out: Record<string, number | string> = {}
  for (const [k, v] of Object.entries(plainObject(value))) {
    if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'string') out[k] = v
  }
  return out as Record<string, number>
}

function numberMap(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(plainObject(value))) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
  }
  return out
}

// ---------------------------------------------------- question bank progress

type QbProgress = LessonProgress & { sessionUuid: string }

function normaliseQb(value: Partial<LessonProgress> & { sessionUuid: string }): QbProgress {
  const flipped: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(plainObject(value.flipped))) flipped[k] = Boolean(v)

  const html = value.htmlState
  return {
    sessionUuid: value.sessionUuid,
    pageIndex: Math.max(0, Number(value.pageIndex) || 0),
    offsets: numberMap(value.offsets),
    answers: numberMap(value.answers),
    flipped,
    htmlState: html
      ? {
          page: Math.max(0, Number(html.page) || 0),
          answers: mixedMap(html.answers),
          started: Boolean(html.started),
        }
      : undefined,
    lastOpenedAt: typeof value.lastOpenedAt === 'string' ? value.lastOpenedAt : undefined,
    resetRevision: Math.max(0, Number(value.resetRevision) || 0),
  }
}

export function qbToPayload(progress: QbProgress): Record<string, unknown> {
  const p = normaliseQb(progress)
  const payload: Record<string, unknown> = {
    schemaVersion: 1,
    uuid: entityIdFor(p.sessionUuid),
    sessionUuid: p.sessionUuid,
    pageIndex: p.pageIndex,
    answers: p.answers,
    flipped: p.flipped,
    resetRevision: p.resetRevision,
  }
  if (p.htmlState) payload.htmlState = p.htmlState
  if (p.lastOpenedAt) payload.lastOpenedAt = p.lastOpenedAt
  return payload
}

export function isQbPayload(payload: Record<string, unknown>): boolean {
  return (
    typeof payload.sessionUuid === 'string' &&
    payload.sessionUuid.length > 0 &&
    typeof payload.answers === 'object' && payload.answers !== null &&
    typeof payload.flipped === 'object' && payload.flipped !== null &&
    Number.isFinite(payload.resetRevision)
  )
}

function qbFromPayload(payload: Record<string, unknown>): QbProgress {
  return normaliseQb({
    sessionUuid: String(payload.sessionUuid),
    pageIndex: payload.pageIndex as number,
    answers: payload.answers as Record<string, number>,
    flipped: payload.flipped as Record<string, boolean>,
    htmlState: payload.htmlState as LessonProgress['htmlState'],
    lastOpenedAt: payload.lastOpenedAt as string | undefined,
    resetRevision: payload.resetRevision as number,
  })
}

function newerQb(a: QbProgress, b: QbProgress): QbProgress {
  const difference = time(a.lastOpenedAt) - time(b.lastOpenedAt)
  if (difference !== 0) return difference > 0 ? a : b
  return stableStringify(qbToPayload(a)) >= stableStringify(qbToPayload(b)) ? a : b
}

export function mergeQb(local: QbProgress | undefined, remote: QbProgress): QbProgress {
  if (!local) return remote
  const l = normaliseQb(local)

  if (l.resetRevision !== remote.resetRevision) {
    return l.resetRevision > remote.resetRevision ? l : { ...remote, offsets: {} }
  }

  const primary = newerQb(l, remote)
  const secondary = primary === l ? remote : l
  let htmlState: LessonProgress['htmlState']
  if (primary.htmlState && secondary.htmlState) {
    htmlState = {
      page: primary.htmlState.page,
      answers: { ...secondary.htmlState.answers, ...primary.htmlState.answers },
      started: primary.htmlState.started || secondary.htmlState.started,
    }
  } else {
    htmlState = primary.htmlState ?? secondary.htmlState
  }

  return {
    sessionUuid: l.sessionUuid,
    pageIndex: primary.pageIndex,
    offsets: l.offsets,
    answers: { ...secondary.answers, ...primary.answers },
    flipped: { ...secondary.flipped, ...primary.flipped },
    htmlState,
    lastOpenedAt: laterOf(l.lastOpenedAt, remote.lastOpenedAt),
    resetRevision: l.resetRevision,
  }
}

// ------------------------------------------------------------ OSCE progress

type OsceProgress = OsceStationProgress & { resetRevision?: number }

function normaliseOsce(value: Partial<OsceProgress> & { key: string }): OsceProgress {
  const parts = value.key.split('::')
  const responses: Record<string, string> = {}
  for (const [k, v] of Object.entries(plainObject(value.examinerResponses))) {
    if (typeof v === 'string') responses[k] = v
  }
  return {
    key: value.key,
    packageUuid: String(value.packageUuid ?? parts[0] ?? ''),
    sectionId: String(value.sectionId ?? parts[1] ?? ''),
    stationId: String(value.stationId ?? parts.slice(2).join('::')),
    checklistCompleted: Array.isArray(value.checklistCompleted)
      ? value.checklistCompleted.map(Boolean)
      : [],
    revealedHiddenInformation: Array.isArray(value.revealedHiddenInformation)
      ? value.revealedHiddenInformation.filter((v): v is string => typeof v === 'string')
      : [],
    candidateNotes: typeof value.candidateNotes === 'string' ? value.candidateNotes : '',
    examinerResponses: responses,
    startedAt: typeof value.startedAt === 'string' ? value.startedAt : null,
    lastOpenedAt: typeof value.lastOpenedAt === 'string' ? value.lastOpenedAt : '',
    completedAt: typeof value.completedAt === 'string' ? value.completedAt : null,
    attempts: Math.max(0, Number(value.attempts) || 0),
    resetRevision: Math.max(0, Number(value.resetRevision) || 0),
  }
}

export function osceToPayload(progress: OsceProgress): Record<string, unknown> {
  const p = normaliseOsce(progress)
  return {
    schemaVersion: 1,
    uuid: entityIdFor(p.key),
    key: p.key,
    packageUuid: p.packageUuid,
    sectionId: p.sectionId,
    stationId: p.stationId,
    checklistCompleted: p.checklistCompleted,
    revealedHiddenInformation: p.revealedHiddenInformation,
    candidateNotes: p.candidateNotes,
    examinerResponses: p.examinerResponses,
    startedAt: p.startedAt,
    lastOpenedAt: p.lastOpenedAt,
    completedAt: p.completedAt,
    attempts: p.attempts,
    resetRevision: p.resetRevision ?? 0,
  }
}

export function isOscePayload(payload: Record<string, unknown>): boolean {
  return (
    typeof payload.key === 'string' &&
    payload.key.length > 0 &&
    Array.isArray(payload.checklistCompleted) &&
    Array.isArray(payload.revealedHiddenInformation) &&
    Number.isFinite(payload.attempts)
  )
}

function osceFromPayload(payload: Record<string, unknown>): OsceProgress {
  return normaliseOsce({ ...(payload as Partial<OsceProgress>), key: String(payload.key) })
}

function newerOsce(a: OsceProgress, b: OsceProgress): OsceProgress {
  const difference = time(a.lastOpenedAt) - time(b.lastOpenedAt)
  if (difference !== 0) return difference > 0 ? a : b
  return stableStringify(osceToPayload(a)) >= stableStringify(osceToPayload(b)) ? a : b
}

export function mergeOsce(local: OsceProgress | undefined, remote: OsceProgress): OsceProgress {
  if (!local) return remote
  const l = normaliseOsce(local)

  const lr = l.resetRevision ?? 0
  const rr = remote.resetRevision ?? 0
  if (lr !== rr) return lr > rr ? l : remote
  if (l.attempts !== remote.attempts) return l.attempts > remote.attempts ? l : remote

  const primary = newerOsce(l, remote)
  const secondary = primary === l ? remote : l
  const length = Math.max(l.checklistCompleted.length, remote.checklistCompleted.length)

  return {
    ...l,
    checklistCompleted: Array.from(
      { length },
      (_, i) => Boolean(l.checklistCompleted[i]) || Boolean(remote.checklistCompleted[i]),
    ),
    revealedHiddenInformation: [
      ...new Set([...l.revealedHiddenInformation, ...remote.revealedHiddenInformation]),
    ].sort(),
    candidateNotes: primary.candidateNotes || secondary.candidateNotes,
    examinerResponses: { ...secondary.examinerResponses, ...primary.examinerResponses },
    startedAt: primary.startedAt ?? secondary.startedAt,
    lastOpenedAt: laterOf(l.lastOpenedAt, remote.lastOpenedAt) ?? '',
    completedAt: laterOf(l.completedAt, remote.completedAt) ?? null,
    attempts: l.attempts,
    resetRevision: lr,
  }
}

// ------------------------------------------------------------ OSCE bookmarks

export function osceBookmarkToPayload(bookmark: OsceBookmark): Record<string, unknown> {
  return {
    schemaVersion: 1,
    uuid: entityIdFor(bookmark.key),
    key: bookmark.key,
    packageUuid: bookmark.packageUuid,
    sectionId: bookmark.sectionId,
    stationId: bookmark.stationId,
    dateAdded: bookmark.dateAdded,
  }
}

export function isOsceBookmarkPayload(payload: Record<string, unknown>): boolean {
  return (
    typeof payload.key === 'string' &&
    payload.key.length > 0 &&
    typeof payload.packageUuid === 'string' &&
    typeof payload.sectionId === 'string' &&
    typeof payload.stationId === 'string'
  )
}

function bookmarkFromPayload(payload: Record<string, unknown>): OsceBookmark {
  return {
    key: String(payload.key),
    packageUuid: String(payload.packageUuid),
    sectionId: String(payload.sectionId),
    stationId: String(payload.stationId),
    dateAdded: typeof payload.dateAdded === 'string' ? payload.dateAdded : '',
  }
}

// ---------------------------------------------------- OSCE interactive experience
//
// The interactive OSCE runs in a sandboxed frame that cannot use the browser's
// storage, so the app keeps what it saves there. One record per package; the
// most recently saved copy wins.

export interface OsceExperienceState {
  key: string
  packageUuid: string
  storage: Record<string, string>
  updatedAt: string
}

const experienceKey = (packageUuid: string) => 'osce-experience:' + packageUuid

function normaliseExperience(value: Partial<OsceExperienceState> & { packageUuid: string }): OsceExperienceState {
  const storage: Record<string, string> = {}
  for (const [k, v] of Object.entries(plainObject(value.storage))) {
    if (typeof v === 'string') storage[k] = v
  }
  return {
    key: experienceKey(value.packageUuid),
    packageUuid: value.packageUuid,
    storage,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
  }
}

export function osceExperienceToPayload(state: OsceExperienceState): Record<string, unknown> {
  const s = normaliseExperience(state)
  return {
    schemaVersion: 1,
    uuid: entityIdFor(s.packageUuid),
    packageUuid: s.packageUuid,
    storage: s.storage,
    updatedAt: s.updatedAt,
  }
}

export function isOsceExperiencePayload(payload: Record<string, unknown>): boolean {
  return (
    typeof payload.packageUuid === 'string' &&
    payload.packageUuid.length > 0 &&
    typeof payload.storage === 'object' && payload.storage !== null &&
    !Array.isArray(payload.storage)
  )
}

function newerExperience(a: OsceExperienceState, b: OsceExperienceState): OsceExperienceState {
  const difference = time(a.updatedAt) - time(b.updatedAt)
  if (difference !== 0) return difference > 0 ? a : b
  return stableStringify(osceExperienceToPayload(a)) >= stableStringify(osceExperienceToPayload(b)) ? a : b
}

/** What the sandboxed OSCE app saved last time, as a key/value map. */
export async function loadOsceExperienceState(packageUuid: string): Promise<Record<string, string>> {
  try {
    const database = await databasePromise
    const stored = await database.get('library_meta', experienceKey(packageUuid))
    return stored ? normaliseExperience({ ...stored, packageUuid }).storage : {}
  } catch (error) {
    console.warn('Could not load saved OSCE experience state.', error)
    return {}
  }
}

export async function saveOsceExperienceState(
  packageUuid: string,
  storage: Record<string, string>,
): Promise<void> {
  const database = await databasePromise
  const state: OsceExperienceState = normaliseExperience({
    packageUuid,
    storage,
    updatedAt: new Date().toISOString(),
  })
  const existing = await database.get('library_meta', state.key)
  if (existing && stableStringify(normaliseExperience({ ...existing, packageUuid }).storage) === stableStringify(state.storage)) {
    return
  }
  await database.put('library_meta', state)

  // Syncing must never get in the way of studying, so failures are only logged.
  try {
    await queue('osce_experience', entityIdFor(packageUuid), osceExperienceToPayload(state))
  } catch (error) {
    console.warn('Could not queue OSCE experience for sync.', error)
  }
}

// ------------------------------------------------------- shared entry points

export function isProgressPayload(type: ProgressEntityType, payload: Record<string, unknown>): boolean {
  if (type === 'qb_progress') return isQbPayload(payload)
  if (type === 'osce_progress') return isOscePayload(payload)
  if (type === 'osce_experience') return isOsceExperiencePayload(payload)
  return isOsceBookmarkPayload(payload)
}

/** The key a feature store uses for this record. */
export function progressFeatureKey(type: ProgressEntityType, payload: Record<string, unknown>): string {
  if (type === 'osce_experience') return experienceKey(String(payload.packageUuid))
  return String(type === 'qb_progress' ? payload.sessionUuid : payload.key)
}

export interface ProgressMergeResult {
  /** New value for the feature store, or null when the local copy already has everything. */
  write: Record<string, unknown> | null
  /** The merged state, as a sync payload. */
  payload: Record<string, unknown>
  /** True when the merged state holds something the server does not have yet. */
  needsUpload: boolean
}

export function mergeIncomingProgress(
  type: ProgressEntityType,
  remotePayload: Record<string, unknown>,
  existing: unknown,
): ProgressMergeResult {
  const local = existing && typeof existing === 'object'
    ? (existing as Record<string, unknown>)
    : undefined

  if (type === 'qb_progress') {
    const remote = qbFromPayload(remotePayload)
    const before = local
      ? normaliseQb({ ...(local as Partial<LessonProgress>), sessionUuid: remote.sessionUuid })
      : undefined
    const merged = mergeQb(before, remote)
    const payload = qbToPayload(merged)
    const changed = !before || stableStringify(qbToPayload(before)) !== stableStringify(payload)
    return {
      write: changed ? { ...(local ?? {}), ...merged } : null,
      payload,
      needsUpload: stableStringify(qbToPayload(remote)) !== stableStringify(payload),
    }
  }

  if (type === 'osce_progress') {
    const remote = osceFromPayload(remotePayload)
    const before = local
      ? normaliseOsce({ ...(local as Partial<OsceProgress>), key: remote.key })
      : undefined
    const merged = mergeOsce(before, remote)
    const payload = osceToPayload(merged)
    const changed = !before || stableStringify(osceToPayload(before)) !== stableStringify(payload)
    return {
      write: changed ? { ...(local ?? {}), ...merged } : null,
      payload,
      needsUpload: stableStringify(osceToPayload(remote)) !== stableStringify(payload),
    }
  }

  if (type === 'osce_experience') {
    const remote = normaliseExperience({
      ...(remotePayload as Partial<OsceExperienceState>),
      packageUuid: String(remotePayload.packageUuid),
    })
    const before = local
      ? normaliseExperience({ ...(local as Partial<OsceExperienceState>), packageUuid: remote.packageUuid })
      : undefined
    const merged = before ? newerExperience(before, remote) : remote
    const payload = osceExperienceToPayload(merged)
    return {
      write: !before || merged !== before ? { ...merged } : null,
      payload,
      needsUpload: stableStringify(osceExperienceToPayload(remote)) !== stableStringify(payload),
    }
  }

  const remote = bookmarkFromPayload(remotePayload)
  const before = local ? bookmarkFromPayload({ ...local, key: remote.key }) : undefined
  const dates = [before?.dateAdded, remote.dateAdded].filter((d): d is string => Boolean(d))
  const dateAdded = dates.sort((x, y) => time(x) - time(y) || x.localeCompare(y))[0] ?? ''
  const merged: OsceBookmark = { ...remote, dateAdded }
  const payload = osceBookmarkToPayload(merged)
  return {
    write: before ? null : { ...merged },
    payload,
    needsUpload: stableStringify(osceBookmarkToPayload(remote)) !== stableStringify(payload),
  }
}

// ------------------------------------------------------- queueing local edits

async function queue(
  entityType: ProgressEntityType,
  entityUuid: string,
  payload: Record<string, unknown>,
): Promise<void> {
  if (JSON.stringify(payload).length > 240000) {
    console.warn('Progress record is too large to sync.', entityType)
    return
  }
  const { localSync, clearLocalSyncTombstone } = await import('./local-sync')
  const identity = await deviceIdentityRepository.getOrCreate()
  const record = { entityType, entityUuid, payload, deviceUuid: identity.deviceId }

  try {
    await localSync.saveLocalRecord(record)
  } catch (error) {
    if ((error as Error)?.message?.includes('deleted')) {
      await clearLocalSyncTombstone(entityType, entityUuid)
      await localSync.saveLocalRecord(record)
    } else {
      throw error
    }
  }
}

// Syncing must never get in the way of studying, so failures are only logged.
const qbTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** Question bank progress changes in bursts: queue the last state of each paper. */
export function enqueueQbProgress(sessionUuid: string, immediate = false): void {
  const pending = qbTimers.get(sessionUuid)
  if (pending) clearTimeout(pending)

  qbTimers.set(
    sessionUuid,
    setTimeout(() => {
      qbTimers.delete(sessionUuid)
      void (async () => {
        try {
          const database = await databasePromise
          const stored = await database.get('question_bank_progress', sessionUuid)
          if (!stored) return
          const progress = normaliseQb({ ...stored, sessionUuid })
          await queue('qb_progress', entityIdFor(sessionUuid), qbToPayload(progress))
        } catch (error) {
          console.warn('Could not queue question bank progress for sync.', error)
        }
      })()
    }, immediate ? 0 : 2000),
  )
}

const osceTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function enqueueOsceProgress(key: string, immediate = false): void {
  const pending = osceTimers.get(key)
  if (pending) clearTimeout(pending)

  osceTimers.set(
    key,
    setTimeout(() => {
      osceTimers.delete(key)
      void (async () => {
        try {
          const database = await databasePromise
          const stored = await database.get('osce_progress', key)
          if (!stored) return
          const progress = normaliseOsce({ ...stored, key })
          await queue('osce_progress', entityIdFor(key), osceToPayload(progress))
        } catch (error) {
          console.warn('Could not queue OSCE progress for sync.', error)
        }
      })()
    }, immediate ? 0 : 2000),
  )
}

export async function enqueueOsceBookmark(bookmark: OsceBookmark): Promise<void> {
  try {
    await queue('osce_bookmark', entityIdFor(bookmark.key), osceBookmarkToPayload(bookmark))
  } catch (error) {
    console.warn('Could not queue OSCE bookmark for sync.', error)
  }
}

export async function enqueueOsceBookmarkRemoval(key: string): Promise<void> {
  try {
    const { localSync } = await import('./local-sync')
    const identity = await deviceIdentityRepository.getOrCreate()
    await localSync.markLocalDeleted('osce_bookmark', entityIdFor(key), identity.deviceId)
  } catch (error) {
    console.warn('Could not queue OSCE bookmark removal for sync.', error)
  }
}

// One-time pass for progress recorded before this kind of sync existed.
export async function backfillProgress(): Promise<number> {
  const { localSync } = await import('./local-sync')
  const database = await databasePromise
  const known = new Set<string>([
    ...((await database.getAllKeys('sync_records')) as string[]),
    ...((await database.getAllKeys('sync_tombstones')) as string[]),
  ])
  const identity = await deviceIdentityRepository.getOrCreate()
  let queued = 0

  const add = async (type: ProgressEntityType, id: string, payload: Record<string, unknown>) => {
    if (known.has(`${type}:${id}`)) return
    if (JSON.stringify(payload).length > 240000) return
    await localSync.saveLocalRecord({
      entityType: type,
      entityUuid: id,
      payload,
      deviceUuid: identity.deviceId,
    })
    queued++
  }

  for (const stored of (await database.getAll('question_bank_progress')) as Array<Partial<LessonProgress> & { sessionUuid?: string }>) {
    if (!stored?.sessionUuid) continue
    const progress = normaliseQb({ ...stored, sessionUuid: stored.sessionUuid })
    const hasContent =
      Object.keys(progress.answers).length > 0 ||
      Object.keys(progress.flipped).length > 0 ||
      progress.resetRevision > 0 ||
      progress.pageIndex > 0 ||
      progress.htmlState !== undefined
    if (hasContent) await add('qb_progress', entityIdFor(progress.sessionUuid), qbToPayload(progress))
  }

  for (const stored of (await database.getAll('osce_progress')) as Array<Partial<OsceProgress> & { key?: string }>) {
    if (!stored?.key) continue
    const progress = normaliseOsce({ ...stored, key: stored.key })
    const hasContent =
      progress.attempts > 0 ||
      (progress.resetRevision ?? 0) > 0 ||
      progress.checklistCompleted.some(Boolean) ||
      progress.revealedHiddenInformation.length > 0 ||
      progress.candidateNotes.length > 0 ||
      Object.keys(progress.examinerResponses).length > 0
    if (hasContent) await add('osce_progress', entityIdFor(progress.key), osceToPayload(progress))
  }

  for (const stored of (await database.getAll('osce_bookmarks')) as OsceBookmark[]) {
    if (!stored?.key) continue
    await add('osce_bookmark', entityIdFor(stored.key), osceBookmarkToPayload(stored))
  }

  return queued
}
