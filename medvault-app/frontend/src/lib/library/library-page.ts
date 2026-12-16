import { compareByAddedOrder } from './resource-order'
import { databasePromise } from '../sync/database'
import { localSync } from '../sync/local-sync'
import { deviceIdentityRepository } from '../sync/device-identity'
import { isAdminBuild } from '../admin/admin-mode'
import { requestSaveFile } from './file-download'
import { importCurriculumPack } from './curriculum-pack-importer'
import {
  getReadingProgress,
  recordResourceOpened,
  saveReadingProgress,
  saveLessonReadingState,
} from './reading-history'
import {
  deleteHighlight,
  getHighlights,
  saveHighlight,
  type LessonHighlight,
} from './highlights'
import { addBookmark, isBookmarked, removeBookmark } from './bookmarks'
import { getReadingPreferences, type ReadingPreferences } from './reading-preferences'
import JSZip from 'jszip'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

interface LibraryNode {
  uuid: string
  parentUuid?: string
  nodeType: 'subject' | 'system' | 'topic'
  title: string
  sortOrder: number
  path?: string
  depth?: number
  isUserCreated?: boolean
}

interface LibraryResource {
  uuid: string
  topicUuid: string
  title: string
  originalFileName: string
  format: 'pdf' | 'htmlLesson'
  content: Blob | string
  fileSizeBytes?: number
  importedAt?: string
  archivePath?: string
}

type LibrarySelection =
  | { level: 'subjects' }
  | { level: 'systems'; subject: LibraryNode }
  | { level: 'topics'; subject: LibraryNode; system: LibraryNode; topicPath?: LibraryNode[] }
  | { level: 'resources'; subject: LibraryNode; system: LibraryNode; topic: LibraryNode; topicPath?: LibraryNode[] }
  | { level: 'system-resources'; subject: LibraryNode; system: LibraryNode }


let selection: LibrarySelection = { level: 'subjects' }
let activeLibraryLessonFrame: HTMLIFrameElement | null = null
let activePdfProgressFlush: (() => void) | null = null
const pendingLibraryLessonFrames = new Map<MessageEventSource, string>()
const redoHighlightStacks = new Map<string, LessonHighlight[]>()

export function updateActiveLessonReadingPreferences(preferences: ReadingPreferences): void {
  activeLibraryLessonFrame?.contentWindow?.postMessage({
    type: 'clinical-crumbs-reading-preferences',
    preferences,
  }, '*')
}

window.addEventListener('clinical-crumbs-restore-reading-progress', async () => {
  if (!activeLibraryLessonFrame) return
  const uuid = activeLibraryLessonFrame.dataset.resourceUuid
  if (!uuid) return
  
  const fresh = await getReadingProgress(uuid)
  const scrollTop = fresh?.kind === 'htmlLesson' ? Math.max(0, fresh.scrollTop) : 0
  
  activeLibraryLessonFrame.contentWindow?.postMessage({
    type: 'clinical-crumbs-reading-restore',
    scrollTop,
    state: fresh?.kind === 'htmlLesson' ? fresh.state : undefined,
  }, '*')
})

window.addEventListener('clinical-crumbs-flush-reading-progress', () => {
  activePdfProgressFlush?.()
  activeLibraryLessonFrame?.contentWindow?.postMessage({
    type: 'clinical-crumbs-reading-flush',
  }, '*')
})

window.addEventListener('message', event => {
  const message = event.data
  if (!message || typeof message !== 'object') return

  if (message.type === 'clinical-crumbs-lesson-state') {
    const stateFrame = activeLibraryLessonFrame
    const stateIsActive = !!stateFrame &&
      event.source === stateFrame.contentWindow &&
      stateFrame.dataset.resourceUuid === message.resourceUuid
    const statePending = event.source
      ? pendingLibraryLessonFrames.get(event.source)
      : undefined

    if (!stateIsActive && statePending !== message.resourceUuid) return
    if (typeof message.resourceUuid !== 'string') return

    void saveLessonReadingState(message.resourceUuid, message.state)
    return
  }

  if (message.type === 'clinical-crumbs-reading-scroll') {
    const frame = activeLibraryLessonFrame
    const isActiveFrame = !!frame && event.source === frame.contentWindow && frame.dataset.resourceUuid === message.resourceUuid
    const pendingResourceUuid = event.source ? pendingLibraryLessonFrames.get(event.source) : undefined

    if (!isActiveFrame && pendingResourceUuid !== message.resourceUuid) return
    if (pendingResourceUuid === message.resourceUuid && event.source) pendingLibraryLessonFrames.delete(event.source)

    const scrollTop = Number(message.scrollTop)
    if (!Number.isFinite(scrollTop) || scrollTop < 0) return

    void saveReadingProgress(message.resourceUuid, {
      kind: 'htmlLesson',
      scrollTop,
    })
    return
  }

  const frame = activeLibraryLessonFrame
  const resourceUuid = message.resourceUuid
  const isActiveFrame = !!frame &&
    event.source === frame.contentWindow &&
    frame.dataset.resourceUuid === resourceUuid

  if (!isActiveFrame || typeof resourceUuid !== 'string') return

  if (message.type === 'clinical-crumbs-annotation-dismiss') {
    const panel = document.querySelector<HTMLElement>('[data-annotation-panel]')
    const toggle = document.querySelector<HTMLButtonElement>('[data-annotation-toggle]')

    if (panel) panel.hidden = true
    toggle?.setAttribute('aria-expanded', 'false')
    return
  }

  const sendHighlights = async () => {
    const highlights = await getHighlights(resourceUuid)

    if (
      activeLibraryLessonFrame !== frame ||
      frame.dataset.resourceUuid !== resourceUuid
    ) return

    const undoButton = document.querySelector<HTMLButtonElement>('[data-annotation-undo]')
    const redoButton = document.querySelector<HTMLButtonElement>('[data-annotation-redo]')
    if (undoButton) undoButton.disabled = highlights.length === 0
    if (redoButton) {
      redoButton.disabled = (redoHighlightStacks.get(resourceUuid)?.length ?? 0) === 0
    }

    frame.contentWindow?.postMessage({
      type: 'clinical-crumbs-highlights-list',
      resourceUuid,
      highlights,
    }, '*')
  }

  if (message.type === 'clinical-crumbs-highlights-request') {
    void sendHighlights()
    return
  }

  if (message.type === 'clinical-crumbs-highlight-create') {
    console.info('[CC highlight] Parent received create message', message)
    const candidate = message.highlight
    if (!candidate || typeof candidate !== 'object') return

    const { quote, prefix, suffix, startOffset, endOffset, color } = candidate

    if (
      typeof quote !== 'string' ||
      quote.length === 0 ||
      quote.length > 20000 ||
      typeof prefix !== 'string' || prefix.length > 100 ||
      typeof suffix !== 'string' || suffix.length > 100 ||
      !Number.isSafeInteger(startOffset) ||
      !Number.isSafeInteger(endOffset) ||
      startOffset < 0 ||
      endOffset <= startOffset ||
      endOffset - startOffset !== quote.length ||
      typeof color !== 'string' ||
      !/^#[0-9a-fA-F]{6}$/.test(color)
    ) return

    console.info('[CC highlight] Parent accepted highlight; saving to IndexedDB')
    const now = Date.now()
    const highlight: LessonHighlight = {
      id: (() => {
        const bytes = new Uint8Array(16)

        if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
          crypto.getRandomValues(bytes)
        } else {
          for (let i = 0; i < bytes.length; i++) {
            bytes[i] = Math.floor(Math.random() * 256)
          }
        }

        bytes[6] = (bytes[6] & 0x0f) | 0x40
        bytes[8] = (bytes[8] & 0x3f) | 0x80

        const hex = Array.from(bytes, byte =>
          byte.toString(16).padStart(2, '0')
        ).join('')

        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
      })(),
      resourceUuid,
      quote,
      prefix,
      suffix,
      startOffset,
      endOffset,
      color,
      createdAt: now,
      updatedAt: now,
    }

    void saveHighlight(highlight)
      .then(() => {
        console.info('[CC highlight] IndexedDB save succeeded')
        redoHighlightStacks.delete(resourceUuid)
        return sendHighlights()
      })
      .catch(error => {
        console.error('[CC highlight] IndexedDB save failed', error)
      })
    return
  }

  if (message.type === 'clinical-crumbs-highlight-delete') {
    if (typeof message.highlightId !== 'string') return

    void getHighlights(resourceUuid).then(async highlights => {
      const existing = highlights.find(item => item.id === message.highlightId)
      if (!existing) return

      await deleteHighlight(existing.id)
      redoHighlightStacks.delete(resourceUuid)
      await sendHighlights()
    })
  }
})


pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker

async function renderPdfDocument(
  container: HTMLElement,
  blob: Blob,
  resourceUuid: string,
): Promise<void> {
  container.innerHTML = `
    <div class="library-pdf-toolbar">
      <span class="library-pdf-page-count">Loading PDF…</span>
      <div class="library-pdf-controls">
        <button type="button" data-pdf-zoom-out aria-label="Zoom out">−</button>
        <button type="button" data-pdf-fit>Fit width</button>
        <button type="button" data-pdf-zoom-in aria-label="Zoom in">+</button>
      </div>
    </div>
    <div class="library-pdf-pages"></div>
  `

  const pagesContainer = container.querySelector<HTMLElement>('.library-pdf-pages')!
  const pageCount = container.querySelector<HTMLElement>('.library-pdf-page-count')!
  const layoutStorageKey = `clinical-crumbs:pdf-layout:${resourceUuid}`
  const pdfMenu = container.closest('.library-viewer')?.querySelector<HTMLDetailsElement>('.library-pdf-menu')
  const layoutButtons = pdfMenu?.querySelectorAll<HTMLButtonElement>('[data-pdf-layout]') ?? []

  let readingLayout: 'page' | 'continuous' = 'continuous'
  try {
    readingLayout = localStorage.getItem(layoutStorageKey) === 'page'
      ? 'page'
      : 'continuous'
  } catch {
    // Use continuous scrolling when browser storage is unavailable.
  }

  const applyReadingLayout = (layout: 'page' | 'continuous') => {
    readingLayout = layout
    pagesContainer.classList.toggle('is-page-by-page', layout === 'page')

    try {
      localStorage.setItem(layoutStorageKey, layout)
    } catch {
      // The selected layout still applies for this session.
    }

    layoutButtons.forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.pdfLayout === layout))
    })

    if (pdfMenu) pdfMenu.open = false
  }

  layoutButtons.forEach(button => {
    button.addEventListener('click', () => {
      const layout = button.dataset.pdfLayout
      if (layout === 'page' || layout === 'continuous') {
        applyReadingLayout(layout)
      }
    })
  })

  applyReadingLayout(readingLayout)

  if (pdfMenu) {
    const viewer = container.closest('.library-viewer')
    viewer?.addEventListener('click', event => {
      if (!pdfMenu.contains(event.target as Node)) {
        pdfMenu.open = false
      }
    })
    viewer?.addEventListener('keydown', event => {
      if ((event as KeyboardEvent).key === 'Escape' && pdfMenu.open) {
        pdfMenu.open = false
      }
    })
  }

  try {
    const pdf = await pdfjsLib.getDocument({
      data: new Uint8Array(await blob.arrayBuffer()),
    }).promise

    let zoom = 1
    let rendering = false
    let saveTimer: ReturnType<typeof setTimeout> | undefined

    const savedProgress = await getReadingProgress(resourceUuid)

    let currentPosition = savedProgress?.kind === 'pdf'
      ? {
          kind: 'pdf' as const,
          page: Math.min(pdf.numPages, Math.max(1, savedProgress.page)),
          pageOffset: Math.min(1, Math.max(0, savedProgress.pageOffset)),
        }
      : { kind: 'pdf' as const, page: 1, pageOffset: 0 }

    pageCount.textContent = `${pdf.numPages} pages`

    const capturePosition = () => {
      const pages = Array.from(
        pagesContainer.querySelectorAll<HTMLElement>('.library-pdf-page'),
      )

      if (!pages.length) return currentPosition

      const containerTop = pagesContainer.getBoundingClientRect().top
      const scrollTop = pagesContainer.scrollTop
      let pageIndex = 0

      for (let index = 0; index < pages.length; index++) {
        const pageTop =
          pages[index].getBoundingClientRect().top - containerTop + scrollTop

        if (pageTop <= scrollTop + 1) {
          pageIndex = index
        } else {
          break
        }
      }

      const page = pages[pageIndex]
      const pageTop =
        page.getBoundingClientRect().top - containerTop + scrollTop

      return {
        kind: 'pdf' as const,
        page: pageIndex + 1,
        pageOffset: page.offsetHeight > 0
          ? Math.min(1, Math.max(0, (scrollTop - pageTop) / page.offsetHeight))
          : 0,
      }
    }

    const flushPosition = () => {
      currentPosition = capturePosition()

      if (saveTimer !== undefined) {
        clearTimeout(saveTimer)
        saveTimer = undefined
      }

      void saveReadingProgress(resourceUuid, currentPosition)
    }

    activePdfProgressFlush = flushPosition

    const restorePosition = () => {
      const pages = pagesContainer.querySelectorAll<HTMLElement>('.library-pdf-page')
      const page = pages[currentPosition.page - 1]

      if (!page) {
        pagesContainer.scrollTop = 0
        return
      }

      pagesContainer.scrollTop =
        page.offsetTop + currentPosition.pageOffset * page.offsetHeight
    }

    pagesContainer.addEventListener('scroll', () => {
      currentPosition = capturePosition()

      if (saveTimer !== undefined) clearTimeout(saveTimer)

      saveTimer = setTimeout(() => {
        void saveReadingProgress(resourceUuid, currentPosition)
      }, 300)
    }, { passive: true })

    const renderPages = async () => {
      if (rendering) return

      if (pagesContainer.children.length) {
        currentPosition = capturePosition()
      }

      rendering = true
      pagesContainer.replaceChildren()

      try {
        const availableWidth = Math.max(320, pagesContainer.clientWidth - 48)
        const pixelRatio = Math.min(window.devicePixelRatio || 1, 2)

        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
          const page = await pdf.getPage(pageNumber)
          const originalViewport = page.getViewport({ scale: 1 })
          const scale = Math.min(
            3,
            Math.max(0.5, (availableWidth / originalViewport.width) * zoom),
          )
          const viewport = page.getViewport({ scale })

          const canvas = document.createElement('canvas')
          const context = canvas.getContext('2d')
          if (!context) continue

          canvas.width = Math.floor(viewport.width * pixelRatio)
          canvas.height = Math.floor(viewport.height * pixelRatio)
          canvas.style.width = `${viewport.width}px`
          canvas.style.height = `${viewport.height}px`

          const pageElement = document.createElement('div')
          pageElement.className = 'library-pdf-page'
          pageElement.append(canvas)
          pagesContainer.append(pageElement)

          await page.render({
            canvas,
            canvasContext: context,
            viewport,
            transform: pixelRatio === 1
              ? undefined
              : [pixelRatio, 0, 0, pixelRatio, 0, 0],
          }).promise
        }

        restorePosition()
      } finally {
        rendering = false
      }
    }

    container.querySelector('[data-pdf-zoom-out]')?.addEventListener('click', () => {
      zoom = Math.max(0.5, zoom / 1.2)
      void renderPages()
    })

    container.querySelector('[data-pdf-zoom-in]')?.addEventListener('click', () => {
      zoom = Math.min(3, zoom * 1.2)
      void renderPages()
    })

    container.querySelector('[data-pdf-fit]')?.addEventListener('click', () => {
      zoom = 1
      void renderPages()
    })

    await renderPages()
  } catch (error) {
    console.error('Unable to render PDF:', error)
    pageCount.textContent = 'Unable to display this PDF'
    pagesContainer.textContent = 'The document could not be opened. Please try importing it again.'
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] ?? character)
}

function breadcrumb(selection: LibrarySelection): string {
  const parts = [
    '<button type="button" data-library-home>Library</button>',
  ]

  if (selection.level !== 'subjects') {
    parts.push(`<span>›</span><button type="button" data-library-subject="${selection.subject.uuid}">${escapeHtml(selection.subject.title)}</button>`)
  }

  if (
    selection.level === 'topics' ||
    selection.level === 'resources' ||
    selection.level === 'system-resources'
  ) {
    parts.push(`<span>›</span><button type="button" data-library-system="${selection.system.uuid}">${escapeHtml(selection.system.title)}</button>`)
  }

  if (selection.level === 'topics' || selection.level === 'resources') {
    for (const topic of selection.topicPath ?? []) {
      parts.push(`<span>›</span><span>${escapeHtml(topic.title)}</span>`)
    }
  }

  return parts.join('')
}

function pageHeading(selection: LibrarySelection): { title: string; subtitle: string } {
  switch (selection.level) {
    case 'subjects':
      return { title: 'Your library.', subtitle: 'Choose a subject to explore its learning resources.' }
    case 'systems':
      return { title: selection.subject.title, subtitle: 'Choose a system to continue.' }
    case 'topics': {
      const currentTopic = selection.topicPath?.[selection.topicPath.length - 1]
      return {
        title: currentTopic?.title ?? selection.system.title,
        subtitle: currentTopic
          ? 'Explore its subtopics and learning resources.'
          : 'Explore the topics in this system.',
      }
    }
    case 'resources':
      return { title: selection.topic.title, subtitle: 'Learning resources for this topic.' }
    case 'system-resources':
      return { title: selection.system.title, subtitle: 'Learning resources for this system.' }
  }
}


function prepareDesktopLesson(html: string, resourceUuid: string, preferences: ReadingPreferences): string {
  const desktopStyles = `
<style>
@media (min-width: 761px) {
  body {
    padding: 0 !important;
  }

  .app {
    width: 100%;
    max-width: 900px !important;
    min-height: 100vh;
    margin: 0 auto;
    border-radius: 0;
  }

  .top {
    padding: 20px 32px 14px;
  }

  .main {
    padding: 30px clamp(28px, 4vw, 48px) 24px;
  }

  .bottom {
    padding: 15px 32px 20px;
  }

  .title {
    font-size: 34px;
  }

  .subtitle {
    font-size: 15px;
  }

  .hero {
    padding: 27px;
  }

  .hero h2 {
    font-size: 28px;
    max-width: 440px;
  }

  .hero p {
    font-size: 14px;
    max-width: 520px;
  }

  .card {
    padding: 19px;
  }

  .card h3 {
    font-size: 17px;
  }

  .card p,
  .card ul {
    font-size: 14px;
    line-height: 1.7;
  }

  .question {
    padding: 20px;
  }

  .question h3 {
    font-size: 18px;
  }

  .choice {
    font-size: 14px;
    padding: 14px 15px;
  }

  .callout {
    font-size: 13.5px;
    line-height: 1.7;
  }

  .step p,
  .pts {
    font-size: 13.5px;
    line-height: 1.7;
  }

  .flashcard h3 {
    font-size: 19px;
  }

  .flashcard p {
    font-size: 13.5px;
  }

  .flowbox {
    font-size: 13px;
  }

  .table {
    font-size: 12.5px;
  }
}
</style>`

  const readingProgressScript = `
<script>
(() => {
  const resourceUuid = ${JSON.stringify(resourceUuid)}
  let saveTimer
  let pendingScrollTop = 0

  const sendProgress = (scrollTop) => {
    window.parent.postMessage({
      type: 'clinical-crumbs-reading-scroll',
      resourceUuid,
      scrollTop,
    }, '*')
  }

  let restoreTarget = null
  let restoreUntil = 0
  let userMoved = false
  let stateReady = false
  let stateApplied = false
  let restoringState = false
  let stateTimer

  for (const name of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(name, () => { userMoved = true }, { capture: true, passive: true })
  }

  const scrollRoot = () => document.scrollingElement || document.documentElement

  // The page's main scroller: the page itself, or the tallest scrollable element
  // when the lesson scrolls inside a container. Small scrollable boxes (tables,
  // menus) are never the main scroller.
  const findMainScroller = () => {
    const root = scrollRoot()
    let best = null
    let bestHeight = root.scrollHeight > root.clientHeight + 1 ? root.scrollHeight : 0
    for (const element of document.querySelectorAll('body, body *')) {
      if (element === root) continue
      if (element.scrollHeight <= element.clientHeight + 1) continue
      if (!/auto|scroll/.test(getComputedStyle(element).overflowY)) continue
      if (element.scrollHeight > bestHeight) {
        best = element
        bestHeight = element.scrollHeight
      }
    }
    return best
  }

  const readScroll = () => {
    const main = findMainScroller()
    if (main) return main.scrollTop
    return Math.max(
      window.scrollY || 0,
      scrollRoot().scrollTop || 0,
      document.body ? document.body.scrollTop || 0 : 0,
    )
  }

  // Lessons are made of screens, questions and flashcards.
  const readLessonState = () => {
    const screens = Array.from(document.querySelectorAll('.screen'))
    if (screens.length === 0) return null
    const active = screens.findIndex(screen => screen.classList.contains('active'))
    const answers = {}
    Array.from(document.querySelectorAll('.question')).forEach((question, index) => {
      if (!question.dataset.answered) return
      const choices = Array.from(question.querySelectorAll('.choice'))
      let chosen = choices.findIndex(choice => choice.classList.contains('incorrect'))
      if (chosen < 0) chosen = choices.findIndex(choice => choice.classList.contains('correct'))
      if (chosen >= 0) answers[String(index)] = chosen
    })
    const flipped = []
    Array.from(document.querySelectorAll('.flashcard')).forEach((card, index) => {
      if (card.dataset.flip === '1') flipped.push(index)
    })
    return { screen: Math.max(0, active), answers, flipped }
  }

  const sendState = () => {
    if (!stateReady || restoringState) return
    const state = readLessonState()
    if (!state) return
    window.parent.postMessage({ type: 'clinical-crumbs-lesson-state', resourceUuid, state }, '*')
  }

  const scheduleState = () => {
    if (stateTimer !== undefined) clearTimeout(stateTimer)
    stateTimer = setTimeout(() => {
      stateTimer = undefined
      sendState()
    }, 200)
  }

  // If the app never sends a restore message, start saving anyway after a while.
  setTimeout(() => { stateReady = true }, 4000)

  const applyLessonState = (state) => {
    restoringState = true
    try {
      if (state && typeof state === 'object') {
        if (Number.isInteger(state.screen)) {
          if (typeof window.goTo === 'function') window.goTo(state.screen)
          else {
            const dot = document.querySelectorAll('.dot')[state.screen]
            if (dot) dot.click()
          }
        }
        const questions = Array.from(document.querySelectorAll('.question'))
        for (const key of Object.keys(state.answers || {})) {
          const question = questions[Number(key)]
          const choice = question && question.querySelectorAll('.choice')[Number(state.answers[key])]
          if (choice && !question.dataset.answered) choice.click()
        }
        const cards = Array.from(document.querySelectorAll('.flashcard'))
        for (const index of state.flipped || []) {
          const card = cards[Number(index)]
          if (card && card.dataset.flip !== '1') card.click()
        }
      }
    } catch (error) {
      console.warn('Could not restore the lesson screen', error)
    }
    setTimeout(() => {
      restoringState = false
      stateReady = true
    }, 600)
  }

  const sendCurrent = () => {
    const value = readScroll()
    // While the saved position is still being restored a short page can briefly
    // report a smaller number. Never save that over the real position.
    if (restoreTarget !== null && !userMoved && Date.now() < restoreUntil && value < restoreTarget - 5) return
    pendingScrollTop = value
    sendProgress(value)
  }

  const handleScroll = () => {
    if (saveTimer !== undefined) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      sendCurrent()
    }, 250)
  }

  const flushProgress = () => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
      saveTimer = undefined
    }
    if (stateTimer !== undefined) {
      clearTimeout(stateTimer)
      stateTimer = undefined
    }
    sendCurrent()
    sendState()
  }

  document.addEventListener('click', scheduleState, true)
  document.addEventListener('keyup', scheduleState, true)

  window.addEventListener('pagehide', flushProgress)
  window.addEventListener('beforeunload', flushProgress)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushProgress()
  })

  window.addEventListener('message', event => {
    if (event.data?.type === 'clinical-crumbs-reading-flush') {
      flushProgress()
      window.parent.postMessage({ type: 'clinical-crumbs-reading-flushed' }, '*')
    }
  })

  window.addEventListener('scroll', handleScroll, { passive: true })
  document.addEventListener('scroll', handleScroll, {
    passive: true,
    capture: true,
  })

  const restoreProgress = (scrollTop) => {
    window.scrollTo(0, scrollTop)
    const main = findMainScroller()
    if (main) main.scrollTop = scrollTop
  }

  window.addEventListener('message', event => {
    if (event.data?.type !== 'clinical-crumbs-reading-restore') return

    if (!stateApplied) {
      stateApplied = true
      applyLessonState(event.data.state)
    }

    const scrollTop = Number(event.data.scrollTop)
    if (!Number.isFinite(scrollTop) || scrollTop < 0) return

    restoreTarget = scrollTop
    userMoved = false
    restoreUntil = Date.now() + 3500

    restoreProgress(scrollTop)
    requestAnimationFrame(() => restoreProgress(scrollTop))
    for (const delay of [150, 500, 1500, 3000]) {
      setTimeout(() => restoreProgress(scrollTop), delay)
    }
  })
})()
</script>`
  const readingPreferencesScript = `
<script>
(() => {
  const initialPreferences = ${JSON.stringify(preferences)}
  const originalFontSizes = new WeakMap()

  const scaleFontSize = (value, scale) => value.replace(
    /(-?(?:\\d+\\.?\\d*|\\.\\d+))(px|rem|em|vw|vh|vmin|vmax|pt|pc|in|cm|mm|q)\\b/gi,
    (_match, amount, unit) => {
      const scaled = Number(amount) * scale
      return Number(scaled.toFixed(4)).toString() + unit
    }
  )

  const applyFontScaleToStyle = (style, scale) => {
    const current = style.getPropertyValue('font-size')
    if (!current) return

    let original = originalFontSizes.get(style)
    if (!original) {
      original = {
        value: current,
        priority: style.getPropertyPriority('font-size'),
      }
      originalFontSizes.set(style, original)
    }

    style.setProperty(
      'font-size',
      scaleFontSize(original.value, scale),
      original.priority
    )
  }

  const applyFontScaleToRules = (rules, scale) => {
    for (const rule of Array.from(rules)) {
      if (rule.style) applyFontScaleToStyle(rule.style, scale)
      if (rule.cssRules) applyFontScaleToRules(rule.cssRules, scale)
    }
  }

  const applyPreferences = (preferences) => {
    const requestedScale = Number(preferences.fontScale)
    const boundedScale = Number.isFinite(requestedScale)
      ? Math.min(140, Math.max(80, requestedScale))
      : 100
    const scale = Math.round(boundedScale / 5) / 20

    for (const sheet of Array.from(document.styleSheets)) {
      try {
        if (sheet.cssRules) applyFontScaleToRules(sheet.cssRules, scale)
      } catch {
        // Ignore stylesheets that the browser does not allow us to inspect.
      }
    }

    for (const element of Array.from(document.querySelectorAll('[style]'))) {
      applyFontScaleToStyle(element.style, scale)
    }

    const spacings = { compact: '1.5', comfortable: '1.7', relaxed: '1.9' }
    const spacing = spacings[preferences.lineSpacing] || spacings.comfortable
    let style = document.getElementById('clinical-crumbs-reading-preferences')

    if (!style) {
      style = document.createElement('style')
      style.id = 'clinical-crumbs-reading-preferences'
      document.head.append(style)
    }

    style.textContent =
      '.card p, .card ul, .card ol, .callout, .step p, .pts, ' +
      '.choice, .hero p, .subtitle, .table, .flowbox {' +
      'line-height: ' + spacing + ' !important;}'
  }

  applyPreferences(initialPreferences)

  window.addEventListener('message', event => {
    if (event.source !== window.parent) return
    const message = event.data
    if (message?.type !== 'clinical-crumbs-reading-preferences') return
    applyPreferences(message.preferences || {})
  })
})()
</script>`

  const highlightDisplayScript = `
<script>
(() => {
  const resourceUuid = ${JSON.stringify(resourceUuid)}

  function collectTextNodes() {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          const parent = node.parentElement
          if (!parent || !node.nodeValue) return NodeFilter.FILTER_REJECT

          if (parent.closest(
            'script, style, noscript, textarea, input, select, option, ' +
            '[data-clinical-crumbs-highlight-ui]'
          )) {
            return NodeFilter.FILTER_REJECT
          }

          return NodeFilter.FILTER_ACCEPT
        },
      }
    )

    const nodes = []
    let node
    while ((node = walker.nextNode())) nodes.push(node)
    return nodes
  }

  function locateHighlight(highlight, nodes) {
    const quote = highlight.quote
    const text = nodes.map(node => node.nodeValue || '').join('')
    const start = Number(highlight.startOffset)
    const end = Number(highlight.endOffset)

    if (
      Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      start >= 0 &&
      end > start &&
      text.slice(start, end) === quote
    ) {
      return start
    }

    let candidate = text.indexOf(quote)
    while (candidate !== -1) {
      const prefix = text.slice(
        Math.max(0, candidate - highlight.prefix.length),
        candidate
      )
      const suffix = text.slice(
        candidate + quote.length,
        candidate + quote.length + highlight.suffix.length
      )

      if (
        (!highlight.prefix || prefix.endsWith(highlight.prefix)) &&
        (!highlight.suffix || suffix.startsWith(highlight.suffix))
      ) {
        return candidate
      }

      candidate = text.indexOf(quote, candidate + 1)
    }

    return -1
  }

  function applyHighlight(highlight) {
    const nodes = collectTextNodes()
    const start = locateHighlight(highlight, nodes)
    if (start < 0) return

    const end = start + highlight.quote.length
    let position = 0

    for (const node of nodes) {
      const value = node.nodeValue || ''
      const nodeStart = position
      const nodeEnd = position + value.length
      position = nodeEnd

      const overlapStart = Math.max(start, nodeStart)
      const overlapEnd = Math.min(end, nodeEnd)
      if (overlapStart >= overlapEnd || !node.parentNode) continue

      const localStart = overlapStart - nodeStart
      const localEnd = overlapEnd - nodeStart

      let selected = node
      if (localStart > 0) selected = selected.splitText(localStart)
      if (localEnd - localStart < selected.length) {
        selected.splitText(localEnd - localStart)
      }

      const mark = document.createElement('mark')
      mark.dataset.clinicalCrumbsHighlight = highlight.id
      mark.style.backgroundColor = highlight.color
      mark.style.color = 'inherit'
      mark.style.borderRadius = '2px'
      mark.style.padding = '0'
      selected.parentNode?.insertBefore(mark, selected)
      mark.append(selected)
    }
  }

  function renderHighlights(highlights) {
    document.querySelectorAll('[data-clinical-crumbs-highlight]')
      .forEach(mark => {
        mark.replaceWith(document.createTextNode(mark.textContent || ''))
      })

    const ordered = [...highlights].sort(
      (a, b) => a.startOffset - b.startOffset
    )

    for (const highlight of ordered) {
      if (
        highlight.resourceUuid !== resourceUuid ||
        typeof highlight.id !== 'string' ||
        typeof highlight.quote !== 'string' ||
        !highlight.quote ||
        typeof highlight.color !== 'string' ||
        !/^#[0-9a-fA-F]{6}$/.test(highlight.color)
      ) continue

      applyHighlight(highlight)
    }
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent) return

    const message = event.data
    if (
      message?.type !== 'clinical-crumbs-highlights-list' ||
      message.resourceUuid !== resourceUuid ||
      !Array.isArray(message.highlights)
    ) return

    renderHighlights(message.highlights)
  })

  window.parent.postMessage({
    type: 'clinical-crumbs-highlights-request',
    resourceUuid,
  }, '*')
})()
</script>`

  const highlightInteractionScript = `
<script>
(() => {
  const narrowViewport = window.matchMedia('(max-width: 760px)').matches
  console.info('[CC highlight] Interaction script started', {
    viewportWidth: window.innerWidth,
    narrowViewport,
  })
  if (narrowViewport) return

  let annotationsEnabled = false
  let activeColor = '#F6D32D'
  let removeToolbar = null

  function collectTextNodes() {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          const parent = node.parentElement
          if (!parent || !node.nodeValue) return NodeFilter.FILTER_REJECT
          if (parent.closest(
            'script, style, noscript, textarea, input, select, option, ' +
            '[data-clinical-crumbs-highlight-ui]'
          )) return NodeFilter.FILTER_REJECT
          return NodeFilter.FILTER_ACCEPT
        },
      }
    )

    const nodes = []
    let node
    while ((node = walker.nextNode())) nodes.push(node)
    return nodes
  }

  function offsetForBoundary(container, offset, nodes) {
    const boundary = document.createRange()
    boundary.setStart(container, offset)
    boundary.collapse(true)

    let total = 0

    for (const node of nodes) {
      const length = (node.nodeValue || '').length
      const startPosition = boundary.comparePoint(node, 0)
      const endPosition = boundary.comparePoint(node, length)

      // This text node begins at or after the selection boundary.
      if (startPosition >= 0) return total

      // This entire text node is before or ends at the boundary.
      if (endPosition <= 0) {
        total += length
        continue
      }

      // The boundary falls inside this text node.
      if (container === node) return total + offset

      return total
    }

    return total
  }

  function closeRemoveToolbar() {
    removeToolbar?.remove()
    removeToolbar = null
  }

  function createRemoveButton(mark) {
    closeRemoveToolbar()

    removeToolbar = document.createElement('div')
    removeToolbar.dataset.clinicalCrumbsHighlightUi = 'true'
    removeToolbar.style.cssText =
      'position:fixed;z-index:2147483647;padding:8px;background:#fff;' +
      'border:1px solid #d5d9e0;border-radius:8px;' +
      'box-shadow:0 4px 18px rgba(0,0,0,.18);'

    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Remove highlight'
    button.style.cssText =
      'border:1px solid #d5d9e0;border-radius:6px;background:#fff;' +
      'color:#243B6B;padding:6px 9px;font:13px sans-serif;cursor:pointer;'

    button.addEventListener('click', () => {
      window.parent.postMessage({
        type: 'clinical-crumbs-highlight-delete',
        resourceUuid: ${JSON.stringify(resourceUuid)},
        highlightId: mark.dataset.clinicalCrumbsHighlight,
      }, '*')
      closeRemoveToolbar()
    })

    removeToolbar.append(button)
    document.body.append(removeToolbar)

    const rect = mark.getBoundingClientRect()
    removeToolbar.style.left =
      Math.max(10, Math.min(rect.left, window.innerWidth - removeToolbar.offsetWidth - 10)) + 'px'
    removeToolbar.style.top =
      Math.max(10, Math.min(rect.bottom + 6, window.innerHeight - removeToolbar.offsetHeight - 10)) + 'px'
  }

  function handleSelection() {
    const selection = window.getSelection()
    console.info('[CC highlight] Selection handler ran', {
      annotationsEnabled,
      activeColor,
      selectedText: selection?.toString(),
      isCollapsed: selection?.isCollapsed,
    })

    if (!annotationsEnabled) return
    if (!selection || selection.isCollapsed || !selection.toString()) return

    const range = selection.getRangeAt(0)

    if (
      range.commonAncestorContainer.parentElement?.closest(
        '[data-clinical-crumbs-highlight-ui]'
      )
    ) return

    if (
      Array.from(document.querySelectorAll('[data-clinical-crumbs-highlight]'))
        .some(mark => range.intersectsNode(mark))
    ) return

    const nodes = collectTextNodes()
    const text = nodes.map(node => node.nodeValue || '').join('')
    const startOffset = offsetForBoundary(range.startContainer, range.startOffset, nodes)
    const endOffset = offsetForBoundary(range.endContainer, range.endOffset, nodes)
    const quote = text.slice(startOffset, endOffset)

    if (!quote || endOffset <= startOffset || endOffset - startOffset !== quote.length) {
      return
    }

    window.parent.postMessage({
      type: 'clinical-crumbs-highlight-create',
      resourceUuid: ${JSON.stringify(resourceUuid)},
      highlight: {
        quote,
        prefix: text.slice(Math.max(0, startOffset - 100), startOffset),
        suffix: text.slice(endOffset, endOffset + 100),
        startOffset,
        endOffset,
        color: activeColor,
      },
    }, '*')

    window.getSelection()?.removeAllRanges()
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent) return

    const message = event.data
    if (
      message?.type !== 'clinical-crumbs-annotations-settings' ||
      message.resourceUuid !== ${JSON.stringify(resourceUuid)}
    ) return

    annotationsEnabled = message.enabled === true
    console.info('[CC highlight] Iframe received annotation settings', {
      enabled: annotationsEnabled,
      color: message.color,
    })

    if (
      typeof message.color === 'string' &&
      /^#[0-9a-fA-F]{6}$/.test(message.color)
    ) {
      activeColor = message.color
    }
  })

  let selectionTimer = null

  function scheduleSelection() {
    if (selectionTimer !== null) {
      window.clearTimeout(selectionTimer)
    }

    selectionTimer = window.setTimeout(() => {
      selectionTimer = null
      handleSelection()
    }, 100)
  }

  // Process the selection only after the user releases the pointer.
  document.addEventListener('pointerup', scheduleSelection)
  document.addEventListener('mouseup', scheduleSelection)

  document.addEventListener('keyup', event => {
    if (event.shiftKey || event.key.startsWith('Arrow')) {
      scheduleSelection()
    }
  })

  document.addEventListener('click', event => {
    window.parent.postMessage({
      type: 'clinical-crumbs-annotation-dismiss',
      resourceUuid: ${JSON.stringify(resourceUuid)},
    }, '*')

    const mark = event.target instanceof Element
      ? event.target.closest('[data-clinical-crumbs-highlight]')
      : null

    if (!mark || !mark.dataset.clinicalCrumbsHighlight) {
      if (removeToolbar && !removeToolbar.contains(event.target)) {
        closeRemoveToolbar()
      }
      return
    }

    createRemoveButton(mark)
  })
})()
</script>`


  const keyboardNavigation = `
<script>
(() => {
  let curZoom = 1

  window.addEventListener('message', event => {
    const message = event.data

    if (message?.type !== 'clinical-crumbs-lesson-zoom') return

    const percent = Number(message.percent)
    if (!Number.isFinite(percent)) return

    const zoom = Math.min(200, Math.max(50, percent)) / 100
    const lesson = document.querySelector('.app') || document.body

    lesson.style.zoom = String(zoom)
    curZoom = zoom
  })

  // Two-finger pinch to zoom. The parent page stores the result and keeps it in step
  // with the zoom controls; one finger still scrolls and taps as normal.
  ;(() => {
    let pinch = null
    let raf = 0

    const distance = touches => {
      const dx = touches[0].clientX - touches[1].clientX
      const dy = touches[0].clientY - touches[1].clientY
      return Math.sqrt(dx * dx + dy * dy)
    }

    const findScroller = () => {
      const root = document.scrollingElement || document.documentElement
      if (root.scrollHeight > root.clientHeight + 2) return root
      let best = root
      let bestHeight = 0
      const candidates = document.body ? document.body.querySelectorAll('*') : []
      for (let i = 0; i < candidates.length && i < 400; i += 1) {
        const el = candidates[i]
        if (!(el instanceof HTMLElement)) continue
        if (el.scrollHeight <= el.clientHeight + 2 || el.clientHeight < bestHeight) continue
        const overflowY = getComputedStyle(el).overflowY
        if (overflowY === 'auto' || overflowY === 'scroll') {
          best = el
          bestHeight = el.clientHeight
        }
      }
      return best
    }

    const apply = (p, zoom) => {
      const lesson = document.querySelector('.app') || document.body
      lesson.style.zoom = String(zoom)
      curZoom = zoom
      // Keep the text under the fingers where it was: text reflows when zoomed, so anchor
      // on the element under the pinch centre instead of assuming linear scaling.
      if (p.anchorEl && p.anchorEl.isConnected) {
        const rect = p.anchorEl.getBoundingClientRect()
        const targetTop = p.centerY - p.anchorFraction * rect.height
        p.scroller.scrollTop += rect.top - targetTop
      } else {
        p.scroller.scrollTop = p.anchorY * zoom - p.centerY
      }
    }

    document.addEventListener('touchstart', event => {
      if (event.touches.length !== 2) return
      const scroller = findScroller()
      const centerY = (event.touches[0].clientY + event.touches[1].clientY) / 2
      const centerX = (event.touches[0].clientX + event.touches[1].clientX) / 2
      let anchorEl = document.elementFromPoint(centerX, centerY)
      if (anchorEl === document.documentElement || anchorEl === document.body) anchorEl = null
      const anchorRect = anchorEl ? anchorEl.getBoundingClientRect() : null
      const anchorFraction = anchorRect && anchorRect.height > 0
        ? Math.min(1, Math.max(0, (centerY - anchorRect.top) / anchorRect.height))
        : 0
      pinch = {
        anchorEl,
        anchorFraction,
        startDistance: distance(event.touches) || 1,
        startZoom: curZoom,
        scroller,
        centerY,
        anchorY: (scroller.scrollTop + centerY) / curZoom,
        zoom: curZoom,
      }
      event.preventDefault()
    }, { passive: false })

    document.addEventListener('touchmove', event => {
      if (!pinch) return
      event.preventDefault()
      if (event.touches.length < 2) return
      let zoom = pinch.startZoom * (distance(event.touches) / pinch.startDistance)
      zoom = Math.min(2, Math.max(0.5, zoom))
      if (Math.abs(zoom - 1) < 0.04) zoom = 1
      pinch.zoom = zoom
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0
          if (pinch) apply(pinch, pinch.zoom)
        })
      }
    }, { passive: false })

    const finish = event => {
      if (!pinch) return
      if (event.touches.length > 0) {
        event.preventDefault() // keep the remaining finger from scrolling
        return
      }
      const done = pinch
      pinch = null
      if (raf) { cancelAnimationFrame(raf); raf = 0 }
      apply(done, done.zoom)
      window.parent.postMessage({
        type: 'clinical-crumbs-lesson-pinch',
        percent: Math.round(done.zoom * 100),
      }, '*')
    }

    document.addEventListener('touchend', finish, { passive: false })
    document.addEventListener('touchcancel', finish, { passive: false })
  })()

  function isEditing(target) {
    return target instanceof HTMLElement && (
      target.isContentEditable ||
      target.matches('input, textarea, select, [contenteditable="true"]')
    )
  }

  function findLessonButton(direction) {
    const button = document.querySelector(
      direction === 'next' ? '#next' : '#prev'
    )

    if (!(button instanceof HTMLButtonElement)) return null
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') {
      return null
    }

    return button
  }

  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || isEditing(event.target)) {
      return
    }

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const button = findLessonButton(event.key === 'ArrowRight' ? 'next' : 'previous')
      if (button) {
        event.preventDefault()
        button.click()
      }
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      window.parent.postMessage({ type: 'clinical-crumbs-lesson-back' }, '*')
    }
  })
})()
</script>`

  return html.replace(
    /<\/head>/i,
    `${desktopStyles}${readingProgressScript}${readingPreferencesScript}${highlightDisplayScript}${highlightInteractionScript}${keyboardNavigation}</head>`,
  )
}


async function importLibraryResourceFile(
  file: File,
  parentUuid: string,
  container: HTMLElement,
): Promise<void> {
  if (!isAdminBuild) {
    throw new Error('Resource importing is available only in administrator builds.')
  }

  const db = await databasePromise
  const parent = await db.get('taxonomy_nodes', parentUuid)

  if (!parent || !['topic', 'system'].includes(parent.nodeType)) {
    throw new Error('The selected library destination is invalid or no longer exists.')
  }

  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  const originalBytes = await file.arrayBuffer()
  const bytes = new Uint8Array(originalBytes)

  if (!bytes.length) throw new Error('The selected file is empty.')

  let format: LibraryResource['format']
  let content: Blob | string

  if (extension === 'pdf') {
    if (
      bytes.length < 5 ||
      bytes[0] !== 0x25 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x44 ||
      bytes[3] !== 0x46 ||
      bytes[4] !== 0x2d
    ) {
      throw new Error('The selected file is not a valid PDF.')
    }

    format = 'pdf'
    content = new Blob([originalBytes], { type: 'application/pdf' })
  } else if (extension === 'html' || extension === 'htm') {
    const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes)

    if (!/<html[\s>]/i.test(html) || !/<\/html\s*>/i.test(html)) {
      throw new Error('The HTML file must contain a complete HTML document.')
    }

    format = 'htmlLesson'
    content = html
  } else if (extension === 'zip') {
    const archive = await JSZip.loadAsync(originalBytes, { checkCRC32: true })
    const names = Object.keys(archive.files)

    for (const name of names) {
      if (
        name.startsWith('/') ||
        name.includes('\\') ||
        /^[A-Za-z]:/.test(name) ||
        name.split('/').some(part => part === '.' || part === '..')
      ) {
        throw new Error('The ZIP contains an invalid file path.')
      }
    }

    const htmlPath = archive.file('index.html')
      ? 'index.html'
      : archive.file('preview/index.html')
        ? 'preview/index.html'
        : null

    if (!htmlPath) {
      throw new Error(
        'The HTML lesson ZIP must contain index.html or preview/index.html.',
      )
    }

    let html = await archive.file(htmlPath)!.async('string')

    if (!/<html[\s>]/i.test(html) || !/<\/html\s*>/i.test(html)) {
      throw new Error('The ZIP HTML entry must contain a complete HTML document.')
    }

    const basePath = htmlPath.includes('/')
      ? htmlPath.substring(0, htmlPath.lastIndexOf('/') + 1)
      : ''

    const resolveAsset = async (
      reference: string,
      assetBasePath = basePath,
    ): Promise<string> => {
      const trimmed = reference.trim()
      if (
        !trimmed ||
        trimmed.startsWith('#') ||
        /^(data:|blob:|https?:|mailto:|tel:|javascript:)/i.test(trimmed)
      ) {
        return reference
      }

      const resolved = new URL(
        trimmed,
        `https://clinical-crumbs.invalid/${assetBasePath}`,
      )

      if (resolved.origin !== 'https://clinical-crumbs.invalid') {
        return reference
      }

      const assetPath = decodeURIComponent(resolved.pathname).replace(/^\/+/, '')
      const asset = archive.file(assetPath)

      if (!asset) {
        throw new Error(`The HTML lesson references a missing asset: ${assetPath}`)
      }

      const mimeTypes: Record<string, string> = {
        css: 'text/css',
        js: 'text/javascript',
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        webp: 'image/webp',
        gif: 'image/gif',
        svg: 'image/svg+xml',
        woff: 'font/woff',
        woff2: 'font/woff2',
        ttf: 'font/ttf',
        mp3: 'audio/mpeg',
        mp4: 'video/mp4',
      }
      const assetExtension = assetPath.split('.').pop()?.toLowerCase() ?? ''
      const mime = mimeTypes[assetExtension] ?? 'application/octet-stream'
      return `data:${mime};base64,${await asset.async('base64')}`
    }

    const document = new DOMParser().parseFromString(html, 'text/html')

    for (const element of Array.from(
      document.querySelectorAll('img[src], source[src], video[poster], audio[src], script[src]'),
    )) {
      for (const attribute of ['src', 'poster']) {
        const value = element.getAttribute(attribute)
        if (value) element.setAttribute(attribute, await resolveAsset(value))
      }
    }

    for (const link of Array.from(
      document.querySelectorAll('link[rel~="stylesheet"][href]'),
    )) {
      const href = link.getAttribute('href')
      if (!href) continue

      const resolved = await resolveAsset(href)
      if (resolved.startsWith('data:')) {
        const response = await fetch(resolved)
        let css = await response.text()

        const stylesheetPath = decodeURIComponent(
          new URL(
            href,
            `https://clinical-crumbs.invalid/${basePath}`,
          ).pathname,
        ).replace(/^\/+/, '')

        const stylesheetDirectory = stylesheetPath.includes('/')
          ? stylesheetPath.substring(0, stylesheetPath.lastIndexOf('/') + 1)
          : ''

        const cssUrlPattern = /url\(\s*(['"]?)(.*?)\1\s*\)/gi
        const cssReferences: Array<{ match: string; reference: string }> = []
        let cssMatch: RegExpExecArray | null

        while ((cssMatch = cssUrlPattern.exec(css)) !== null) {
          cssReferences.push({
            match: cssMatch[0],
            reference: cssMatch[2],
          })
        }

        for (const cssReference of cssReferences) {
          const embedded = await resolveAsset(
            cssReference.reference,
            stylesheetDirectory,
          )
          css = css.replace(
            cssReference.match,
            `url("${embedded.replace(/"/g, '\\"')}")`,
          )
        }

        const style = document.createElement('style')
        style.textContent = css
        link.replaceWith(style)
      } else {
        link.setAttribute('href', resolved)
      }
    }

    html = '<!DOCTYPE html>\n' + document.documentElement.outerHTML
    format = 'htmlLesson'
    content = html
  } else {
    throw new Error('Choose a PDF, HTML, HTM or HTML lesson ZIP file.')
  }

  const contentHash = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', originalBytes)),
  ).map(value => value.toString(16).padStart(2, '0')).join('')

  const existing = await db.getAll('learning_resources') as LibraryResource[]

  for (const resource of existing) {
    if (resource.fileSizeBytes !== file.size) continue

    let existingHash = (
      resource as LibraryResource & { contentHash?: string }
    ).contentHash

    if (!existingHash) {
      const existingBytes =
        resource.content instanceof Blob
          ? await resource.content.arrayBuffer()
          : new TextEncoder().encode(resource.content)

      existingHash = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', existingBytes)),
      ).map(value => value.toString(16).padStart(2, '0')).join('')
    }

    if (existingHash === contentHash) {
      throw new Error(`This file has already been imported as "${resource.title}".`)
    }
  }

  const titleInput = window.prompt(
    'Enter a title for this learning resource:',
    file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim(),
  )

  if (titleInput === null) return

  const title = titleInput.trim()
  if (!title) throw new Error('Please enter a resource title.')

  const duplicateTitle = existing.some(
    resource =>
      resource.topicUuid === parentUuid &&
      resource.title.trim().toLocaleLowerCase() === title.toLocaleLowerCase(),
  )

  if (duplicateTitle) {
    throw new Error('A resource with that title already exists at this level.')
  }

  const resource: LibraryResource & { importedAt: string; fileSizeBytes: number; contentHash: string } = {
    uuid: crypto.randomUUID(),
    topicUuid: parentUuid,
    title,
    originalFileName: file.name,
    fileSizeBytes: file.size,
    importedAt: new Date().toISOString(),
    format,
    content,
    contentHash,
  }

  await db.put('learning_resources', resource)
  await renderLibraryPage(container)
}

export async function renderLibraryPage(container: HTMLElement): Promise<void> {
  const currentSelection = selection
  container.dataset.libraryLevel = currentSelection.level

  container.innerHTML = `
    <section class="welcome-section">
      <p class="eyebrow">CLINICAL CRUMBS · LIBRARY</p>
      <h1>Your library.</h1>
      <p class="welcome-subtitle">Loading your learning resources…</p>
    </section>
  `

  try {
    const db = await databasePromise
    const [nodes, resources] = await Promise.all([
      db.getAll('taxonomy_nodes') as Promise<LibraryNode[]>,
      db.getAll('learning_resources') as Promise<LibraryResource[]>,
    ])

    const heading = pageHeading(currentSelection)
    const adminNodeType =
      currentSelection.level === 'subjects' ? 'subject'
        : currentSelection.level === 'systems' ? 'system'
          : currentSelection.level === 'topics' || currentSelection.level === 'resources'
            ? 'topic'
            : null

    const adminActions = isAdminBuild
      ? `<div class="library-admin-toolbar" aria-label="Library administration">
          ${adminNodeType
            ? `<button type="button" class="library-admin-tool" data-admin-create-node="${adminNodeType}" aria-label="Create ${adminNodeType}" title="Create ${adminNodeType}">
                <span aria-hidden="true">＋</span><span>Create ${adminNodeType}</span>
              </button>`
            : ''}
          ${currentSelection.level === 'resources' ||
            currentSelection.level === 'system-resources' ||
            currentSelection.level === 'topics'
            ? `<div class="library-admin-import-actions">
                <label class="library-admin-tool library-admin-import" for="library-pdf-import" title="Import PDF">
                  <span aria-hidden="true">＋</span><span>Import PDF</span>
                </label>
                <input
                  id="library-pdf-import"
                  data-admin-resource-file="pdf"
                  class="library-admin-file-input"
                  type="file"
                  accept=".pdf,application/pdf"
                >
                <label class="library-admin-tool library-admin-import" for="library-lesson-import" title="Import HTML lesson">
                  <span aria-hidden="true">＋</span><span>Import lesson</span>
                </label>
                <input
                  id="library-lesson-import"
                  data-admin-resource-file="lesson"
                  class="library-admin-file-input"
                  type="file"
                  accept=".html,.htm,.zip,text/html,application/zip"
                >
              </div>`
            : ''}
          ${currentSelection.level === 'subjects'
            ? `<span class="library-admin-toolbar-spacer"></span>
              <div class="question-bank-row-menu library-admin-toolbar-actions">
                <button type="button" data-admin-import-curriculum-trigger>Import Curriculum Pack</button>
                <button type="button" data-admin-export-full-backup>Export Library</button>
              </div>
              <input data-admin-import-curriculum class="library-admin-file-input" type="file" accept=".zip,application/zip" aria-label="Select curriculum pack ZIP">`
            : ''}
        </div>`
      : ''

    let content = ''

    if (
      currentSelection.level === 'resources' ||
      currentSelection.level === 'system-resources'
    ) {
      const parentUuid = currentSelection.level === 'resources'
        ? currentSelection.topic.uuid
        : currentSelection.system.uuid

      const parentResources = resources
        .filter(resource => resource.topicUuid === parentUuid)
        .sort(compareByAddedOrder)

      content = parentResources.length
        ? `<div class="library-resource-list">${parentResources.map(resource => `
            <div class="library-resource-entry">
              <button class="library-resource-item" type="button" data-library-resource="${resource.uuid}">
                <span class="library-resource-icon">${resource.format === 'pdf' ? 'PDF' : 'HTML'}</span>
                <span class="library-resource-details">
                  <strong>${escapeHtml(resource.title)}</strong>
                  <small>${resource.format === 'pdf' ? 'PDF document' : 'Interactive lesson'}</small>
                </span>
                <span class="library-resource-arrow">›</span>
              </button>
              ${isAdminBuild
                ? `<div class="question-bank-row-menu library-admin-entry-actions">
                    <button type="button" data-admin-edit-resource="${resource.uuid}" aria-label="Rename ${escapeHtml(resource.title)}">Rename</button>
                    <button type="button" data-admin-delete-resource="${resource.uuid}" aria-label="Delete ${escapeHtml(resource.title)}">Delete</button>
                  </div>`
                : ''}
            </div>
          `).join('')}</div>`
        : `<div class="dashboard-card library-empty"><h2>No resources in this ${currentSelection.level === 'resources' ? 'topic' : 'system'} yet.</h2></div>`
    } else {
      let visibleNodes: LibraryNode[]

      if (currentSelection.level === 'subjects') {
        visibleNodes = nodes.filter(node => node.nodeType === 'subject')
      } else if (currentSelection.level === 'systems') {
        const subjectUuid = currentSelection.subject.uuid
        visibleNodes = nodes.filter(
          node => node.nodeType === 'system' && node.parentUuid === subjectUuid,
        )
      } else {
        const parentUuid = currentSelection.topicPath?.[
          (currentSelection.topicPath?.length ?? 0) - 1
        ]?.uuid ?? currentSelection.system.uuid
        visibleNodes = nodes.filter(
          node => node.nodeType === 'topic' && node.parentUuid === parentUuid,
        )
      }

      visibleNodes.sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title))

      let directSystemResources: LibraryResource[] = []
      let directResourceHeading = 'Lessons in this system'
      if (currentSelection.level === 'topics') {
        const resourceParentUuid = currentSelection.topicPath?.[
          (currentSelection.topicPath?.length ?? 0) - 1
        ]?.uuid ?? currentSelection.system.uuid
        directResourceHeading = currentSelection.topicPath?.length
          ? 'Learning resources'
          : 'Lessons in this system'
        directSystemResources = resources
          .filter(resource => resource.topicUuid === resourceParentUuid)
          .sort(compareByAddedOrder)
      }

      const resourceSection = directSystemResources.length
        ? `<section class="library-system-resources">
            <h2>${directResourceHeading}</h2>
            <div class="library-resource-list">${directSystemResources.map(resource => `
              <div class="library-resource-entry">
                <button class="library-resource-item" type="button" data-library-resource="${resource.uuid}">
                  <span class="library-resource-icon">${resource.format === 'pdf' ? 'PDF' : 'HTML'}</span>
                  <span class="library-resource-details">
                    <strong>${escapeHtml(resource.title)}</strong>
                    <small>${resource.format === 'pdf' ? 'PDF document' : 'Interactive lesson'}</small>
                  </span>
                  <span class="library-resource-arrow">›</span>
                </button>
                ${isAdminBuild
                  ? `<div class="question-bank-row-menu library-admin-entry-actions">
                    <button type="button" data-admin-edit-resource="${resource.uuid}" aria-label="Rename ${escapeHtml(resource.title)}">Rename</button>
                    <button type="button" data-admin-delete-resource="${resource.uuid}" aria-label="Delete ${escapeHtml(resource.title)}">Delete</button>
                  </div>`
                  : ''}
              </div>
            `).join('')}</div>
          </section>`
        : ''

      const nodeSection = visibleNodes.length
        ? `<div class="library-browse-grid">${visibleNodes.map(node => `
            <div class="library-browse-entry${isAdminBuild ? ' library-browse-entry-admin' : ''}">
              <button class="library-browse-item" type="button" data-library-node="${node.uuid}">
                <span class="library-browse-symbol">${currentSelection.level === 'subjects' ? '▤' : currentSelection.level === 'systems' ? '◫' : '▱'}</span>
                <span class="library-browse-title">${escapeHtml(node.title)}</span>
                <span class="library-browse-arrow">›</span>
              </button>
              ${isAdminBuild
                ? `<div class="question-bank-row-menu library-admin-entry-actions">
                    <button type="button" data-admin-edit-node="${node.uuid}" aria-label="Rename ${escapeHtml(node.title)}">Rename</button>
                    <button type="button" data-admin-delete-node="${node.uuid}" aria-label="Delete ${escapeHtml(node.title)}">Delete</button>
                  </div>`
                : ''}
            </div>
          `).join('')}</div>`
        : currentSelection.level === 'topics' && directSystemResources.length
          ? ''
          : '<div class="dashboard-card library-empty"><h2>Nothing here yet.</h2><p>There are no entries at this level.</p></div>'

      content = `${resourceSection}${nodeSection}`
    }

    container.innerHTML = `
      <section class="welcome-section">
        <p class="eyebrow">CLINICAL CRUMBS · LIBRARY</p>
        <h1>${escapeHtml(heading.title)}</h1>
        <p class="welcome-subtitle">${escapeHtml(heading.subtitle)}</p>
      </section>
      <nav class="library-breadcrumbs" aria-label="Library location">${breadcrumb(selection)}</nav>
      ${adminActions}
      ${content}
    `

    if (isAdminBuild) {
      const importInputs = container.querySelectorAll<HTMLInputElement>(
        '[data-admin-resource-file]',
      )

      importInputs.forEach(importInput => {
        importInput.addEventListener('change', async () => {
          const file = importInput.files?.[0]
          if (!file) return

          const importKind = importInput.dataset.adminResourceFile
          const extension = file.name.split('.').pop()?.toLowerCase()
          const validFile = importKind === 'pdf'
            ? extension === 'pdf'
            : ['html', 'htm', 'zip'].includes(extension ?? '')

          try {
            if (!validFile) {
              throw new Error(
                importKind === 'pdf'
                  ? 'Please select a PDF document.'
                  : 'Please select an HTML lesson or ZIP lesson package.',
              )
            }

            const parentUuid =
              currentSelection.level === 'resources'
                ? currentSelection.topic.uuid
                : currentSelection.level === 'system-resources'
                  ? currentSelection.system.uuid
                  : currentSelection.level === 'topics'
                    ? currentSelection.topicPath?.[
                        (currentSelection.topicPath?.length ?? 0) - 1
                      ]?.uuid ?? currentSelection.system.uuid
                    : null

            if (!parentUuid) {
              throw new Error('Open a topic or system before importing a resource.')
            }

            await importLibraryResourceFile(file, parentUuid, container)
            window.alert('Resource imported successfully.')
          } catch (error) {
            window.alert(
              error instanceof Error
                ? error.message
                : 'Unable to import the selected resource.',
            )
          } finally {
            importInput.value = ''
          }
        })
      })

      const curriculumImportInput = container.querySelector<HTMLInputElement>(
        '[data-admin-import-curriculum]',
      )
      const curriculumImportTrigger = container.querySelector<HTMLButtonElement>(
        '[data-admin-import-curriculum-trigger]',
      )

      curriculumImportTrigger?.addEventListener('click', () => {
        curriculumImportInput?.click()
      })

      curriculumImportInput?.addEventListener('change', async () => {
        const file = curriculumImportInput.files?.[0]
        if (!file) return

        if (curriculumImportTrigger) {
          curriculumImportTrigger.disabled = true
          curriculumImportTrigger.textContent = '…'
        }

        try {
          const result = await importCurriculumPack(file)
          window.alert(
            `Curriculum pack imported successfully.\n\n` +
            `Taxonomy added: ${result.taxonomyAdded}\n` +
            `Taxonomy updated: ${result.taxonomyUpdated}\n` +
            `Taxonomy unchanged: ${result.taxonomyUnchanged}\n` +
            `Resources added: ${result.resourcesAdded}\n` +
            `Resources updated: ${result.resourcesUpdated}\n` +
            `Resources unchanged: ${result.resourcesUnchanged}`,
          )
          await renderLibraryPage(container)
        } catch (error) {
          window.alert(
            error instanceof Error ? error.message : 'Unable to import the curriculum pack.',
          )
        } finally {
          curriculumImportInput.value = ''
          if (curriculumImportTrigger) {
            curriculumImportTrigger.disabled = false
            curriculumImportTrigger.textContent = 'Import Curriculum Pack'
          }
        }
      })

      const fullBackupButton = container.querySelector<HTMLButtonElement>(
        '[data-admin-export-full-backup]',
      )

      fullBackupButton?.addEventListener('click', async () => {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
        const fileName = `clinical-crumbs-full-library-backup-${timestamp}.zip`

        // Invoke the Save As picker immediately from the button interaction.
        let saveDestinationPromise
        try {
          saveDestinationPromise = requestSaveFile(fileName)
        } catch (error) {
          window.alert(
            error instanceof Error ? error.message : 'Unable to choose a backup destination.',
          )
          return
        }

        fullBackupButton.disabled = true
        fullBackupButton.textContent = 'Preparing…'

        try {
          const saveDestination = await saveDestinationPromise
          const { exportFullLibraryBackup } =
            await import('./full-backup-exporter')
          const result = await exportFullLibraryBackup(fileName, saveDestination)

          window.alert(
            `Full-library backup saved successfully.\n\n` +
            `Taxonomy nodes: ${result.taxonomyCount}\n` +
            `Resources: ${result.resourceCount}\n` +
            `Question Bank folders: ${result.questionBankFolderCount}\n` +
            `Question Bank papers: ${result.questionBankPaperCount}\n` +
            `OSCE packages: ${result.oscePackageCount}\n` +
            `OSCE assets: ${result.osceAssetCount}\n` +
            `Files: ${result.fileCount}`,
          )
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') {
            return
          }

          window.alert(
            error instanceof Error
              ? error.message
              : 'Unable to export the full-library backup.',
          )
        } finally {
          fullBackupButton.disabled = false
          fullBackupButton.textContent = 'Export Library'
        }
      })
    }
  } catch (error) {
    container.innerHTML = `
      <section class="welcome-section">
        <p class="eyebrow">CLINICAL CRUMBS · LIBRARY</p>
        <h1>Your library.</h1>
      </section>
      <div class="dashboard-card library-empty">
        <h2>Unable to load your library.</h2>
        <p>${escapeHtml(error instanceof Error ? error.message : 'An unexpected error occurred.')}</p>
      </div>
    `
  }
}

export async function openLibraryResource(
  resourceUuid: string,
  container: HTMLElement,
): Promise<boolean> {
  const db = await databasePromise
  const resource = await db.get('learning_resources', resourceUuid) as LibraryResource | undefined
  if (!resource) return false

  const parent = await db.get('taxonomy_nodes', resource.topicUuid) as LibraryNode | undefined

  if (parent?.nodeType === 'system' && parent.parentUuid) {
    const subject = await db.get('taxonomy_nodes', parent.parentUuid) as LibraryNode | undefined
    if (subject) {
      selection = { level: 'system-resources', subject, system: parent }
    }
  } else if (parent?.nodeType === 'topic') {
    const topicPath: LibraryNode[] = []
    let ancestor: LibraryNode | undefined = parent
    let system: LibraryNode | undefined
    const visited = new Set<string>()

    while (ancestor) {
      if (visited.has(ancestor.uuid)) {
        throw new Error('A circular taxonomy relationship was detected.')
      }
      visited.add(ancestor.uuid)

      if (ancestor.nodeType === 'topic') {
        topicPath.unshift(ancestor)
      } else if (ancestor.nodeType === 'system') {
        system = ancestor
        break
      }

      ancestor = ancestor.parentUuid
        ? await db.get('taxonomy_nodes', ancestor.parentUuid) as LibraryNode | undefined
        : undefined
    }

    const subject = system?.parentUuid
      ? await db.get('taxonomy_nodes', system.parentUuid) as LibraryNode | undefined
      : undefined

    if (system && subject) {
      selection = {
        level: 'resources',
        subject,
        system,
        topic: parent,
        topicPath,
      }
    }
  }

  await recordResourceOpened(resource)

  container.dataset.libraryLevel = 'viewer'
  const viewer = document.createElement('section')
  viewer.className = 'library-viewer'
  const bookmarked = await isBookmarked(resource.uuid)
  let annotationsEnabled = false
  let activeAnnotationColor = '#F6D32D'
  viewer.innerHTML = `
    <div class="library-viewer-header">
      <button type="button" class="library-back-button" data-library-viewer-back>← Back to ${selection.level === 'system-resources' ? 'system' : 'topic'}</button>
      <h2>${escapeHtml(resource.title)}</h2>
      <span>${resource.format === 'pdf' ? 'PDF document' : 'Interactive lesson'}</span>
      ${resource.format === 'htmlLesson' ? `
        <div class="library-lesson-zoom" role="group" aria-label="Lesson zoom controls">
          <button type="button" data-lesson-zoom-out aria-label="Zoom out">−</button>
          <label class="library-lesson-zoom-input">
            <input type="number" data-lesson-zoom-value min="50" max="200" step="1" value="100" aria-label="Zoom percentage">
            <span>%</span>
          </label>
          <button type="button" data-lesson-zoom-in aria-label="Zoom in">+</button>
          <button type="button" data-lesson-zoom-reset>Reset</button>
        </div>
        <div class="library-reader-action-group" aria-label="Lesson actions">
          <div class="library-annotation-control" data-annotation-control>
            <button type="button" class="library-annotation-button" data-annotation-toggle aria-expanded="false" aria-label="Annotations" title="Annotations">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m4 16.5 9.9-9.9 3.5 3.5-9.9 9.9H4v-3.5ZM12.5 8l3.5 3.5M14 6.5l2-2a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2l-2 2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
              <span class="library-annotation-color" data-annotation-current-color></span>
            </button>
            <div class="library-annotation-panel" data-annotation-panel hidden>
              <div class="library-annotation-panel-header">
    <div class="library-annotation-panel-heading">Highlight colour</div>
    <div class="library-annotation-history">
      <button type="button" class="library-annotation-history-button" data-annotation-undo aria-label="Undo highlight" title="Undo" disabled>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-2" /></svg>
      </button>
      <button type="button" class="library-annotation-history-button" data-annotation-redo aria-label="Redo highlight" title="Redo" disabled>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 14 5-5-5-5m5 5H10a6 6 0 0 0 0 12h2" /></svg>
      </button>
    </div>
  </div>
              <div class="library-annotation-quick-colors">
                <button type="button" data-annotation-color="#F6D32D" aria-label="Yellow" title="Yellow" style="--swatch:#F6D32D"></button>
                <button type="button" data-annotation-color="#33D17A" aria-label="Green" title="Green" style="--swatch:#33D17A"></button>
                <button type="button" data-annotation-color="#62A0EA" aria-label="Blue" title="Blue" style="--swatch:#62A0EA"></button>
                <button type="button" data-annotation-color="#FFA348" aria-label="Orange" title="Orange" style="--swatch:#FFA348"></button>
                <button type="button" data-annotation-color="#B5835A" aria-label="Brown" title="Brown" style="--swatch:#B5835A"></button>
                <button type="button" data-annotation-color="#C061CB" aria-label="Purple" title="Purple" style="--swatch:#C061CB"></button>
              </div>
              <button type="button" class="library-annotation-custom-toggle library-annotation-custom-icon" data-annotation-custom-toggle aria-expanded="false" aria-label="More colours" title="More colours">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 3a9 9 0 1 0 0 18h1.2a2 2 0 0 0 1.4-3.4 1.5 1.5 0 0 1 1.1-2.6H18a3 3 0 0 0 3-3c0-5-4-9-9-9Z" />
                  <circle cx="7.5" cy="10" r="1" />
                  <circle cx="10" cy="6.8" r="1" />
                  <circle cx="14.5" cy="7.5" r="1" />
                  <circle cx="17" cy="11" r="1" />
                </svg>
              </button>
              <div class="library-annotation-custom-grid" data-annotation-custom-grid hidden></div>
                        </div>
          </div>
          <button type="button" class="library-bookmark-button" data-library-bookmark aria-pressed="${bookmarked}" aria-label="${bookmarked ? 'Remove bookmark' : 'Bookmark lesson'}" title="${bookmarked ? 'Remove bookmark' : 'Bookmark lesson'}">
            <svg class="bookmark-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 3.75h12v17l-6-4-6 4v-17z"
                ${bookmarked ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"'}/>
            </svg>
          </button>
          <button type="button" class="library-share-button" data-library-share aria-label="Share lesson" title="Share lesson (coming later)" disabled>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
        </div>
      ` : `
        <details class="library-pdf-menu">
          <summary aria-label="PDF options" title="PDF options">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/></svg>
          </summary>
          <div class="library-pdf-menu-content">
            <button type="button" class="library-pdf-menu-item" data-library-bookmark aria-pressed="${bookmarked}">
              <svg class="bookmark-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 3.75h12v17l-6-4-6 4v-17z"
                  ${bookmarked ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"'}/>
              </svg>
              <span>${bookmarked ? 'Remove bookmark' : 'Bookmark PDF'}</span>
            </button>
            <button type="button" class="library-pdf-menu-item" data-library-share disabled>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span>Share PDF (coming later)</span>
            </button>
            <div class="library-pdf-menu-divider"></div>
            <span class="library-pdf-menu-label">Reading layout</span>
            <button type="button" class="library-pdf-menu-item" data-pdf-layout="page">Page by page</button>
            <button type="button" class="library-pdf-menu-item" data-pdf-layout="continuous">Continuous scrolling</button>
          </div>
        </details>
      `}
    </div>
    <div class="library-viewer-content"></div>
  `
  activePdfProgressFlush?.()
  const previousFrameWindow = activeLibraryLessonFrame?.contentWindow
  const previousResourceUuid = activeLibraryLessonFrame?.dataset.resourceUuid
  if (previousFrameWindow && previousResourceUuid) {
    pendingLibraryLessonFrames.set(previousFrameWindow, previousResourceUuid)
    previousFrameWindow.postMessage({ type: 'clinical-crumbs-reading-flush' }, '*')
    window.setTimeout(() => {
      pendingLibraryLessonFrames.delete(previousFrameWindow)
    }, 2000)
  }
  activePdfProgressFlush = null
  activeLibraryLessonFrame = null

  container.replaceChildren(viewer)

  const bookmarkButton = viewer.querySelector<HTMLButtonElement>('[data-library-bookmark]')!
  bookmarkButton.addEventListener('click', async () => {
    const currentlyBookmarked = await isBookmarked(resource.uuid)

    if (currentlyBookmarked) {
      await removeBookmark(resource.uuid)
    } else {
      await addBookmark(resource)
    }

    const nextBookmarked = !currentlyBookmarked
    const bookmarkLabel = resource.format === 'pdf'
      ? (nextBookmarked ? 'Remove bookmark' : 'Bookmark PDF')
      : (nextBookmarked ? 'Remove bookmark' : 'Bookmark lesson')

    bookmarkButton.innerHTML = `
      <svg class="bookmark-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 3.75h12v17l-6-4-6 4v-17z"
          ${nextBookmarked ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"'}/>
      </svg>
      ${resource.format === 'pdf' ? `<span>${bookmarkLabel}</span>` : ''}
    `
    bookmarkButton.setAttribute('aria-pressed', String(nextBookmarked))
    bookmarkButton.setAttribute('aria-label', bookmarkLabel)
    bookmarkButton.setAttribute('title', bookmarkLabel)
    bookmarkButton.closest('details')?.removeAttribute('open')
    window.dispatchEvent(new Event('clinical-crumbs:bookmarks-changed'))
  })

  const content = viewer.querySelector<HTMLElement>('.library-viewer-content')!

  if (resource.format === 'htmlLesson') {
    const annotationControl = viewer.querySelector<HTMLElement>('[data-annotation-control]')
    const annotationToggle = viewer.querySelector<HTMLButtonElement>('[data-annotation-toggle]')
    const annotationPanel = viewer.querySelector<HTMLElement>('[data-annotation-panel]')
    const customToggle = viewer.querySelector<HTMLButtonElement>('[data-annotation-custom-toggle]')
    const customGrid = viewer.querySelector<HTMLElement>('[data-annotation-custom-grid]')
    const undoButton = viewer.querySelector<HTMLButtonElement>('[data-annotation-undo]')
    const currentColor = viewer.querySelector<HTMLElement>('[data-annotation-current-color]')

    const colorFamilies = [
      ['Blue', '#99C1F1', '#62A0EA'],
      ['Green', '#8FF0A4', '#57E389'],
      ['Yellow', '#F9F06B', '#F8E45C'],
      ['Orange', '#FFBE6F', '#FFA348'],
      ['Purple', '#DC8ADD', '#C061CB'],
      ['Brown', '#CDAB8F', '#B5835A'],
    ]

    const sendAnnotationSettings = () => {
      activeLibraryLessonFrame?.contentWindow?.postMessage({
        type: 'clinical-crumbs-annotations-settings',
        resourceUuid: resource.uuid,
        enabled: annotationsEnabled,
        color: activeAnnotationColor,
      }, '*')
    }

    const updateAnnotationUi = () => {
      if (currentColor) currentColor.style.backgroundColor = activeAnnotationColor
      annotationToggle?.setAttribute('aria-pressed', String(annotationsEnabled))
      annotationToggle?.classList.toggle('is-active', annotationsEnabled)
      viewer.querySelectorAll<HTMLButtonElement>('[data-annotation-color]').forEach(button => {
        const selected = button.dataset.annotationColor?.toUpperCase() === activeAnnotationColor.toUpperCase()
        button.classList.toggle('is-selected', selected)
        button.setAttribute('aria-pressed', String(selected))
      })

      customGrid?.querySelectorAll<HTMLButtonElement>('[data-annotation-color]').forEach(button => {
        const selected = button.dataset.annotationColor?.toUpperCase() === activeAnnotationColor.toUpperCase()
        button.classList.toggle('is-selected', selected)
        button.setAttribute('aria-pressed', String(selected))
      })
    }

    const chooseAnnotationColor = (color: string) => {
      activeAnnotationColor = color
      annotationsEnabled = true
      updateAnnotationUi()
      if (annotationPanel) annotationPanel.hidden = true
      annotationToggle?.setAttribute('aria-expanded', 'false')
      sendAnnotationSettings()
    }

    for (const family of colorFamilies) {
      const column = document.createElement('div')
      column.className = 'library-annotation-color-family'


      for (const color of family.slice(1, 3)) {
        const swatch = document.createElement('button')
        swatch.type = 'button'
        swatch.dataset.annotationColor = color
        swatch.title = family[0] + ' ' + color
        swatch.setAttribute('aria-label', family[0] + ' ' + color)
        swatch.style.setProperty('--swatch', color)
        column.append(swatch)
      }

      customGrid?.append(column)
    }

    viewer.querySelectorAll<HTMLButtonElement>('[data-annotation-color]').forEach(button => {
      button.addEventListener('click', () => {
        const color = button.dataset.annotationColor
        if (color && /^#[0-9a-fA-F]{6}$/.test(color)) {
          chooseAnnotationColor(color)
        }
      })
    })

    annotationToggle?.addEventListener('click', () => {
      if (!annotationPanel) return
      annotationPanel.hidden = !annotationPanel.hidden
      annotationToggle.setAttribute('aria-expanded', String(!annotationPanel.hidden))
    })

    customToggle?.addEventListener('click', () => {
      if (!customGrid) return
      customGrid.hidden = !customGrid.hidden
      customToggle.setAttribute('aria-expanded', String(!customGrid.hidden))
    })

    const redoButton = viewer.querySelector<HTMLButtonElement>('[data-annotation-redo]')

    const refreshHighlightHistory = async (frame: HTMLIFrameElement) => {
      const highlights = await getHighlights(resource.uuid)

      if (
        activeLibraryLessonFrame !== frame ||
        frame.dataset.resourceUuid !== resource.uuid
      ) return

      frame.contentWindow?.postMessage({
        type: 'clinical-crumbs-highlights-list',
        resourceUuid: resource.uuid,
        highlights,
      }, '*')

      if (undoButton) undoButton.disabled = highlights.length === 0
      if (redoButton) {
        redoButton.disabled = (redoHighlightStacks.get(resource.uuid)?.length ?? 0) === 0
      }
    }

    undoButton?.addEventListener('click', async () => {
      const frame = activeLibraryLessonFrame
      if (!frame || frame.dataset.resourceUuid !== resource.uuid) return

      undoButton.disabled = true
      if (redoButton) redoButton.disabled = true

      try {
        const highlights = await getHighlights(resource.uuid)
        const latest = highlights.reduce<LessonHighlight | null>(
          (current, item) =>
            !current || item.createdAt > current.createdAt ? item : current,
          null,
        )

        if (!latest) return

        await deleteHighlight(latest.id)

        const stack = redoHighlightStacks.get(resource.uuid) ?? []
        stack.push(latest)
        redoHighlightStacks.set(resource.uuid, stack)

        await refreshHighlightHistory(frame)
      } catch (error) {
        console.error('Unable to undo the last highlight:', error)
      } finally {
        if (activeLibraryLessonFrame === frame) {
          const remaining = await getHighlights(resource.uuid)
          undoButton.disabled = remaining.length === 0
          if (redoButton) {
            redoButton.disabled = (redoHighlightStacks.get(resource.uuid)?.length ?? 0) === 0
          }
        }
      }
    })

    redoButton?.addEventListener('click', async () => {
      const frame = activeLibraryLessonFrame
      if (!frame || frame.dataset.resourceUuid !== resource.uuid) return

      redoButton.disabled = true
      if (undoButton) undoButton.disabled = true

      const stack = redoHighlightStacks.get(resource.uuid) ?? []
      const highlight = stack.pop()

      if (!highlight) {
        redoHighlightStacks.delete(resource.uuid)
        redoButton.disabled = true
        return
      }

      try {
        await saveHighlight(highlight)

        if (stack.length > 0) {
          redoHighlightStacks.set(resource.uuid, stack)
        } else {
          redoHighlightStacks.delete(resource.uuid)
        }

        await refreshHighlightHistory(frame)
      } catch (error) {
        stack.push(highlight)
        redoHighlightStacks.set(resource.uuid, stack)
        console.error('Unable to redo the last highlight:', error)
      } finally {
        if (activeLibraryLessonFrame === frame) {
          const remaining = await getHighlights(resource.uuid)
          if (undoButton) undoButton.disabled = remaining.length === 0
          redoButton.disabled = (redoHighlightStacks.get(resource.uuid)?.length ?? 0) === 0
        }
      }
    })

    document.addEventListener('click', event => {
      if (
        annotationControl &&
        event.target instanceof Node &&
        !annotationControl.contains(event.target) &&
        annotationPanel &&
        !annotationPanel.hidden
      ) {
        annotationPanel.hidden = true
        annotationToggle?.setAttribute('aria-expanded', 'false')
      }
    })

    updateAnnotationUi()
  }

  if (resource.format === 'pdf'  && resource.content instanceof Blob) {
    await renderPdfDocument(content, resource.content, resource.uuid)
  } else if (resource.format === 'htmlLesson' && typeof resource.content === 'string') {
    const frame = document.createElement('iframe')
    frame.className = 'library-document-frame'
    frame.title = resource.title
    activeLibraryLessonFrame = frame
    activePdfProgressFlush = null
    frame.tabIndex = 0
    frame.dataset.resourceUuid = resource.uuid
    frame.setAttribute('sandbox', 'allow-scripts')

    const savedProgress = await getReadingProgress(resource.uuid)
    const savedScrollTop = savedProgress?.kind === 'htmlLesson'
      ? Math.max(0, savedProgress.scrollTop)
      : 0
    const savedLessonState = savedProgress?.kind === 'htmlLesson'
      ? savedProgress.state
      : undefined

    const isPhoneReader = window.matchMedia('(max-width: 760px)').matches
    // On a phone one pinch zoom applies to every lesson; elsewhere it is remembered per lesson.
    const zoomStorageKey = isPhoneReader
      ? 'clinical-crumbs:lesson-zoom:phone'
      : `clinical-crumbs:lesson-zoom:${resource.uuid}`

    let lessonZoom = 100
    try {
      const savedZoom = Number(localStorage.getItem(zoomStorageKey))
      if (
        localStorage.getItem(zoomStorageKey) !== null &&
        Number.isFinite(savedZoom) &&
        savedZoom >= 50 &&
        savedZoom <= 200
      ) {
        lessonZoom = Math.round(savedZoom)
      }
    } catch {
      // Continue with the default zoom if browser storage is unavailable.
    }

    const zoomInput = viewer.querySelector<HTMLInputElement>('[data-lesson-zoom-value]')
    if (zoomInput) zoomInput.value = String(lessonZoom)

    const applyLessonZoom = (value: number) => {
      lessonZoom = Math.min(200, Math.max(50, Math.round(value)))
      if (zoomInput) zoomInput.value = String(lessonZoom)

      try {
        localStorage.setItem(zoomStorageKey, String(lessonZoom))
      } catch {
        // Zoom still works for this session if browser storage is unavailable.
      }

      frame.contentWindow?.postMessage({
        type: 'clinical-crumbs-lesson-zoom',
        percent: lessonZoom,
      }, '*')
    }

    viewer.querySelector('[data-lesson-zoom-out]')?.addEventListener('click', () => {
      applyLessonZoom(lessonZoom - 10)
    })

    viewer.querySelector('[data-lesson-zoom-in]')?.addEventListener('click', () => {
      applyLessonZoom(lessonZoom + 10)
    })

    viewer.querySelector('[data-lesson-zoom-reset]')?.addEventListener('click', () => {
      applyLessonZoom(100)
    })

    zoomInput?.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault()
        const value = Number(zoomInput.value)
        if (zoomInput.value.trim() !== '' && Number.isFinite(value)) {
          applyLessonZoom(value)
        } else {
          zoomInput.value = String(lessonZoom)
        }
        zoomInput.blur()
      } else if (event.key === 'Escape') {
        zoomInput.value = String(lessonZoom)
        zoomInput.blur()
      }
    })

    zoomInput?.addEventListener('change', () => {
      const value = Number(zoomInput.value)
      if (zoomInput.value.trim() !== '' && Number.isFinite(value)) {
        applyLessonZoom(value)
      } else {
        zoomInput.value = String(lessonZoom)
      }
    })

    frame.addEventListener('load', async () => {
      if (activeLibraryLessonFrame !== frame) return
      frame.focus()
      applyLessonZoom(lessonZoom)
      frame.contentWindow?.postMessage({
        type: 'clinical-crumbs-reading-restore',
        scrollTop: savedScrollTop,
        state: savedLessonState,
      }, '*')
      try {
        const fresh = await getReadingProgress(resource.uuid)
        if (activeLibraryLessonFrame !== frame) return
        const freshScroll = fresh?.kind === 'htmlLesson'
          ? Math.max(0, fresh.scrollTop)
          : 0
        if (freshScroll !== savedScrollTop) {
          frame.contentWindow?.postMessage({
            type: 'clinical-crumbs-reading-restore',
            scrollTop: freshScroll,
          }, '*')
        }
      } catch {
        // Best-effort; the stale restore above already ran.
      }
      frame.contentWindow?.postMessage({
        type: 'clinical-crumbs-annotations-settings',
        resourceUuid: resource.uuid,
        enabled: annotationsEnabled,
        color: activeAnnotationColor,
      }, '*')
    })

    const onLessonPinch = (event: MessageEvent) => {
      if (!frame.isConnected || activeLibraryLessonFrame !== frame) {
        window.removeEventListener('message', onLessonPinch)
        return
      }
      if (event.source !== frame.contentWindow) return
      const message = event.data as { type?: unknown; percent?: unknown } | null
      if (message?.type !== 'clinical-crumbs-lesson-pinch') return
      const percent = Number(message.percent)
      if (Number.isFinite(percent)) applyLessonZoom(percent)
    }
    window.addEventListener('message', onLessonPinch)

    frame.srcdoc = prepareDesktopLesson(resource.content, resource.uuid, getReadingPreferences())
    content.append(frame)
  }

  return true
}

export async function handleLibraryClick(
  target: Element,
  container: HTMLElement,
): Promise<boolean> {
  const db = await databasePromise

  const editResourceButton = target.closest<HTMLElement>(
    '[data-admin-edit-resource]',
  )
  if (editResourceButton) {
    if (!isAdminBuild) return true

    const uuid = editResourceButton.dataset.adminEditResource
    if (!uuid) return true

    try {
      const resource = await db.get('learning_resources', uuid) as
        LibraryResource | undefined

      if (!resource) {
        throw new Error('This resource no longer exists.')
      }

      const titleInput = window.prompt('Rename this resource:', resource.title)
      if (titleInput === null) return true

      const title = titleInput.trim()
      if (!title) {
        window.alert('Please enter a name.')
        return true
      }

      const allResources = await db.getAll('learning_resources') as LibraryResource[]
      const duplicate = allResources.some(
        other =>
          other.uuid !== uuid &&
          other.topicUuid === resource.topicUuid &&
          other.title.trim().toLocaleLowerCase() === title.toLocaleLowerCase(),
      )

      if (duplicate) {
        window.alert('Another resource with that name already exists here.')
        return true
      }

      await db.put('learning_resources', { ...resource, title })
      await renderLibraryPage(container)
    } catch (error) {
      window.alert(
        error instanceof Error
          ? error.message
          : 'Unable to rename this resource.',
      )
    }

    return true
  }

  const deleteResourceButton = target.closest<HTMLElement>(
    '[data-admin-delete-resource]',
  )
  if (deleteResourceButton) {
    if (!isAdminBuild) return true

    const uuid = deleteResourceButton.dataset.adminDeleteResource
    if (!uuid) return true

    try {
      const resource = await db.get('learning_resources', uuid) as
        LibraryResource | undefined

      if (!resource) {
        throw new Error('This resource no longer exists.')
      }

      const confirmed = window.confirm(
        `Delete "${resource.title}"?\n\n` +
        'Its bookmark and reading history will also be removed. ' +
        'The deletion will sync to your other devices.\n\n' +
        'This action cannot be undone.',
      )

      if (!confirmed) return true

      const device = await deviceIdentityRepository.getOrCreate()

      await localSync.markLocalDeleted('bookmark', uuid, device.deviceId)
      await localSync.markLocalDeleted('history', uuid, device.deviceId)
      await localSync.markLocalDeleted('reading_history', uuid, device.deviceId)

      const tx = db.transaction(
        ['learning_resources', 'bookmarks', 'reading_history'],
        'readwrite',
      )

      tx.objectStore('learning_resources').delete(uuid)
      tx.objectStore('bookmarks').delete(uuid)
      tx.objectStore('reading_history').delete(uuid)

      await tx.done
      await renderLibraryPage(container)
    } catch (error) {
      window.alert(
        error instanceof Error
          ? error.message
          : 'Unable to delete this resource.',
      )
    }

    return true
  }

  const deleteNodeButton = target.closest<HTMLElement>('[data-admin-delete-node]')
  if (deleteNodeButton) {
    if (!isAdminBuild) return true

    const uuid = deleteNodeButton.dataset.adminDeleteNode
    if (!uuid) return true

    try {
      const allNodes = await db.getAll('taxonomy_nodes') as LibraryNode[]
      const root = allNodes.find(node => node.uuid === uuid)

      if (!root) {
        throw new Error('This taxonomy entry no longer exists.')
      }

      const branch = new Map<string, LibraryNode>([[root.uuid, root]])
      let added = true

      while (added) {
        added = false
        for (const node of allNodes) {
          if (
            node.parentUuid &&
            branch.has(node.parentUuid) &&
            !branch.has(node.uuid)
          ) {
            branch.set(node.uuid, node)
            added = true
          }
        }
      }

      const branchNodes = [...branch.values()]

      const branchUuids = new Set(branch.keys())
      const resources = await db.getAll('learning_resources') as Array<{
        uuid: string
        topicUuid: string
        archivePath?: string
      }>

      const branchResources = resources.filter(
        resource => branchUuids.has(resource.topicUuid),
      )
      const deletableResources = branchResources

      const depthOf = (node: LibraryNode): number => {
        let depth = 0
        let parentUuid = node.parentUuid
        const visited = new Set<string>([node.uuid])

        while (parentUuid && branchUuids.has(parentUuid)) {
          if (visited.has(parentUuid)) {
            throw new Error('A taxonomy cycle was detected. Nothing was deleted.')
          }
          visited.add(parentUuid)
          depth += 1
          parentUuid = branch.get(parentUuid)?.parentUuid
        }

        return depth
      }

      const deepestFirst = [...branchNodes].sort(
        (a, b) => depthOf(b) - depthOf(a),
      )

      const confirmed = window.confirm(
        `Delete "${root.title}" and its ${branchNodes.length - 1} descendant entr${branchNodes.length === 2 ? 'y' : 'ies'}?\n\n` +
        `${deletableResources.length} resource(s) will also be deleted.\n\n` +
        'This action cannot be undone.',
      )

      if (!confirmed) return true


      const tx = db.transaction(
        ['taxonomy_nodes', 'learning_resources', 'bookmarks', 'reading_history'],
        'readwrite',
      )

      for (const node of deepestFirst) {
        tx.objectStore('taxonomy_nodes').delete(node.uuid)
      }

      for (const resource of deletableResources) {
        tx.objectStore('learning_resources').delete(resource.uuid)
        tx.objectStore('bookmarks').delete(resource.uuid)
        tx.objectStore('reading_history').delete(resource.uuid)
      }

      await tx.done

      await renderLibraryPage(container)
    } catch (error) {
      window.alert(
        error instanceof Error
          ? error.message
          : 'Unable to delete the taxonomy branch.',
      )
    }

    return true
  }

  const editNodeButton = target.closest<HTMLElement>('[data-admin-edit-node]')
  if (editNodeButton) {
    if (!isAdminBuild) return true

    const uuid = editNodeButton.dataset.adminEditNode
    if (!uuid) return true

    try {
      const node = await db.get('taxonomy_nodes', uuid) as
        (LibraryNode & Record<string, unknown>) | undefined

      if (!node) {
        throw new Error('This taxonomy entry no longer exists.')
      }

      const titleInput = window.prompt('Edit the entry name:', node.title)
      if (titleInput === null) return true

      const title = titleInput.trim()
      if (!title) {
        window.alert('Please enter a name.')
        return true
      }

      const allNodes = await db.getAll('taxonomy_nodes') as LibraryNode[]
      const duplicate = allNodes.some(
        other =>
          other.uuid !== uuid &&
          other.nodeType === node.nodeType &&
          (other.parentUuid ?? null) === (node.parentUuid ?? null) &&
          other.title.trim().toLocaleLowerCase() === title.toLocaleLowerCase(),
      )

      if (duplicate) {
        window.alert('Another entry with that name already exists at this level.')
        return true
      }

      const slug = title
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')

      if (!slug) {
        window.alert('The name must contain at least one letter or number.')
        return true
      }


      await db.put('taxonomy_nodes', {
        ...node,
        title,
        slug,
        updatedAt: new Date().toISOString(),
      })

      await renderLibraryPage(container)
    } catch (error) {
      window.alert(
        error instanceof Error
          ? error.message
          : 'Unable to edit the taxonomy entry.',
      )
    }

    return true
  }

  if (target.closest('[data-library-home]')) {
    selection = { level: 'subjects' }
    await renderLibraryPage(container)
    return true
  }

  const createNodeButton = target.closest<HTMLElement>('[data-admin-create-node]')
  if (createNodeButton) {
    if (!isAdminBuild) return true

    const nodeType = createNodeButton.dataset.adminCreateNode
    const expectedType =
      selection.level === 'subjects' ? 'subject'
        : selection.level === 'systems' ? 'system'
          : selection.level === 'topics' || selection.level === 'resources'
            ? 'topic'
            : null

    if (!expectedType || nodeType !== expectedType) return true

    const titleInput = window.prompt(`Name of the new ${nodeType}:`)
    if (titleInput === null) return true

    const title = titleInput.trim()
    if (!title) {
      window.alert('Please enter a name.')
      return true
    }

    try {
      let parentUuid: string | null = null

      if (nodeType === 'system' && selection.level === 'systems') {
        parentUuid = selection.subject.uuid
      } else if (nodeType === 'topic' && selection.level === 'topics') {
        parentUuid = selection.topicPath?.[
          (selection.topicPath?.length ?? 0) - 1
        ]?.uuid ?? selection.system.uuid
      } else if (nodeType === 'topic' && selection.level === 'resources') {
        parentUuid = selection.topic.uuid
      }

      const allNodes = await db.getAll('taxonomy_nodes') as LibraryNode[]
      const siblings = allNodes.filter(
        node =>
          node.nodeType === nodeType &&
          (node.parentUuid ?? null) === parentUuid,
      )

      const duplicate = siblings.some(
        node => node.title.trim().toLocaleLowerCase() === title.toLocaleLowerCase(),
      )
      if (duplicate) {
        window.alert('An entry with that name already exists at this level.')
        return true
      }

      const uuid = crypto.randomUUID()
      const slug = title
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')

      if (!slug) {
        window.alert('The name must contain at least one letter or number.')
        return true
      }

      let path = uuid
      let depth = 0

      if (parentUuid) {
        const parent = await db.get('taxonomy_nodes', parentUuid) as
          (LibraryNode & { path?: string; depth?: number }) | undefined

        if (!parent) {
          throw new Error('The selected parent no longer exists.')
        }

        const resolveParentPath = async (
          node: LibraryNode,
          visited = new Set<string>(),
        ): Promise<{ path: string; depth: number }> => {
          if (visited.has(node.uuid)) {
            throw new Error('A circular taxonomy relationship was detected.')
          }
          visited.add(node.uuid)

          if (!node.parentUuid) {
            return { path: node.uuid, depth: 0 }
          }

          const ancestor = await db.get(
            'taxonomy_nodes',
            node.parentUuid,
          ) as LibraryNode | undefined

          if (!ancestor) {
            throw new Error('A taxonomy ancestor is missing.')
          }

          const parentLocation = await resolveParentPath(ancestor, visited)
          return {
            path: `${parentLocation.path}/${node.uuid}`,
            depth: parentLocation.depth + 1,
          }
        }

        const parentLocation = await resolveParentPath(parent)
        path = `${parentLocation.path}/${uuid}`
        depth = parentLocation.depth + 1
      }

      const now = new Date().toISOString()
      const device = await deviceIdentityRepository.getOrCreate()

      await localSync.saveLocalTaxonomyNode({
        deviceUuid: device.deviceId,
        node: {
          schemaVersion: 1,
          uuid,
          parentUuid,
          path,
          depth,
          nodeType,
          title,
          slug,
          shortDescription: null,
          iconKey: null,
          sortOrder: siblings.length
            ? Math.max(...siblings.map(node => node.sortOrder)) + 1
            : 0,
          curriculumPackUuid: null,
          curriculumPackVersion: null,
          isUserCreated: true,
          createdAt: now,
          updatedAt: now,
        },
      })

      if (nodeType === 'topic' && selection.level === 'resources') {
        selection = {
          level: 'topics',
          subject: selection.subject,
          system: selection.system,
          topicPath: selection.topicPath,
        }
      }

      await renderLibraryPage(container)
    } catch (error) {
      window.alert(
        error instanceof Error
          ? error.message
          : 'Unable to create the taxonomy entry.',
      )
    }

    return true
  }

  const subjectButton = target.closest<HTMLElement>('[data-library-subject]')
  if (subjectButton?.dataset.librarySubject) {
    const subject = await db.get('taxonomy_nodes', subjectButton.dataset.librarySubject) as LibraryNode | undefined
    if (subject) {
      selection = { level: 'systems', subject }
      await renderLibraryPage(container)
    }
    return true
  }

  const systemButton = target.closest<HTMLElement>('[data-library-system]')
  if (systemButton?.dataset.librarySystem) {
    const system = await db.get('taxonomy_nodes', systemButton.dataset.librarySystem) as LibraryNode | undefined
    if (system && selection.level !== 'subjects') {
      selection = { level: 'topics', subject: selection.subject, system }
      await renderLibraryPage(container)
    }
    return true
  }

  const nodeButton = target.closest<HTMLElement>('[data-library-node]')
  if (nodeButton?.dataset.libraryNode) {
    const node = await db.get('taxonomy_nodes', nodeButton.dataset.libraryNode) as LibraryNode | undefined
    if (!node) return true

    if (node.nodeType === 'subject') {
      selection = { level: 'systems', subject: node }
    } else if (node.nodeType === 'system') {
      const subject = await db.get('taxonomy_nodes', node.parentUuid!) as LibraryNode | undefined
      if (subject) selection = { level: 'topics', subject, system: node }
    } else if (node.nodeType === 'topic') {
      const currentPath = selection.level === 'topics'
        ? selection.topicPath ?? []
        : []
      const topicPath = [...currentPath, node]
      const allNodes = await db.getAll('taxonomy_nodes') as LibraryNode[]
      const hasChildren = allNodes.some(
        child => child.nodeType === 'topic' && child.parentUuid === node.uuid,
      )

      let ancestor = node
      let system: LibraryNode | undefined
      const visited = new Set<string>()

      while (ancestor.parentUuid) {
        if (visited.has(ancestor.uuid)) {
          throw new Error('A circular taxonomy relationship was detected.')
        }
        visited.add(ancestor.uuid)

        const parent = await db.get(
          'taxonomy_nodes',
          ancestor.parentUuid,
        ) as LibraryNode | undefined

        if (!parent) break
        if (parent.nodeType === 'system') {
          system = parent
          break
        }
        ancestor = parent
      }

      const subject = system?.parentUuid
        ? await db.get('taxonomy_nodes', system.parentUuid) as LibraryNode | undefined
        : undefined

      if (subject && system) {
        selection = hasChildren
          ? { level: 'topics', subject, system, topicPath }
          : { level: 'resources', subject, system, topic: node, topicPath }
      }
    }

    await renderLibraryPage(container)
    return true
  }

  const resourceButton = target.closest<HTMLElement>('[data-library-resource]')
  if (resourceButton?.dataset.libraryResource) {
    await openLibraryResource(resourceButton.dataset.libraryResource, container)
    return true
  }

  if (target.closest('[data-library-viewer-back]')) {
    await goBackInLibrary(container)
    return true
  }

  return false
}

export async function goBackInLibrary(container: HTMLElement): Promise<boolean> {
  if (container.dataset.libraryLevel === 'viewer') {
    await renderLibraryPage(container)
    return true
  }

  switch (selection.level) {
    case 'resources':
      selection = {
        level: 'topics',
        subject: selection.subject,
        system: selection.system,
        topicPath: selection.topicPath?.slice(0, -1) ?? [],
      }
      break

    case 'system-resources':
      selection = {
        level: 'topics',
        subject: selection.subject,
        system: selection.system,
      }
      break

    case 'topics':
      if (selection.topicPath?.length) {
        selection = {
          level: 'topics',
          subject: selection.subject,
          system: selection.system,
          topicPath: selection.topicPath.slice(0, -1),
        }
      } else {
        selection = {
          level: 'systems',
          subject: selection.subject,
        }
      }
      break

    case 'systems':
      selection = { level: 'subjects' }
      break

    case 'subjects':
      return false
  }

  await renderLibraryPage(container)
  return true
}
