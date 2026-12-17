import { supabase } from '../supabase'
import { isAdminBuild } from './admin-mode'

type RequestRow = {
  id: string
  message: string
  topic_ref: string | null
  created_day: string
  status: string
  is_public: boolean
  vote_count: number
  fulfilled_resource_id: string | null
  admin_note: string | null
}

type FeedbackRow = {
  id: string
  kind: string
  message: string
  topic_ref: string | null
  created_day: string
  status: string
  admin_note: string | null
}

const REQUEST_STATUSES: Array<[string, string]> = [
  ['new', 'New'],
  ['planned', 'Planned'],
  ['fulfilled', 'Fulfilled'],
  ['declined', 'Declined'],
  ['duplicate', 'Duplicate'],
]
const FEEDBACK_STATUSES: Array<[string, string]> = [
  ['new', 'New'],
  ['planned', 'Planned'],
  ['done', 'Done'],
  ['dismissed', 'Dismissed'],
]
const KIND_LABEL: Record<string, string> = {
  bug: 'Something is broken',
  idea: 'Idea',
  content_error: 'Error in a note',
  praise: 'Something they like',
  other: 'Other',
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  )
}

function options(list: Array<[string, string]>, current: string): string {
  return list
    .map(([value, label]) => `<option value="${value}"${value === current ? ' selected' : ''}>${label}</option>`)
    .join('')
}

async function amAdmin(): Promise<boolean> {
  if (!supabase) return false
  try {
    const { data, error } = await supabase.rpc('is_admin')
    return !error && data === true
  } catch {
    return false
  }
}

export function installAdminInboxBadge() {
  if (!isAdminBuild || !supabase) return
  const client = supabase
  const run = async () => {
    try {
      if (!(await amAdmin())) return
      const [a, b] = await Promise.all([
        client.from('note_requests').select('id', { count: 'exact', head: true }).eq('status', 'new'),
        client.from('feedback_items').select('id', { count: 'exact', head: true }).eq('status', 'new'),
      ])
      const total = (a.count ?? 0) + (b.count ?? 0)
      document
        .querySelectorAll('.nav-item[data-page="admin-inbox"]')
        .forEach((el) => el.classList.toggle('has-request-update', total > 0))
    } catch {
      /* the badge is a convenience only */
    }
  }
  window.setTimeout(() => void run(), 4000)
  window.addEventListener('online', () => void run())
}

let teardown: AbortController | null = null

function statusTag(status: string, label: string): string {
  return `<span class="fb-pill ai-status ai-status-${esc(status)}">${esc(label)}</span>`
}

export async function renderAdminInbox(root: HTMLElement) {
  teardown?.abort()
  teardown = new AbortController()
  const { signal } = teardown

  const head = `<section class="welcome-section ai-head"><p class="eyebrow">ADMIN</p><h1>Inbox.</h1></section>`
  root.innerHTML = `${head}<div class="dashboard-card fb-card"><p class="fb-hint">Loading…</p></div>`

  if (!isAdminBuild || !supabase) {
    root.innerHTML = `${head}<div class="dashboard-card fb-card"><p class="fb-hint">The inbox is only available in the admin app.</p></div>`
    return
  }
  if (!(await amAdmin())) {
    root.innerHTML = `${head}<div class="dashboard-card fb-card"><p class="fb-hint">This account is not an administrator, or you are not signed in. Sign in with your admin account from the Account page.</p></div>`
    return
  }
  const client = supabase

  let tab: 'requests' | 'feedback' = 'requests'
  let showAll = false
  const expanded = new Set<string>()

  const labelOf = (list: Array<[string, string]>, value: string) =>
    list.find(([v]) => v === value)?.[1] ?? value

  const draw = async () => {
    const [reqRes, fbRes] = await Promise.all([
      client
        .from('note_requests')
        .select('id,message,topic_ref,created_day,status,is_public,vote_count,fulfilled_resource_id,admin_note')
        .order('vote_count', { ascending: false })
        .order('created_day', { ascending: false })
        .limit(200),
      client
        .from('feedback_items')
        .select('id,kind,message,topic_ref,created_day,status,admin_note')
        .order('created_day', { ascending: false })
        .limit(200),
    ])
    const requests = (reqRes.data ?? []) as RequestRow[]
    const feedback = (fbRes.data ?? []) as FeedbackRow[]
    const isOpen = (s: string) => s === 'new' || s === 'planned'
    const openReq = requests.filter((r) => isOpen(r.status))
    const openFb = feedback.filter((f) => isOpen(f.status))
    const reqList = showAll ? requests : openReq
    const fbList = showAll ? feedback : openFb

    const reqRows = reqList
      .map((r) => {
        const open = expanded.has(r.id)
        const meta = [
          esc(r.created_day),
          r.topic_ref ? esc(r.topic_ref) : '',
          `${r.vote_count} ${r.vote_count === 1 ? 'vote' : 'votes'}`,
          r.is_public ? 'Public' : '',
        ]
          .filter(Boolean)
          .join(' · ')
        return `<article class="ai-item" data-ai-request="${esc(r.id)}">
          <button type="button" class="ai-summary" data-ai-toggle aria-expanded="${open}">
            <span class="ai-main"><span class="ai-text">${esc(r.message)}</span><span class="ai-meta">${meta}</span></span>
            ${statusTag(r.status, labelOf(REQUEST_STATUSES, r.status))}
          </button>
          <div class="ai-edit"${open ? '' : ' hidden'}>
            <p class="ai-full">${esc(r.message)}</p>
            <div class="ai-grid">
              <label>Status<select class="fb-input" data-f="status">${options(REQUEST_STATUSES, r.status)}</select></label>
              <label class="ai-check"><input type="checkbox" data-f="public"${r.is_public ? ' checked' : ''}> Let others vote on it</label>
            </div>
            <div data-f-resource-wrap${r.status === 'fulfilled' ? '' : ' hidden'}>
              <label>Which note answers it?<input class="fb-input" type="text" maxlength="200" data-f="resource" value="${esc(r.fulfilled_resource_id ?? '')}"></label>
            </div>
            <label>Private note<textarea class="fb-input" rows="2" maxlength="1000" data-f="note">${esc(r.admin_note ?? '')}</textarea></label>
            <div class="fb-actions">
              <button class="account-secondary-action fb-send" type="button" data-ai-save-request>Save</button>
              <button class="account-secondary-action" type="button" data-ai-delete-request>Delete</button>
              <span class="fb-status" role="status"></span>
            </div>
          </div></article>`
      })
      .join('')

    const fbRows = fbList
      .map((f) => {
        const open = expanded.has(f.id)
        const meta = [esc(KIND_LABEL[f.kind] ?? f.kind), esc(f.created_day), f.topic_ref ? esc(f.topic_ref) : '']
          .filter(Boolean)
          .join(' · ')
        return `<article class="ai-item" data-ai-feedback="${esc(f.id)}">
          <button type="button" class="ai-summary" data-ai-toggle aria-expanded="${open}">
            <span class="ai-main"><span class="ai-text">${esc(f.message)}</span><span class="ai-meta">${meta}</span></span>
            ${statusTag(f.status, labelOf(FEEDBACK_STATUSES, f.status))}
          </button>
          <div class="ai-edit"${open ? '' : ' hidden'}>
            <p class="ai-full">${esc(f.message)}</p>
            <div class="ai-grid">
              <label>Status<select class="fb-input" data-f="status">${options(FEEDBACK_STATUSES, f.status)}</select></label>
            </div>
            <label>Private note<textarea class="fb-input" rows="2" maxlength="1000" data-f="note">${esc(f.admin_note ?? '')}</textarea></label>
            <div class="fb-actions">
              <button class="account-secondary-action fb-send" type="button" data-ai-save-feedback>Save</button>
              <button class="account-secondary-action" type="button" data-ai-delete-feedback>Delete</button>
              <span class="fb-status" role="status"></span>
            </div>
          </div></article>`
      })
      .join('')

    const loadError = reqRes.error || fbRes.error
    const rows = tab === 'requests' ? reqRows : fbRows
    root.innerHTML = `
      ${head}
      <div class="ai-controls">
        <div class="ai-tabs" role="tablist">
          <button type="button" role="tab" class="${tab === 'requests' ? 'is-active' : ''}" data-ai-tab="requests">Requests <b>${openReq.length}</b></button>
          <button type="button" role="tab" class="${tab === 'feedback' ? 'is-active' : ''}" data-ai-tab="feedback">Feedback <b>${openFb.length}</b></button>
        </div>
        <label class="ai-all"><input type="checkbox" data-ai-all${showAll ? ' checked' : ''}> Finished</label>
        <button class="ai-refresh" type="button" data-ai-refresh aria-label="Refresh">↻</button>
      </div>
      ${loadError ? `<p class="fb-hint">Could not load everything: ${esc(loadError.message)}</p>` : ''}
      <section class="dashboard-card ai-list">
        ${rows || '<p class="fb-hint ai-empty">Nothing here.</p>'}
      </section>`
  }

  root.addEventListener(
    'change',
    (event) => {
      const el = event.target as HTMLElement
      if (el.matches('[data-ai-all]')) {
        showAll = (el as HTMLInputElement).checked
        void draw()
      } else if (el.matches('[data-f="status"]')) {
        const card = el.closest<HTMLElement>('[data-ai-request]')
        const wrap = card?.querySelector<HTMLElement>('[data-f-resource-wrap]')
        if (wrap) wrap.hidden = (el as HTMLSelectElement).value !== 'fulfilled'
      }
    },
    { signal },
  )

  root.addEventListener(
    'click',
    async (event) => {
      const target = event.target as HTMLElement
      const tabBtn = target.closest<HTMLElement>('[data-ai-tab]')
      if (tabBtn) {
        tab = tabBtn.dataset.aiTab === 'feedback' ? 'feedback' : 'requests'
        void draw()
        return
      }
      if (target.closest('[data-ai-refresh]')) {
        void draw()
        return
      }

      const card = target.closest<HTMLElement>('[data-ai-request],[data-ai-feedback]')
      if (!card) return
      const isRequest = card.hasAttribute('data-ai-request')
      const id = (isRequest ? card.dataset.aiRequest : card.dataset.aiFeedback) ?? ''
      const table = isRequest ? 'note_requests' : 'feedback_items'
      const status = card.querySelector<HTMLElement>('.fb-status')
      const field = <T extends HTMLElement>(name: string) => card.querySelector<T>(`[data-f="${name}"]`)

      const toggle = target.closest<HTMLElement>('[data-ai-toggle]')
      if (toggle) {
        const panel = card.querySelector<HTMLElement>('.ai-edit')
        if (panel) {
          panel.hidden = !panel.hidden
          toggle.setAttribute('aria-expanded', String(!panel.hidden))
          if (panel.hidden) expanded.delete(id)
          else expanded.add(id)
        }
        return
      }

      if (target.closest('[data-ai-delete-request],[data-ai-delete-feedback]')) {
        if (!window.confirm('Delete this permanently?')) return
        const { error } = await client.from(table).delete().eq('id', id)
        if (error) {
          if (status) status.textContent = 'Could not delete: ' + error.message
        } else {
          expanded.delete(id)
          void draw()
        }
        return
      }

      if (target.closest('[data-ai-save-request],[data-ai-save-feedback]')) {
        const note = field<HTMLTextAreaElement>('note')?.value.trim() || null
        const newStatus = field<HTMLSelectElement>('status')?.value ?? 'new'
        const patch: Record<string, unknown> = { status: newStatus, admin_note: note }
        if (isRequest) {
          patch.is_public = field<HTMLInputElement>('public')?.checked ?? false
          patch.fulfilled_resource_id =
            newStatus === 'fulfilled' ? field<HTMLInputElement>('resource')?.value.trim() || null : null
        }
        const { error } = await client.from(table).update(patch).eq('id', id)
        if (status) status.textContent = error ? 'Could not save: ' + error.message : 'Saved.'
        if (!error) {
          expanded.delete(id)
          window.setTimeout(() => void draw(), 500)
        }
      }
    },
    { signal },
  )

  await draw()
}
