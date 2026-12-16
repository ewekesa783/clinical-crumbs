import { oscePackageRepository, osceProgressRepository } from './repositories'
import type { OscePackageRecord, OsceSection, OsceStationProgress } from './types'

const SELECTOR = '[data-osce-dashboard-tile]'
const LOG_KEY = 'cc-osce-last-opened'
const CASE_KEY = 'cc-osce-last-case'
const lastRefresh = new WeakMap<Element, number>()

const DECORATION = `<svg class="osce-tile-decoration" viewBox="0 0 120 120" aria-hidden="true" fill="none"><rect x="24" y="18" width="72" height="92" rx="9" fill="var(--surface)" stroke="var(--home-accent, var(--accent))" stroke-width="2.5"/><rect x="44" y="9" width="32" height="17" rx="5" fill="var(--home-accent, var(--accent))"/><path d="M38 50l5 5 9-11M38 72l5 5 9-11" stroke="var(--home-accent, var(--accent))" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M62 52h22M62 74h22M38 94h46" stroke="var(--border-strong, var(--border))" stroke-width="3" stroke-linecap="round"/></svg>`

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]!)

interface OpenedLog {
  kind: 'station' | 'experience'
  packageUuid: string
  sectionId?: string
  stationId?: string
  entry?: string
  at: string
}

interface LastCase {
  packageUuid: string
  caseId: string
  title: string
  system: string
  at: string
}

interface Target {
  kind: 'station' | 'experience'
  packageUuid: string
  sectionId: string
  stationId: string
  entry: string
  caseId: string
  title: string
  line: string
  pct: number
  completed: boolean
  at: number
}

interface StationInfo {
  title: string
  category: string
  total: number
}

interface ParsedPackage {
  curriculum?: { sections?: OsceSection[] }
  experience?: { type?: string; entry?: string }
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function readLog(): OpenedLog | null {
  const value = readJson<OpenedLog>(LOG_KEY)
  return value && value.packageUuid && value.at ? value : null
}

function readLastCase(): LastCase | null {
  const value = readJson<LastCase>(CASE_KEY)
  return value && value.packageUuid && value.caseId && value.title ? value : null
}

function writeLog(entry: OpenedLog): void {
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(entry))
  } catch {
    /* storage unavailable: the synced progress records still work */
  }
}

const parsed = new Map<string, ParsedPackage | null>()

function parsePackage(record: OscePackageRecord): ParsedPackage | null {
  const key = record.uuid + record.packageVersion
  let data = parsed.get(key)
  if (data === undefined) {
    try {
      data = JSON.parse(record.curriculumJson) as ParsedPackage
    } catch {
      data = null
    }
    parsed.set(key, data)
  }
  return data
}

function resolveStation(
  record: OscePackageRecord,
  sectionId: string,
  stationId: string,
): StationInfo | null {
  const section = parsePackage(record)?.curriculum?.sections?.find(
    (s) => s.id === sectionId,
  )
  const station = section?.stations.find((s) => s.id === stationId)
  if (!station) return null
  return {
    title: station.title,
    category: station.category,
    total: station.checklist.length,
  }
}

function experienceEntry(record: OscePackageRecord): string {
  const experience = parsePackage(record)?.experience
  return experience?.type === 'html' && experience.entry ? experience.entry : ''
}

function stationTarget(
  ids: { packageUuid: string; sectionId: string; stationId: string },
  info: StationInfo,
  row: OsceStationProgress | undefined,
  at: number,
): Target {
  const completed = Boolean(row?.completedAt)
  const done = row ? row.checklistCompleted.filter(Boolean).length : 0
  const pct = completed
    ? 100
    : info.total > 0
      ? Math.min(100, Math.round((done / info.total) * 100))
      : 0
  const status = completed
    ? 'Completed'
    : done > 0
      ? `${done} of ${info.total} steps`
      : 'Opened, not started'
  return {
    kind: 'station',
    ...ids,
    entry: '',
    caseId: '',
    title: info.title,
    line: `${info.category} · ${status}`,
    pct,
    completed,
    at,
  }
}

function experienceTarget(
  record: OscePackageRecord,
  entry: string,
  lastCase: LastCase | null,
  at: number,
): Target {
  const exact = lastCase && lastCase.packageUuid === record.uuid ? lastCase : null
  return {
    kind: 'experience',
    packageUuid: record.uuid,
    sectionId: '',
    stationId: '',
    entry,
    caseId: exact?.caseId ?? '',
    title: exact?.title ?? record.packageName,
    line: exact?.system ? `${exact.system} · Interactive practice` : 'Interactive practice',
    pct: 0,
    completed: false,
    at,
  }
}

async function findLastTarget(): Promise<Target | null> {
  const packages = await oscePackageRepository.getAll()
  const rows: OsceStationProgress[] = []
  for (const record of packages) {
    rows.push(...(await osceProgressRepository.getForPackage(record.uuid)))
  }
  rows.sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt))

  let fromProgress: Target | null = null
  for (const row of rows) {
    const record = packages.find((p) => p.uuid === row.packageUuid)
    if (!record) continue
    const info = resolveStation(record, row.sectionId, row.stationId)
    if (!info) continue
    fromProgress = stationTarget(
      { packageUuid: row.packageUuid, sectionId: row.sectionId, stationId: row.stationId },
      info,
      row,
      Date.parse(row.lastOpenedAt) || 0,
    )
    break
  }

  const lastCase = readLastCase()
  let fromLog: Target | null = null
  const log = readLog()
  const logRecord = log ? packages.find((p) => p.uuid === log.packageUuid) : undefined
  if (log && logRecord) {
    const at = Date.parse(log.at) || 0
    if (log.kind === 'experience' && log.entry) {
      fromLog = experienceTarget(logRecord, log.entry, lastCase, at)
    } else if (log.kind === 'station' && log.sectionId && log.stationId) {
      const info = resolveStation(logRecord, log.sectionId, log.stationId)
      if (info) {
        const row = rows.find(
          (r) => r.packageUuid === log.packageUuid
            && r.sectionId === log.sectionId
            && r.stationId === log.stationId,
        )
        fromLog = stationTarget(
          { packageUuid: log.packageUuid, sectionId: log.sectionId, stationId: log.stationId },
          info,
          row,
          at,
        )
      }
    }
  }

  let fromCase: Target | null = null
  const caseRecord = lastCase
    ? packages.find((p) => p.uuid === lastCase.packageUuid)
    : undefined
  if (lastCase && caseRecord) {
    const entry = experienceEntry(caseRecord)
    if (entry) {
      fromCase = experienceTarget(caseRecord, entry, lastCase, Date.parse(lastCase.at) || 0)
    }
  }

  const candidates = [fromProgress, fromLog, fromCase].filter(
    (item): item is Target => item !== null,
  )
  if (candidates.length === 0) return null
  return candidates.reduce((best, item) => (item.at > best.at ? item : best))
}

function paint(tile: HTMLElement, target: Target | null): void {
  const shell = (
    kicker: string, title: string, line: string, bar: string, action: string,
  ): string => `
    <div class="card-topline">
      <span class="card-kicker">${kicker}</span>
      <span class="card-symbol">↗</span>
    </div>
    <div class="standard-card-content osce-tile-content">
      <h2>${title}</h2>
      <p>${line}</p>
      ${bar}
    </div>
    <span class="osce-tile-button">${action} <span aria-hidden="true">→</span></span>
    ${DECORATION}`

  delete tile.dataset.kind
  delete tile.dataset.packageUuid
  delete tile.dataset.sectionId
  delete tile.dataset.stationId
  delete tile.dataset.entry
  delete tile.dataset.caseId

  if (target) {
    tile.dataset.kind = target.kind
    tile.dataset.packageUuid = target.packageUuid
    tile.dataset.sectionId = target.sectionId
    tile.dataset.stationId = target.stationId
    tile.dataset.entry = target.entry
    tile.dataset.caseId = target.caseId
    tile.setAttribute('aria-label', `Continue last OSCE: ${target.title}`)
    tile.innerHTML = shell(
      target.completed ? 'LAST OSCE' : 'CONTINUE OSCE',
      escapeHtml(target.title),
      escapeHtml(target.line),
      target.pct > 0 ? `<div class="osce-tile-bar"><i style="width:${target.pct}%"></i></div>` : '',
      target.completed ? 'Review last OSCE' : 'Continue last OSCE',
    )
  } else {
    tile.setAttribute('aria-label', 'Open OSCE practice')
    tile.innerHTML = shell(
      'OSCE PRACTICE', 'OSCE practice', 'Pick a case to begin.', '', 'Open OSCE',
    )
  }
}

async function refresh(tile: HTMLElement): Promise<void> {
  lastRefresh.set(tile, Date.now())
  const generation = String(Number(tile.dataset.gen ?? '0') + 1)
  tile.dataset.gen = generation
  let target: Target | null = null
  try {
    target = await findLastTarget()
  } catch (error) {
    console.warn('Could not load the OSCE dashboard tile', error)
  }
  if (tile.dataset.gen !== generation) return
  paint(tile, target)
}

function activate(tile: HTMLElement): void {
  const { kind, packageUuid, sectionId, stationId, entry, caseId } = tile.dataset
  if (kind === 'experience' && packageUuid && entry) {
    tile.dispatchEvent(new CustomEvent('osce-open-experience', {
      bubbles: true,
      detail: { packageUuid, entry, caseId: caseId || undefined },
    }))
    return
  }
  if (packageUuid && sectionId && stationId) {
    tile.dispatchEvent(new CustomEvent('osce-open-station', {
      bubbles: true,
      detail: { packageUuid, sectionId, stationId },
    }))
    return
  }
  const links = Array.from(
    document.querySelectorAll<HTMLElement>('.nav-item[data-page="osce"]'),
  )
  const link = links.find((el) => el.offsetParent !== null) ?? links[0]
  link?.click()
}

export function installOsceDashboardTile(): void {
  let timer: number | undefined

  const scan = (): void => {
    const now = Date.now()
    document.querySelectorAll<HTMLElement>(SELECTOR).forEach((tile) => {
      const last = lastRefresh.get(tile)
      if (last === undefined || now - last > 3000) void refresh(tile)
    })
  }

  const schedule = (): void => {
    window.clearTimeout(timer)
    timer = window.setTimeout(scan, 150)
  }

  // Remember every OSCE the learner opens, however it was opened (capture phase,
  // so it works whether or not the event bubbles).
  document.addEventListener('osce-open-station', (event) => {
    const detail = (event as CustomEvent<{
      packageUuid: string
      sectionId: string
      stationId: string
    }>).detail
    if (detail?.packageUuid && detail.sectionId && detail.stationId) {
      writeLog({
        kind: 'station',
        packageUuid: detail.packageUuid,
        sectionId: detail.sectionId,
        stationId: detail.stationId,
        at: new Date().toISOString(),
      })
    }
  }, true)

  document.addEventListener('osce-open-experience', (event) => {
    const detail = (event as CustomEvent<{
      packageUuid: string
      entry: string
    }>).detail
    if (detail?.packageUuid && detail.entry) {
      writeLog({
        kind: 'experience',
        packageUuid: detail.packageUuid,
        entry: detail.entry,
        at: new Date().toISOString(),
      })
    }
  }, true)

  new MutationObserver(schedule).observe(document.body, {
    childList: true,
    subtree: true,
  })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') schedule()
  })

  document.addEventListener('click', (event) => {
    const tile = (event.target as Element | null)?.closest?.<HTMLElement>(SELECTOR)
    if (tile) activate(tile)
  })

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const tile = (event.target as Element | null)?.closest?.<HTMLElement>(SELECTOR)
    if (!tile || tile !== event.target) return
    event.preventDefault()
    activate(tile)
  })

  schedule()
}
