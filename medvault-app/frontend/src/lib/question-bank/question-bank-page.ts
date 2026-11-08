import {
  questionBankFolderRepository,
  questionBankSessionRepository,
} from './repositories'
import { importQuestionBankSession } from './import-session'
import type { QuestionBankFolder, QuestionBankSession } from './types'

interface QuestionBankContents {
  folders: QuestionBankFolder[]
  sessions: QuestionBankSession[]
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!)

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export class QuestionBankPage {
  private folderPath: QuestionBankFolder[] = []
  private busy = false
  private generation = 0
  private readonly developerMode = import.meta.env.DEV

  private readonly container: HTMLElement

  constructor(container: HTMLElement) {
    this.container = container
  }

  async render(): Promise<void> {
    const generation = ++this.generation
    this.container.innerHTML = `
      <section class="welcome-section">
        <p class="eyebrow">YOUR LEARNING SPACE</p>
        <h1>Question Bank.</h1>
        <p class="welcome-subtitle">Test and strengthen your clinical knowledge.</p>
      </section>
      <section class="dashboard-card question-bank-browser">
        <div class="question-bank-toolbar">
          <div class="question-bank-breadcrumbs" data-qb-breadcrumbs></div>
          <button class="secondary-button" type="button" data-qb-refresh>Refresh</button>
        </div>
        <div class="question-bank-actions" data-qb-actions></div>
        <div class="question-bank-content" data-qb-content>
          <p class="question-bank-loading">Loading your question sessions…</p>
        </div>
      </section>
    `

    this.container.addEventListener('click', this.handleClick)
    await this.load(generation)
  }

  destroy(): void {
    this.generation += 1
    this.container.removeEventListener('click', this.handleClick)
  }

  private async load(generation = this.generation): Promise<void> {
    const content = this.container.querySelector<HTMLElement>('[data-qb-content]')
    if (!content) return

    content.innerHTML = '<p class="question-bank-loading">Loading your question sessions…</p>'

    try {
      const [allFolders, allSessions] = await Promise.all([
        questionBankFolderRepository.getChildren(
          this.folderPath.at(-1)?.uuid ?? null,
        ),
        this.folderPath.length
          ? questionBankSessionRepository.getByFolderUuid(this.folderPath.at(-1)!.uuid)
          : Promise.resolve([]),
      ])

      if (generation !== this.generation) return

      this.renderBreadcrumbs()
      this.renderActions()

      const contents: QuestionBankContents = {
        folders: allFolders,
        sessions: allSessions,
      }

      this.renderContents(contents)
    } catch (error) {
      if (generation !== this.generation) return
      content.innerHTML = `
        <div class="question-bank-empty">
          <h2>Unable to load the Question Bank.</h2>
          <p>${escapeHtml(error instanceof Error ? error.message : 'An unexpected error occurred.')}</p>
          <button class="secondary-button" type="button" data-qb-refresh>Try again</button>
        </div>
      `
    }
  }

  private renderBreadcrumbs(): void {
    const target = this.container.querySelector<HTMLElement>('[data-qb-breadcrumbs]')
    if (!target) return

    target.innerHTML = `
      <button type="button" data-qb-root ${this.folderPath.length === 0 ? 'disabled' : ''}>
        Question Bank
      </button>
      ${this.folderPath.map((folder, index) => `
        <span aria-hidden="true">/</span>
        <button type="button" data-qb-crumb="${index}" ${index === this.folderPath.length - 1 ? 'disabled' : ''}>
          ${escapeHtml(folder.name)}
        </button>
      `).join('')}
    `
  }

  private renderActions(): void {
    const target = this.container.querySelector<HTMLElement>('[data-qb-actions]')
    if (!target) return

    target.innerHTML = this.developerMode ? `
      <button class="secondary-button" type="button" data-qb-create-folder>
        + New folder
      </button>
      ${this.folderPath.length ? `
        <button class="primary-button" type="button" data-qb-import>
          Import session
        </button>
      ` : ''}
    ` : ''
  }

  private renderContents(contents: QuestionBankContents): void {
    const target = this.container.querySelector<HTMLElement>('[data-qb-content]')
    if (!target) return

    if (!contents.folders.length && !contents.sessions.length) {
      const root = this.folderPath.length === 0
      target.innerHTML = `
        <div class="question-bank-empty">
          <span class="question-bank-empty-icon">${root ? '▱' : '◇'}</span>
          <h2>${root ? 'Your Question Bank is empty' : 'This folder is empty'}</h2>
          <p>${root
            ? 'Your question folders will appear here.'
            : 'Subfolders and question sessions will appear here.'}</p>
        </div>
      `
      return
    }

    target.innerHTML = `
      ${contents.folders.length ? `
        <section class="question-bank-group">
          <div class="question-bank-group-heading">
            <h2>FOLDERS</h2>
            <span>${contents.folders.length}</span>
          </div>
          <div class="question-bank-card-grid">
            ${contents.folders.map((folder) => `
              <div class="question-bank-row">
                <button class="question-bank-row-main" type="button" data-qb-open-folder="${folder.uuid}">
                  <span class="question-bank-row-icon" aria-hidden="true">▰</span>
                  <span class="question-bank-item-copy">
                    <small class="question-bank-item-type">FOLDER</small>
                    <strong>${escapeHtml(folder.name)}</strong>
                    <span class="question-bank-item-description">Browse question sessions</span>
                  </span>
                  <span class="question-bank-row-chevron" aria-hidden="true">›</span>
                </button>
                ${this.developerMode ? `
                  <div class="question-bank-row-menu">
                    <button type="button" data-qb-rename-folder="${folder.uuid}">Rename</button>
                    <button type="button" data-qb-delete-folder="${folder.uuid}">Delete</button>
                  </div>
                ` : ''}
              </div>
            `).join('')}
          </div>
        </section>
      ` : ''}
      ${contents.sessions.length ? `
        <section class="question-bank-group">
          <div class="question-bank-group-heading">
            <h2>QUESTION SESSIONS</h2>
            <span>${contents.sessions.length}</span>
          </div>
          <div class="question-bank-card-grid">
            ${contents.sessions.map((session) => `
              <div class="question-bank-row">
                <button class="question-bank-row-main" type="button" data-qb-open-session="${session.uuid}">
                  <span class="question-bank-row-icon" aria-hidden="true">◇</span>
                  <span class="question-bank-session-label">
                    <small class="question-bank-item-type">QUESTION SESSION</small>
                    <strong>${escapeHtml(session.title)}</strong>
                    <small class="question-bank-item-description">
                      ${escapeHtml(session.originalFileName)} · ${formatBytes(session.fileSizeBytes)}
                    </small>
                  </span>
                  <span class="question-bank-row-chevron" aria-hidden="true">›</span>
                </button>
                ${this.developerMode ? `
                  <div class="question-bank-row-menu">
                    <button type="button" data-qb-rename-session="${session.uuid}">Rename</button>
                    <button type="button" data-qb-delete-session="${session.uuid}">Delete</button>
                  </div>
                ` : ''}
              </div>
            `).join('')}
          </div>
        </section>
      ` : ''}
    `
  }

  private handleClick = (event: Event): void => {
    const target = event.target
    if (!(target instanceof Element)) return

    const button = target.closest<HTMLButtonElement>('button')
    if (!button || button.disabled || this.busy) return

    if (button.hasAttribute('data-qb-refresh')) {
      void this.load()
      return
    }

    if (button.hasAttribute('data-qb-root')) {
      this.folderPath = []
      void this.load()
      return
    }

    const crumb = button.dataset.qbCrumb
    if (crumb !== undefined) {
      this.folderPath = this.folderPath.slice(0, Number(crumb) + 1)
      void this.load()
      return
    }

    const folderId = button.dataset.qbOpenFolder
    if (folderId) {
      void this.openFolder(folderId)
      return
    }

    const sessionId = button.dataset.qbOpenSession
    if (sessionId) {
      this.openSession(sessionId)
      return
    }

    if (button.hasAttribute('data-qb-create-folder')) {
      void this.createFolder()
      return
    }

    if (button.hasAttribute('data-qb-import')) {
      void this.importSession()
      return
    }

    const renameFolderId = button.dataset.qbRenameFolder
    if (renameFolderId) {
      void this.renameFolder(renameFolderId)
      return
    }

    const deleteFolderId = button.dataset.qbDeleteFolder
    if (deleteFolderId) {
      void this.deleteFolder(deleteFolderId)
      return
    }

    const renameSessionId = button.dataset.qbRenameSession
    if (renameSessionId) {
      void this.renameSession(renameSessionId)
      return
    }

    const deleteSessionId = button.dataset.qbDeleteSession
    if (deleteSessionId) {
      void this.deleteSession(deleteSessionId)
    }
  }

  async openFolderFromDashboard(uuid: string): Promise<void> {
    const folders = await questionBankFolderRepository.getAll()
    const foldersByUuid = new Map(folders.map((folder) => [folder.uuid, folder]))
    const folderPath: QuestionBankFolder[] = []
    const visited = new Set<string>()

    let current = foldersByUuid.get(uuid)

    if (!current) return

    while (current) {
      if (visited.has(current.uuid)) {
        console.warn('A circular Question Bank folder hierarchy was detected.')
        return
      }

      visited.add(current.uuid)
      folderPath.unshift(current)

      current = current.parentUuid
        ? foldersByUuid.get(current.parentUuid)
        : undefined
    }

    this.folderPath = folderPath

    const generation = ++this.generation
    await this.load(generation)
  }

  private async openFolder(uuid: string): Promise<void> {
    const folder = await questionBankFolderRepository.getByUuid(uuid)
    if (!folder) return
    this.folderPath.push(folder)
    await this.load()
  }

  private openSession(uuid: string): void {
    this.container.dispatchEvent(new CustomEvent('question-bank-open-session', {
      bubbles: true,
      detail: { uuid },
    }))
  }

  private async withBusy(action: () => Promise<void>): Promise<void> {
    if (this.busy) return
    this.busy = true
    const actions = this.container.querySelector<HTMLElement>('[data-qb-actions]')
    if (actions) actions.setAttribute('aria-busy', 'true')

    try {
      await action()
      await this.load()
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'The action could not be completed.')
    } finally {
      this.busy = false
      if (actions) actions.removeAttribute('aria-busy')
    }
  }

  private async askName(title: string, initial = ''): Promise<string | null> {
    const result = window.prompt(title, initial)
    const value = result?.trim()
    return value || null
  }

  private async createFolder(): Promise<void> {
    if (!this.developerMode) return
    const name = await this.askName('New folder')
    if (!name) return

    await this.withBusy(async () => {
      const parentUuid = this.folderPath.at(-1)?.uuid ?? null
      const siblings = await questionBankFolderRepository.getChildren(parentUuid)
      const now = new Date().toISOString()

      await questionBankFolderRepository.save({
        uuid: questionBankFolderRepository.createUuid(),
        parentUuid,
        name,
        sortOrder: siblings.length,
        createdAt: now,
        updatedAt: now,
      })
    })
  }

  private async renameFolder(uuid: string): Promise<void> {
    if (!this.developerMode) return
    const folder = await questionBankFolderRepository.getByUuid(uuid)
    if (!folder) return
    const name = await this.askName('Rename folder', folder.name)
    if (!name) return

    await this.withBusy(async () => {
      await questionBankFolderRepository.save({
        ...folder,
        name,
        updatedAt: new Date().toISOString(),
      })
    })
  }

  private async deleteFolder(uuid: string): Promise<void> {
    if (!this.developerMode) return
    const folder = await questionBankFolderRepository.getByUuid(uuid)
    if (!folder || !window.confirm(
      `Permanently delete "${folder.name}", all nested folders and all sessions inside them?`,
    )) return

    await this.withBusy(async () => {
      const folders = await questionBankFolderRepository.getAll()
      const sessions = await questionBankSessionRepository.getAll()
      const ids = new Set([uuid])

      let changed = true
      while (changed) {
        changed = false
        for (const candidate of folders) {
          if (candidate.parentUuid && ids.has(candidate.parentUuid) && !ids.has(candidate.uuid)) {
            ids.add(candidate.uuid)
            changed = true
          }
        }
      }

      const { questionBankPackageStorage } = await import('./package-storage')
      for (const session of sessions) {
        if (ids.has(session.folderUuid)) {
          await questionBankPackageStorage.deleteSessionPackage(session.relativeFilePath)
          await questionBankSessionRepository.deleteByUuid(session.uuid)
        }
      }

      for (const id of ids) {
        await questionBankFolderRepository.deleteByUuid(id)
      }
    })
  }

  private async importSession(): Promise<void> {
    if (!this.developerMode) return
    const folderUuid = this.folderPath.at(-1)?.uuid
    if (!folderUuid) return

    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = '.html,.htm,.json,.zip'
    picker.hidden = true
    document.body.append(picker)

    picker.addEventListener('change', async () => {
      const file = picker.files?.[0]
      picker.remove()
      if (!file) return

      const title = await this.askName(
        'Question session title',
        file.name.replace(/\.[^.]+$/, ''),
      )
      if (!title) return

      await this.withBusy(async () => {
        await importQuestionBankSession({ file, folderUuid, title })
      })
    }, { once: true })

    picker.click()
  }

  private async renameSession(uuid: string): Promise<void> {
    if (!this.developerMode) return
    const session = await questionBankSessionRepository.getByUuid(uuid)
    if (!session) return
    const title = await this.askName('Rename session', session.title)
    if (!title) return

    await this.withBusy(async () => {
      await questionBankSessionRepository.save({ ...session, title })
    })
  }

  private async deleteSession(uuid: string): Promise<void> {
    if (!this.developerMode) return
    const session = await questionBankSessionRepository.getByUuid(uuid)
    if (!session || !window.confirm(`Delete "${session.title}"? This cannot be undone.`)) return

    await this.withBusy(async () => {
      const { questionBankPackageStorage } = await import('./package-storage')
      await questionBankPackageStorage.deleteSessionPackage(session.relativeFilePath)
      await questionBankSessionRepository.deleteByUuid(uuid)
    })
  }
}
