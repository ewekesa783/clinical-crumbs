import { osceAssetRepository, oscePackageRepository } from './repositories'
import {
  getOsceProgress,
  markOsceStationOpened,
  startOsceAttempt,
  completeOsceAttempt,
  toggleOsceChecklistItem,
  revealOsceHiddenInformation,
  saveOsceCandidateNotes,
  saveOsceExaminerResponse,
  resetOsceStationProgress,
  flushOsceProgress,
} from './progress'
import { toggleOsceBookmark } from './bookmarks'
import type {
  OsceCurriculumPackage,
  OsceStation,
  OsceStationProgress,
} from './types'

const esc = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!)

const list = (items: string[]): string => items.length
  ? `<ul class="question-bank-content-list">${items.map(
      (item) => `<li>${esc(item)}</li>`,
    ).join('')}</ul>`
  : '<p class="osce-reader-muted">Not provided in this station.</p>'

export class OsceReader {
  private readonly container: HTMLElement
  private readonly onBack: () => void

  private packageUuid = ''
  private sectionId = ''
  private station: OsceStation | null = null
  private progress: OsceStationProgress | null = null
  private bookmarked = false
  private feedbackVisible = false
  private busy = false
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private pendingSave: Promise<void> = Promise.resolve()
  private openGeneration = 0
  private assetUrls = new Map<string, string>()

  constructor(container: HTMLElement, onBack: () => void) {
    this.container = container
    this.onBack = onBack
  }

  async open(
    packageUuid: string,
    sectionId: string,
    stationId: string,
  ): Promise<void> {
    this.destroy(false)
    const generation = ++this.openGeneration

    this.packageUuid = packageUuid
    this.sectionId = sectionId
    this.feedbackVisible = false
    this.container.innerHTML =
      '<p class="question-bank-loading">Opening OSCE station…</p>'

    try {
      const record = await oscePackageRepository.get(packageUuid)
      if (generation !== this.openGeneration) return
      if (!record) throw new Error('OSCE package not found.')

      const curriculumPackage = JSON.parse(
        record.curriculumJson,
      ) as OsceCurriculumPackage

      const section = curriculumPackage.curriculum.sections.find(
        (item) => item.id === sectionId,
      )
      if (!section) throw new Error('OSCE section not found.')

      const station = section.stations.find(
        (item) => item.id === stationId,
      )
      if (!station) throw new Error('OSCE station not found.')

      this.station = station

      const assets = await osceAssetRepository.getForPackage(packageUuid)
      if (generation !== this.openGeneration) return

      this.clearAssetUrls()
      for (const asset of assets) {
        this.assetUrls.set(asset.path, URL.createObjectURL(asset.blob))
      }

      const options = this.progressOptions()
      this.progress = await getOsceProgress(options)
      if (generation !== this.openGeneration) return

      this.progress = await markOsceStationOpened(options)
      if (generation !== this.openGeneration) return

      this.bookmarked = await this.getBookmarkState()
      if (generation !== this.openGeneration) return

      this.render()
    } catch (error) {
      if (generation !== this.openGeneration) return
      this.clearAssetUrls()

      this.container.innerHTML = `
        <section class="question-bank-reader">
          <button class="secondary-button" type="button" data-osce-back>
            ← OSCE
          </button>
          <div class="question-bank-empty">
            <h2>Unable to open this station</h2>
            <p>${esc(error instanceof Error ? error.message : 'Unexpected error.')}</p>
          </div>
        </section>`

      this.container.querySelector('[data-osce-back]')
        ?.addEventListener('click', () => this.goBack())
    }
  }

  async flushProgress(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
      this.persistTextFields()
    }

    await this.pendingSave
    await flushOsceProgress()
  }

  async goBack(): Promise<void> {
    await this.flushProgress()
    this.onBack()
  }

  destroy(clear = true): void {
    this.openGeneration++

    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }

    if (clear) this.container.innerHTML = ''
    this.clearAssetUrls()

    this.station = null
    this.progress = null
  }

  private progressOptions() {
    return {
      packageUuid: this.packageUuid,
      sectionId: this.sectionId,
      stationId: this.station?.id ?? '',
      checklistLength: this.station?.checklist.length ?? 0,
    }
  }

  private async getBookmarkState(): Promise<boolean> {
    const { isOsceStationBookmarked } = await import('./bookmarks')
    return isOsceStationBookmarked({
      packageUuid: this.packageUuid,
      sectionId: this.sectionId,
      stationId: this.station?.id ?? '',
    })
  }

  private clearAssetUrls(): void {
    for (const url of this.assetUrls.values()) {
      URL.revokeObjectURL(url)
    }
    this.assetUrls.clear()
  }

  private renderVisuals(station: OsceStation): string {
    const visuals = station.visuals
    if (!visuals) return ''

    const emoji = typeof visuals.emoji === 'string'
      ? visuals.emoji.trim()
      : ''

    const images = Array.isArray(visuals.images) ? visuals.images : []

    const imageMarkup = images.map((item) => {
      if (!item || typeof item.path !== 'string') return ''

      const src = this.assetUrls.get(item.path)
      if (!src) return ''

      const alt = typeof item.alt === 'string' && item.alt.trim()
        ? item.alt
        : station.title

      const caption = typeof item.caption === 'string' && item.caption.trim()
        ? `<figcaption>${esc(item.caption)}</figcaption>`
        : ''

      return `<figure class="osce-visual-figure">
        <img src="${esc(src)}" alt="${esc(alt)}" loading="lazy">
        ${caption}
      </figure>`
    }).join('')

    if (!emoji && !imageMarkup) return ''

    return `<section class="osce-reader-section osce-visual-panel">
      ${emoji ? `<span class="osce-visual-emoji" aria-hidden="true">${esc(emoji)}</span>` : ''}
      ${imageMarkup ? `<div class="osce-visual-gallery">${imageMarkup}</div>` : ''}
    </section>`
  }

  private render(): void {
    const station = this.station
    const progress = this.progress
    if (!station || !progress) return

    const completedCount = progress.checklistCompleted
      .filter(Boolean).length
    const percentage = station.checklist.length
      ? Math.round(completedCount / station.checklist.length * 100)
      : 0

    const attemptActive = Boolean(progress.startedAt && !progress.completedAt)

    const feedbackUnlocked = this.feedbackVisible
      || Boolean(progress.completedAt)

    this.container.innerHTML = `
      <section class="question-bank-reader osce-reader">
        <header class="question-bank-reader-header">
          <button class="secondary-button" type="button" data-osce-back>
            ← OSCE
          </button>
          <div>
            <p class="eyebrow">OSCE PRACTICE · ${esc(station.category)}</p>
            <h1>${esc(station.title)}</h1>
          </div>
          <button
            class="secondary-button"
            type="button"
            data-osce-bookmark
            aria-pressed="${this.bookmarked}"
          >${this.bookmarked ? '★ Saved' : '☆ Save'}</button>
        </header>

        <div class="osce-reader-meta">
          <span>Difficulty ${esc(station.difficulty)}/5</span>
          <span>${completedCount}/${station.checklist.length} checklist items</span>
          <span>${progress.attempts} attempts</span>
        </div>

        <div class="question-bank-reader-progress">
          <span style="width:${percentage}%"></span>
        </div>

        <main class="question-bank-lesson-page osce-reader-content">
          <section class="osce-reader-section osce-candidate-brief">
            <p class="eyebrow">CANDIDATE BRIEF</p>
            <h2>Station instructions</h2>
            <h3>Information</h3>
            <p>${esc(station.candidate.information)}</p>
            <h3>Your task</h3>
            <p>${esc(station.candidate.task)}</p>

            <div class="osce-reader-actions">
              <button
                class="primary-button"
                type="button"
                data-osce-start
                ${attemptActive ? 'disabled' : ''}
              >${attemptActive ? 'Attempt in progress' : progress.attempts ? 'Start another attempt' : 'Start attempt'}</button>
              ${progress.startedAt
                ? `<span class="osce-reader-muted">Started ${esc(new Date(progress.startedAt).toLocaleString())}</span>`
                : ''}
            </div>
          </section>

          ${this.renderVisuals(station)}

          <section class="osce-reader-section">
            <p class="eyebrow">PRACTICE</p>
            <h2>Examination checklist</h2>
            <p class="osce-reader-muted">
              Mark each item as you complete it during your examination.
            </p>
            <div class="osce-checklist">
              ${station.checklist.map((item, index) => `
                <label class="osce-checklist-item">
                  <input
                    type="checkbox"
                    data-osce-checklist="${index}"
                    ${progress.checklistCompleted[index] ? 'checked' : ''}
                    ${attemptActive ? '' : 'disabled'}
                  >
                  <span>${esc(item)}</span>
                </label>
              `).join('')}
            </div>
          </section>

          <section class="osce-reader-section">
            <p class="eyebrow">EXAMINER INTERACTION</p>
            <h2>Request findings</h2>
            <p class="osce-reader-muted">
              Select an action to receive the corresponding examiner information.
              Previously revealed findings remain available.
            </p>
            <div class="osce-hidden-information">
              ${station.hiddenInformation.map((item) => {
                const revealed = progress.revealedHiddenInformation
                  .includes(item.id)

                return `
                  <article class="osce-hidden-item ${revealed ? 'is-revealed' : ''}">
                    <div>
                      <strong>${esc(item.label)}</strong>
                      <small>${esc(item.triggerType)} · ${esc(item.triggerAction)}</small>
                    </div>
                    ${revealed
                      ? `<p>${esc(item.content)}</p>`
                      : `<button
                          class="secondary-button"
                          type="button"
                          data-osce-reveal="${esc(item.id)}"
                          ${attemptActive ? '' : 'disabled'}
                        >Perform action / Request finding</button>`
                    }
                  </article>
                `
              }).join('')}
            </div>
          </section>

          <section class="osce-reader-section">
            <p class="eyebrow">YOUR WORKING NOTES</p>
            <h2>Candidate notes</h2>
            <textarea
              class="osce-reader-textarea"
              data-osce-notes
              rows="5"
              ${attemptActive ? '' : 'disabled'}
              placeholder="Record your observations, findings and working thoughts…"
            >${esc(progress.candidateNotes)}</textarea>
            <small class="osce-reader-save-status" data-osce-save-status>
              Changes save automatically.
            </small>
          </section>

          <section class="osce-reader-section">
            <p class="eyebrow">VIVA PRACTICE</p>
            <h2>Examiner questions</h2>
            ${station.examinerQuestions.map((question, index) => `
              <article class="osce-examiner-question">
                <h3>${index + 1}. ${esc(question)}</h3>
                <textarea
                  class="osce-reader-textarea"
                  data-osce-response="${index}"
                  rows="3"
                  ${attemptActive ? '' : 'disabled'}
                  placeholder="Your response…"
                >${esc(progress.examinerResponses[String(index)] ?? '')}</textarea>
              </article>
            `).join('')}
          </section>

          <section class="osce-reader-section osce-completion">
            <p class="eyebrow">END OF ATTEMPT</p>
            <h2>Finish your practice</h2>
            <p class="osce-reader-muted">
              Complete the station when you are ready to review the assessment
              criteria and model feedback.
            </p>
            ${progress.completedAt
              ? `<p class="osce-reader-completed">Attempt completed ${esc(new Date(progress.completedAt).toLocaleString())}</p>`
              : ''}
            <button
              class="primary-button"
              type="button"
              data-osce-complete
              ${attemptActive ? '' : 'disabled'}
            >${progress.completedAt ? 'Attempt completed' : 'Complete attempt and reveal feedback'}</button>
          </section>

          ${feedbackUnlocked ? this.renderFeedback(station) : `
            <section class="osce-reader-feedback-locked">
              <p class="eyebrow">ASSESSMENT & FEEDBACK</p>
              <h2>Feedback is concealed</h2>
              <p>
                Complete the attempt above to reveal the marking criteria,
                model answer and examiner guidance.
              </p>
              <button
                class="secondary-button"
                type="button"
                data-osce-reveal-feedback
              >Reveal feedback now</button>
            </section>
          `}

          <section class="osce-reader-section osce-reset-section">
            <button
              class="secondary-button"
              type="button"
              data-osce-reset
            >Reset this station's progress</button>
          </section>
        </main>
      </section>
    `

    this.bindEvents()
  }

  private renderFeedback(station: OsceStation): string {
    return `
      <section class="osce-reader-section osce-reader-feedback">
        <p class="eyebrow">ASSESSMENT & FEEDBACK</p>
        <h2>Marking domains</h2>
        <p class="osce-reader-total-marks">
          Total marks: <strong>${esc(station.marking.totalMarks)}</strong>
        </p>
        <div class="osce-marking-domains">
          ${station.marking.domains.map((domain) => `
            <div><span>${esc(domain.domain)}</span><strong>${esc(domain.marks)}</strong></div>
          `).join('')}
        </div>

        <h3>Model answer</h3>
        ${list(station.modelAnswer)}

        <h3>Critical errors</h3>
        ${list(station.criticalError)}

        <h3>Major omissions</h3>
        ${list(station.majorOmissions)}

        <h3>Minor omissions</h3>
        ${list(station.minorOmissions)}

        <h3>Clinical interpretation</h3>
        <p>${esc(station.reasoning.interpretation)}</p>

        <h3>Differential diagnoses</h3>
        ${list(station.reasoning.differentials)}

        <h3>Initial management</h3>
        <p>${esc(station.reasoning.initialManagement)}</p>

        <h3>High-yield reasoning</h3>
        <p>${esc(station.reasoning.highYield)}</p>

        <h3>Key takeaways</h3>
        ${list(station.takeaways)}
      </section>
    `
  }

  private bindEvents(): void {
    this.container.querySelector('[data-osce-back]')
      ?.addEventListener('click', () => void this.goBack())

    this.container.querySelector('[data-osce-start]')
      ?.addEventListener('click', () => void this.startAttempt())

    this.container.querySelector('[data-osce-bookmark]')
      ?.addEventListener('click', () => void this.toggleBookmark())

    this.container.querySelector('[data-osce-complete]')
      ?.addEventListener('click', () => void this.completeAttempt())

    this.container.querySelector('[data-osce-reveal-feedback]')
      ?.addEventListener('click', () => {
        this.feedbackVisible = true
        this.render()
      })

    this.container.querySelector('[data-osce-reset]')
      ?.addEventListener('click', () => void this.resetProgress())

    this.container.querySelectorAll<HTMLInputElement>(
      '[data-osce-checklist]',
    ).forEach((input) => {
      input.addEventListener('change', () => {
        void this.updateChecklist(
          Number(input.dataset.osceChecklist),
          input.checked,
        )
      })
    })

    this.container.querySelectorAll<HTMLElement>(
      '[data-osce-reveal]',
    ).forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.osceReveal
        if (id) void this.revealInformation(id)
      })
    })

    this.container.querySelector<HTMLTextAreaElement>('[data-osce-notes]')
      ?.addEventListener('input', () => this.scheduleTextSave())

    this.container.querySelectorAll<HTMLTextAreaElement>(
      '[data-osce-response]',
    ).forEach((input) => {
      input.addEventListener('input', () => this.scheduleTextSave())
    })
  }

  private async startAttempt(): Promise<void> {
    if (
      this.busy
      || (this.progress?.startedAt && !this.progress.completedAt)
    ) return
    this.busy = true

    try {
      this.progress = await startOsceAttempt(this.progressOptions())
      this.render()
    } catch (error) {
      this.showError(error)
    } finally {
      this.busy = false
    }
  }

  private async updateChecklist(index: number, checked: boolean): Promise<void> {
    try {
      this.progress = await toggleOsceChecklistItem(
        this.progressOptions(),
        index,
        checked,
      )
      this.updateChecklistSummary()
    } catch (error) {
      this.showError(error)
    }
  }

  private async revealInformation(id: string): Promise<void> {
    try {
      this.progress = await revealOsceHiddenInformation(
        this.progressOptions(),
        id,
      )
      this.render()
    } catch (error) {
      this.showError(error)
    }
  }

  private async toggleBookmark(): Promise<void> {
    if (this.busy) return
    this.busy = true

    try {
      this.bookmarked = await toggleOsceBookmark({
        packageUuid: this.packageUuid,
        sectionId: this.sectionId,
        stationId: this.station?.id ?? '',
      })
      this.render()
    } catch (error) {
      this.showError(error)
    } finally {
      this.busy = false
    }
  }

  private async completeAttempt(): Promise<void> {
    if (this.busy) return
    this.busy = true

    try {
      await this.flushProgress()
      this.progress = await completeOsceAttempt(this.progressOptions())
      this.feedbackVisible = true
      this.render()
    } catch (error) {
      this.showError(error)
    } finally {
      this.busy = false
    }
  }

  private async resetProgress(): Promise<void> {
    if (this.busy || !window.confirm(
      'Reset all saved progress, notes and revealed findings for this station?',
    )) return

    this.busy = true

    try {
      if (this.saveTimer !== null) {
        clearTimeout(this.saveTimer)
        this.saveTimer = null
      }

      await this.pendingSave
      this.progress = await resetOsceStationProgress(this.progressOptions())
      this.feedbackVisible = false
      this.render()
    } catch (error) {
      this.showError(error)
    } finally {
      this.busy = false
    }
  }

  private scheduleTextSave(): void {
    if (this.saveTimer !== null) clearTimeout(this.saveTimer)

    const status = this.container.querySelector<HTMLElement>(
      '[data-osce-save-status]',
    )
    if (status) status.textContent = 'Saving…'

    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.persistTextFields()
    }, 400)
  }

  private persistTextFields(): void {
    const notes = this.container.querySelector<HTMLTextAreaElement>(
      '[data-osce-notes]',
    )?.value

    const responses = Array.from(
      this.container.querySelectorAll<HTMLTextAreaElement>(
        '[data-osce-response]',
      ),
    ).map((input) => ({
      index: Number(input.dataset.osceResponse),
      value: input.value,
    }))

    if (notes === undefined) return

    this.pendingSave = this.pendingSave
      .catch(() => undefined)
      .then(async () => {
        this.progress = await saveOsceCandidateNotes(
          this.progressOptions(),
          notes,
        )

        for (const response of responses) {
          this.progress = await saveOsceExaminerResponse(
            this.progressOptions(),
            response.index,
            response.value,
          )
        }

        const status = this.container.querySelector<HTMLElement>(
          '[data-osce-save-status]',
        )
        if (status) status.textContent = 'All changes saved.'
      })
      .catch((error) => {
        console.warn('Could not save OSCE notes', error)
        const status = this.container.querySelector<HTMLElement>(
          '[data-osce-save-status]',
        )
        if (status) status.textContent = 'Could not save changes.'
      })
  }

  private updateChecklistSummary(): void {
    const progress = this.progress
    const station = this.station
    if (!progress || !station) return

    const completed = progress.checklistCompleted.filter(Boolean).length
    const percentage = station.checklist.length
      ? Math.round(completed / station.checklist.length * 100)
      : 0

    const meta = this.container.querySelector<HTMLElement>(
      '.osce-reader-meta',
    )
    if (meta) {
      meta.innerHTML = `
        <span>Difficulty ${esc(station.difficulty)}/5</span>
        <span>${completed}/${station.checklist.length} checklist items</span>
        <span>${progress.attempts} attempts</span>
      `
    }

    const bar = this.container.querySelector<HTMLElement>(
      '.question-bank-reader-progress span',
    )
    if (bar) bar.style.width = `${percentage}%`
  }

  private showError(error: unknown): void {
    window.alert(
      error instanceof Error
        ? error.message
        : 'The OSCE action could not be completed.',
    )
  }
}
