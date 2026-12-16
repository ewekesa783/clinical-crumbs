import { questionBankSessionRepository } from './repositories'
import { questionBankPackageStorage } from './package-storage'
import { readQuestionBankZip } from './archive-readers'
import { getLessonProgress, saveLessonProgress, markLessonProgressOpened, resetLessonProgress } from './lesson-progress'
import type { HtmlQuizProgress } from './lesson-progress'
import type { QuestionBankSession } from './types'

const esc = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]!)

const text = (value: unknown): string => {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(text).join(' · ')
  if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>
    return text(item.text ?? item.title ?? item.label ?? item.body)
  }
  return ''
}

const mime = (path: string): string => ({
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  html: 'text/html', htm: 'text/html', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', gif: 'image/gif', woff2: 'font/woff2',
  woff: 'font/woff', ttf: 'font/ttf', mp3: 'audio/mpeg',
  mp4: 'video/mp4', pdf: 'application/pdf',
}[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream')

const ZOOM_STORAGE_KEY = 'clinical-crumbs:question-bank-zoom'
const ZOOM_MIN = 50
const ZOOM_MAX = 200
const ZOOM_STEP = 10

const clampZoom = (value: number): number =>
  Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value)))

// Phones start a little larger; everything else starts at 100%.
const defaultZoom = (): number => {
  const isPhone =
    document.documentElement.classList.contains('is-android-app') ||
    window.matchMedia('(max-width: 720px)').matches
  return isPhone ? 115 : 100
}

const loadZoom = (): number => {
  try {
    const raw = localStorage.getItem(ZOOM_STORAGE_KEY)
    if (raw !== null) {
      const saved = Number(raw)
      if (Number.isFinite(saved)) return clampZoom(saved)
    }
  } catch {
    // Storage can be unavailable; fall back to the default.
  }
  return defaultZoom()
}

const saveZoom = (value: number): void => {
  try {
    localStorage.setItem(ZOOM_STORAGE_KEY, String(value))
  } catch {
    // Zoom still works for this session if storage is unavailable.
  }
}

export class QuestionBankReader {
  private session: QuestionBankSession | null = null
  private pageIndex = 0
  private offsets: Record<string, number> = {}
  private answers: Record<string, number> = {}
  private flipped: Record<string, boolean> = {}
  private htmlState: HtmlQuizProgress | undefined
  private resetRevision = 0
  private objectUrls: string[] = []
  private messageHandler: ((event: MessageEvent) => void) | null = null
  private progressSaveTimer: ReturnType<typeof setTimeout> | null = null
  private progressSavePromise: Promise<void> = Promise.resolve()
  private progressResetPromise: Promise<void> = Promise.resolve()
  private flushPromise: Promise<void> | null = null
  private flushSequence = 0
  private flushWaiters = new Map<string, {
    resolve: () => void
    reject: (error: Error) => void
  }>()
  private openGeneration = 0
  private zoomLevel = 100

  private readonly container: HTMLElement
  private readonly onBack: () => void

  constructor(container: HTMLElement, onBack: () => void) {
    this.container = container
    this.onBack = onBack
  }

  get sessionUuid(): string | null {
    return this.session?.uuid ?? null
  }

  async open(uuid: string): Promise<void> {
    if (this.session) {
      await this.flushProgress()
    }

    this.destroy(false)
    const generation = ++this.openGeneration
    this.zoomLevel = loadZoom()
    this.container.innerHTML = '<p class="question-bank-loading">Opening session…</p>'

    try {
      const session = await questionBankSessionRepository.getByUuid(uuid)
      if (generation !== this.openGeneration) return
      if (!session) throw new Error('Question session not found.')
      this.session = session

      const progress = await getLessonProgress(uuid)
      if (generation !== this.openGeneration) return
      this.pageIndex = progress.pageIndex
      this.offsets = progress.offsets
      this.answers = progress.answers
      this.flipped = progress.flipped
      this.htmlState = progress.htmlState
      this.resetRevision = progress.resetRevision
      await markLessonProgressOpened(uuid)
      if (generation !== this.openGeneration) return

      const bytes = await questionBankPackageStorage.readSessionPackageBytes(
        session.relativeFilePath,
      )
      if (generation !== this.openGeneration) return
      const archive = await readQuestionBankZip(bytes)
      if (generation !== this.openGeneration) return

      if (archive.kind === 'structured') {
        this.renderStructured(archive.lesson)
        return
      }

      this.renderHtml(archive.html, archive.entryPath, archive.files)
    } catch (error) {
      if (generation !== this.openGeneration) return

      this.container.innerHTML = `
        <section class="question-bank-reader">
          <button class="secondary-button" type="button" data-reader-back>← Question Bank</button>
          <div class="question-bank-empty">
            <h2>Unable to open this session</h2>
            <p>${esc(error instanceof Error ? error.message : 'Unexpected error.')}</p>
          </div>
        </section>`
      this.container.querySelector('[data-reader-back]')
        ?.addEventListener('click', () => { void this.goBack() })
    }
  }

  async flushProgress(): Promise<void> {
    if (this.flushPromise) return this.flushPromise

    const operation = (async () => {
      if (this.progressSaveTimer !== null) {
        clearTimeout(this.progressSaveTimer)
        this.progressSaveTimer = null
      }

      await this.progressResetPromise
      await this.saveProgress()

      const iframe = this.container
        .querySelector<HTMLIFrameElement>('.question-bank-html-frame')

      if (!iframe?.contentWindow) return

      const requestId = `${this.openGeneration}:${++this.flushSequence}`

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          this.flushWaiters.delete(requestId)
          reject(new Error(
            'The HTML question paper did not confirm its final progress save.',
          ))
        }, 5000)

        this.flushWaiters.set(requestId, {
          resolve: () => {
            clearTimeout(timeout)
            resolve()
          },
          reject: (error) => {
            clearTimeout(timeout)
            reject(error)
          },
        })

        iframe.contentWindow!.postMessage(`CC_FLUSH:${requestId}`, '*')
      })

      await this.progressSavePromise
    })()

    this.flushPromise = operation

    try {
      await operation
    } finally {
      if (this.flushPromise === operation) {
        this.flushPromise = null
      }
    }
  }

  async goBack(): Promise<void> {
    try {
      await this.flushProgress()
      this.onBack()
    } catch (error) {
      console.warn('Question Bank progress could not be flushed', error)
      window.alert(
        'Your Question Bank progress could not be saved. Please try again before leaving this paper.',
      )
    }
  }

  destroy(clear = true): void {
    this.openGeneration++
    const page = this.container.querySelector<HTMLElement>('[data-reader-page]')
    if (page && this.session) {
      this.offsets[String(this.pageIndex)] = page.scrollTop
    }
    if (this.progressSaveTimer !== null) {
      clearTimeout(this.progressSaveTimer)
      this.progressSaveTimer = null
    }
    this.saveProgress()

    if (this.messageHandler) window.removeEventListener('message', this.messageHandler)
    this.messageHandler = null
    this.objectUrls.forEach(URL.revokeObjectURL)
    this.objectUrls = []
    if (clear) this.container.innerHTML = ''
  }

  private saveProgress(): Promise<void> {
    if (!this.session) return Promise.resolve()
    const save = saveLessonProgress(this.session.uuid, {
      pageIndex: this.pageIndex,
      offsets: { ...this.offsets },
      answers: { ...this.answers },
      flipped: { ...this.flipped },
      resetRevision: this.resetRevision,
      htmlState: this.htmlState
        ? {
            page: this.htmlState.page,
            answers: { ...this.htmlState.answers },
            started: this.htmlState.started,
          }
        : undefined,
    })
    this.progressSavePromise = save
    void save.catch((error) => console.warn('Could not save lesson progress', error))
    return save
  }

  private renderStructured(lesson: Record<string, unknown>): void {
    const pages = lesson.pages as Array<Record<string, unknown>>
    this.pageIndex = Math.min(this.pageIndex, pages.length - 1)
    const zoomControls = this.zoomControlsMarkup()

    this.container.innerHTML = `
      <section class="question-bank-reader">
        <header class="question-bank-reader-header">
          <button class="secondary-button" type="button" data-reader-back>← Question Bank</button>
          <div><p class="eyebrow">QUESTION BANK</p><h1>${esc(text(lesson.title))}</h1></div>
          ${zoomControls}
          <span data-reader-count></span>
        </header>
        <div class="question-bank-reader-progress"><span data-reader-progress></span></div>
        <main class="question-bank-lesson-page" data-reader-page></main>
        <footer class="question-bank-reader-footer">
          <button class="secondary-button" type="button" data-previous>Previous</button>
          <span data-reader-position></span>
          <button class="primary-button" type="button" data-next>Next</button>
        </footer>
      </section>`

    this.container.querySelector('[data-reader-back]')
      ?.addEventListener('click', () => { void this.goBack() })
    this.container.querySelector('[data-previous]')
      ?.addEventListener('click', () => this.goTo(this.pageIndex - 1, pages))
    this.container.querySelector('[data-next]')
      ?.addEventListener('click', () => this.goTo(this.pageIndex + 1, pages))
    this.wireZoomControls()

    const readerPage = this.container.querySelector<HTMLElement>('[data-reader-page]')
    readerPage?.addEventListener('scroll', () => {
      this.offsets[String(this.pageIndex)] = readerPage.scrollTop

      if (this.progressSaveTimer !== null) {
        clearTimeout(this.progressSaveTimer)
      }

      this.progressSaveTimer = setTimeout(() => {
        this.progressSaveTimer = null
        this.saveProgress()
      }, 250)
    }, { passive: true })

    readerPage?.addEventListener('click', (event) => {
        const target = event.target
        if (!(target instanceof Element)) return

        const choice = target.closest<HTMLElement>('[data-answer-index]')
        if (choice) {
          const key = choice.dataset.questionId
            || text(pages[this.pageIndex].id)
            || String(this.pageIndex)
          this.answers[key] = Number(choice.dataset.answerIndex)
          this.renderPage(pages)
          return
        }

        const card = target.closest<HTMLElement>('[data-flip-card]')
        if (card?.dataset.flipCard) {
          const key = card.dataset.flipCard
          this.flipped[key] = !this.flipped[key]
          this.renderPage(pages)
        }
      })

    this.renderPage(pages)
  }

  // Same markup and classes as the library's lesson zoom, so it looks identical.
  private zoomControlsMarkup(): string {
    return `<div class="library-lesson-zoom" role="group" aria-label="Question Bank zoom controls">
        <button type="button" data-qb-zoom-out aria-label="Zoom out">−</button>
        <label class="library-lesson-zoom-input">
          <input type="number" data-qb-zoom-value min="${ZOOM_MIN}" max="${ZOOM_MAX}" step="1" value="${this.zoomLevel}" aria-label="Zoom percentage">
          <span aria-hidden="true">%</span>
        </label>
        <button type="button" data-qb-zoom-in aria-label="Zoom in">+</button>
        <button type="button" data-qb-zoom-reset>Reset</button>
      </div>`
  }

  private wireZoomControls(): void {
    const input = this.container.querySelector<HTMLInputElement>('[data-qb-zoom-value]')

    this.container.querySelector('[data-qb-zoom-out]')
      ?.addEventListener('click', () => this.setZoom(this.zoomLevel - ZOOM_STEP))
    this.container.querySelector('[data-qb-zoom-in]')
      ?.addEventListener('click', () => this.setZoom(this.zoomLevel + ZOOM_STEP))
    this.container.querySelector('[data-qb-zoom-reset]')
      ?.addEventListener('click', () => this.setZoom(defaultZoom()))

    const commit = (): void => {
      if (!input) return
      const value = Number(input.value)
      if (input.value.trim() !== '' && Number.isFinite(value)) {
        this.setZoom(value)
      } else {
        input.value = String(this.zoomLevel)
      }
    }

    input?.addEventListener('change', commit)
    input?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        commit()
        input.blur()
      } else if (event.key === 'Escape') {
        input.value = String(this.zoomLevel)
        input.blur()
      }
    })
  }

  private setZoom(value: number): void {
    this.zoomLevel = clampZoom(value)
    saveZoom(this.zoomLevel)
    this.applyZoom()
  }

  private applyZoom(): void {
    const scale = String(this.zoomLevel / 100)

    // Structured lessons: scale the eyebrow, heading and body together.
    this.container
      .querySelectorAll<HTMLElement>('[data-reader-page] > *')
      .forEach((element) => { element.style.zoom = scale })

    // HTML question papers: ask the paper to scale itself.
    this.container
      .querySelector<HTMLIFrameElement>('.question-bank-html-frame')
      ?.contentWindow?.postMessage(`CC_ZOOM:${this.zoomLevel}`, '*')

    const input = this.container.querySelector<HTMLInputElement>('[data-qb-zoom-value]')
    if (input && document.activeElement !== input) input.value = String(this.zoomLevel)

    const decrease = this.container.querySelector<HTMLButtonElement>('[data-qb-zoom-out]')
    const increase = this.container.querySelector<HTMLButtonElement>('[data-qb-zoom-in]')
    if (decrease) decrease.disabled = this.zoomLevel <= ZOOM_MIN
    if (increase) increase.disabled = this.zoomLevel >= ZOOM_MAX
  }

  private goTo(index: number, pages: Array<Record<string, unknown>>): void {
    if (index < 0 || index >= pages.length) return
    const page = this.container.querySelector<HTMLElement>('[data-reader-page]')
    if (page) this.offsets[String(this.pageIndex)] = page.scrollTop
    this.pageIndex = index
    this.saveProgress()
    this.renderPage(pages)
  }

  private list(value: unknown): string {
    if (!Array.isArray(value)) return ''
    return `<ul class="question-bank-content-list">${value.map((item) =>
      `<li>${esc(text(item))}</li>`,
    ).join('')}</ul>`
  }

  private renderPage(pages: Array<Record<string, unknown>>): void {
    const page = pages[this.pageIndex]
    const target = this.container.querySelector<HTMLElement>('[data-reader-page]')
    if (!target) return

    const type = text(page.type).toLowerCase()
    const title = text(page.title)
    const takeaway = page.takeaway
      ? `<aside class="question-bank-callout"><strong>KEY TAKEAWAY</strong><p>${esc(text(page.takeaway))}</p></aside>`
      : ''
    let body = ''

    switch (type) {
      case 'cover':
        body = `<div class="question-bank-lesson-cover">
          <p class="eyebrow">${esc(text(page.eyebrow) || 'CLINICAL CRUMBS')}</p>
          <h2>${esc(title)}</h2><p>${esc(text(page.subtitle))}</p>
          ${this.list(page.chips)}${takeaway}</div>`
        break

      case 'case': {
        const id = text(page.id) || String(this.pageIndex)
        const options = Array.isArray(page.options) ? page.options : []
        const selected = this.answers[id]
        const observations = Array.isArray(page.observations)
          ? `<dl class="question-bank-observations">${page.observations.map((raw) => {
              const pair = Array.isArray(raw) ? raw : []
              return `<div><dt>${esc(text(pair[0]))}</dt><dd>${esc(text(pair[1]))}</dd></div>`
            }).join('')}</dl>` : ''
        body = `<p>${esc(text(page.story))}</p>${observations}
          <h3>${esc(text(page.question))}</h3>
          <div class="question-bank-options">${options.map((option, index) =>
            `<button type="button" class="question-bank-option ${selected === index ? 'is-selected' : ''}"
              data-answer-index="${index}">${esc(text(option))}</button>`,
          ).join('')}</div>
          ${selected !== undefined ? `<p class="question-bank-feedback">
            ${selected === Number(page.answer) ? 'Correct.' : 'Not quite.'}
            ${esc(text(page.explanation))}</p>` : ''}${takeaway}`
        break
      }

      case 'objectives':
        body = this.list(page.items) + takeaway
        break

      case 'mechanism': {
        const comparison = page.comparison as Record<string, unknown> | undefined
        const visual = page.visual as Record<string, unknown> | undefined
        body = `<p>${esc(text(page.body))}</p>
          ${comparison ? `<section class="question-bank-comparison"><h3>${esc(text(comparison.title))}</h3>${this.list(comparison.items)}</section>` : ''}
          ${visual ? `<section class="question-bank-visual"><h3>${esc(text(visual.label))}</h3>${this.list(visual.items)}</section>` : ''}
          ${takeaway}`
        break
      }

      case 'groups':
      case 'redflags': {
        const groups = (type === 'groups' ? page.groups : page.sections) as Array<Record<string, unknown>> | undefined
        body = (groups ?? []).map((group) =>
          `<section class="question-bank-group-card"><h3>${esc(text(group.title))}</h3>${this.list(group.items)}</section>`,
        ).join('') + takeaway
        break
      }

      case 'flow':
        body = this.list(page.nodes ?? page.diagram)
          + (page.note ? `<p class="question-bank-note">${esc(text(page.note))}</p>` : '')
        break

      case 'investigations': {
        const rows = Array.isArray(page.items) ? page.items : []
        body = `<p>${esc(text(page.principle))}</p>
          <div class="question-bank-detail-list">${rows.map((raw) => {
            const row = Array.isArray(raw) ? raw : []
            return `<article><strong>${esc(text(row[0]))}</strong><p>${esc(text(row[1]))}</p><small>${esc(text(row[2]))}</small></article>`
          }).join('')}</div>${takeaway}`
        break
      }

      case 'management': {
        const steps = Array.isArray(page.steps) ? page.steps : []
        body = `<ol class="question-bank-steps">${steps.map((raw) => {
          const step = Array.isArray(raw) ? raw : []
          return `<li><span>${esc(text(step[0]))}</span><div><strong>${esc(text(step[1]))}</strong><p>${esc(text(step[2]))}</p></div></li>`
        }).join('')}</ol>
        ${page.warning ? `<aside class="question-bank-warning">${esc(text(page.warning))}</aside>` : ''}${takeaway}`
        break
      }

      case 'flashcards': {
        const cards = Array.isArray(page.cards) ? page.cards : []
        const id = text(page.id) || String(this.pageIndex)
        body = `<div class="question-bank-flashcards">${cards.map((raw, index) => {
          const card = raw as Record<string, unknown>
          const key = `${id}-${index}`
          const revealed = Boolean(this.flipped[key])
          return `<button type="button" class="question-bank-flashcard" data-flip-card="${key}">
            <strong>${esc(text(revealed ? card.back ?? card.answer : card.front ?? card.question))}</strong>
            <small>${revealed ? 'Tap to see prompt' : 'Tap to reveal answer'}</small>
          </button>`
        }).join('')}</div>${takeaway}`
        break
      }

      case 'quiz': {
        const questions = Array.isArray(page.questions) ? page.questions : []
        body = questions.map((raw, index) => {
          const question = raw as Record<string, unknown>
          const id = `${text(page.id) || this.pageIndex}-${index}`
          const options = Array.isArray(question.options) ? question.options : []
          const selected = this.answers[id]
          return `<article class="question-bank-quiz-question">
            <h3>${esc(text(question.question ?? question.prompt))}</h3>
            <div class="question-bank-options">${options.map((option, optionIndex) =>
              `<button type="button" class="question-bank-option ${selected === optionIndex ? 'is-selected' : ''}"
                data-question-id="${id}" data-answer-index="${optionIndex}">${esc(text(option))}</button>`,
            ).join('')}</div>
            ${selected !== undefined ? `<p class="question-bank-feedback">
              ${selected === Number(question.answer) ? 'Correct.' : 'Incorrect.'}
              ${esc(text(question.explanation))}</p>` : ''}
          </article>`
        }).join('') + takeaway
        break
      }

      case 'sources':
        body = this.list(page.items ?? page.sources)
        break

      default:
        body = `<p>${esc(text(page.body ?? page.content ?? page.description))}</p>${this.list(page.items)}${takeaway}`
    }

    target.innerHTML = `<p class="eyebrow">${esc(type.toUpperCase())}</p>
      <h2>${esc(title)}</h2><div class="question-bank-lesson-body">${body}</div>`
    this.applyZoom()
    target.scrollTop = this.offsets[String(this.pageIndex)] ?? 0

    const count = this.container.querySelector('[data-reader-count]')
    const position = this.container.querySelector('[data-reader-position]')
    const progress = this.container.querySelector<HTMLElement>('[data-reader-progress]')
    if (count) count.textContent = `${this.pageIndex + 1} / ${pages.length}`
    if (position) position.textContent = `Page ${this.pageIndex + 1} of ${pages.length}`
    if (progress) progress.style.width = `${((this.pageIndex + 1) / pages.length) * 100}%`

    const previous = this.container.querySelector<HTMLButtonElement>('[data-previous]')
    const next = this.container.querySelector<HTMLButtonElement>('[data-next]')
    if (previous) previous.disabled = this.pageIndex === 0
    if (next) next.disabled = this.pageIndex === pages.length - 1
    this.saveProgress()
  }

  // Wires the one-line bar of an HTML paper: its Reset button and the title reveal.
  private wirePaperBar(iframe: HTMLIFrameElement): void {
    const titleBox = this.container.querySelector('[data-paperbar-title]')
    // If the paper never sends its own title, fall back to the session title.
    window.setTimeout(() => titleBox?.classList.remove('is-pending'), 1500)

    this.container.querySelector('[data-paperbar-reset]')
      ?.addEventListener('click', () => {
        if (!window.confirm('Clear all answers and start again?')) return
        iframe.contentWindow?.postMessage('CC_DO_RESET', '*')
      })
  }

  // Shows the paper's own title, sub-line and score in the reader bar.
  private applyPaperBar(raw: string): void {
    let value: { title?: unknown; sub?: unknown; score?: unknown; showHud?: unknown }
    try {
      value = JSON.parse(raw)
    } catch {
      return
    }
    if (!value || typeof value !== 'object') return

    const heading = this.container.querySelector<HTMLElement>('[data-paperbar-heading]')
    const sub = this.container.querySelector<HTMLElement>('[data-paperbar-sub]')
    const score = this.container.querySelector<HTMLElement>('[data-paperbar-score]')
    const hud = this.container.querySelector<HTMLElement>('[data-paperbar-hud]')
    const titleBox = this.container.querySelector<HTMLElement>('[data-paperbar-title]')

    if (heading && typeof value.title === 'string' && value.title.trim()) {
      heading.textContent = value.title.trim()
      heading.title = value.title.trim()
    }
    if (sub) sub.textContent = typeof value.sub === 'string' ? value.sub.trim() : ''
    if (score) score.textContent = typeof value.score === 'string' ? value.score.trim() : ''
    if (hud) hud.hidden = value.showHud !== true
    titleBox?.classList.remove('is-pending')
  }

  private renderHtml(
    html: string,
    entryPath: string,
    files: Map<string, Uint8Array>,
  ): void {
    const base = entryPath.includes('/')
      ? entryPath.slice(0, entryPath.lastIndexOf('/') + 1) : ''

    const assetUrl = (value: string): string => {
      if (!value || /^(?:[a-z]+:|\/\/|#|data:|blob:)/i.test(value)) return value
      const pathParts = `${base}${value.split(/[?#]/)[0]}`.split('/')
      const normalized: string[] = []
      for (const part of pathParts) {
        if (!part || part === '.') continue
        if (part === '..') normalized.pop()
        else normalized.push(part)
      }
      const path = normalized.join('/')
      const bytes = files.get(path)
      if (!bytes) return value
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer as ArrayBuffer], { type: mime(path) }))
      this.objectUrls.push(url)
      return url
    }

    let documentHtml = html.replace(
      /\b(src|href|poster)=(['"])(.*?)\2/gi,
      (_match, attr: string, quote: string, value: string) =>
        `${attr}=${quote}${assetUrl(value)}${quote}`,
    )
    documentHtml = documentHtml.replace(
      /url\((['"]?)([^)'"\s]+)\1\)/gi,
      (_match, _quote: string, value: string) => `url("${assetUrl(value)}")`,
    )

    this.container.innerHTML = `<section class="question-bank-reader question-bank-html-reader">
      <header class="question-bank-reader-header question-bank-paperbar">
        <button class="secondary-button" type="button" data-reader-back aria-label="Back to Question Bank" title="Back to Question Bank">←<span class="question-bank-paperbar-back-text"> Question Bank</span></button>
        <div class="question-bank-paperbar-title is-pending" data-paperbar-title>
          <h1 data-paperbar-heading>${esc(this.session?.title)}</h1>
          <span class="question-bank-paperbar-sub" data-paperbar-sub></span>
        </div>
        <div class="question-bank-paperbar-hud" data-paperbar-hud hidden>
          <span class="question-bank-paperbar-score" data-paperbar-score></span>
          <button class="secondary-button" type="button" data-paperbar-reset>Reset quiz</button>
        </div>
        ${this.zoomControlsMarkup()}
      </header>
      <iframe class="question-bank-html-frame" title="${esc(this.session?.title)}"
        sandbox="allow-scripts allow-forms allow-modals" referrerpolicy="no-referrer"></iframe>
    </section>`

    this.container.querySelector('[data-reader-back]')
      ?.addEventListener('click', () => { void this.goBack() })

    this.wireZoomControls()

    const iframe = this.container.querySelector<HTMLIFrameElement>('iframe')
    if (!iframe) return

    this.wirePaperBar(iframe)

    const sessionUuid = this.session?.uuid
    const readerGeneration = this.openGeneration

    this.messageHandler = (event: MessageEvent) => {
      if (
        event.source !== iframe.contentWindow ||
        typeof event.data !== 'string' ||
        readerGeneration !== this.openGeneration ||
        this.session?.uuid !== sessionUuid
      ) return

      if (event.data.startsWith('CC_FLUSHED:')) {
        const requestId = event.data.slice('CC_FLUSHED:'.length)
        const waiter = this.flushWaiters.get(requestId)
        if (waiter) {
          this.flushWaiters.delete(requestId)
          void Promise.all([
            this.progressSavePromise,
            this.progressResetPromise,
          ]).then(
            () => waiter.resolve(),
            (error) => waiter.reject(
              error instanceof Error ? error : new Error(String(error)),
            ),
          )
        }
        return
      }

      if (event.data.startsWith('CC_BAR:')) {
        this.applyPaperBar(event.data.slice('CC_BAR:'.length))
        return
      }

      if (event.data === 'CC_QUIZ_RESET') {
        // Advance immediately so answers submitted just after Reset use the
        // new revision. The reset operation is queued before those saves.
        this.resetRevision += 1
        this.pageIndex = 0
        this.offsets = {}
        this.answers = {}
        this.flipped = {}
        this.htmlState = undefined

        this.progressResetPromise = resetLessonProgress(sessionUuid!).then((progress) => {
          if (
            readerGeneration !== this.openGeneration ||
            this.session?.uuid !== sessionUuid
          ) return

          this.resetRevision = progress.resetRevision
        })
        void this.progressResetPromise.catch((error) => {
          console.warn('Could not reset HTML quiz progress', error)
        })
        return
      }

      if (event.data.startsWith('CC_SCROLL:')) {
        const offset = Number(event.data.slice(10))
        if (Number.isFinite(offset) && offset >= 0) {
          this.offsets.html = offset
          this.saveProgress()
        }
        return
      }

      if (event.data.startsWith('CC_QUIZ_STATE:')) {
        try {
          const value = JSON.parse(
            event.data.slice('CC_QUIZ_STATE:'.length),
          ) as Partial<HtmlQuizProgress>

          if (
            typeof value.page !== 'number' ||
            !Number.isInteger(value.page) ||
            value.page < 0 ||
            !value.answers ||
            typeof value.answers !== 'object' ||
            Array.isArray(value.answers) ||
            typeof value.started !== 'boolean'
          ) return

          const answers: Record<string, number | string> = {}
          for (const [question, answer] of Object.entries(value.answers)) {
            if (typeof answer === 'number' && Number.isInteger(answer) && answer >= 0) {
              answers[question] = answer
            } else if (typeof answer === 'string') {
              answers[question] = answer
            }
          }

          this.htmlState = {
            page: value.page,
            answers,
            started: value.started,
          }
          this.saveProgress()
        } catch (error) {
          console.warn('Could not read HTML quiz progress', error)
        }
      }
    }
    window.addEventListener('message', this.messageHandler)
    iframe.addEventListener('load', () => {
      iframe.contentWindow?.postMessage(`CC_ZOOM:${this.zoomLevel}`, '*')
      iframe.contentWindow?.postMessage(`CC_RESTORE:${this.offsets.html ?? 0}`, '*')
      iframe.contentWindow?.postMessage(
        `CC_RESTORE_STATE:${JSON.stringify(
          this.htmlState ?? { page: 0, answers: {}, started: false },
        )}`,
        '*',
      )
    })

    const trackingScript = `
      <script>
        (() => {
          let lastSent = -1
          let restoreOffset = null
          let savedQuizState = null
          let hasStoredSnapshot = false
          let started = false
            let resetConfirmationAccepted = false

          const hasPaperState = () => {
            try { return typeof state === 'object' && state !== null && !Array.isArray(state) }
            catch { return false }
          }
          const safeRender = () => { try { if (typeof render === 'function') render() } catch {} }
          // SAQ papers keep which answers were shown in a "revealed" object.
          const hasRevealed = () => {
            try { return typeof revealed === 'object' && revealed !== null && !Array.isArray(revealed) }
            catch { return false }
          }
          const reapplyScroll = () => {
            if (restoreOffset === null) return
            for (const delay of [0, 120, 400]) {
              setTimeout(() => window.scrollTo(0, restoreOffset), delay)
            }
          }

          const readAnswersFromDom = () => {
            const out = {}
            try {
              document.querySelectorAll('input[type="text"], input[type="search"], input[type="number"], input[type="email"], textarea').forEach(el => {
                const key = el.name || el.id
                if (key && el.value) out['t:' + key] = el.value
              })
              document.querySelectorAll('input[type="radio"]:checked').forEach(el => {
                if (el.name) out['r:' + el.name] = el.value
              })
              document.querySelectorAll('input[type="checkbox"]').forEach(el => {
                const key = el.name || el.id
                if (key) out['c:' + key] = el.checked ? '1' : '0'
              })
              document.querySelectorAll('select').forEach(el => {
                const key = el.name || el.id
                if (key) out['s:' + key] = el.value
              })
              document.querySelectorAll('[contenteditable="true"], [contenteditable=""]').forEach((el, i) => {
                const key = el.id || el.getAttribute('data-id') || ('ce-' + i)
                if (el.textContent) out['e:' + key] = el.innerHTML
              })
            } catch (e) { console.warn('[q-b-track] readAnswersFromDom error', e) }
            return out
          }

          const writeAnswersToDom = (answers) => {
            if (!answers || typeof answers !== 'object') return
            try {
              for (const [key, val] of Object.entries(answers)) {
                const sep = key.indexOf(':')
                if (sep < 0) continue
                const kind = key.slice(0, sep)
                const raw = key.slice(sep + 1)
                if (kind === 't') {
                  const el = document.querySelector('input[name="'+raw+'"], input[id="'+raw+'"], textarea[name="'+raw+'"], textarea[id="'+raw+'"]')
                  if (el && el.value !== val) { el.value = String(val); el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})) }
                } else if (kind === 'r') {
                  const el = document.querySelector('input[type="radio"][name="'+raw+'"][value="'+val+'"]')
                  if (el && !el.checked) { el.checked = true; el.dispatchEvent(new Event('change', {bubbles:true})) }
                } else if (kind === 'c') {
                  const el = document.querySelector('input[type="checkbox"][name="'+raw+'"], input[type="checkbox"][id="'+raw+'"]')
                  const want = String(val) === '1'
                  if (el && el.checked !== want) { el.checked = want; el.dispatchEvent(new Event('change', {bubbles:true})) }
                } else if (kind === 's') {
                  const el = document.querySelector('select[name="'+raw+'"], select[id="'+raw+'"]')
                  if (el && el.value !== val) { el.value = String(val); el.dispatchEvent(new Event('change', {bubbles:true})) }
                } else if (kind === 'e') {
                  const el = document.getElementById(raw) || document.querySelector('[data-id="'+raw+'"]')
                  if (el && el.innerHTML !== val) { el.innerHTML = String(val); el.dispatchEvent(new Event('input', {bubbles:true})) }
                }
              }
            } catch (e) { console.warn('[q-b-track] writeAnswersToDom error', e) }
          }

          const writeAnswersToDomMissing = (answers) => {
            // Fill empty inputs only — used for retries so we don't clobber user edits
            if (!answers || typeof answers !== 'object') return
            try {
              for (const [key, val] of Object.entries(answers)) {
                const sep = key.indexOf(':')
                if (sep < 0) continue
                const kind = key.slice(0, sep)
                const raw = key.slice(sep + 1)
                if (kind === 't') {
                  const el = document.querySelector('input[name="'+raw+'"], input[id="'+raw+'"], textarea[name="'+raw+'"], textarea[id="'+raw+'"]')
                  if (el && !el.value) { el.value = String(val); el.dispatchEvent(new Event('input', {bubbles:true})) }
                } else if (kind === 'e') {
                  const el = document.getElementById(raw)
                  if (el && !el.textContent) { el.innerHTML = String(val); el.dispatchEvent(new Event('input', {bubbles:true})) }
                }
              }
            } catch {}
          }
          let forceResetConfirm = false

          const originalConfirm = window.confirm.bind(window)
          window.confirm = (message) => {
            const accepted = forceResetConfirm ? true : originalConfirm(message)
            if (String(message) === 'Clear all answers and start again?' ||
                String(message) === 'Clear all revealed answers and start over?') {
              resetConfirmationAccepted = accepted
            }
            return accepted
          }

          const applyZoom = (percent) => {
            const root = document.documentElement
            const scroller = document.scrollingElement || root
            const ratio = scroller.scrollHeight > 0
              ? scroller.scrollTop / scroller.scrollHeight
              : 0
            root.style.zoom = String(percent / 100)
            scroller.scrollTop = ratio * scroller.scrollHeight
          }
          applyZoom(${this.zoomLevel})

          // DIAGNOSTIC v3 — expose everything we need to understand SAQ structure
          setTimeout(() => {
            try {
              console.log('[q-b-track] DIAGNOSTIC v3:', {
                hasPaperState: hasPaperState(),
                page: typeof page,
                state: typeof state,
                TOTAL_PAGES: typeof TOTAL_PAGES,
                landing_el: document.getElementById('landing') ? 'present' : 'missing',
                quiz_el: document.getElementById('quiz') ? 'present' : 'missing',
                startBtn_el: document.getElementById('startBtn') ? 'present' : 'missing',
                prevBtn_el: document.getElementById('prevBtn') ? 'present' : 'missing',
                visible_wrapper: (() => {
                  const main = document.querySelector('main, [role=main], body > div')
                  return main ? { tag: main.tagName, classes: main.className } : null
                })(),
                body_class: document.body.className,
              })
              const clickables = document.querySelectorAll('button, [role=button], .option, .answer, .choice, .saq-option')
              console.log('[q-b-track] Clickables:', clickables.length,
                Array.from(clickables).slice(0, 15).map(el => ({
                  tag: el.tagName,
                  cls: el.className || '',
                  text: (el.textContent || '').trim().slice(0, 30),
                  data: JSON.stringify(el.dataset || {}),
                })))
              const forms = document.querySelectorAll('input, textarea, select, [contenteditable="true"]')
              console.log('[q-b-track] Form elements:', forms.length,
                Array.from(forms).slice(0, 10).map(el => ({
                  tag: el.tagName, type: el.type || '', name: el.name || '', id: el.id || '',
                })))
            } catch (e) { console.warn('[q-b-track] diag failed', e) }
          }, 800)

          const clampPage = (value) => {
            let total = 1
            try {
              if (typeof TOTAL_PAGES === 'number' && TOTAL_PAGES > 0) total = TOTAL_PAGES
            } catch { /* SAQ papers do not declare TOTAL_PAGES */ }
            try {
              if (total === 1 && typeof TOTAL === 'number' && TOTAL > 0) total = TOTAL
            } catch { /* neither declared */ }
            return Math.max(0, Math.min(total - 1, Number.isInteger(value) ? value : 0))
          }

          const snapshotQuizState = () => {
            let p = 0
            try { if (typeof page === 'number') p = page } catch {}
            let s = {}
            if (hasPaperState()) {
              s = { ...state }
            } else if (hasRevealed()) {
              s = { ...readAnswersFromDom() }
              for (const key of Object.keys(revealed)) {
                if (revealed[key]) s['rv:' + key] = 1
              }
            } else {
              s = readAnswersFromDom()
            }
            return {
              page: clampPage(p),
              answers: s,
              started,
            }
          }

          const reportQuizState = () => {
            savedQuizState = snapshotQuizState()
            hasStoredSnapshot = true
            parent.postMessage(
              'CC_QUIZ_STATE:' + JSON.stringify(savedQuizState),
              '*'
            )
          }

          const restoreQuizState = (value) => {
            if (!value || typeof value !== 'object') return
            if (!value.answers || typeof value.answers !== 'object') return

            if (hasPaperState()) {
              try {
                for (const key of Object.keys(state)) delete state[key]
                for (const [question, answer] of Object.entries(value.answers)) {
                  if (typeof answer === 'number' && Number.isInteger(answer) && answer >= 0) state[question] = answer
                  else if (typeof answer === 'string') state[question] = answer
                }
                page = clampPage(value.page)
                started = value.started === true
                savedQuizState = { page, answers: { ...state }, started }
                hasStoredSnapshot = true

                try {
                  if (started) {
                    if (typeof landing !== 'undefined' && landing) landing.classList.add('hidden')
                    if (typeof appHeader !== 'undefined' && appHeader) appHeader.classList.remove('hidden')
                    if (typeof quizEl !== 'undefined' && quizEl) quizEl.classList.remove('hidden')
                    if (typeof appPager !== 'undefined' && appPager) appPager.classList.remove('hidden')
                    safeRender()
                  } else {
                    if (typeof landing !== 'undefined' && landing) landing.classList.remove('hidden')
                    if (typeof appHeader !== 'undefined' && appHeader) appHeader.classList.add('hidden')
                    if (typeof quizEl !== 'undefined' && quizEl) quizEl.classList.add('hidden')
                    if (typeof appPager !== 'undefined' && appPager) appPager.classList.add('hidden')
                  }
                } catch (e) { console.warn('[q-b-track] MCQ visibility toggle', e) }
              } catch (e) {
                console.warn('[q-b-track] MCQ restore failed, using DOM', e)
                writeAnswersToDom(value.answers)
              }
            } else if (hasRevealed()) {
              // SAQ paper: bring back the answers that were shown, the question
              // you were on and whether you had started.
              try {
                for (const key of Object.keys(revealed)) delete revealed[key]
                for (const key of Object.keys(value.answers)) {
                  if (key.indexOf('rv:') === 0 && value.answers[key]) revealed[key.slice(3)] = true
                }
                page = clampPage(value.page)
                started = value.started === true

                if (started) {
                  if (typeof landing !== 'undefined' && landing) landing.classList.add('hidden')
                  if (typeof appHeader !== 'undefined' && appHeader) appHeader.classList.remove('hidden')
                  if (typeof quizEl !== 'undefined' && quizEl) quizEl.classList.remove('hidden')
                  if (typeof appPager !== 'undefined' && appPager) appPager.classList.remove('hidden')
                  safeRender()
                }

                writeAnswersToDom(value.answers)
                savedQuizState = snapshotQuizState()
                hasStoredSnapshot = true
                reapplyScroll()
              } catch (e) { console.warn('[q-b-track] SAQ restore failed', e) }
            } else {
              // SAQ path — SAQ papers use same element names (landing, quizEl, started)
              // with DIFFERENT semantics. Touching them breaks SAQ's own layout/flow.
              // Best-effort: restore form field VALUES only if we have non-trivial data.
              // Do NOT touch landing/quizEl/appHeader/appPager/started/render().
              if (value.answers && typeof value.answers === 'object'
                  && Object.keys(value.answers).length > 0) {
                writeAnswersToDom(value.answers)
                setTimeout(() => writeAnswersToDomMissing(value.answers), 300)
                setTimeout(() => writeAnswersToDomMissing(value.answers), 900)
                setTimeout(() => writeAnswersToDomMissing(value.answers), 2000)
              }
            }
          }

          const report = (force = false) => {
            const offset = Math.max(
              document.documentElement.scrollTop || 0,
              document.body?.scrollTop || 0,
              window.scrollY || 0
            )
            if (!force && Math.abs(offset - lastSent) < 8) return
            lastSent = offset
            parent.postMessage('CC_SCROLL:' + offset, '*')
          }

          // Run after the paper's own handlers to capture their final state.
          quizEl.addEventListener('click', () => reportQuizState())

          prevBtn.addEventListener('click', () => {
            try { if (page === 0) started = false } catch {}
            reportQuizState()
          })

          nextBtn.addEventListener('click', () => {
            try { if (page === TOTAL_PAGES - 1) started = false } catch {}
            reportQuizState()
          })

          jumpSel.addEventListener('change', () => reportQuizState())
          resetBtn.addEventListener('click', () => {
            if (resetConfirmationAccepted) {
              resetConfirmationAccepted = false
              savedQuizState = snapshotQuizState()
              hasStoredSnapshot = true
              parent.postMessage('CC_QUIZ_RESET', '*')
            } else {
              reportQuizState()
            }
          })

          startBtn.addEventListener('click', () => {
            try {
              if (hasStoredSnapshot && savedQuizState && hasPaperState()) {
                for (const key of Object.keys(state)) delete state[key]
                for (const [k, v] of Object.entries(savedQuizState.answers)) {
                  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) state[k] = v
                  else if (typeof v === 'string') state[k] = v
                }
                page = clampPage(savedQuizState.page)
                safeRender()
              }
              // SAQ: don't restore state here — let SAQ's own handler run
            } catch (e) { console.warn('[q-b-track] start restore failed', e) }
            started = true
            reportQuizState()
          })

          // The reader shows the paper's title, score and Reset in its own slim bar,
          // so the paper's header is hidden and its details are sent up instead.
          const barHeader = document.getElementById('appHeader')
          const sendBar = () => {
            if (!barHeader) return
            const text = (node) => (node && node.textContent ? node.textContent.trim() : '')
            parent.postMessage('CC_BAR:' + JSON.stringify({
              title: text(barHeader.querySelector('.brand h1')),
              sub: text(barHeader.querySelector('.brand p')),
              score: text(document.getElementById('score')),
              showHud: !barHeader.classList.contains('hidden') && !!document.getElementById('reset'),
            }), '*')
          }
          if (barHeader) {
            const hideStyle = document.createElement('style')
            hideStyle.textContent = '#appHeader{display:none !important}'
            ;(document.head || document.documentElement).appendChild(hideStyle)
            new MutationObserver(() => sendBar()).observe(barHeader, {
              subtree: true,
              childList: true,
              characterData: true,
              attributes: true,
              attributeFilter: ['class'],
            })
            sendBar()
          }

          window.addEventListener('scroll', () => report(), { passive: true })
          window.addEventListener('pagehide', () => {
            report(true)
            reportQuizState()
          })
          window.addEventListener('beforeunload', () => {
            report(true)
            reportQuizState()
          })
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
              report(true)
              reportQuizState()
            }
          })

          window.addEventListener('message', (event) => {
            if (
              typeof event.data === 'string' &&
              event.data.startsWith('CC_FLUSH:')
            ) {
              const requestId = event.data.slice('CC_FLUSH:'.length)
              try { report(true) } catch (e) { console.warn('[q-b-track] scroll flush', e) }
              try { reportQuizState() } catch (e) { console.warn('[q-b-track] state flush', e) }
              parent.postMessage('CC_FLUSHED:' + requestId, '*')
              return
            }

            if (typeof event.data !== 'string') return

            if (event.data.startsWith('CC_RESTORE_STATE:')) {
              try {
                restoreQuizState(JSON.parse(
                  event.data.slice('CC_RESTORE_STATE:'.length)
                ))
              } catch (error) {
                console.warn('Could not restore saved quiz progress', error)
              }
              return
            }

            if (event.data === 'CC_DO_RESET') {
              // Confirmed in the reader bar already: press the paper's own Reset
              // without a second prompt so its normal reset path runs.
              forceResetConfirm = true
              try {
                if (typeof resetBtn !== 'undefined' && resetBtn) resetBtn.click()
              } finally {
                forceResetConfirm = false
              }
              return
            }

            if (event.data.startsWith('CC_ZOOM:')) {
              const percent = Number(event.data.slice(8))
              if (Number.isFinite(percent) && percent >= 50 && percent <= 200) {
                applyZoom(percent)
              }
              return
            }

            if (!event.data.startsWith('CC_RESTORE:')) return
            const offset = Number(event.data.slice(11))
            if (!Number.isFinite(offset) || offset < 0) return
            restoreOffset = offset
            window.scrollTo(0, restoreOffset)
            document.documentElement.scrollTop = restoreOffset
            if (document.body) document.body.scrollTop = restoreOffset
            report(true)
          })

          window.addEventListener('load', () => {
            if (restoreOffset !== null) window.scrollTo(0, restoreOffset)
            report(true)
          })
        })()
      </script>
    `

    documentHtml = documentHtml.includes('</body>')
      ? documentHtml.replace('</body>', `${trackingScript}</body>`)
      : `${documentHtml}${trackingScript}`

    iframe.srcdoc = documentHtml
  }
}
