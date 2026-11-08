import { databasePromise } from '../sync/database'
import { localSync } from '../sync/local-sync'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker

interface SearchResource {
  uuid: string
  topicUuid: string
  title: string
  originalFileName: string
  format: 'pdf' | 'htmlLesson'
  content: Blob | string
}

export interface LibrarySearchResult {
  kind: 'resource' | 'personal-note'
  uuid: string
  title: string
  format: string
  snippet: string
  score: number
}

const pdfTextCache = new Map<string, Promise<string>>()

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function extractHtmlText(html: string): string {
  const document = new DOMParser().parseFromString(html, 'text/html')
  document.querySelectorAll('script, style, noscript, svg').forEach(node => node.remove())
  return document.body.textContent ?? ''
}

async function extractPdfText(resource: SearchResource): Promise<string> {
  let cached = pdfTextCache.get(resource.uuid)
  if (!cached) {
    cached = (async () => {
      if (!(resource.content instanceof Blob)) return ''

      const pdf = await pdfjsLib.getDocument({
        data: new Uint8Array(await resource.content.arrayBuffer()),
      }).promise

      const pages: string[] = []
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber)
        const content = await page.getTextContent()
        pages.push(content.items
          .map(item => 'str' in item ? item.str : '')
          .join(' '))
      }

      return pages.join(' ')
    })()
    pdfTextCache.set(resource.uuid, cached)
  }

  try {
    return await cached
  } catch {
    pdfTextCache.delete(resource.uuid)
    return ''
  }
}

function makeSnippet(text: string, terms: string[]): string {
  const normalized = normalize(text)
  const positions = terms
    .map(term => normalized.indexOf(term))
    .filter(position => position >= 0)

  if (!positions.length) return text.slice(0, 150).trim()

  const position = Math.min(...positions)
  const start = Math.max(0, position - 65)
  const end = Math.min(text.length, start + 180)
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`
}

export async function searchLibraryAndNotes(query: string): Promise<LibrarySearchResult[]> {
  const normalizedQuery = normalize(query)
  const terms = normalizedQuery.split(/\s+/).filter(Boolean)

  if (!terms.length) return []

  const db = await databasePromise
  const [resources, notes] = await Promise.all([
    db.getAll('learning_resources') as Promise<SearchResource[]>,
    localSync.getLocalRecords('personal_note'),
  ])

  const results: LibrarySearchResult[] = []

  for (const resource of resources) {
    const title = resource.title ?? resource.originalFileName ?? 'Untitled resource'
    const normalizedTitle = normalize(title)
    const titleMatches = terms.every(term => normalizedTitle.includes(term))

    let body = ''
    if (resource.format === 'htmlLesson' && typeof resource.content === 'string') {
      body = extractHtmlText(resource.content)
    } else if (resource.format === 'pdf') {
      body = await extractPdfText(resource)
    }

    const normalizedBody = normalize(body)
    const bodyMatches = terms.every(term => normalizedBody.includes(term))

    if (!titleMatches && !bodyMatches) continue

    const score = titleMatches
      ? normalizedTitle === normalizedQuery ? 120
        : normalizedTitle.startsWith(normalizedQuery) ? 100
          : 80
      : 40

    results.push({
      kind: 'resource',
      uuid: resource.uuid,
      title,
      format: resource.format === 'pdf' ? 'PDF' : 'Lesson',
      snippet: titleMatches ? title : makeSnippet(body, terms),
      score,
    })
  }

  for (const record of notes) {
    const payload = record.payload
    if (typeof payload.uuid !== 'string' ||
        typeof payload.title !== 'string' ||
        typeof payload.body !== 'string') continue

    const title = payload.title
    const body = payload.body
    const normalizedTitle = normalize(title)
    const normalizedBody = normalize(body)
    const titleMatches = terms.every(term => normalizedTitle.includes(term))
    const bodyMatches = terms.every(term => normalizedBody.includes(term))

    if (!titleMatches && !bodyMatches) continue

    const score = titleMatches
      ? normalizedTitle === normalizedQuery ? 120
        : normalizedTitle.startsWith(normalizedQuery) ? 100
          : 80
      : 40

    results.push({
      kind: 'personal-note',
      uuid: payload.uuid,
      title,
      format: 'Personal note',
      snippet: titleMatches ? body.slice(0, 150) : makeSnippet(body, terms),
      score,
    })
  }

  return results
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, 30)
}
