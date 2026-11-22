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

    this.container.innerHTML = `
      <section class="question-bank-reader">
        <header class="question-bank-reader-header">
          <button class="secondary-button" type="button" data-reader-back>← Question Bank</button>
          <div><p class="eyebrow">QUESTION BANK</p><h1>${esc(text(lesson.title))}</h1></div>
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
      <header class="question-bank-reader-header">
        <button class="secondary-button" type="button" data-reader-back>← Question Bank</button>
        <div><p class="eyebrow">QUESTION BANK</p><h1>${esc(this.session?.title)}</h1></div>
      </header>
      <iframe class="question-bank-html-frame" title="${esc(this.session?.title)}"
        sandbox="allow-scripts allow-forms allow-modals" referrerpolicy="no-referrer"></iframe>
    </section>`

    this.container.querySelector('[data-reader-back]')
      ?.addEventListener('click', () => { void this.goBack() })

    const iframe = this.container.querySelector<HTMLIFrameElement>('iframe')
    if (!iframe) return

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

          const answers: Record<string, number> = {}
          for (const [question, answer] of Object.entries(value.answers)) {
            if (Number.isInteger(answer) && answer >= 0) {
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
      iframe.contentWindow?.postMessage(`CC_RESTORE:${this.offsets.html ?? 0}`, '*')
      iframe.contentWindow?.postMessage(
        `CC_RESTORE_STATE:${JSON.stringify(
          this.htmlState ?? { page: 0, answers: {}, started: false },
        )}`,
        '*',
      )
    }, { once: true })

    const trackingScript = `
      <script>
        (() => {
          let lastSent = -1
          let restoreOffset = null
          let savedQuizState = null
          let hasStoredSnapshot = false
          let started = false
          let resetConfirmationAccepted = false

          const originalConfirm = window.confirm.bind(window)
          window.confirm = (message) => {
            const accepted = originalConfirm(message)
            if (String(message) === 'Clear all answers and start again?') {
              resetConfirmationAccepted = accepted
            }
            return accepted
          }

          const clampPage = (value) => Math.max(
            0,
            Math.min(TOTAL_PAGES - 1, Number.isInteger(value) ? value : 0)
          )

          const snapshotQuizState = () => ({
            page: clampPage(page),
            answers: { ...state },
            started,
          })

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

            for (const key of Object.keys(state)) delete state[key]

            for (const [question, answer] of Object.entries(value.answers)) {
              if (Number.isInteger(answer) && answer >= 0) {
                state[question] = answer
              }
            }

            page = clampPage(value.page)
            started = value.started === true
            savedQuizState = {
              page,
              answers: { ...state },
              started,
            }
            hasStoredSnapshot = true

            if (started) {
              landing.classList.add('hidden')
              appHeader.classList.remove('hidden')
              quizEl.classList.remove('hidden')
              appPager.classList.remove('hidden')
              render()
            } else {
              landing.classList.remove('hidden')
              appHeader.classList.add('hidden')
              quizEl.classList.add('hidden')
              appPager.classList.add('hidden')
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
            if (page === 0) started = false
            reportQuizState()
          })

          nextBtn.addEventListener('click', () => {
            if (page === TOTAL_PAGES - 1) started = false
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
            if (hasStoredSnapshot && savedQuizState) {
              for (const key of Object.keys(state)) delete state[key]
              Object.assign(state, savedQuizState.answers)
              page = clampPage(savedQuizState.page)
              render()
            }
            started = true
            reportQuizState()
          })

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
              report(true)
              reportQuizState()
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
