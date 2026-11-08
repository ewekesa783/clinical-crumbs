import { databasePromise } from '../sync/database'
import {
  getReadingProgress,
  recordResourceOpened,
  saveReadingProgress,
} from './reading-history'
import { addBookmark, isBookmarked, removeBookmark } from './bookmarks'
import { getReadingPreferences, type ReadingPreferences } from './reading-preferences'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

interface LibraryNode {
  uuid: string
  parentUuid?: string
  nodeType: 'subject' | 'system' | 'topic'
  title: string
  sortOrder: number
}

interface LibraryResource {
  uuid: string
  topicUuid: string
  title: string
  originalFileName: string
  format: 'pdf' | 'htmlLesson'
  content: Blob | string
}

type LibrarySelection =
  | { level: 'subjects' }
  | { level: 'systems'; subject: LibraryNode }
  | { level: 'topics'; subject: LibraryNode; system: LibraryNode }
  | { level: 'resources'; subject: LibraryNode; system: LibraryNode; topic: LibraryNode }
  | { level: 'system-resources'; subject: LibraryNode; system: LibraryNode }


let selection: LibrarySelection = { level: 'subjects' }
let activeLibraryLessonFrame: HTMLIFrameElement | null = null
let activePdfProgressFlush: (() => void) | null = null
const pendingLibraryLessonFrames = new Map<MessageEventSource, string>()

window.addEventListener('clinical-crumbs-flush-reading-progress', () => {
  activePdfProgressFlush?.()
  activeLibraryLessonFrame?.contentWindow?.postMessage({
    type: 'clinical-crumbs-reading-flush',
  }, '*')
})

window.addEventListener('message', event => {
  const message = event.data

  if (message?.type !== 'clinical-crumbs-reading-scroll') return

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

  if (selection.level === 'resources') {
    parts.push(`<span>›</span><span>${escapeHtml(selection.topic.title)}</span>`)
  }

  return parts.join('')
}

function pageHeading(selection: LibrarySelection): { title: string; subtitle: string } {
  switch (selection.level) {
    case 'subjects':
      return { title: 'Your library.', subtitle: 'Choose a subject to explore its learning resources.' }
    case 'systems':
      return { title: selection.subject.title, subtitle: 'Choose a system to continue.' }
    case 'topics':
      return { title: selection.system.title, subtitle: 'Explore the topics in this system.' }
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

  const handleScroll = (event) => {
    if (saveTimer !== undefined) clearTimeout(saveTimer)

    const target = event.target
    const scrollTop = target instanceof HTMLElement &&
      target !== document.documentElement &&
      target !== document.body &&
      target.scrollHeight > target.clientHeight
        ? target.scrollTop
        : Math.max(
            window.scrollY || 0,
            document.documentElement.scrollTop || 0,
            document.body?.scrollTop || 0,
          )

    pendingScrollTop = scrollTop

    if (saveTimer !== undefined) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      sendProgress(pendingScrollTop)
    }, 250)
  }

  const flushProgress = () => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
      saveTimer = undefined
    }

    const scrollable = Array.from(document.querySelectorAll("*"))
      .find(element => {
        const style = getComputedStyle(element)
        return element.scrollHeight > element.clientHeight &&
          /auto|scroll/.test(style.overflowY)
      })

    const currentScrollTop = scrollable
      ? scrollable.scrollTop
      : Math.max(
          window.scrollY || 0,
          document.documentElement.scrollTop || 0,
          document.body?.scrollTop || 0,
        )

    pendingScrollTop = currentScrollTop
    sendProgress(currentScrollTop)
  }

  window.addEventListener('pagehide', flushProgress)
  window.addEventListener('beforeunload', flushProgress)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushProgress()
  })

  window.addEventListener('message', event => {
    if (event.data?.type === 'clinical-crumbs-reading-flush') {
      flushProgress()
    }
  })

  window.addEventListener('scroll', handleScroll, { passive: true })
  document.addEventListener('scroll', handleScroll, {
    passive: true,
    capture: true,
  })

  const restoreProgress = (scrollTop) => {
    window.scrollTo(0, scrollTop)

    const candidates = Array.from(document.querySelectorAll('*'))
      .filter(element => {
        const style = getComputedStyle(element)
        return element.scrollHeight > element.clientHeight &&
          /auto|scroll/.test(style.overflowY)
      })

    if (candidates.length > 0) {
      candidates[0].scrollTop = scrollTop
    }
  }

  window.addEventListener('message', event => {
    if (event.data?.type !== 'clinical-crumbs-reading-restore') return

    const scrollTop = Number(event.data.scrollTop)
    if (!Number.isFinite(scrollTop) || scrollTop < 0) return

    restoreProgress(scrollTop)
    requestAnimationFrame(() => restoreProgress(scrollTop))
    setTimeout(() => restoreProgress(scrollTop), 150)
    setTimeout(() => restoreProgress(scrollTop), 500)
  })
})()
</script>`
  const readingPreferencesScript = `
<script>
(() => {
  const initialPreferences = ${JSON.stringify(preferences)}

  const applyPreferences = (preferences) => {
    const sizes = { small: '13px', medium: '14px', large: '16px' }
    const spacings = { compact: '1.5', comfortable: '1.7', relaxed: '1.9' }
    const size = sizes[preferences.textSize] || sizes.medium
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
      'font-size: ' + size + ' !important;' +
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

  const keyboardNavigation = `
<script>
(() => {
  window.addEventListener('message', event => {
    const message = event.data

    if (message?.type !== 'clinical-crumbs-lesson-zoom') return

    const percent = Number(message.percent)
    if (!Number.isFinite(percent)) return

    const zoom = Math.min(200, Math.max(50, percent)) / 100
    const lesson = document.querySelector('.app') || document.body

    lesson.style.zoom = String(zoom)
  })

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
    `${desktopStyles}${readingProgressScript}${readingPreferencesScript}${keyboardNavigation}</head>`,
  )
}

export async function renderLibraryPage(container: HTMLElement): Promise<void> {
  const currentSelection = selection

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
        .sort((a, b) => a.title.localeCompare(b.title))

      content = parentResources.length
        ? `<div class="library-resource-list">${parentResources.map(resource => `
            <button class="library-resource-item" type="button" data-library-resource="${resource.uuid}">
              <span class="library-resource-icon">${resource.format === 'pdf' ? 'PDF' : 'HTML'}</span>
              <span class="library-resource-details">
                <strong>${escapeHtml(resource.title)}</strong>
                <small>${resource.format === 'pdf' ? 'PDF document' : 'Interactive lesson'}</small>
              </span>
              <span class="library-resource-arrow">›</span>
            </button>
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
        const systemUuid = currentSelection.system.uuid
        visibleNodes = nodes.filter(
          node => node.nodeType === 'topic' && node.parentUuid === systemUuid,
        )
      }

      visibleNodes.sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title))

      let directSystemResources: LibraryResource[] = []
      if (currentSelection.level === 'topics') {
        directSystemResources = resources
          .filter(resource => resource.topicUuid === currentSelection.system.uuid)
          .sort((a, b) => a.title.localeCompare(b.title))
      }

      const resourceSection = directSystemResources.length
        ? `<section class="library-system-resources">
            <h2>Lessons in this system</h2>
            <div class="library-resource-list">${directSystemResources.map(resource => `
              <button class="library-resource-item" type="button" data-library-resource="${resource.uuid}">
                <span class="library-resource-icon">${resource.format === 'pdf' ? 'PDF' : 'HTML'}</span>
                <span class="library-resource-details">
                  <strong>${escapeHtml(resource.title)}</strong>
                  <small>${resource.format === 'pdf' ? 'PDF document' : 'Interactive lesson'}</small>
                </span>
                <span class="library-resource-arrow">›</span>
              </button>
            `).join('')}</div>
          </section>`
        : ''

      const nodeSection = visibleNodes.length
        ? `<div class="library-browse-grid">${visibleNodes.map(node => `
            <button class="library-browse-item" type="button" data-library-node="${node.uuid}">
              <span class="library-browse-symbol">${currentSelection.level === 'subjects' ? '▤' : currentSelection.level === 'systems' ? '◫' : '▱'}</span>
              <span class="library-browse-title">${escapeHtml(node.title)}</span>
              <span class="library-browse-arrow">›</span>
            </button>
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
      ${content}
    `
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
  } else if (parent?.nodeType === 'topic' && parent.parentUuid) {
    const system = await db.get('taxonomy_nodes', parent.parentUuid) as LibraryNode | undefined
    const subject = system?.parentUuid
      ? await db.get('taxonomy_nodes', system.parentUuid) as LibraryNode | undefined
      : undefined

    if (system && subject) {
      selection = { level: 'resources', subject, system, topic: parent }
    }
  }

  await recordResourceOpened(resource)

  const viewer = document.createElement('section')
  viewer.className = 'library-viewer'
  const bookmarked = await isBookmarked(resource.uuid)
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
      ` : ''}
      <button type="button" class="library-bookmark-button" data-library-bookmark aria-pressed="${bookmarked}">
        <svg class="bookmark-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 3.75h12v17l-6-4-6 4v-17z"
            ${bookmarked ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"'}/>
        </svg>
        <span>${bookmarked ? 'Bookmarked' : 'Bookmark'}</span>
      </button>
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
    bookmarkButton.innerHTML = `
      <svg class="bookmark-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 3.75h12v17l-6-4-6 4v-17z"
          ${nextBookmarked ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"'}/>
      </svg>
      <span>${nextBookmarked ? 'Bookmarked' : 'Bookmark'}</span>
    `
    bookmarkButton.setAttribute('aria-pressed', String(nextBookmarked))
    window.dispatchEvent(new Event('clinical-crumbs:bookmarks-changed'))
  })

  const content = viewer.querySelector<HTMLElement>('.library-viewer-content')!

  if (resource.format === 'pdf' && resource.content instanceof Blob) {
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

    const zoomStorageKey = `clinical-crumbs:lesson-zoom:${resource.uuid}`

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

    frame.addEventListener('load', () => {
      frame.focus()
      applyLessonZoom(lessonZoom)
      frame.contentWindow?.postMessage({
        type: 'clinical-crumbs-reading-restore',
        scrollTop: savedScrollTop,
      }, '*')
    }, { once: true })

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

  if (target.closest('[data-library-home]')) {
    selection = { level: 'subjects' }
    await renderLibraryPage(container)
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
    } else {
      const system = await db.get('taxonomy_nodes', node.parentUuid!) as LibraryNode | undefined
      const subject = system?.parentUuid
        ? await db.get('taxonomy_nodes', system.parentUuid) as LibraryNode | undefined
        : undefined
      if (subject && system) {
        selection = { level: 'resources', subject, system, topic: node }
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
    await renderLibraryPage(container)
    return true
  }

  return false
}

export async function goBackInLibrary(container: HTMLElement): Promise<boolean> {
  switch (selection.level) {
    case 'resources':
    case 'system-resources':
      selection = {
        level: 'topics',
        subject: selection.subject,
        system: selection.system,
      }
      break

    case 'topics':
      selection = {
        level: 'systems',
        subject: selection.subject,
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
