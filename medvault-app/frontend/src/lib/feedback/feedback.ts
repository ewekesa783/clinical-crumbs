import { supabase } from '../supabase'

export type FeedbackKind = 'bug' | 'idea' | 'content_error' | 'praise' | 'other'
type SendResult = 'sent' | 'queued' | 'signin' | 'limit' | 'error'

type MyRequest = {
  key: string
  id: string | null
  message: string
  topic: string
  day: string
  status: string
  resourceId: string | null
  seen: boolean
}

type QueueItem =
  | { t: 'feedback'; kind: FeedbackKind; message: string; topic: string }
  | { t: 'request'; key: string; message: string; topic: string }

const MINE_KEY = 'cc-my-note-requests'
const QUEUE_KEY = 'cc-feedback-queue'
let prefillText = ''

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage unavailable: carry on without it */
  }
}

const getMine = () => readJson<MyRequest[]>(MINE_KEY, [])
const getQueue = () => readJson<QueueItem[]>(QUEUE_KEY, [])

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  )
}

async function isSignedIn(): Promise<boolean> {
  if (!supabase) return false
  try {
    const { data } = await supabase.auth.getSession()
    return Boolean(data.session)
  } catch {
    return false
  }
}

function errorText(error: unknown): string {
  return String((error as { message?: string } | null)?.message ?? error ?? '')
}

function isNetworkProblem(error: unknown): boolean {
  return !navigator.onLine || /fetch|network|failed to|load failed|timeout/i.test(errorText(error))
}

export function setRequestPrefill(text: string) {
  prefillText = text
}

// ---------------------------------------------------------------- sending ----

async function sendFeedbackNow(item: Extract<QueueItem, { t: 'feedback' }>): Promise<SendResult> {
  if (!supabase) return 'error'
  const { error } = await supabase.rpc('submit_feedback', {
    p_kind: item.kind,
    p_message: item.message,
    p_topic_ref: item.topic || null,
  })
  if (!error) return 'sent'
  if (/rate_limited/.test(errorText(error))) return 'limit'
  if (/not_signed_in/.test(errorText(error))) return 'signin'
  return isNetworkProblem(error) ? 'queued' : 'error'
}

async function sendRequestNow(item: Extract<QueueItem, { t: 'request' }>): Promise<SendResult> {
  if (!supabase) return 'error'
  const { data, error } = await supabase.rpc('submit_note_request', {
    p_message: item.message,
    p_topic_ref: item.topic || null,
  })
  if (!error && typeof data === 'string') {
    const mine = getMine().map((r) => (r.key === item.key ? { ...r, id: data } : r))
    writeJson(MINE_KEY, mine)
    return 'sent'
  }
  if (/rate_limited/.test(errorText(error))) return 'limit'
  if (/not_signed_in/.test(errorText(error))) return 'signin'
  return isNetworkProblem(error) ? 'queued' : 'error'
}

function enqueue(item: QueueItem) {
  writeJson(QUEUE_KEY, [...getQueue(), item])
}

export async function submitFeedback(
  kind: FeedbackKind,
  message: string,
  topic: string,
): Promise<SendResult> {
  if (!(await isSignedIn())) return 'signin'
  const item = { t: 'feedback' as const, kind, message, topic }
  const result = await sendFeedbackNow(item)
  if (result === 'queued') enqueue(item)
  return result
}

export async function submitNoteRequest(message: string, topic: string): Promise<SendResult> {
  if (!(await isSignedIn())) return 'signin'
  const key = `r${Date.now()}${Math.random().toString(36).slice(2, 7)}`
  const item = { t: 'request' as const, key, message, topic }
  const entry: MyRequest = {
    key,
    id: null,
    message,
    topic,
    day: new Date().toISOString().slice(0, 10),
    status: 'new',
    resourceId: null,
    seen: true,
  }
  writeJson(MINE_KEY, [entry, ...getMine()])
  const result = await sendRequestNow(item)
  if (result === 'queued') {
    enqueue(item)
  } else if (result !== 'sent') {
    writeJson(MINE_KEY, getMine().filter((r) => r.key !== key))
  }
  return result
}

export async function flushFeedbackQueue(): Promise<void> {
  const queue = getQueue()
  if (queue.length === 0 || !navigator.onLine || !(await isSignedIn())) return
  const remaining: QueueItem[] = []
  let stop = false
  for (const item of queue) {
    if (stop) {
      remaining.push(item)
      continue
    }
    const result = item.t === 'feedback' ? await sendFeedbackNow(item) : await sendRequestNow(item)
    if (result === 'queued' || result === 'limit' || result === 'signin') {
      remaining.push(item)
      stop = true
    }
  }
  writeJson(QUEUE_KEY, remaining)
}

// ----------------------------------------------------------------- status ----

export async function refreshMyRequests(): Promise<number> {
  const mine = getMine()
  const ids = mine.filter((r) => r.id).map((r) => r.id as string)
  if (!supabase || ids.length === 0 || !(await isSignedIn())) return countReady(mine)
  const { data, error } = await supabase.rpc('my_request_status', { p_ids: ids })
  if (error || !Array.isArray(data)) return countReady(mine)
  const byId = new Map<string, { status: string; fulfilled_resource_id: string | null }>()
  for (const row of data as Array<{ id: string; status: string; fulfilled_resource_id: string | null }>) {
    byId.set(row.id, row)
  }
  const next = mine.map((r) => {
    const row = r.id ? byId.get(r.id) : undefined
    if (!row) return r
    const becameReady = row.status === 'fulfilled' && r.status !== 'fulfilled'
    return {
      ...r,
      status: row.status,
      resourceId: row.fulfilled_resource_id ?? null,
      seen: becameReady ? false : r.seen,
    }
  })
  writeJson(MINE_KEY, next)
  return countReady(next)
}

function countReady(mine: MyRequest[]): number {
  return mine.filter((r) => r.status === 'fulfilled' && !r.seen).length
}

function setNavDot(on: boolean) {
  document
    .querySelectorAll('.nav-item[data-page="request-note"]')
    .forEach((el) => el.classList.toggle('has-request-update', on))
}

export function installFeedbackSync() {
  const run = () => {
    void flushFeedbackQueue()
      .then(() => refreshMyRequests())
      .then((n) => setNavDot(n > 0))
      .catch(() => undefined)
  }
  window.addEventListener('online', run)
  window.setTimeout(run, 4000)
}

// ------------------------------------------------------------------ pages ----

const STATUS_LABEL: Record<string, string> = {
  new: 'Received',
  planned: 'Planned',
  fulfilled: 'Your note is ready',
  declined: 'Not planned for now',
  duplicate: 'Combined with a similar request',
}

function resultMessage(result: SendResult, what: string): string {
  switch (result) {
    case 'sent':
      return `Thank you. Your ${what} was sent. Your name isn't attached to it.`
    case 'queued':
      return `You're offline. Your ${what} is saved and will be sent automatically when you're back online.`
    case 'signin':
      return `Please sign in from the Account page first, then send your ${what}.`
    case 'limit':
      return 'You have sent quite a few today. Please try again tomorrow.'
    default:
      return 'Something went wrong. Please try again in a moment.'
  }
}

let pageTeardown: AbortController | null = null

export function renderRequestNotePage(root: HTMLElement) {
  pageTeardown?.abort()
  pageTeardown = new AbortController()
  const { signal } = pageTeardown
  const prefill = prefillText
  prefillText = ''
  root.innerHTML = `
    <section class="welcome-section">
      <p class="eyebrow">SPEAK UP</p>
      <h1>Request a note.</h1>
      <p class="welcome-subtitle">Tell us what you would like a note on. Your name isn't attached to your request.</p>
    </section>

    <section class="dashboard-card fb-card" data-fb-ready hidden></section>

    <section class="dashboard-card fb-card">
      <h2>What do you need?</h2>
      <label class="fb-label" for="fb-request-text">Your request</label>
      <textarea id="fb-request-text" class="fb-input" rows="4" maxlength="1000"
        placeholder="e.g. A note on diabetic ketoacidosis in children">${esc(prefill)}</textarea>
      <label class="fb-label" for="fb-request-topic">Topic (optional)</label>
      <input id="fb-request-topic" class="fb-input" type="text" maxlength="200"
        placeholder="e.g. Paediatrics, Endocrine" />
      <p class="fb-hint">Please don't include patient details.</p>
      <div class="fb-actions">
        <button class="account-secondary-action fb-send" type="button" data-fb-send-request>Send request</button>
        <span class="fb-status" role="status" aria-live="polite" data-fb-request-status></span>
      </div>
    </section>

    <section class="dashboard-card fb-card">
      <h2>Most requested</h2>
      <p class="fb-hint">Tap "I need this too" so we know what matters most.</p>
      <div data-fb-public><p class="fb-hint">Loading…</p></div>
    </section>

    <section class="dashboard-card fb-card">
      <h2>Your requests</h2>
      <p class="fb-hint">Only you can see this list. It is kept on this device.</p>
      <div data-fb-mine></div>
    </section>
  `

  const textEl = root.querySelector<HTMLTextAreaElement>('#fb-request-text')
  const topicEl = root.querySelector<HTMLInputElement>('#fb-request-topic')
  const statusEl = root.querySelector<HTMLElement>('[data-fb-request-status]')
  const sendBtn = root.querySelector<HTMLButtonElement>('[data-fb-send-request]')
  const publicEl = root.querySelector<HTMLElement>('[data-fb-public]')
  const mineEl = root.querySelector<HTMLElement>('[data-fb-mine]')
  const readyEl = root.querySelector<HTMLElement>('[data-fb-ready]')

  const drawMine = () => {
    if (!mineEl) return
    const mine = getMine()
    if (mine.length === 0) {
      mineEl.innerHTML = '<p class="fb-hint">You have not sent a request yet.</p>'
    } else {
      mineEl.innerHTML = mine
        .map((r) => {
          const label = r.id ? (STATUS_LABEL[r.status] ?? 'Received') : 'Waiting to send'
          return `<div class="fb-row"><div><strong>${esc(r.message)}</strong>
            <span class="fb-meta">${esc(r.day)}</span></div>
            <span class="fb-pill${r.status === 'fulfilled' ? ' is-ready' : ''}">${esc(label)}</span></div>`
        })
        .join('')
    }
    const ready = mine.filter((r) => r.status === 'fulfilled')
    if (readyEl) {
      readyEl.hidden = ready.length === 0
      readyEl.innerHTML = ready.length
        ? `<h2>Your note is ready</h2>
           ${ready.map((r) => `<p>${esc(r.message)}</p>`).join('')}
           <button class="account-secondary-action fb-send" type="button" data-fb-open-library>Open the library</button>`
        : ''
    }
  }

  const drawPublic = async () => {
    if (!publicEl) return
    if (!supabase || !(await isSignedIn())) {
      publicEl.innerHTML = '<p class="fb-hint">Sign in to see what others are asking for.</p>'
      return
    }
    const { data, error } = await supabase.rpc('list_public_note_requests')
    if (error || !Array.isArray(data)) {
      publicEl.innerHTML = '<p class="fb-hint">Could not load this right now.</p>'
      return
    }
    const rows = data as Array<{
      id: string
      message: string
      topic_ref: string | null
      vote_count: number
      status: string
      i_voted: boolean
    }>
    if (rows.length === 0) {
      publicEl.innerHTML = '<p class="fb-hint">Nothing here yet. Popular requests will appear here.</p>'
      return
    }
    publicEl.innerHTML = rows
      .map(
        (r) => `<div class="fb-row"><div><strong>${esc(r.message)}</strong>
          <span class="fb-meta">${r.vote_count} ${r.vote_count === 1 ? 'person needs' : 'people need'} this${r.status === 'planned' ? ' · Planned' : ''}</span></div>
          <button class="account-secondary-action fb-vote" type="button" data-fb-vote="${esc(r.id)}"${r.i_voted ? ' disabled' : ''}>${r.i_voted ? 'You need this too' : 'I need this too'}</button></div>`,
      )
      .join('')
  }

  root.addEventListener('click', async (event) => {
    const target = event.target as HTMLElement
    const vote = target.closest<HTMLButtonElement>('[data-fb-vote]')
    if (vote && supabase) {
      vote.disabled = true
      const { error } = await supabase.rpc('vote_note_request', { p_request_id: vote.dataset.fbVote })
      if (error) vote.disabled = false
      else void drawPublic()
      return
    }
    if (target.closest('[data-fb-open-library]')) {
      const mine = getMine().map((r) => (r.status === 'fulfilled' ? { ...r, seen: true } : r))
      writeJson(MINE_KEY, mine)
      setNavDot(false)
      document.querySelector<HTMLElement>('.nav-item[data-page="library"]')?.click()
    }
 }, { signal })

  sendBtn?.addEventListener('click', async () => {
    const message = (textEl?.value ?? '').trim()
    if (message.length < 3) {
      if (statusEl) statusEl.textContent = 'Please write a little more.'
      return
    }
    sendBtn.disabled = true
    const result = await submitNoteRequest(message, (topicEl?.value ?? '').trim())
    sendBtn.disabled = false
    if (statusEl) statusEl.textContent = resultMessage(result, 'request')
    if (result === 'sent' || result === 'queued') {
      if (textEl) textEl.value = ''
      if (topicEl) topicEl.value = ''
      drawMine()
      void drawPublic()
    }
  })

  drawMine()
  void drawPublic()
  void refreshMyRequests().then((n) => {
    setNavDot(n > 0)
    drawMine()
  })
}

export function mountFeedbackSection(root: HTMLElement) {
  root.insertAdjacentHTML(
    'beforeend',
    `<section class="settings-section" data-fb-settings>
      <div class="settings-section-heading">
        <div>
          <p class="eyebrow">FEEDBACK</p>
          <h2>Tell us what you think.</h2>
          <p>Report a problem, suggest an idea, or flag a mistake in a note. Your name isn't attached.</p>
        </div>
      </div>
      <div class="fb-card">
        <label class="fb-label" for="fb-kind">What is this about?</label>
        <select id="fb-kind" class="fb-input">
          <option value="bug">Something is broken</option>
          <option value="idea">An idea or suggestion</option>
          <option value="content_error">Report an error in a note</option>
          <option value="praise">Something I like</option>
          <option value="other">Something else</option>
        </select>
        <div data-fb-topic-wrap hidden>
          <label class="fb-label" for="fb-topic">Which note? (title or topic)</label>
          <input id="fb-topic" class="fb-input" type="text" maxlength="200" />
        </div>
        <label class="fb-label" for="fb-message">Your message</label>
        <textarea id="fb-message" class="fb-input" rows="4" maxlength="2000"></textarea>
        <p class="fb-hint">Please don't include patient details.</p>
        <div class="fb-actions">
          <button class="account-secondary-action fb-send" type="button" data-fb-send>Send feedback</button>
          <span class="fb-status" role="status" aria-live="polite" data-fb-status></span>
        </div>
      </div>
    </section>`,
  )
  const section = root.querySelector<HTMLElement>('[data-fb-settings]')
  if (!section) return
  const kindEl = section.querySelector<HTMLSelectElement>('#fb-kind')
  const wrap = section.querySelector<HTMLElement>('[data-fb-topic-wrap]')
  const topicEl = section.querySelector<HTMLInputElement>('#fb-topic')
  const msgEl = section.querySelector<HTMLTextAreaElement>('#fb-message')
  const statusEl = section.querySelector<HTMLElement>('[data-fb-status]')
  const btn = section.querySelector<HTMLButtonElement>('[data-fb-send]')

  kindEl?.addEventListener('change', () => {
    if (wrap) wrap.hidden = kindEl.value !== 'content_error'
  })
  btn?.addEventListener('click', async () => {
    const message = (msgEl?.value ?? '').trim()
    if (message.length < 3) {
      if (statusEl) statusEl.textContent = 'Please write a little more.'
      return
    }
    btn.disabled = true
    const kind = (kindEl?.value ?? 'other') as FeedbackKind
    const topic = kind === 'content_error' ? (topicEl?.value ?? '').trim() : ''
    const result = await submitFeedback(kind, message, topic)
    btn.disabled = false
    if (statusEl) statusEl.textContent = resultMessage(result, 'feedback')
    if ((result === 'sent' || result === 'queued') && msgEl) msgEl.value = ''
  })
}
