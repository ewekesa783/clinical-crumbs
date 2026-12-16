/**
 * In-app update notice for the Android user app.
 *
 * Reads a small descriptor (app-update.json) from the public content bucket, compares
 * its versionCode with the installed app, and, if a newer APK exists, shows an
 * "Update available" pop-up. "Update now" opens the stable APK address in the
 * browser; Android then downloads it and asks the person to confirm the install.
 *
 * Android only, and never in the admin build.
 */
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { Capacitor } from '@capacitor/core'
import { isAdminBuild } from '../admin/admin-mode'
import { addNotification } from '../notifications/notification-store'

const BUCKET_HOST = 'pub-f80975d431f14276b16996ee0ed3ff7c.r2.dev'
const UPDATE_URL = `https://${BUCKET_HOST}/app-update.json`

const CHECK_INTERVAL_MS = 10 * 1000 // only a guard against duplicate checks
const POLL_WHILE_OPEN_MS = 2 * 60 * 1000
const REMIND_AFTER_MS = 24 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 15_000
const START_DELAY_MS = 1_500

const KEY_LAST_CHECK = 'clinical-crumbs:app-update:last-check'
const KEY_DISMISSED = 'clinical-crumbs:app-update:dismissed'
const KEY_NOTIFIED = 'clinical-crumbs:app-update:notified-code'

interface AppUpdateInfo {
  versionCode: number
  versionName: string
  apkUrl: string
  notes: string
  force: boolean
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Storage can be unavailable; the checker still works, it just checks more often.
  }
}

function parseDescriptor(value: unknown): AppUpdateInfo | null {
  if (!value || typeof value !== 'object') return null
  const root = value as { schemaVersion?: unknown; android?: unknown }
  if (root.schemaVersion !== 1 || !root.android || typeof root.android !== 'object') {
    return null
  }

  const android = root.android as Record<string, unknown>
  const { versionCode, versionName, apkUrl, notes, force } = android

  if (
    typeof versionCode !== 'number' ||
    !Number.isInteger(versionCode) ||
    versionCode < 1 ||
    typeof versionName !== 'string' ||
    !versionName.trim() ||
    versionName.length > 24 ||
    typeof apkUrl !== 'string'
  ) {
    return null
  }

  let url: URL
  try {
    url = new URL(apkUrl)
  } catch {
    return null
  }

  // Only our own bucket, over https, and only an .apk file.
  if (
    url.protocol !== 'https:' ||
    url.hostname !== BUCKET_HOST ||
    url.username ||
    url.password ||
    !url.pathname.toLowerCase().endsWith('.apk')
  ) {
    return null
  }

  return {
    versionCode,
    versionName: versionName.trim(),
    apkUrl: url.toString(),
    notes: typeof notes === 'string' ? notes.trim().slice(0, 400) : '',
    force: force === true,
  }
}

async function fetchDescriptor(): Promise<AppUpdateInfo | null> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)

  try {
    const response = await fetch(`${UPDATE_URL}?t=${Date.now()}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!response.ok) return null

    const text = await response.text()
    if (text.length > 20_000) return null
    return parseDescriptor(JSON.parse(text))
  } catch {
    return null
  } finally {
    window.clearTimeout(timer)
  }
}

async function openDownload(url: string): Promise<void> {
  try {
    await Browser.open({ url })
  } catch {
    window.open(url, '_blank', 'noopener')
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!)
}

let promptOpen = false

function showPrompt(info: AppUpdateInfo, installedName: string): void {
  if (promptOpen) return
  promptOpen = true

  const overlay = document.createElement('div')
  overlay.className = 'app-update-overlay'
  overlay.innerHTML = `
    <div class="app-update-dialog" role="dialog" aria-modal="true" aria-labelledby="app-update-title">
      <p class="app-update-eyebrow">UPDATE AVAILABLE</p>
      <h2 id="app-update-title">Clinical Crumbs ${escapeHtml(info.versionName)}</h2>
      <p class="app-update-text">
        A newer version of the app is ready${installedName ? ` (you have ${escapeHtml(installedName)})` : ''}.
        Tap <strong>Update now</strong>, then open the downloaded file to install it.
      </p>
      ${info.notes ? `<p class="app-update-notes">${escapeHtml(info.notes)}</p>` : ''}
      <div class="app-update-actions">
        ${info.force ? '' : '<button type="button" class="secondary-button" data-app-update-later>Later</button>'}
        <button type="button" class="app-update-primary" data-app-update-now>Update now</button>
      </div>
    </div>
  `

  const close = (): void => {
    document.removeEventListener('keydown', onKeydown)
    overlay.remove()
    promptOpen = false
  }

  const later = (): void => {
    writeStorage(KEY_DISMISSED, JSON.stringify({ code: info.versionCode, at: Date.now() }))
    close()
  }

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && !info.force) later()
  }

  overlay.querySelector('[data-app-update-later]')?.addEventListener('click', later)
  overlay.querySelector('[data-app-update-now]')?.addEventListener('click', () => {
    void openDownload(info.apkUrl)
    if (!info.force) close()
  })
  document.addEventListener('keydown', onKeydown)

  document.body.append(overlay)
  overlay.querySelector<HTMLButtonElement>('[data-app-update-now]')?.focus()
}

function recentlyDismissed(versionCode: number): boolean {
  const raw = readStorage(KEY_DISMISSED)
  if (!raw) return false

  try {
    const value = JSON.parse(raw) as { code?: unknown; at?: unknown }
    return (
      value.code === versionCode &&
      typeof value.at === 'number' &&
      Date.now() - value.at < REMIND_AFTER_MS
    )
  } catch {
    return false
  }
}

/** Checks for a newer app version; shows the pop-up when one exists. */
export async function checkForAppUpdate(force = false): Promise<void> {
  if (isAdminBuild) return
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return

  const lastCheck = Number(readStorage(KEY_LAST_CHECK) ?? 0)
  if (!force && Date.now() - lastCheck < CHECK_INTERVAL_MS) return

  let installedCode = Number.NaN
  let installedName = ''
  try {
    const info = await App.getInfo()
    installedCode = Number(info.build)
    installedName = info.version ?? ''
  } catch {
    return
  }
  if (!Number.isInteger(installedCode) || installedCode < 1) return

  const latest = await fetchDescriptor()
  if (!latest) return // Offline or bad descriptor: try again next time, quietly.

  writeStorage(KEY_LAST_CHECK, String(Date.now()))

  if (latest.versionCode <= installedCode) return

  if (readStorage(KEY_NOTIFIED) !== String(latest.versionCode)) {
    writeStorage(KEY_NOTIFIED, String(latest.versionCode))
    try {
      await addNotification({
        type: 'update',
        title: 'App update available',
        message: `Clinical Crumbs ${latest.versionName} is ready to download.`,
      })
    } catch (error) {
      console.warn('Could not save the app update notification.', error)
    }
  }

  if (!latest.force && recentlyDismissed(latest.versionCode)) return
  showPrompt(latest, installedName)
}

/** Call once at start-up. Checks shortly after launch and whenever the app returns to the front. */
export function startAppUpdateChecks(): void {
  if (isAdminBuild) return
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return

  const run = () => void checkForAppUpdate().catch(() => undefined)
  window.setTimeout(run, START_DELAY_MS)
  window.setInterval(() => {
    if (document.visibilityState !== 'hidden') run()
  }, POLL_WHILE_OPEN_MS)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') run()
  })

  void App.addListener('appStateChange', ({ isActive }) => {
    if (isActive) void checkForAppUpdate().catch(() => undefined)
  })
}
