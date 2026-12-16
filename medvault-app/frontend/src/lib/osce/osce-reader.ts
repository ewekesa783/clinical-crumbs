import { osceAssetRepository, oscePackageRepository } from './repositories'
import {
  getOsceProgress,
  markOsceStationOpened,
  startOsceAttempt,
  completeOsceAttempt,
  toggleOsceChecklistItem,
  revealOsceHiddenInformation,
  saveOsceCandidateNotes,
  saveOsceExaminerResponse,
  resetOsceStationProgress,
  flushOsceProgress,
} from './progress'
import {
  loadOsceExperienceState,
  saveOsceExperienceState,
} from '../sync/progress-sync'
import { toggleOsceBookmark } from './bookmarks'
import type {
  OsceCurriculumPackage,
  OsceStation,
  OsceStationProgress,
} from './types'

const esc = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!)

const list = (items: string[]): string => items.length
  ? `<ul class="question-bank-content-list">${items.map(
      (item) => `<li>${esc(item)}</li>`,
    ).join('')}</ul>`
  : '<p class="osce-reader-muted">Not provided in this station.</p>'

export class OsceReader {
  private readonly container: HTMLElement
  private readonly onBack: () => void

  private packageUuid = ''
  private sectionId = ''
  private station: OsceStation | null = null
  private progress: OsceStationProgress | null = null
  private bookmarked = false
  private feedbackVisible = false
  private busy = false
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private pendingSave: Promise<void> = Promise.resolve()
  private openGeneration = 0
  private assetUrls = new Map<string, string>()
  private experienceAssets = new Map<string, Blob>()
  private experienceMode = false
  private experienceFrame: HTMLIFrameElement | null = null
  private readonly onThemeChange = () => this.sendExperienceTheme()

  constructor(container: HTMLElement, onBack: () => void) {
    this.container = container
    this.onBack = onBack
  }

  async open(
    packageUuid: string,
    sectionId: string,
    stationId: string,
  ): Promise<void> {
    this.destroy(false)
    const generation = ++this.openGeneration

    this.packageUuid = packageUuid
    this.sectionId = sectionId
    this.feedbackVisible = false
    this.container.innerHTML =
      '<p class="question-bank-loading">Opening OSCE station…</p>'

    try {
      const record = await oscePackageRepository.get(packageUuid)
      if (generation !== this.openGeneration) return
      if (!record) throw new Error('OSCE package not found.')

      const curriculumPackage = JSON.parse(
        record.curriculumJson,
      ) as OsceCurriculumPackage

      const section = curriculumPackage.curriculum.sections.find(
        (item) => item.id === sectionId,
      )
      if (!section) throw new Error('OSCE section not found.')

      const station = section.stations.find(
        (item) => item.id === stationId,
      )
      if (!station) throw new Error('OSCE station not found.')

      this.station = station

      const assets = await osceAssetRepository.getForPackage(packageUuid)
      if (generation !== this.openGeneration) return

      this.clearAssetUrls()
      for (const asset of assets) {
        this.assetUrls.set(asset.path, URL.createObjectURL(asset.blob))
        this.experienceAssets.set(asset.path, asset.blob)
      }

      const options = this.progressOptions()
      this.progress = await getOsceProgress(options)
      if (generation !== this.openGeneration) return

      this.progress = await markOsceStationOpened(options)
      if (generation !== this.openGeneration) return

      this.bookmarked = await this.getBookmarkState()
      if (generation !== this.openGeneration) return

      this.render()
    } catch (error) {
      if (generation !== this.openGeneration) return
      this.clearAssetUrls()

      this.container.innerHTML = `
        <section class="question-bank-reader">
          <button class="secondary-button" type="button" data-osce-back>
            ← OSCE
          </button>
          <div class="question-bank-empty">
            <h2>Unable to open this station</h2>
            <p>${esc(error instanceof Error ? error.message : 'Unexpected error.')}</p>
          </div>
        </section>`

      this.container.querySelector('[data-osce-back]')
        ?.addEventListener('click', () => this.goBack())
    }
  }

  async openExperience(
    packageUuid: string,
    entry: string,
    resumeCaseId?: string,
  ): Promise<void> {
    this.destroy(false)
    const generation = ++this.openGeneration

    this.packageUuid = packageUuid
    this.experienceMode = true
    this.container.innerHTML =
      '<p class="question-bank-loading">Opening interactive OSCE experience…</p>'

    try {
      const record = await oscePackageRepository.get(packageUuid)
      if (generation !== this.openGeneration) return
      if (!record) throw new Error('OSCE package not found.')

      const curriculumPackage = JSON.parse(
        record.curriculumJson,
      ) as OsceCurriculumPackage

      if (
        curriculumPackage.experience?.type !== 'html' ||
        curriculumPackage.experience.entry !== entry
      ) {
        throw new Error('The requested HTML experience is not declared by this package.')
      }

      const assets = await osceAssetRepository.getForPackage(packageUuid)
      if (generation !== this.openGeneration) return

      this.clearAssetUrls()
      for (const asset of assets) {
        this.assetUrls.set(asset.path, URL.createObjectURL(asset.blob))
      }

      const entryAsset = assets.find((asset) => asset.path === entry)
      if (!entryAsset) throw new Error('The HTML experience entry file is missing.')

      const source = await entryAsset.blob.text()
      if (generation !== this.openGeneration) return
      this.readExperienceCases(source)

      let savedStorage = await loadOsceExperienceState(packageUuid)
      if (generation !== this.openGeneration) return
      savedStorage = this.withResumedCase(savedStorage, resumeCaseId)
      this.rememberLastCase(packageUuid, savedStorage)

      const html = await this.prepareExperienceHtml(source, entry, savedStorage)
      if (generation !== this.openGeneration) return

      const frame = document.createElement('iframe')
      frame.className = 'osce-experience-frame'
      frame.title = curriculumPackage.packageName
        ? `${curriculumPackage.packageName} interactive experience`
        : 'Interactive OSCE experience'
      frame.setAttribute('sandbox', 'allow-scripts')
      frame.setAttribute('referrerpolicy', 'no-referrer')
      this.experienceFrame = frame
      this.attachExperienceStorage(frame, packageUuid)
      // osce-frame-theme: send the theme on EVERY load, not just the first,
      // so a reloaded frame never falls back to its built-in look.
      frame.addEventListener('load', () => this.sendExperienceTheme())
      window.addEventListener('clinical-crumbs-theme-change', this.onThemeChange)
      frame.srcdoc = html

      const shell = document.createElement('section')
      shell.className = 'osce-experience-reader'

      const toolbar = document.createElement('div')
      toolbar.className = 'osce-experience-toolbar'

      const back = document.createElement('button')
      back.type = 'button'
      back.className = 'secondary-button'
      back.textContent = '← OSCE'
      back.addEventListener('click', () => {
        void this.goBack()
      })

      const label = document.createElement('span')
      label.className = 'osce-experience-label'
      label.textContent = 'INTERACTIVE EXPERIENCE'

      toolbar.append(back, label)
      shell.append(toolbar, frame)
      this.container.replaceChildren(shell)
    } catch (error) {
      if (generation !== this.openGeneration) return
      this.clearAssetUrls()

      const shell = document.createElement('section')
      shell.className = 'question-bank-reader'

      const back = document.createElement('button')
      back.className = 'secondary-button'
      back.type = 'button'
      back.textContent = '← OSCE'
      back.addEventListener('click', () => {
        void this.goBack()
      })

      const message = document.createElement('div')
      message.className = 'question-bank-empty'

      const heading = document.createElement('h2')
      heading.textContent = 'Unable to open this experience'

      const detail = document.createElement('p')
      detail.textContent = error instanceof Error
        ? error.message
        : 'Unexpected error.'

      message.append(heading, detail)
      shell.append(back, message)
      this.container.replaceChildren(shell)
    }
  }

  private sendExperienceTheme(): void {
    const frame = this.experienceFrame
    if (!frame?.contentWindow) return

    const root = document.documentElement
    const styles = window.getComputedStyle(root)
    const read = (name: string, fallback = '') =>
      styles.getPropertyValue(name).trim() || fallback

    const themeId = root.dataset.theme ?? ''
    const mode = themeId.endsWith('-dark') ? 'dark' : 'light'

    const tokens = {
      bg: read('--page'),
      paper: read('--surface', read('--page')),
      ink: read('--text'),
      muted: read('--text-muted', read('--text-secondary')),
      accent: read('--accent'),
      tint: read('--surface-raised', read('--surface')),
      line: read('--border-strong', read('--border')),
      radius: read('--radius-card', '4px'),
      shadow: read('--card-shadow', 'none'),
      fontHeading: read('--font-display'),
      fontBody: read('--font-ui'),
      fontMono: read('--font-mono'),
    }

    frame.contentWindow.postMessage(
      { type: 'osce-theme', tokens, mode },
      '*',
    )
  }

  private resolveExperienceAsset(reference: string, basePath: string): string | null {
    const value = reference.trim()
    if (
      !value ||
      value.startsWith('#') ||
      value.startsWith('data:') ||
      value.startsWith('blob:') ||
      value.startsWith('http:') ||
      value.startsWith('https:') ||
      value.startsWith('//') ||
      value.startsWith('javascript:')
    ) {
      return null
    }

    try {
      const base = new URL(
        basePath,
        'https://clinical-crumbs.invalid/',
      )
      const resolved = new URL(value, base)

      if (resolved.origin !== 'https://clinical-crumbs.invalid') return null

      const path = decodeURIComponent(resolved.pathname).replace(/^\/+/, '')
      if (!path || path.split('/').some((part) => part === '..' || part === '.')) {
        return null
      }

      return this.assetUrls.get(path) ?? null
    } catch {
      return null
    }
  }

  private async rewriteExperienceCss(
    source: string,
    cssPath: string,
  ): Promise<string> {
    const matches = [...source.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)]
    let result = source

    for (const match of matches) {
      const original = match[0]
      const reference = match[2].trim()
      const resolved = this.resolveExperienceAsset(reference, cssPath)

      if (resolved) {
        result = result.replace(original, `url("${resolved}")`)
      }
    }

    return result
  }

  private async prepareExperienceHtml(
    source: string,
    entry: string,
    storage: Record<string, string> = {},
  ): Promise<string> {
    const parser = new DOMParser()
    const parsed = parser.parseFromString(source, 'text/html')

    if (!parsed.documentElement || !parsed.body) {
      throw new Error('The experience file is not a valid HTML document.')
    }

    parsed.querySelectorAll('base, meta[http-equiv="refresh"]').forEach(
      (element) => element.remove(),
    )

    // Remove nested browsing contexts and embedded objects from imported HTML.
    parsed.querySelectorAll('iframe, frame, object, embed').forEach(
      (element) => element.remove(),
    )

    for (const link of [...parsed.querySelectorAll('link[rel~="stylesheet"][href]')]) {
      const href = link.getAttribute('href') ?? ''
      const url = this.resolveExperienceAsset(href, entry)
      const path = (() => {
        try {
          return decodeURIComponent(
            new URL(href, `https://clinical-crumbs.invalid/${entry}`).pathname,
          ).replace(/^\/+/, '')
        } catch {
          return ''
        }
      })()
      const asset = this.assetUrls.get(path)

      if (!url || !asset) {
        link.remove()
        continue
      }

      const cssBlob = this.experienceAssets.get(path)
      if (!cssBlob) {
        link.remove()
        continue
      }

      const style = parsed.createElement('style')
      style.textContent = await this.rewriteExperienceCss(
        await cssBlob.text(),
        path,
      )
      link.replaceWith(style)
    }

    // Resolve local script files to package-owned Blob URLs.
    for (const script of [...parsed.querySelectorAll('script[src]')]) {
      const src = script.getAttribute('src') ?? ''
      const url = this.resolveExperienceAsset(src, entry)

      if (!url) {
        script.remove()
        continue
      }

      script.setAttribute('src', url)
    }

    // Resolve local media, image and font references.
    const resourceAttributes = [
      ['img', 'src'],
      ['source', 'src'],
      ['video', 'src'],
      ['video', 'poster'],
      ['audio', 'src'],
      ['track', 'src'],
    ] as const

    for (const [selector, attribute] of resourceAttributes) {
      for (const element of [...parsed.querySelectorAll(`${selector}[${attribute}]`)]) {
        const reference = element.getAttribute(attribute) ?? ''
        const url = this.resolveExperienceAsset(reference, entry)
        if (url) element.setAttribute(attribute, url)
        else if (
          !reference.startsWith('data:') &&
          !reference.startsWith('blob:')
        ) {
          element.removeAttribute(attribute)
        }
      }
    }

    for (const element of [...parsed.querySelectorAll('[style]')]) {
      const style = element.getAttribute('style') ?? ''
      element.setAttribute(
        'style',
        await this.rewriteExperienceCss(style, entry),
      )
    }

    for (const style of [...parsed.querySelectorAll('style')]) {
      style.textContent = await this.rewriteExperienceCss(
        style.textContent ?? '',
        entry,
      )
    }

    // Keep the imported experience self-contained and prevent network access.
    const csp = parsed.createElement('meta')
    csp.setAttribute('http-equiv', 'Content-Security-Policy')
    csp.setAttribute(
      'content',
      [
        "default-src 'none'",
        "img-src blob: data:",
        "style-src 'unsafe-inline' blob:",
        "script-src 'unsafe-inline' blob:",
        "font-src blob: data:",
        "media-src blob: data:",
        "connect-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-src 'none'",
      ].join('; '),
    )

    if (!parsed.head) {
      const head = parsed.createElement('head')
      parsed.documentElement.insertBefore(head, parsed.body)
    }
    parsed.head.prepend(csp)

    // The frame cannot use the browser's storage, so give it a stand-in that
    // starts from what was saved last time and reports every change to the app.
    const bridge = parsed.createElement('script')
    bridge.textContent = this.experienceStorageBridge(storage)
    csp.after(bridge)

    return '<!doctype html>\n' + parsed.documentElement.outerHTML
  }

  // The interactive practice keeps its own case list and tracks the open case
  // as an index ("ci", -1 = the case list). These helpers let the dashboard tile
  // show the exact case last opened and reopen it there.
  private experienceCases: Array<{ id: string; title: string; system: string }> = []

  private readExperienceCases(source: string): void {
    this.experienceCases = []
    try {
      const match = source.match(/^\s*var DATA = (\{.*\});?\s*$/m)
      if (!match) return
      const data = JSON.parse(match[1]) as {
        cases?: Array<{ id?: unknown; title?: unknown; system?: unknown }>
      }
      this.experienceCases = (data.cases ?? []).map((item) => ({
        id: String(item.id ?? ''),
        title: String(item.title ?? ''),
        system: String(item.system ?? ''),
      }))
    } catch {
      this.experienceCases = []
    }
  }

  private withResumedCase(
    storage: Record<string, string>,
    caseId: string | undefined,
  ): Record<string, string> {
    if (!caseId) return storage
    const index = this.experienceCases.findIndex((item) => item.id === caseId)
    if (index < 0) return storage
    try {
      const raw = storage['osce-typed-trainer-v1']
      const state = raw
        ? (JSON.parse(raw) as Record<string, unknown>)
        : { v: 1, ci: -1, cases: {}, attempts: [] }
      state.ci = index
      return { ...storage, 'osce-typed-trainer-v1': JSON.stringify(state) }
    } catch {
      return storage
    }
  }

  private rememberLastCase(
    packageUuid: string,
    storage: Record<string, string>,
  ): void {
    try {
      const raw = storage['osce-typed-trainer-v1']
      if (!raw) return
      const state = JSON.parse(raw) as { ci?: unknown }
      if (typeof state.ci !== 'number' || state.ci < 0) return
      const item = this.experienceCases[state.ci]
      if (!item || !item.id) return
      localStorage.setItem('cc-osce-last-case', JSON.stringify({
        packageUuid,
        caseId: item.id,
        title: item.title,
        system: item.system,
        at: new Date().toISOString(),
      }))
    } catch {
      /* the tile falls back to the package name */
    }
  }

  private experienceStorageHandler: ((event: MessageEvent) => void) | null = null
  private experienceWrite: Promise<void> = Promise.resolve()
  private experienceFlushWaiters = new Map<string, () => void>()

  private experienceStorageBridge(storage: Record<string, string>): string {
    const initial = JSON.stringify(storage).replace(/</g, '\\u003c')
    return [
      '(function () {',
      '  var data = ' + initial + ';',
      '  var keys = function () { return Object.keys(data) };',
      '  var internal = function (k) { return String(k).indexOf("__") === 0 };',
      '  var send = function () { try { parent.postMessage("CC_OSCE_STORE:" + JSON.stringify(data), "*") } catch (e) {} };',
      '  var shim = {',
      '    getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null },',
      '    setItem: function (k, v) { data[String(k)] = String(v); if (!internal(k)) send() },',
      '    removeItem: function (k) { delete data[String(k)]; if (!internal(k)) send() },',
      '    clear: function () { data = {}; send() },',
      '    key: function (i) { var all = keys(); return i >= 0 && i < all.length ? all[i] : null }',
      '  };',
      '  Object.defineProperty(shim, "length", { get: function () { return keys().length } });',
      '  try { Object.defineProperty(window, "localStorage", { value: shim, configurable: true }) } catch (e) {}',
      '  window.addEventListener("message", function (event) {',
      '    if (typeof event.data !== "string" || event.data.indexOf("CC_OSCE_FLUSH:") !== 0) return;',
      '    try { window.dispatchEvent(new Event("pagehide")) } catch (e) {}',
      '    parent.postMessage("CC_OSCE_FLUSHED:" + event.data.slice(14), "*");',
      '  });',
      '})();',
    ].join('\n')
  }

  private attachExperienceStorage(frame: HTMLIFrameElement, packageUuid: string): void {
    this.detachExperienceStorage()
    this.experienceStorageHandler = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || typeof event.data !== 'string') return

      if (event.data.startsWith('CC_OSCE_STORE:')) {
        try {
          const parsed = JSON.parse(event.data.slice('CC_OSCE_STORE:'.length)) as Record<string, unknown>
          const storage: Record<string, string> = {}
          for (const [key, value] of Object.entries(parsed)) {
            if (typeof value === 'string') storage[key] = value
          }
          this.rememberLastCase(packageUuid, storage)
          this.experienceWrite = this.experienceWrite
            .catch(() => undefined)
            .then(() => saveOsceExperienceState(packageUuid, storage))
          void this.experienceWrite.catch((error) => {
            console.warn('Could not save the OSCE experience.', error)
          })
        } catch (error) {
          console.warn('Could not read the OSCE experience state.', error)
        }
        return
      }

      if (event.data.startsWith('CC_OSCE_FLUSHED:')) {
        const id = event.data.slice('CC_OSCE_FLUSHED:'.length)
        const waiter = this.experienceFlushWaiters.get(id)
        if (waiter) {
          this.experienceFlushWaiters.delete(id)
          waiter()
        }
      }
    }
    window.addEventListener('message', this.experienceStorageHandler)
  }

  private detachExperienceStorage(): void {
    if (this.experienceStorageHandler) {
      window.removeEventListener('message', this.experienceStorageHandler)
      this.experienceStorageHandler = null
    }
  }

  private async flushExperienceStorage(): Promise<void> {
    const frame = this.experienceFrame
    if (frame?.contentWindow) {
      const id = String(Date.now())
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 800)
        this.experienceFlushWaiters.set(id, () => {
          clearTimeout(timer)
          resolve()
        })
        frame.contentWindow!.postMessage('CC_OSCE_FLUSH:' + id, '*')
      })
    }
    await this.experienceWrite.catch(() => undefined)
  }

  async flushProgress(): Promise<void> {
    if (this.experienceMode) {
      await this.flushExperienceStorage()
      return
    }

    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
      this.persistTextFields()
    }

    await this.pendingSave
    await flushOsceProgress()
  }

  async goBack(): Promise<void> {
    await this.flushProgress()
    this.onBack()
  }

  destroy(clear = true): void {
    this.openGeneration++
    window.removeEventListener('clinical-crumbs-theme-change', this.onThemeChange)
    this.experienceFrame = null
    document.getElementById('osce-reader-keepalive')?.remove()
    this.detachExperienceStorage()

    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }

    if (clear) this.container.innerHTML = ''
    this.clearAssetUrls()

    this.station = null
    this.progress = null
    this.experienceMode = false
  }

  private progressOptions() {
    return {
      packageUuid: this.packageUuid,
      sectionId: this.sectionId,
      stationId: this.station?.id ?? '',
      checklistLength: this.station?.checklist.length ?? 0,
    }
  }

  private async getBookmarkState(): Promise<boolean> {
    const { isOsceStationBookmarked } = await import('./bookmarks')
    return isOsceStationBookmarked({
      packageUuid: this.packageUuid,
      sectionId: this.sectionId,
      stationId: this.station?.id ?? '',
    })
  }

  private clearAssetUrls(): void {
    for (const url of this.assetUrls.values()) {
      URL.revokeObjectURL(url)
    }
    this.assetUrls.clear()

    this.experienceAssets.clear()
  }

  private renderVisuals(station: OsceStation): string {
    const visuals = station.visuals
    if (!visuals) return ''

    const emoji = typeof visuals.emoji === 'string'
      ? visuals.emoji.trim()
      : ''

    const images = Array.isArray(visuals.images) ? visuals.images : []

    const imageMarkup = images.map((item) => {
      if (!item || typeof item.path !== 'string') return ''

      const src = this.assetUrls.get(item.path)
      if (!src) return ''

      const alt = typeof item.alt === 'string' && item.alt.trim()
        ? item.alt
        : station.title

      const caption = typeof item.caption === 'string' && item.caption.trim()
        ? `<figcaption>${esc(item.caption)}</figcaption>`
        : ''

      return `<figure class="osce-visual-figure">
        <img src="${esc(src)}" alt="${esc(alt)}" loading="lazy">
        ${caption}
      </figure>`
    }).join('')

    if (!emoji && !imageMarkup) return ''

    return `<section class="osce-reader-section osce-visual-panel">
      ${emoji ? `<span class="osce-visual-emoji" aria-hidden="true">${esc(emoji)}</span>` : ''}
      ${imageMarkup ? `<div class="osce-visual-gallery">${imageMarkup}</div>` : ''}
    </section>`
  }

  private render(): void {
    const station = this.station
    const progress = this.progress
    if (!station || !progress) return

    const completedCount = progress.checklistCompleted
      .filter(Boolean).length
    const percentage = station.checklist.length
      ? Math.round(completedCount / station.checklist.length * 100)
      : 0

    const attemptActive = Boolean(progress.startedAt && !progress.completedAt)

    const feedbackUnlocked = this.feedbackVisible
      || Boolean(progress.completedAt)

    this.container.innerHTML = `
      <section class="question-bank-reader osce-reader">
        <header class="question-bank-reader-header">
          <button class="secondary-button" type="button" data-osce-back>
            ← OSCE
          </button>
          <div>
            <p class="eyebrow">OSCE PRACTICE · ${esc(station.category)}</p>
            <h1>${esc(station.title)}</h1>
          </div>
          <button
            class="secondary-button"
            type="button"
            data-osce-bookmark
            aria-pressed="${this.bookmarked}"
          >${this.bookmarked ? '★ Saved' : '☆ Save'}</button>
        </header>

        <div class="osce-reader-meta">
          <span>Difficulty ${esc(station.difficulty)}/5</span>
          <span>${completedCount}/${station.checklist.length} checklist items</span>
          <span>${progress.attempts} attempts</span>
        </div>

        <div class="question-bank-reader-progress">
          <span style="width:${percentage}%"></span>
        </div>

        <main class="question-bank-lesson-page osce-reader-content">
          <section class="osce-reader-section osce-candidate-brief">
            <p class="eyebrow">CANDIDATE BRIEF</p>
            <h2>Station instructions</h2>
            <h3>Information</h3>
            <p>${esc(station.candidate.information)}</p>
            <h3>Your task</h3>
            <p>${esc(station.candidate.task)}</p>

            <div class="osce-reader-actions">
              <button
                class="primary-button"
                type="button"
                data-osce-start
                ${attemptActive ? 'disabled' : ''}
              >${attemptActive ? 'Attempt in progress' : progress.attempts ? 'Start another attempt' : 'Start attempt'}</button>
              ${progress.startedAt
                ? `<span class="osce-reader-muted">Started ${esc(new Date(progress.startedAt).toLocaleString())}</span>`
                : ''}
            </div>
          </section>

          ${this.renderVisuals(station)}

          <section class="osce-reader-section">
            <p class="eyebrow">PRACTICE</p>
            <h2>Examination checklist</h2>
            <p class="osce-reader-muted">
              Mark each item as you complete it during your examination.
            </p>
            <div class="osce-checklist">
              ${station.checklist.map((item, index) => `
                <label class="osce-checklist-item">
                  <input
                    type="checkbox"
                    data-osce-checklist="${index}"
                    ${progress.checklistCompleted[index] ? 'checked' : ''}
                    ${attemptActive ? '' : 'disabled'}
                  >
                  <span>${esc(item)}</span>
                </label>
              `).join('')}
            </div>
          </section>

          <section class="osce-reader-section">
            <p class="eyebrow">EXAMINER INTERACTION</p>
            <h2>Request findings</h2>
            <p class="osce-reader-muted">
              Select an action to receive the corresponding examiner information.
              Previously revealed findings remain available.
            </p>
            <div class="osce-hidden-information">
              ${station.hiddenInformation.map((item) => {
                const revealed = progress.revealedHiddenInformation
                  .includes(item.id)

                return `
                  <article class="osce-hidden-item ${revealed ? 'is-revealed' : ''}">
                    <div>
                      <strong>${esc(item.label)}</strong>
                      <small>${esc(item.triggerType)} · ${esc(item.triggerAction)}</small>
                    </div>
                    ${revealed
                      ? `<p>${esc(item.content)}</p>`
                      : `<button
                          class="secondary-button"
                          type="button"
                          data-osce-reveal="${esc(item.id)}"
                          ${attemptActive ? '' : 'disabled'}
                        >Perform action / Request finding</button>`
                    }
                  </article>
                `
              }).join('')}
            </div>
          </section>

          <section class="osce-reader-section">
            <p class="eyebrow">YOUR WORKING NOTES</p>
            <h2>Candidate notes</h2>
            <textarea
              class="osce-reader-textarea"
              data-osce-notes
              rows="5"
              ${attemptActive ? '' : 'disabled'}
              placeholder="Record your observations, findings and working thoughts…"
            >${esc(progress.candidateNotes)}</textarea>
            <small class="osce-reader-save-status" data-osce-save-status>
              Changes save automatically.
            </small>
          </section>

          <section class="osce-reader-section">
            <p class="eyebrow">VIVA PRACTICE</p>
            <h2>Examiner questions</h2>
            ${station.examinerQuestions.map((question, index) => `
              <article class="osce-examiner-question">
                <h3>${index + 1}. ${esc(question)}</h3>
                <textarea
                  class="osce-reader-textarea"
                  data-osce-response="${index}"
                  rows="3"
                  ${attemptActive ? '' : 'disabled'}
                  placeholder="Your response…"
                >${esc(progress.examinerResponses[String(index)] ?? '')}</textarea>
              </article>
            `).join('')}
          </section>

          <section class="osce-reader-section osce-completion">
            <p class="eyebrow">END OF ATTEMPT</p>
            <h2>Finish your practice</h2>
            <p class="osce-reader-muted">
              Complete the station when you are ready to review the assessment
              criteria and model feedback.
            </p>
            ${progress.completedAt
              ? `<p class="osce-reader-completed">Attempt completed ${esc(new Date(progress.completedAt).toLocaleString())}</p>`
              : ''}
            <button
              class="primary-button"
              type="button"
              data-osce-complete
              ${attemptActive ? '' : 'disabled'}
            >${progress.completedAt ? 'Attempt completed' : 'Complete attempt and reveal feedback'}</button>
          </section>

          ${feedbackUnlocked ? this.renderFeedback(station) : `
            <section class="osce-reader-feedback-locked">
              <p class="eyebrow">ASSESSMENT & FEEDBACK</p>
              <h2>Feedback is concealed</h2>
              <p>
                Complete the attempt above to reveal the marking criteria,
                model answer and examiner guidance.
              </p>
              <button
                class="secondary-button"
                type="button"
                data-osce-reveal-feedback
              >Reveal feedback now</button>
            </section>
          `}

          <section class="osce-reader-section osce-reset-section">
            <button
              class="secondary-button"
              type="button"
              data-osce-reset
            >Reset this station's progress</button>
          </section>
        </main>
      </section>
    `

    this.bindEvents()
  }

  private renderFeedback(station: OsceStation): string {
    return `
      <section class="osce-reader-section osce-reader-feedback">
        <p class="eyebrow">ASSESSMENT & FEEDBACK</p>
        <h2>Marking domains</h2>
        <p class="osce-reader-total-marks">
          Total marks: <strong>${esc(station.marking.totalMarks)}</strong>
        </p>
        <div class="osce-marking-domains">
          ${station.marking.domains.map((domain) => `
            <div><span>${esc(domain.domain)}</span><strong>${esc(domain.marks)}</strong></div>
          `).join('')}
        </div>

        <h3>Model answer</h3>
        ${list(station.modelAnswer)}

        <h3>Critical errors</h3>
        ${list(station.criticalError)}

        <h3>Major omissions</h3>
        ${list(station.majorOmissions)}

        <h3>Minor omissions</h3>
        ${list(station.minorOmissions)}

        <h3>Clinical interpretation</h3>
        <p>${esc(station.reasoning.interpretation)}</p>

        <h3>Differential diagnoses</h3>
        ${list(station.reasoning.differentials)}

        <h3>Initial management</h3>
        <p>${esc(station.reasoning.initialManagement)}</p>

        <h3>High-yield reasoning</h3>
        <p>${esc(station.reasoning.highYield)}</p>

        <h3>Key takeaways</h3>
        ${list(station.takeaways)}
      </section>
    `
  }

  private bindEvents(): void {
    this.container.querySelector('[data-osce-back]')
      ?.addEventListener('click', () => void this.goBack())

    this.container.querySelector('[data-osce-start]')
      ?.addEventListener('click', () => void this.startAttempt())

    this.container.querySelector('[data-osce-bookmark]')
      ?.addEventListener('click', () => void this.toggleBookmark())

    this.container.querySelector('[data-osce-complete]')
      ?.addEventListener('click', () => void this.completeAttempt())

    this.container.querySelector('[data-osce-reveal-feedback]')
      ?.addEventListener('click', () => {
        this.feedbackVisible = true
        this.render()
      })

    this.container.querySelector('[data-osce-reset]')
      ?.addEventListener('click', () => void this.resetProgress())

    this.container.querySelectorAll<HTMLInputElement>(
      '[data-osce-checklist]',
    ).forEach((input) => {
      input.addEventListener('change', () => {
        void this.updateChecklist(
          Number(input.dataset.osceChecklist),
          input.checked,
        )
      })
    })

    this.container.querySelectorAll<HTMLElement>(
      '[data-osce-reveal]',
    ).forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.osceReveal
        if (id) void this.revealInformation(id)
      })
    })

    this.container.querySelector<HTMLTextAreaElement>('[data-osce-notes]')
      ?.addEventListener('input', () => this.scheduleTextSave())

    this.container.querySelectorAll<HTMLTextAreaElement>(
      '[data-osce-response]',
    ).forEach((input) => {
      input.addEventListener('input', () => this.scheduleTextSave())
    })
  }

  private async startAttempt(): Promise<void> {
    if (
      this.busy
      || (this.progress?.startedAt && !this.progress.completedAt)
    ) return
    this.busy = true

    try {
      this.progress = await startOsceAttempt(this.progressOptions())
      this.render()
    } catch (error) {
      this.showError(error)
    } finally {
      this.busy = false
    }
  }

  private async updateChecklist(index: number, checked: boolean): Promise<void> {
    try {
      this.progress = await toggleOsceChecklistItem(
        this.progressOptions(),
        index,
        checked,
      )
      this.updateChecklistSummary()
    } catch (error) {
      this.showError(error)
    }
  }

  private async revealInformation(id: string): Promise<void> {
    try {
      this.progress = await revealOsceHiddenInformation(
        this.progressOptions(),
        id,
      )
      this.render()
    } catch (error) {
      this.showError(error)
    }
  }

  private async toggleBookmark(): Promise<void> {
    if (this.busy) return
    this.busy = true

    try {
      this.bookmarked = await toggleOsceBookmark({
        packageUuid: this.packageUuid,
        sectionId: this.sectionId,
        stationId: this.station?.id ?? '',
      })
      this.render()
    } catch (error) {
      this.showError(error)
    } finally {
      this.busy = false
    }
  }

  private async completeAttempt(): Promise<void> {
    if (this.busy) return
    this.busy = true

    try {
      await this.flushProgress()
      this.progress = await completeOsceAttempt(this.progressOptions())
      this.feedbackVisible = true
      this.render()
    } catch (error) {
      this.showError(error)
    } finally {
      this.busy = false
    }
  }

  private async resetProgress(): Promise<void> {
    if (this.busy || !window.confirm(
      'Reset all saved progress, notes and revealed findings for this station?',
    )) return

    this.busy = true

    try {
      if (this.saveTimer !== null) {
        clearTimeout(this.saveTimer)
        this.saveTimer = null
      }

      await this.pendingSave
      this.progress = await resetOsceStationProgress(this.progressOptions())
      this.feedbackVisible = false
      this.render()
    } catch (error) {
      this.showError(error)
    } finally {
      this.busy = false
    }
  }

  private scheduleTextSave(): void {
    if (this.saveTimer !== null) clearTimeout(this.saveTimer)

    const status = this.container.querySelector<HTMLElement>(
      '[data-osce-save-status]',
    )
    if (status) status.textContent = 'Saving…'

    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.persistTextFields()
    }, 400)
  }

  private persistTextFields(): void {
    const notes = this.container.querySelector<HTMLTextAreaElement>(
      '[data-osce-notes]',
    )?.value

    const responses = Array.from(
      this.container.querySelectorAll<HTMLTextAreaElement>(
        '[data-osce-response]',
      ),
    ).map((input) => ({
      index: Number(input.dataset.osceResponse),
      value: input.value,
    }))

    if (notes === undefined) return

    this.pendingSave = this.pendingSave
      .catch(() => undefined)
      .then(async () => {
        this.progress = await saveOsceCandidateNotes(
          this.progressOptions(),
          notes,
        )

        for (const response of responses) {
          this.progress = await saveOsceExaminerResponse(
            this.progressOptions(),
            response.index,
            response.value,
          )
        }

        const status = this.container.querySelector<HTMLElement>(
          '[data-osce-save-status]',
        )
        if (status) status.textContent = 'All changes saved.'
      })
      .catch((error) => {
        console.warn('Could not save OSCE notes', error)
        const status = this.container.querySelector<HTMLElement>(
          '[data-osce-save-status]',
        )
        if (status) status.textContent = 'Could not save changes.'
      })
  }

  private updateChecklistSummary(): void {
    const progress = this.progress
    const station = this.station
    if (!progress || !station) return

    const completed = progress.checklistCompleted.filter(Boolean).length
    const percentage = station.checklist.length
      ? Math.round(completed / station.checklist.length * 100)
      : 0

    const meta = this.container.querySelector<HTMLElement>(
      '.osce-reader-meta',
    )
    if (meta) {
      meta.innerHTML = `
        <span>Difficulty ${esc(station.difficulty)}/5</span>
        <span>${completed}/${station.checklist.length} checklist items</span>
        <span>${progress.attempts} attempts</span>
      `
    }

    const bar = this.container.querySelector<HTMLElement>(
      '.question-bank-reader-progress span',
    )
    if (bar) bar.style.width = `${percentage}%`
  }

  private showError(error: unknown): void {
    window.alert(
      error instanceof Error
        ? error.message
        : 'The OSCE action could not be completed.',
    )
  }
}
