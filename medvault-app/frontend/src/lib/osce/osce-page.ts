import { oscePackageRepository } from './repositories'
import { importOscePackage } from './import-session'
import type {
  OscePackageRecord,
  OsceSection,
  OsceStationIndexEntry,
} from './types'

type OsceView =
  | { level: 'packages' }
  | { level: 'sections'; packageRecord: OscePackageRecord }
  | {
      level: 'stations'
      packageRecord: OscePackageRecord
      section: OsceSection
    }

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!)

const formatDate = (value: string): string => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value

  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date)
}

export class OscePage {
  private view: OsceView = { level: 'packages' }
  private busy = false
  private generation = 0
  private readonly developerMode =
    import.meta.env.DEV || import.meta.env.VITE_ADMIN_MODE === 'true'

  private readonly container: HTMLElement

  constructor(container: HTMLElement) {
    this.container = container
  }

  async render(): Promise<void> {
    const generation = ++this.generation

    this.container.innerHTML = `
      <section class="welcome-section">
        <p class="eyebrow">YOUR LEARNING SPACE</p>
        <h1>OSCE Practice.</h1>
        <p class="welcome-subtitle">
          Prepare for clinical examinations, practise station skills, and track your progress.
        </p>
      </section>
      <section class="dashboard-card question-bank-browser osce-browser">
        <div class="question-bank-toolbar">
          <div class="question-bank-breadcrumbs" data-osce-breadcrumbs></div>
          <button class="secondary-button" type="button" data-osce-refresh>
            Refresh
          </button>
        </div>
        <div class="question-bank-actions" data-osce-actions></div>
        <div class="question-bank-content" data-osce-content>
          <p class="question-bank-loading">Loading your OSCE packages…</p>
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
    if (this.view.level === 'packages') return false

    if (this.view.level === 'stations') {
      this.view = {
        level: 'sections',
        packageRecord: this.view.packageRecord,
      }
    } else {
      this.view = { level: 'packages' }
    }

    await this.load()
    return true
  }

  private getCurriculum(record: OscePackageRecord) {
    return JSON.parse(record.curriculumJson) as {
      curriculum: {
        sections: OsceSection[]
      }
    }
  }

  private async load(generation = this.generation): Promise<void> {
    const content = this.container.querySelector<HTMLElement>(
      '[data-osce-content]',
    )
    if (!content) return

    content.innerHTML = '<p class="question-bank-loading">Loading OSCE content…</p>'

    try {
      if (generation !== this.generation) return

      this.renderBreadcrumbs()
      this.renderActions()

      if (this.view.level === 'packages') {
        const packages = await oscePackageRepository.getAll()
        if (generation !== this.generation) return
        this.renderPackages(packages)
        return
      }

      const sections = this.getCurriculum(this.view.packageRecord).curriculum.sections

      if (this.view.level === 'sections') {
        this.renderSections(sections)
        return
      }

      const currentSectionId = this.view.level === 'stations'
        ? this.view.section.id
        : null

      const section = sections.find(
        (candidate) => candidate.id === currentSectionId,
      )

      if (!section) {
        this.view = {
          level: 'sections',
          packageRecord: this.view.packageRecord,
        }
        await this.load(generation)
        return
      }

      this.view = {
        level: 'stations',
        packageRecord: this.view.packageRecord,
        section,
      }

      this.renderStations(section)
    } catch (error) {
      if (generation !== this.generation) return

      content.innerHTML = `
        <div class="question-bank-empty">
          <h2>Unable to load OSCE content.</h2>
          <p>${escapeHtml(
            error instanceof Error
              ? error.message
              : 'An unexpected error occurred.',
          )}</p>
          <button class="secondary-button" type="button" data-osce-refresh>
            Try again
          </button>
        </div>
      `
    }
  }

  private renderBreadcrumbs(): void {
    const target = this.container.querySelector<HTMLElement>(
      '[data-osce-breadcrumbs]',
    )
    if (!target) return

    const packageRecord =
      this.view.level === 'packages' ? null : this.view.packageRecord

    target.innerHTML = `
      <button type="button" data-osce-root
        ${this.view.level === 'packages' ? 'disabled' : ''}>
        OSCE
      </button>
      ${packageRecord ? `
        <span aria-hidden="true">/</span>
        <button type="button" data-osce-package-crumb
          ${this.view.level === 'sections' ? 'disabled' : ''}>
          ${escapeHtml(packageRecord.packageName)}
        </button>
      ` : ''}
      ${this.view.level === 'stations' ? `
        <span aria-hidden="true">/</span>
        <button type="button" disabled>
          ${escapeHtml(this.view.section.name)}
        </button>
      ` : ''}
    `
  }

  private renderActions(): void {
    const target = this.container.querySelector<HTMLElement>(
      '[data-osce-actions]',
    )
    if (!target) return

    target.innerHTML = this.developerMode && this.view.level === 'packages'
      ? `
        <button class="primary-button" type="button" data-osce-import>
          Import OSCE package
        </button>
      `
      : ''
  }

  private renderPackages(packages: OscePackageRecord[]): void {
    const target = this.container.querySelector<HTMLElement>(
      '[data-osce-content]',
    )
    if (!target) return

    if (!packages.length) {
      target.innerHTML = `
        <div class="question-bank-empty">
          <span class="question-bank-empty-icon" aria-hidden="true">◇</span>
          <h2>Your OSCE library is empty</h2>
          <p>
            Imported OSCE curricula will appear here, organised into sections and stations.
          </p>
          ${this.developerMode ? `
            <button class="primary-button" type="button" data-osce-import>
              Import your first package
            </button>
          ` : ''}
        </div>
      `
      return
    }

    packages.sort((a, b) =>
      a.packageName.localeCompare(b.packageName),
    )

    target.innerHTML = `
      <section class="question-bank-group">
        <div class="question-bank-group-heading">
          <h2>OSCE PACKAGES</h2>
          <span>${packages.length}</span>
        </div>
        <div class="question-bank-card-grid">
          ${packages.map((record) => `
            <div class="question-bank-row">
              <button
                class="question-bank-row-main"
                type="button"
                data-osce-open-package="${escapeHtml(record.uuid)}"
              >
                <span class="question-bank-row-icon" aria-hidden="true">◇</span>
                <span class="question-bank-item-copy">
                  <small class="question-bank-item-type">
                    OSCE CURRICULUM · VERSION ${escapeHtml(record.packageVersion)}
                  </small>
                  <strong>${escapeHtml(record.packageName)}</strong>
                  <span class="question-bank-item-description">
                    ${escapeHtml(record.originalFileName)}
                    · Imported ${escapeHtml(formatDate(record.importedAt))}
                  </span>
                </span>
                <span class="question-bank-row-chevron" aria-hidden="true">›</span>
              </button>
              ${this.developerMode ? `
                <div class="osce-package-management">
                  <button class="secondary-button" type="button"
                    data-osce-rename-package="${escapeHtml(record.uuid)}"
                  >Rename</button>
                  <button class="secondary-button" type="button"
                    data-osce-delete-package="${escapeHtml(record.uuid)}"
                  >Delete</button>
                </div>
              ` : ''}
            </div>
          `).join('')}
        </div>
      </section>
    `
  }

  private renderSections(sections: OsceSection[]): void {
    const target = this.container.querySelector<HTMLElement>(
      '[data-osce-content]',
    )
    if (!target) return

    if (this.view.level === 'sections') {
      const packageValue = JSON.parse(
        this.view.packageRecord.curriculumJson,
      ) as {
        description?: string
        experience?: { type: string; entry: string }
      }

      if (packageValue.experience?.type === 'html') {
        target.innerHTML = `
          <div class="osce-package-introduction">
            <h2>${escapeHtml(this.view.packageRecord.packageName)}</h2>
            <p>${escapeHtml(packageValue.description ?? '')}</p>
          </div>
          <section class="question-bank-group">
            <div class="question-bank-group-heading">
              <h2>INTERACTIVE EXPERIENCE</h2>
            </div>
            <div class="question-bank-row">
              <button
                class="question-bank-row-main"
                type="button"
                data-osce-open-experience="${escapeHtml(this.view.packageRecord.uuid)}"
              >
                <span class="question-bank-row-icon" aria-hidden="true">◇</span>
                <span class="question-bank-item-copy">
                  <small class="question-bank-item-type">HTML EXPERIENCE</small>
                  <strong>Open interactive OSCE</strong>
                  <span class="question-bank-item-description">
                    Launch the complete interactive experience.
                  </span>
                </span>
                <span class="question-bank-row-chevron" aria-hidden="true">›</span>
              </button>
            </div>
          </section>
        `
        return
      }
    }

    if (!sections.length) {
      target.innerHTML = `
        <div class="question-bank-empty">
          <h2>No sections available</h2>
          <p>This curriculum does not contain any sections.</p>
        </div>
      `
      return
    }

    target.innerHTML = `
      ${this.view.level === 'sections' ? `
        <div class="osce-package-introduction">
          <h2>${escapeHtml(this.view.packageRecord.packageName)}</h2>
          <p>${escapeHtml(
            this.getCurriculum(this.view.packageRecord).curriculum.sections.length
              ? JSON.parse(this.view.packageRecord.curriculumJson).description ?? ''
              : '',
          )}</p>
        </div>
      ` : ''}
      <section class="question-bank-group">
        <div class="question-bank-group-heading">
          <h2>CURRICULUM SECTIONS</h2>
          <span>${sections.length}</span>
        </div>
        <div class="question-bank-card-grid">
          ${sections.map((section) => `
            <div class="question-bank-row">
              <button
                class="question-bank-row-main"
                type="button"
                data-osce-open-section="${escapeHtml(section.id)}"
              >
                <span class="question-bank-row-icon" aria-hidden="true">▰</span>
                <span class="question-bank-item-copy">
                  <small class="question-bank-item-type">
                    ${escapeHtml(section.contentType.toUpperCase())} SECTION
                    · ${section.index.length} STATIONS
                  </small>
                  <strong>${escapeHtml(section.name)}</strong>
                  <span class="question-bank-item-description">
                    ${escapeHtml(section.description)}
                  </span>
                </span>
                <span class="question-bank-row-chevron" aria-hidden="true">›</span>
              </button>
            </div>
          `).join('')}
        </div>
      </section>
    `
  }

  private renderStations(section: OsceSection): void {
    const target = this.container.querySelector<HTMLElement>(
      '[data-osce-content]',
    )
    if (!target) return

    const stations = [...section.index].sort((a, b) => a.order - b.order)
    const completeCount = stations.filter(
      (station) => station.status === 'complete',
    ).length
    const pendingCount = stations.length - completeCount

    target.innerHTML = `
      <div class="osce-package-introduction">
        <h2>${escapeHtml(section.name)}</h2>
        <p>${escapeHtml(section.description)}</p>
        <div class="osce-station-summary">
          <span>${completeCount} available</span>
          <span>${pendingCount} pending</span>
          <span>${stations.length} total</span>
        </div>
      </div>
      <section class="question-bank-group">
        <div class="question-bank-group-heading">
          <h2>STATIONS</h2>
          <span>${stations.length}</span>
        </div>
        <div class="question-bank-card-grid">
          ${stations.map((station) => this.renderStationRow(station)).join('')}
        </div>
      </section>
    `
  }

  private renderStationRow(station: OsceStationIndexEntry): string {
    const available = station.status === 'complete'

    return `
      <div class="question-bank-row ${available ? '' : 'osce-station-pending'}">
        <button
          class="question-bank-row-main"
          type="button"
          data-osce-open-station="${escapeHtml(station.id)}"
          ${available ? '' : 'disabled'}
          aria-label="${escapeHtml(station.title)}${available ? '' : ', pending'}"
        >
          <span class="question-bank-row-icon" aria-hidden="true">
            ${available ? '◇' : '○'}
          </span>
          <span class="question-bank-item-copy">
            <small class="question-bank-item-type">
              STATION ${String(station.order).padStart(2, '0')}
              · ${escapeHtml(station.category.toUpperCase())}
              · ${escapeHtml(station.status.toUpperCase())}
            </small>
            <strong>${escapeHtml(station.title)}</strong>
            <span class="question-bank-item-description">
              ${available
                ? `${escapeHtml(station.difficulty.toString())} · ${escapeHtml(station.slug)}`
                : 'Content pending'}
            </span>
          </span>
          <span class="question-bank-row-chevron" aria-hidden="true">
            ${available ? '›' : '—'}
          </span>
        </button>
      </div>
    `
  }

  private handleClick = (event: Event): void => {
    const target = event.target
    if (!(target instanceof Element)) return

    const button = target.closest<HTMLButtonElement>('button')
    if (!button || button.disabled || this.busy) return

    if (button.hasAttribute('data-osce-refresh')) {
      void this.load()
      return
    }

    if (button.hasAttribute('data-osce-root')) {
      this.view = { level: 'packages' }
      void this.load()
      return
    }

    if (button.hasAttribute('data-osce-package-crumb')) {
      if (this.view.level !== 'packages') {
        this.view = {
          level: 'sections',
          packageRecord: this.view.packageRecord,
        }
        void this.load()
      }
      return
    }

    if (button.hasAttribute('data-osce-import')) {
      void this.importPackage()
      return
    }

    const renameUuid = button.dataset.osceRenamePackage
    if (renameUuid) {
      void this.renamePackage(renameUuid)
      return
    }

    const deleteUuid = button.dataset.osceDeletePackage
    if (deleteUuid) {
      void this.deletePackage(deleteUuid)
      return
    }

    const packageUuid = button.dataset.osceOpenPackage
    if (packageUuid) {
      void this.openPackage(packageUuid)
      return
    }

    const sectionId = button.dataset.osceOpenSection
    if (sectionId) {
      this.openSection(sectionId)
      return
    }

    const experiencePackageUuid = button.dataset.osceOpenExperience
    if (experiencePackageUuid) {
      this.openExperience(experiencePackageUuid)
      return
    }

    const stationId = button.dataset.osceOpenStation
    if (stationId) {
      this.openStation(stationId)
    }
  }

  private async renamePackage(uuid: string): Promise<void> {
    const record = await oscePackageRepository.get(uuid)
    if (!record) {
      window.alert('OSCE package not found.')
      return
    }
    const enteredName = window.prompt('Enter a new package name:', record.packageName)
    if (enteredName === null) return
    const packageName = enteredName.trim()
    if (!packageName) {
      window.alert('Package name cannot be empty.')
      return
    }

    this.busy = true
    try {
      await oscePackageRepository.rename(uuid, packageName)
      await this.load()
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to rename package.')
    } finally {
      this.busy = false
    }
  }

  private async deletePackage(uuid: string): Promise<void> {
    const record = await oscePackageRepository.get(uuid)
    if (!record) {
      window.alert('OSCE package not found.')
      return
    }
    const confirmed = window.confirm(
      `Delete "${record.packageName}"? This permanently removes the package, its images, bookmarks and all saved station progress.`,
    )
    if (!confirmed) return

    this.busy = true
    try {
      await oscePackageRepository.delete(uuid)
      await this.load()
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Unable to delete package.')
    } finally {
      this.busy = false
    }
  }

  private async openPackage(uuid: string): Promise<void> {
    const record = await oscePackageRepository.get(uuid)
    if (!record) return

    this.view = { level: 'sections', packageRecord: record }
    await this.load()
  }

  private openSection(sectionId: string): void {
    if (this.view.level !== 'sections') return

    const section = this.getCurriculum(this.view.packageRecord).curriculum.sections
      .find((candidate) => candidate.id === sectionId)

    if (!section) return

    this.view = {
      level: 'stations',
      packageRecord: this.view.packageRecord,
      section,
    }

    void this.load()
  }

  private openStation(stationId: string): void {
    if (this.view.level !== 'stations') return

    const station = this.view.section.index.find(
      (candidate) => candidate.id === stationId,
    )

    if (!station || station.status !== 'complete') return

    this.container.dispatchEvent(new CustomEvent('osce-open-station', {
      bubbles: true,
      detail: {
        packageUuid: this.view.packageRecord.uuid,
        sectionId: this.view.section.id,
        stationId,
      },
    }))
  }

  private openExperience(packageUuid: string): void {
    if (this.view.level !== 'sections'
      || this.view.packageRecord.uuid !== packageUuid) return

    const packageValue = JSON.parse(
      this.view.packageRecord.curriculumJson,
    ) as { experience?: { type: string; entry: string } }

    if (packageValue.experience?.type !== 'html') return

    this.container.dispatchEvent(new CustomEvent('osce-open-experience', {
      bubbles: true,
      detail: {
        packageUuid,
        entry: packageValue.experience.entry,
      },
    }))
  }

  private async importPackage(): Promise<void> {
    if (!this.developerMode || this.busy) return

    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = '.json,.zip,.html,.htm,application/json,application/zip,text/html'
    picker.hidden = true
    document.body.append(picker)

    picker.addEventListener('change', async () => {
      const file = picker.files?.[0]
      picker.remove()
      if (!file) return

      this.busy = true
      const actions = this.container.querySelector<HTMLElement>(
        '[data-osce-actions]',
      )
      actions?.setAttribute('aria-busy', 'true')

      try {
        await importOscePackage(file)
        await this.load()
      } catch (error) {
        window.alert(
          error instanceof Error
            ? error.message
            : 'The OSCE package could not be imported.',
        )
      } finally {
        this.busy = false
        actions?.removeAttribute('aria-busy')
      }
    }, { once: true })

    picker.click()
  }
}
