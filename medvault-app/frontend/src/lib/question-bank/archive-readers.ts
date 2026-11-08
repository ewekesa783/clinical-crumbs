import JSZip from 'jszip'

export interface HtmlLessonArchive {
  kind: 'html'
  html: string
  files: Map<string, Uint8Array>
  entryPath: 'index.html' | 'preview/index.html'
}

export interface StructuredLessonArchive {
  kind: 'structured'
  lesson: Record<string, unknown>
  assets: Map<string, Uint8Array>
}

export type QuestionBankArchive =
  | HtmlLessonArchive
  | StructuredLessonArchive

const MISSING_LESSON_JSON =
  'The ZIP must contain lesson.json or one lesson JSON under content/.'

function validateEntryPath(name: string): void {
  if (
    name.startsWith('/') ||
    name.includes('\\') ||
    /^[A-Za-z]:/.test(name) ||
    name.split('/').some(
      (part) => part === '' || part === '.' || part === '..',
    )
  ) {
    throw new Error('Invalid ZIP entry path.')
  }
}

function decodeUtf8(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error(`${label} is not valid UTF-8 text.`)
  }
}

async function loadArchive(bytes: Uint8Array): Promise<JSZip> {
  if (bytes.byteLength === 0) {
    throw new Error('The lesson ZIP is empty.')
  }

  try {
    return await JSZip.loadAsync(bytes, { checkCRC32: true })
  } catch {
    throw new Error('The lesson ZIP could not be decoded.')
  }
}

async function readFiles(
  archive: JSZip,
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>()

  for (const [name, entry] of Object.entries(archive.files)) {
    if (entry.dir) {
      const directoryName = name.endsWith('/')
        ? name.slice(0, -1)
        : name

      if (directoryName) {
        validateEntryPath(directoryName)
      }
      continue
    }

    validateEntryPath(name)

    if (files.has(name)) {
      throw new Error('Invalid or duplicate ZIP entry.')
    }

    files.set(name, await entry.async('uint8array'))
  }

  return files
}

function validateLesson(
  value: unknown,
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('lesson.json must contain a JSON object.')
  }

  const lesson = value as Record<string, unknown>

  if (
    typeof lesson.schema_version !== 'string' ||
    typeof lesson.topic_id !== 'string' ||
    !lesson.topic_id.trim() ||
    typeof lesson.title !== 'string' ||
    !lesson.title.trim() ||
    !Array.isArray(lesson.pages) ||
    lesson.pages.length === 0
  ) {
    throw new Error('lesson.json is missing required lesson fields.')
  }

  lesson.pages.forEach((page, index) => {
    if (
      !page ||
      typeof page !== 'object' ||
      Array.isArray(page) ||
      typeof (page as Record<string, unknown>).id !== 'string' ||
      typeof (page as Record<string, unknown>).type !== 'string' ||
      typeof (page as Record<string, unknown>).title !== 'string'
    ) {
      throw new Error(
        `pages[${index}] must contain string fields "id", "type", and "title".`,
      )
    }
  })
}

async function readStructuredFiles(
  files: Map<string, Uint8Array>,
): Promise<StructuredLessonArchive> {
  let lessonPath: string | undefined

  if (files.has('lesson.json')) {
    lessonPath = 'lesson.json'
  } else {
    const candidates = [...files.keys()].filter(
      (path) =>
        path.startsWith('content/') &&
        path.endsWith('.json') &&
        !path.endsWith('/topic.schema.json'),
    )

    if (candidates.length === 1) {
      lessonPath = candidates[0]
    }
  }

  if (!lessonPath) {
    throw new Error(MISSING_LESSON_JSON)
  }

  let lesson: unknown
  try {
    lesson = JSON.parse(
      decodeUtf8(files.get(lessonPath)!, 'lesson.json'),
    )
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error('lesson.json is not valid JSON.')
    }
    throw error
  }

  validateLesson(lesson)

  const assets = new Map<string, Uint8Array>()

  for (const [path, content] of files) {
    if (!path.startsWith('assets/')) continue

    if (path.length === 'assets/'.length) {
      throw new Error('Invalid asset path.')
    }

    assets.set(path, content)
  }

  return { kind: 'structured', lesson, assets }
}

async function readHtmlFiles(
  files: Map<string, Uint8Array>,
): Promise<HtmlLessonArchive> {
  const entryPath = files.has('index.html')
    ? 'index.html'
    : files.has('preview/index.html')
      ? 'preview/index.html'
      : undefined

  if (!entryPath) {
    throw new Error(
      'An HTML lesson ZIP must contain index.html or preview/index.html.',
    )
  }

  const html = decodeUtf8(files.get(entryPath)!, 'The lesson HTML file')

  const trimmed = html.trimStart().toLowerCase()

  if (
    !trimmed ||
    !trimmed.includes('<html') ||
    !trimmed.includes('</html>')
  ) {
    throw new Error(
      'index.html must contain a complete HTML document.',
    )
  }

  return { kind: 'html', html, files, entryPath }
}

export async function readQuestionBankZip(
  bytes: Uint8Array,
): Promise<QuestionBankArchive> {
  const archive = await loadArchive(bytes)
  const files = await readFiles(archive)

  try {
    return await readStructuredFiles(files)
  } catch (error) {
    if (
      !(error instanceof Error) ||
      error.message !== MISSING_LESSON_JSON
    ) {
      throw error
    }

    return readHtmlFiles(files)
  }
}

export async function packageQuestionBankFile(
  file: File,
): Promise<Uint8Array> {
  if (file.size === 0) {
    throw new Error('The selected file is empty.')
  }

  const extension = file.name.split('.').pop()?.toLowerCase()
  const input = new Uint8Array(await file.arrayBuffer())

  if (extension === 'zip') {
    await readQuestionBankZip(input)
    return input
  }

  const archive = new JSZip()

  if (extension === 'html' || extension === 'htm') {
    archive.file('index.html', input)
  } else if (extension === 'json') {
    archive.file('lesson.json', input)
  } else {
    throw new Error('Choose an HTML, JSON, or ZIP question session.')
  }

  const packaged = await archive.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
  })

  await readQuestionBankZip(packaged)
  return packaged
}
