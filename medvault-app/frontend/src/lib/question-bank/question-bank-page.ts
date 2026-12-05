import { isAdminBuild } from '../admin/admin-mode'
import {
  questionBankFolderRepository,
  questionBankSessionRepository,
} from './repositories'
import type { QuestionBankFolder, QuestionBankSession } from './types'
import { importQuestionBankSession } from './import-session'
import { questionBankPackageStorage } from './package-storage'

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
  private generation = 0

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

  async goBack(): Promise<boolean> {
    if (this.folderPath.length === 0) return false
    this.folderPath.pop()
    await this.load()
    return true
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

    target.innerHTML = isAdminBuild ? `
      <div class="library-admin-toolbar">
        <button type="button" class="library-admin-tool" data-qb-create-folder>
          <span aria-hidden="true">＋</span>
          <span>Create folder</span>
        </button>
        <button type="button" class="library-admin-tool" data-qb-import-session>
          <span aria-hidden="true">＋</span>
          <span>Add session</span>
        </button>
      </div>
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
                ${isAdminBuild ? `
                  <div class="question-bank-row-menu library-admin-entry-actions">
                    <button type="button" data-qb-rename="${folder.uuid}">Rename</button>
                    <button type="button" data-qb-delete="${folder.uuid}">Delete</button>
                  </div>
                ` : ''}
                <button class="question-bank-row-main" type="button" data-qb-open-folder="${folder.uuid}">
                  <span class="question-bank-row-icon" aria-hidden="true">▰</span>
                  <span class="question-bank-item-copy">
                    <small class="question-bank-item-type">FOLDER</small>
                    <strong>${escapeHtml(folder.name)}</strong>
                    <span class="question-bank-item-description">Browse question sessions</span>
                  </span>
                  <span class="question-bank-row-chevron" aria-hidden="true">›</span>
                </button>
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
                ${isAdminBuild ? `
                  <div class="question-bank-row-menu library-admin-entry-actions">
                    <button type="button" data-qb-rename-session="${session.uuid}">Rename</button>
                    <button type="button" data-qb-delete-session="${session.uuid}">Delete</button>
                  </div>
                ` : ''}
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
    if (!button || button.disabled) return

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

    if (isAdminBuild && button.hasAttribute('data-qb-create-folder')) {
      void this.createFolder(this.folderPath.at(-1)?.uuid ?? null)
      return
    }

    if (isAdminBuild && button.hasAttribute('data-qb-import-session')) {
      void this.importSession()
      return
    }

    if (isAdminBuild && button.dataset.qbRenameSession) {
      void this.renameSession(button.dataset.qbRenameSession)
      return
    }

    if (isAdminBuild && button.dataset.qbDeleteSession) {
      void this.deleteSession(button.dataset.qbDeleteSession)
      return
    }

    if (isAdminBuild && button.dataset.qbRename) {
      void this.renameFolder(button.dataset.qbRename)
      return
    }

    if (isAdminBuild && button.dataset.qbDelete) {
      void this.deleteFolder(button.dataset.qbDelete)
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
    }
  }


  private async importSession(): Promise<void> {
    if (!isAdminBuild) return

    let folderUuid = this.folderPath.at(-1)?.uuid

    if (!folderUuid) {
      const folders = await questionBankFolderRepository.getAll()
      if (!folders.length) {
        window.alert('Create a Question Bank folder before importing a session.')
        return
      }

      const byUuid = new Map(folders.map((folder) => [folder.uuid, folder]))
      const getPath = (folder: QuestionBankFolder): string => {
        const parts = [folder.name]
        let parentUuid = folder.parentUuid
        const visited = new Set([folder.uuid])

        while (parentUuid) {
          if (visited.has(parentUuid)) break
          visited.add(parentUuid)
          const parent = byUuid.get(parentUuid)
          if (!parent) break
          parts.unshift(parent.name)
          parentUuid = parent.parentUuid
        }

        return parts.join(' / ')
      }

      const choices = folders
        .slice()
        .sort((a, b) => getPath(a).localeCompare(getPath(b)))
      const selection = window.prompt(
        `Choose the destination folder by number:\n\n${choices.map((folder, index) => `${index + 1}. ${getPath(folder)}`).join('\n')}`,
        '1',
      )

      if (selection === null) return
      const index = Number(selection) - 1
      if (!Number.isInteger(index) || index < 0 || index >= choices.length) {
        window.alert('Please enter a valid folder number.')
        return
      }
      folderUuid = choices[index].uuid
    }

    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = '.zip,.html,.htm,.json,application/zip,text/html,application/json'
    picker.hidden = true
    document.body.append(picker)

    picker.addEventListener('change', async () => {
      const file = picker.files?.[0]
      picker.remove()
      if (!file) return

      const suggestedTitle = file.name.replace(/\.(zip|html?|json)$/i, '').trim()
      const title = window.prompt('Name this question session:', suggestedTitle)
      if (title === null) return

      const actions = this.container.querySelector<HTMLElement>('[data-qb-actions]')
      actions?.setAttribute('aria-busy', 'true')

      try {
        await importQuestionBankSession({ file, folderUuid: folderUuid!, title })
        await this.load()
        window.alert('Question session imported successfully.')
      } catch (error) {
        window.alert(
          error instanceof Error
            ? error.message
            : 'The Question Bank session could not be imported.',
        )
      } finally {
        actions?.removeAttribute('aria-busy')
      }
    }, { once: true })

    picker.click()
  }

  private async createFolder(parentUuid: string | null): Promise<void> {
    if (!isAdminBuild) return

    const name = window.prompt('Name this Question Bank folder:')
    if (name === null) return
    const cleanName = name.trim()
    if (!cleanName) {
      window.alert('A folder name is required.')
      return
    }

    const all = await questionBankFolderRepository.getAll()
    const siblings = all.filter((item) => item.parentUuid === parentUuid)
    if (siblings.some((item) => item.name.trim().toLowerCase() === cleanName.toLowerCase())) {
      window.alert('A folder with this name already exists at this level.')
      return
    }

    const now = new Date().toISOString()
    await questionBankFolderRepository.save({
      uuid: questionBankFolderRepository.createUuid(),
      parentUuid,
      name: cleanName,
      sortOrder: siblings.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1,
      createdAt: now,
      updatedAt: now,
    })
    await this.load()
  }

  private async renameSession(uuid: string): Promise<void> {
    if (!isAdminBuild) return

    const session = await questionBankSessionRepository.getByUuid(uuid)
    if (!session) return

    const title = window.prompt('Rename this question session:', session.title)
    if (title === null) return

    const cleanTitle = title.trim()
    if (!cleanTitle) {
      window.alert('A session name is required.')
      return
    }

    await questionBankSessionRepository.save({
      ...session,
      title: cleanTitle,
    })

    await this.load()
  }

  private async deleteSession(uuid: string): Promise<void> {
    if (!isAdminBuild) return

    const session = await questionBankSessionRepository.getByUuid(uuid)
    if (!session) return

    if (!window.confirm(
      `Delete the question session "${session.title}"? Its saved progress record will be retained. This action cannot be undone.`
    )) return

    try {
      await questionBankPackageStorage.deleteSessionPackage(
        session.relativeFilePath,
      )
      await questionBankSessionRepository.deleteByUuid(uuid)

      // Preserve question_bank_progress; do not reset or alter any answers.
      await this.load()
    } catch (error) {
      console.error('Could not delete Question Bank session:', error)
      window.alert('The question session could not be deleted. Please try again.')
    }
  }

  private async renameFolder(uuid: string): Promise<void> {
    if (!isAdminBuild) return

    const folder = await questionBankFolderRepository.getByUuid(uuid)
    if (!folder) return

    const name = window.prompt('Rename this folder:', folder.name)
    if (name === null) return
    const cleanName = name.trim()
    if (!cleanName) {
      window.alert('A folder name is required.')
      return
    }

    const all = await questionBankFolderRepository.getAll()
    if (all.some((item) =>
      item.uuid !== uuid &&
      item.parentUuid === folder.parentUuid &&
      item.name.trim().toLowerCase() === cleanName.toLowerCase()
    )) {
      window.alert('A folder with this name already exists at this level.')
      return
    }

    await questionBankFolderRepository.save({
      ...folder,
      name: cleanName,
      updatedAt: new Date().toISOString(),
    })

    this.folderPath = this.folderPath.map((item) =>
      item.uuid === uuid ? { ...item, name: cleanName } : item
    )
    await this.load()
  }

  private async deleteFolder(uuid: string): Promise<void> {
    if (!isAdminBuild) return

    const all = await questionBankFolderRepository.getAll()
    const root = all.find((item) => item.uuid === uuid)
    if (!root) return

    const branch = new Set<string>([uuid])
    let changed = true
    while (changed) {
      changed = false
      for (const item of all) {
        if (item.parentUuid && branch.has(item.parentUuid) && !branch.has(item.uuid)) {
          branch.add(item.uuid)
          changed = true
        }
      }
    }

    const sessions = await questionBankSessionRepository.getAll()
    const affectedSessions = sessions.filter((item) => branch.has(item.folderUuid))
    if (affectedSessions.length) {
      window.alert(
        `Cannot delete "${root.name}" because this folder branch contains ${affectedSessions.length} question session(s). Move or remove those sessions first. Their saved progress has been protected.`
      )
      return
    }

    const count = branch.size
    if (!window.confirm(
      `Delete "${root.name}" and its ${count - 1} descendant folder(s)? This cannot be undone.`
    )) return

    for (const folderUuid of branch) {
      await questionBankFolderRepository.deleteByUuid(folderUuid)
    }

    if (this.folderPath.some((item) => branch.has(item.uuid))) {
      this.folderPath = this.folderPath.filter((item) => !branch.has(item.uuid))
    }
    await this.load()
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


}
