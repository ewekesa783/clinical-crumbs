import { installPressSwell } from './lib/ui/press-swell'
import './style.css'
import { isAdminBuild } from './lib/admin/admin-mode'
import { applyAppFontScale } from './lib/app-font-scale'
import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { startAppUpdateChecks } from './lib/app-update/app-update'
import { startSyncScheduler } from './lib/sync/sync-scheduler'
import starterLibraryArchiveUrl from '../../assets/bootstrap/medvault-starter-library.zip?url'
import { installStarterLibrary } from './lib/library/starter-library'
import { getInstalledContentVersion } from './lib/library/remote-content-updater'
import {
  getNotifications,
  getUnreadNotificationCount,
  markAllNotificationsRead,
  markNotificationRead,
} from './lib/notifications/notification-store'
import {
  checkAndInstallContentUpdate,
  subscribeToContentUpdates,
} from './lib/library/content-update-coordinator'
import { goBackInLibrary, handleLibraryClick, openLibraryResource, renderLibraryPage, updateActiveLessonReadingPreferences } from './lib/library/library-page'
import { getReadingHistory } from './lib/library/reading-history'
import { getReadingPreferences, saveReadingPreferences } from './lib/library/reading-preferences'
import { clearAllBookmarks, getBookmarks, removeBookmark } from './lib/library/bookmarks'
import { searchLibraryAndNotes } from './lib/library/search'
import { androidAuthCallbackUrl, auth } from './lib/auth'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import { QuestionBankPage } from './lib/question-bank/question-bank-page'
import { QuestionBankReader } from './lib/question-bank/question-bank-reader'
import { OscePage } from './lib/osce/osce-page'
import { oscePackageRepository } from './lib/osce/repositories'
import { OsceReader } from './lib/osce/osce-reader'
import { installOsceDashboardTile } from './lib/osce/dashboard-tile'
import { installAdminInboxBadge, renderAdminInbox } from './lib/admin/admin-inbox'
import {
  installFeedbackSync,
  mountFeedbackSection,
  renderRequestNotePage,
  setRequestPrefill,
} from './lib/feedback/feedback'
import { getQuestionBankDashboardStats } from './lib/question-bank/dashboard-stats'
import {
  getAllLessonProgress,
  getLessonProgress,
  saveLessonProgress,
} from './lib/question-bank/lesson-progress'
import {
  questionBankSessionRepository,
} from './lib/question-bank/repositories'

const isAndroidApp = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'

// Remove only the withdrawn OSCE package before allowing content updates.
// The replacement package and the OSCE feature itself are not affected.
// Admin builds are deliberately excluded.
const retiredOsceCleanupPromise: Promise<boolean> = (async () => {
  if (isAdminBuild) return true

  const retiredOscePackageUuids: readonly string[] = [
    '58f3c257-8c23-426e-8edf-7cf368480eb2', // "paediatrics-and-child-health", imported 27 Nov 2026
  ]

  try {
    for (const uuid of retiredOscePackageUuids) {
      if (await oscePackageRepository.get(uuid)) {
        await oscePackageRepository.delete(uuid)
      }
    }
    return true
  } catch (error) {
    console.warn('Could not remove a retired OSCE package; content updates are blocked.', error)
    return false
  }
})()


let lastAutomaticContentCheckAt = 0

function runAutomaticContentUpdateCheck(): void {
  if (isAdminBuild) return
  const now = Date.now()
  if (now - lastAutomaticContentCheckAt < 60_000) return

  lastAutomaticContentCheckAt = now
  void retiredOsceCleanupPromise
    .then((retirementComplete) => {
      if (!retirementComplete) {
        console.error('Automatic content update skipped because retired OSCE cleanup did not complete.')
        return
      }
      return checkAndInstallContentUpdate('automatic')
    })
    .catch((error) => {
      console.error('Automatic content update check failed:', error)
    })
}


document.documentElement.classList.toggle('is-android-app', isAndroidApp)

const app = document.querySelector<HTMLDivElement>('#app')

if (!app) {
  throw new Error('Application root element was not found.')
}

applyAppFontScale(getReadingPreferences().fontScale)
// Low-memory phones: keep the springs, drop the blur (see glass-motion CSS).
if ((navigator as Navigator & { deviceMemory?: number }).deviceMemory !== undefined
  && (navigator as Navigator & { deviceMemory?: number }).deviceMemory! <= 3) {
  document.documentElement.classList.add('cc-lite')
}

installPressSwell()
if (!isAndroidApp) installOsceDashboardTile()
if (!isAdminBuild) installFeedbackSync()
if (isAdminBuild) installAdminInboxBadge()

app.innerHTML = `
  <div class="app-shell">
    <div class="android-drawer-backdrop" data-android-drawer-backdrop hidden></div>
    <aside class="android-drawer" id="android-navigation-drawer" aria-label="Main navigation" aria-hidden="true" inert>
      <div class="android-drawer-brand">
        <img src="/assets/branding/clinical_crumbs_logo.png" alt="" />
        <span>Clinical Crumbs</span>
      </div>
      <div class="android-drawer-account" data-drawer-account-status>Checking account status…</div>
      <nav class="android-drawer-nav" aria-label="Main navigation">
        <a class="nav-item active" href="#" data-page="home"><span class="nav-icon">⌂</span><span>Home</span></a>
        <a class="nav-item" href="#" data-page="library"><span class="nav-icon">▤</span><span>Library</span></a>
        <a class="nav-item" href="#" data-page="question-bank"><span class="nav-icon">▦</span><span>Quiz</span></a>
        <a class="nav-item" href="#" data-page="osce"><span class="nav-icon">✓</span><span>OSCE</span></a>
      </nav>
      <nav class="android-drawer-nav android-drawer-preferences" aria-label="Preferences">
        ${isAdminBuild ? '<a class="nav-item" href="#" data-page="admin-inbox"><span class="nav-icon">✉</span><span>Inbox</span></a>' : '<a class="nav-item" href="#" data-page="request-note"><span class="nav-icon">✎</span><span>Request a note</span></a>'}
        <a class="nav-item" href="#" data-page="settings"><span class="nav-icon">⚙</span><span>Settings</span></a>
      </nav>
      <div class="android-drawer-version">v${__APP_VERSION__}</div>
    </aside>

    <aside class="sidebar">
      <a class="brand" href="#" aria-label="Clinical Crumbs home">
        <img
          class="brand-logo"
          src="/assets/branding/clinical_crumbs_logo.png"
          alt=""
        />
        <span class="brand-name">Clinical Crumbs</span>
      </a>

      <div class="sidebar-section">
        <span class="sidebar-label">WORKSPACE</span>
        <nav class="primary-nav" aria-label="Main navigation">
          <a class="nav-item active" href="#" data-page="home">
            <span class="nav-icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 10 8.5-7 8.5 7"/><path d="M5.5 9v11h13V9"/><path d="M9.5 20v-6h5v6"/></svg></span>
            <span>Home</span>
          </a>
          <a class="nav-item" href="#" data-page="library">
            <span class="nav-icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4.5h6a3 3 0 0 1 3 3v13a3 3 0 0 0-3-3H4z"/><path d="M20 4.5h-4a3 3 0 0 0-3 3v13a3 3 0 0 1 3-3h4z"/></svg></span>
            <span>Library</span>
          </a>
          <a class="nav-item" href="#" data-page="question-bank">
            <span class="nav-icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M8 8h8M8 12h5M8 16h8"/></svg></span>
            <span>Question Bank</span>
          </a>
          <a class="nav-item" href="#" data-page="osce">
            <span class="nav-icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2.8h6V4M8.5 12l2.2 2.2 4.8-5"/></svg></span>
            <span>OSCE</span>
          </a>
          <a class="nav-item" href="#" data-page="bookmarks">
            <span class="nav-icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.75h12v16.5l-6-4-6 4z"/></svg></span>
            <span>Bookmarks</span>
          </a>
          <a class="nav-item" href="#" data-page="history">
            <span class="nav-icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3.5 4.5v5h5"/><path d="M12 7v5l3.5 2"/></svg></span>
            <span>Recent</span>
          </a>
        </nav>
      </div>

      <div class="sidebar-section sidebar-bottom">
        ${isAdminBuild ? '' : `<nav class="primary-nav" aria-label="Requests">
          <a class="nav-item" href="#" data-page="request-note"><span class="nav-icon">✎</span><span>Request a note</span></a>
        </nav>`}
        <span class="sidebar-label">PREFERENCES</span>
        <nav class="primary-nav" aria-label="Preferences">
          <a class="nav-item" href="#" data-page="settings">
            <span class="nav-icon">⚙</span>
            <span>Settings</span>
          </a>
        </nav>
      </div>

      <button class="account-summary" type="button">
        <span class="account-avatar">?</span>
        <span class="account-copy">
          <strong>Your account</strong>
          <small>Sign in to sync</small>
        </span>
        <span class="account-more">···</span>
      </button>
    </aside>

    <main class="main-area">
      <header class="topbar">
        <div class="search-container">
          <label class="search-box">
            <span class="search-icon">⌕</span>
            <input
              id="library-search-input"
              type="search"
              placeholder="Search your library..."
              aria-label="Search your library"
              autocomplete="off"
              aria-expanded="false"
              aria-controls="search-results"
            />
            <kbd>Ctrl K</kbd>
          </label>
          <div id="search-results" class="search-results" role="listbox" hidden></div>
        </div>

        <div class="topbar-actions">
          <button class="android-menu-toggle" type="button" data-android-menu-toggle
            aria-label="Open navigation menu" aria-expanded="false"
            aria-controls="android-navigation-drawer">
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none"
              stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
              aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h16"/>
            </svg>
          </button>
          <button class="mobile-search-toggle" type="button"
            aria-label="Open library search" aria-expanded="false"
            aria-controls="library-search-input">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none"
              stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
              stroke-linejoin="round" aria-hidden="true">
              <circle cx="10.8" cy="10.8" r="6.8"/>
              <path d="m16 16 4.5 4.5"/>
            </svg>
          </button>
          <button class="notification-button" type="button"
            data-notifications-toggle aria-label="Notifications" aria-expanded="false"
            aria-controls="notifications-panel">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none"
              stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
              stroke-linejoin="round" aria-hidden="true">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/>
              <path d="M10 21h4"/>
            </svg>
            <span class="notification-badge" data-notification-count hidden></span>
          </button>
          <button class="profile-button" type="button" aria-label="Open account panel">
            ?
          </button>
        </div>
      </header>

      <div class="dashboard-content">
        <section class="welcome-section">
          <p class="eyebrow"><i></i><span>YOUR LEARNING SPACE</span></p>
          <h1 class="title">Welcome back</h1>
          <p class="subtitle">Pick up where you left off.</p>
        </section>

        <section class="dashboard-grid dashboard-grid-top" aria-label="Your learning activity">
          <article class="dashboard-card resume-card">
            <div class="resume-copy">
              <div class="resume-kicker">
                <span class="resume-play-icon" aria-hidden="true">▶</span>
                <span>RESUME READING</span>
              </div>
              <div class="resume-content">
                <h2 data-resume-title>Resume Reading</h2>
                <p data-resume-kind>Note</p>
              </div>
              <button class="card-action resume-action" type="button" disabled>
                Continue reading <span aria-hidden="true">→</span>
              </button>
            </div>

            <div class="resume-document-preview" aria-hidden="true">
              <div class="resume-document-heading"></div>
              <div class="resume-document-line"></div>
              <div class="resume-document-line resume-line-short"></div>
              <div class="resume-document-line resume-line-medium"></div>
              <svg class="resume-study-diagram" viewBox="0 0 200 70" fill="none">
                <rect x="2" y="22" width="56" height="26" rx="6" fill="var(--resume-diagram-a)"/>
                <rect x="72" y="4" width="56" height="26" rx="6" fill="var(--resume-diagram-b)"/>
                <rect x="72" y="40" width="56" height="26" rx="6" fill="var(--resume-diagram-c)"/>
                <rect x="142" y="22" width="56" height="26" rx="6" fill="var(--resume-diagram-d)"/>
                <path d="M58 35h8M128 17h6l8 14M128 53h6l8-14"
                  stroke="var(--resume-diagram-line)" stroke-width="2" fill="none"/>
              </svg>
              <div class="resume-document-line resume-line-medium"></div>
              <div class="resume-document-line resume-line-short"></div>
            </div>
          </article>

          <article class="dashboard-card bookmarks-card">
            <div class="card-topline">
              <span class="card-kicker">SAVED FOR LATER</span>
              <span class="card-symbol"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.75h12v16.5l-6-4-6 4z"/></svg></span>
            </div>
            <div class="standard-card-content">
              <div class="dashboard-bookmarks-heading">
                <h2>Bookmarks</h2>
                <button
                  class="clear-bookmarks-button"
                  type="button"
                  data-clear-bookmarks
                  aria-label="Delete all bookmarks"
                  title="Delete all bookmarks"
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3.5 6h17M9 6V4h6v2m3 0-.8 14H6.8L6 6m4 4v6m4-6v6"/>
                  </svg>
                </button>
              </div>
              <p>Keep the important things close at hand.</p>
              <div class="dashboard-bookmark-preview" data-dashboard-bookmarks>
                <p class="recent-history-empty">Your saved resources will appear here.</p>
              </div>
            </div>
            <svg class="bookmarks-decoration" viewBox="0 0 150 120" fill="none" aria-hidden="true">
              <path d="M32 20C32 16.7 34.7 14 38 14H112C115.3 14 118 16.7 118 20V104L75 84L32 104V20Z" fill="#C18A45" opacity=".15"/>
              <path d="M43 28C43 24.7 45.7 22 49 22H101C104.3 22 107 24.7 107 28V90L75 75L43 90V28Z" fill="#C18A45" opacity=".35"/>
              <path d="M75 38L80 51L94 52L83 61L86 75L75 67L64 75L67 61L56 52L70 51L75 38Z" fill="#A86F48"/>
              <circle cx="24" cy="35" r="3" fill="#C18A45" opacity=".65"/>
              <circle cx="126" cy="73" r="4" fill="#526C70" opacity=".6"/>
              <path d="M19 83L24 73L29 83L39 88L29 93L24 103L19 93L9 88L19 83Z" fill="#526C70" opacity=".45"/>
            </svg>
            <button class="card-action" type="button">
              View bookmarks <span>→</span>
            </button>
          </article>
        </section>

        <section class="dashboard-grid dashboard-grid-bottom" aria-label="Explore and continue studying">
          <article class="dashboard-card osce-tile-card" data-osce-dashboard-tile role="button" tabindex="0" aria-label="Open OSCE practice">
            <div class="card-topline">
              <span class="card-kicker">OSCE PRACTICE</span>
              <span class="card-symbol">↗</span>
            </div>
            <div class="standard-card-content osce-tile-content">
              <h2>OSCE practice</h2>
              <p>Pick a case to begin.</p>
            </div>
            <span class="card-action">Open OSCE <span>→</span></span>
            <svg class="osce-tile-decoration" viewBox="0 0 120 120" aria-hidden="true" fill="none"><rect x="24" y="18" width="72" height="92" rx="9" fill="var(--surface)" stroke="var(--home-accent, var(--accent))" stroke-width="2.5"/><rect x="44" y="9" width="32" height="17" rx="5" fill="var(--home-accent, var(--accent))"/><path d="M38 50l5 5 9-11M38 72l5 5 9-11" stroke="var(--home-accent, var(--accent))" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M62 52h22M62 74h22M38 94h46" stroke="var(--border-strong, var(--border))" stroke-width="3" stroke-linecap="round"/></svg>
          </article>

          <article class="dashboard-card studying-card">
            <div class="card-topline">
              <span class="card-kicker">YOUR RECENT ACTIVITY</span>
              <span class="card-symbol">↗</span>
            </div>
            <div class="studying-content">
              <h2>Continue studying</h2>
              <div class="recent-notes-grid" data-recent-reading-history>
                <p class="recent-history-empty">Your recently opened learning materials will appear here.</p>
              </div>
            </div>
            <button class="card-action" type="button" data-action="view-history">
              View reading history <span>→</span>
            </button>
          </article>
        </section>
      </div>
    </main>

    <nav class="mobile-bottom-nav" aria-label="Main navigation">
      <a class="nav-item mobile-nav-item active" href="#" data-page="home" aria-label="Home">
        <span class="nav-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 10 8.5-7 8.5 7"/><path d="M5.5 9v11h13V9"/><path d="M9.5 20v-6h5v6"/></svg></span>
        <span>Home</span>
      </a>
      <a class="nav-item mobile-nav-item" href="#" data-page="library" aria-label="Library">
        <span class="nav-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4.5h6a3 3 0 0 1 3 3v13a3 3 0 0 0-3-3H4z"/><path d="M20 4.5h-4a3 3 0 0 0-3 3v13a3 3 0 0 1 3-3h4z"/></svg></span>
        <span>Library</span>
      </a>
      <a class="nav-item mobile-nav-item" href="#" data-page="question-bank" aria-label="Quiz">
        <span class="nav-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M8 8h8M8 12h5M8 16h8"/></svg></span>
        <span>Quiz</span>
      </a>
      <a class="nav-item mobile-nav-item" href="#" data-page="osce" aria-label="OSCE">
        <span class="nav-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2.8h6V4M8.5 12l2.2 2.2 4.8-5"/></svg></span>
        <span>OSCE</span>
      </a>
      <a class="nav-item mobile-nav-item" href="#" data-page="bookmarks" aria-label="Saved">
        <span class="nav-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.75h12v16.5l-6-4-6 4z"/></svg></span>
        <span>Saved</span>
      </a>
      <a class="nav-item mobile-nav-item" href="#" data-page="history" aria-label="Recent">
        <span class="nav-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3.5 4.5v5h5"/><path d="M12 7v5l3.5 2"/></svg></span>
        <span>Recent</span>
      </a>
    </nav>
  </div>
`

const themeOptions = {
  'cream-light': {
    label: 'Light Cream',
    family: 'Cream',
    mode: 'light',
    paired: 'cream-dark',
    description: 'Warm parchment surfaces and understated brown accents.',
  },
  'cream-dark': {
    label: 'Midnight Cream',
    family: 'Cream',
    mode: 'dark',
    paired: 'cream-light',
    description: 'Deep blue-grey surfaces with warm cream typography.',
  },
  'teal-light': {
    label: 'Light Teal',
    family: 'Teal & Blue',
    mode: 'light',
    paired: 'teal-dark',
    description: 'Clean whites, soft mint surfaces and teal accents.',
  },
  'teal-dark': {
    label: 'Teal and Blue',
    family: 'Teal & Blue',
    mode: 'dark',
    paired: 'teal-light',
    description: 'Charcoal surfaces with restrained teal and blue accents.',
  },
  'lavender-light': {
    label: 'Lavender Light',
    family: 'Lavender',
    mode: 'light',
    paired: 'lavender-dark',
    description: 'Soft lavender surfaces, gentle contrast and muted violet accents.',
  },
  'lavender-dark': {
    label: 'Lavender Dark',
    family: 'Lavender',
    mode: 'dark',
    paired: 'lavender-light',
    description: 'Layered charcoal-plum surfaces and muted lavender accents.',
  },
  'textbook-light': {
    label: 'Textbook Light',
    family: 'Textbook',
    mode: 'light',
    paired: 'textbook-dark',
    description: 'Warm paper, ink-black typography and terracotta accents.',
  },
  'textbook-dark': {
    label: 'Textbook Dark',
    family: 'Textbook',
    mode: 'dark',
    paired: 'textbook-light',
    description: 'Deep charcoal paper, warm ivory typography and terracotta accents.',
  },
} as const

type ThemeId = keyof typeof themeOptions

function readSavedTheme(): ThemeId {
  try {
    const saved = localStorage.getItem('clinical-crumbs-theme')
    return saved && saved in themeOptions ? saved as ThemeId : 'cream-light'
  } catch {
    return 'cream-light'
  }
}

let activeThemeId: ThemeId = readSavedTheme()

function applyTheme(themeId: ThemeId, persist = true) {
  activeThemeId = themeId
  const selectedTheme = themeOptions[themeId]
  const root = document.documentElement

  root.dataset.theme = themeId
  root.classList.toggle('dark-theme', selectedTheme.mode === 'dark')
  window.dispatchEvent(new Event('clinical-crumbs-theme-change'))

  if (persist) {
    try {
      localStorage.setItem('clinical-crumbs-theme', themeId)
    } catch {
      // The theme still applies for this session when storage is unavailable.
    }
  }

}

applyTheme(activeThemeId, false)

if (isAndroidApp) {
  const openingScreen = document.createElement('div')
  openingScreen.className = 'android-brand-opening'
  openingScreen.setAttribute('aria-label', 'Clinical Crumbs')
  openingScreen.innerHTML = `
    <img src="/assets/branding/clinical_crumbs_logo.png" alt="Clinical Crumbs" />
    <p>Smart. Small. Essential.</p>
  `
  document.body.append(openingScreen)

  window.setTimeout(() => {
    openingScreen.classList.add('is-dismissed')
    window.setTimeout(() => openingScreen.remove(), 250)
  }, 1500)
}

const dashboardContent = document.querySelector<HTMLDivElement>('.dashboard-content')

if (dashboardContent) {
  const libraryContainer = dashboardContent
  const homeContent = dashboardContent.innerHTML
  let libraryView: DocumentFragment | null = null
  let libraryLoadGeneration = 0


  function installAndroidHomeShell(): void {
    if (!isAndroidApp || !dashboardContent) return

    const template = document.createElement('template')
    template.innerHTML = homeContent

    const welcome = template.content.querySelector<HTMLElement>('.welcome-section')
    const topGrid = template.content.querySelector<HTMLElement>('.dashboard-grid-top')
    const bookmarksCard = template.content.querySelector<HTMLElement>('.bookmarks-card')
    const bottomGrid = template.content.querySelector<HTMLElement>('.dashboard-grid-bottom')

    if (!welcome || !topGrid) {
      throw new Error('The approved Home content could not be prepared for Android.')
    }

    bookmarksCard?.remove()
    bottomGrid?.remove()

    const shell = document.createElement('div')
    shell.className = 'android-home-shell'

    const switcher = document.createElement('nav')
    switcher.className = 'android-home-switcher'
    switcher.setAttribute('aria-label', 'Home sections')

    const panels = [
      { id: 'home', label: 'Home' },
      { id: 'recent', label: 'Recent' },
      { id: 'question', label: 'Practice' },
    ]

    const indicator = document.createElement('span')
    indicator.className = 'android-home-indicator'
    indicator.setAttribute('aria-hidden', 'true')
    switcher.append(indicator)

    const panelIcons: Record<string, string> = {
      home: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-6v-7h-4v7H4a1 1 0 0 1-1-1z"/></svg>',
      recent: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
      question: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M8.2 14.5a6 6 0 1 1 7.6 0c-.9.7-1.3 1.5-1.4 2.5H9.6c-.1-1-.5-1.8-1.4-2.5Z"/></svg>',
    }

    for (const panel of panels) {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.androidHomePanel = panel.id
      button.setAttribute('aria-label', panel.label)
      button.setAttribute('title', panel.label)
      button.classList.toggle('is-active', panel.id === 'home')
      button.setAttribute('aria-pressed', String(panel.id === 'home'))
      button.innerHTML = `${panelIcons[panel.id]}<span>${panel.label}</span>`
      switcher.append(button)
    }

    const createPanel = (id: string, title: string): HTMLElement => {
      const panel = document.createElement('section')
      panel.className = 'android-home-panel'
      panel.dataset.androidHomeView = id
      panel.hidden = id !== 'home'

      if (id !== 'home' && id !== 'question') {
        const heading = document.createElement('div')
        heading.className = 'android-home-panel-heading'
        const headingTitle = document.createElement('h2')
        headingTitle.textContent = title
        heading.append(headingTitle)
        panel.append(heading)
      }

      return panel
    }

    const homePanel = createPanel('home', 'Home')
    const recentPanel = createPanel('recent', 'Recent')
    const questionPanel = createPanel('question', 'Question')

    const bookmarksSection = document.createElement('section')
    bookmarksSection.className = 'android-bookmarks-section'
    bookmarksSection.innerHTML = `
      <div class="android-bookmarks-heading">
        <h2>Bookmarks</h2>
        <button class="android-bookmarks-clear" type="button" data-clear-bookmarks aria-label="Delete all bookmarks" title="Delete all bookmarks">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6h17M9 6V4h6v2m3 0-.8 14H6.8L6 6m4 4v6m4-6v6"/></svg>
        </button>
      </div>
      <div class="android-bookmarks-list" data-dashboard-bookmarks>
        <p class="recent-history-empty">Loading bookmarks…</p>
      </div>
      <button class="android-bookmarks-view-all" type="button" data-android-view-bookmarks>
        View bookmarks <span aria-hidden="true">→</span>
      </button>
    `

    homePanel.append(welcome, topGrid, bookmarksSection)

    const historyTarget = document.createElement('section')
    historyTarget.className = 'dashboard-card reading-history-page'
    historyTarget.dataset.androidReadingHistory = ''
    recentPanel.append(historyTarget)

    const questionHost = document.createElement('div')
    questionHost.dataset.questionBankDashboard = ''
    questionPanel.append(questionHost)

    shell.append(switcher, homePanel, recentPanel, questionPanel)
    dashboardContent.replaceChildren(shell)

    // Keep the existing search control and its listener, but give it
    // a persistent position beside the Android home navigation.
    const searchToggle = document.querySelector<HTMLButtonElement>('.mobile-search-toggle')
    if (searchToggle && searchToggle.parentElement !== document.body) {
      document.body.append(searchToggle)
    }
  }

  function switchAndroidHomePanel(panelId: string, defer = false): void {
    if (!isAndroidApp || !dashboardContent) return

    // The pill starts moving this frame; the heavy page swap lands two frames later.
    const swapPanelsHost = dashboardContent
    const swapPanels = () => {
      swapPanelsHost.querySelectorAll<HTMLElement>('[data-android-home-view]').forEach(panel => {
        panel.hidden = panel.dataset.androidHomeView !== panelId
      })
    }
    if (defer) {
      requestAnimationFrame(() => requestAnimationFrame(swapPanels))
    } else {
      swapPanels()
    }

    const buttons = [...dashboardContent.querySelectorAll<HTMLButtonElement>('[data-android-home-panel]')]
    buttons.forEach(button => {
      const active = button.dataset.androidHomePanel === panelId
      button.classList.toggle('is-active', active)
      button.setAttribute('aria-pressed', String(active))
    })

    const activeIndex = buttons.findIndex(button => button.dataset.androidHomePanel === panelId)
    const switcher = dashboardContent.querySelector<HTMLElement>('.android-home-switcher')
    if (switcher && activeIndex >= 0) {
      switcher.style.setProperty('--active-index', String(activeIndex))
    }
  }

  window.addEventListener('message', event => {
    if (event.data?.type !== 'clinical-crumbs-lesson-back') return

    const lessonFrame = dashboardContent.querySelector<HTMLIFrameElement>(
      '.library-document-frame',
    )

    if (!lessonFrame || event.source !== lessonFrame.contentWindow) return

    dashboardContent.querySelector<HTMLButtonElement>(
      '[data-library-viewer-back]',
    )?.click()
  })

  let starterLibraryReady: Promise<void> | null = null

  async function openLibrary() {
    const loadGeneration = ++libraryLoadGeneration

    libraryContainer.innerHTML = `
      <section class="welcome-section">
        <p class="eyebrow">CLINICAL CRUMBS · LIBRARY</p>
        <h1>Your library.</h1>
        <p class="welcome-subtitle">Preparing your learning resources…</p>
      </section>
    `

    try {
      if (!starterLibraryReady) {
        starterLibraryReady = installStarterLibrary(starterLibraryArchiveUrl)
          .then(() => undefined)
          .catch(error => {
            starterLibraryReady = null
            throw error
          })
      }

      await starterLibraryReady

      if (
        loadGeneration !== libraryLoadGeneration ||
        document.querySelector<HTMLAnchorElement>('.nav-item[data-page].active')?.dataset.page !== 'library'
      ) return

      await renderLibraryPage(libraryContainer)
      updateSearchPresentation()
      libraryContainer.querySelector<HTMLElement>(
        '[data-library-node], [data-library-resource]',
      )?.focus()
    } catch (error) {
      if (
        loadGeneration !== libraryLoadGeneration ||
        document.querySelector<HTMLAnchorElement>('.nav-item[data-page].active')?.dataset.page !== 'library'
      ) return

      const message = error instanceof Error
        ? error.message
        : 'An unexpected error occurred.'

      libraryContainer.innerHTML = `
        <section class="welcome-section">
          <p class="eyebrow">CLINICAL CRUMBS · LIBRARY</p>
          <h1>Your library.</h1>
          <p class="welcome-subtitle">We could not prepare your learning resources.</p>
        </section>
        <section class="dashboard-card library-empty">
          <h2>Library unavailable.</h2>
          <p>${message.replace(/[&<>"']/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
          })[character] ?? character)}</p>
          <button type="button" data-library-retry>Try again</button>
        </section>
      `
    }
  }

  const pages: Record<string, { title: string; subtitle: string; message: string }> = {
    library: {
      title: 'Your library.',
      subtitle: 'Explore your learning resources.',
      message: 'Your subjects, specialties and learning resources will appear here.',
    },
    bookmarks: {
      title: 'Your bookmarks.',
      subtitle: 'The things you have saved for later.',
      message: 'Your bookmarked notes and resources will appear here.',
    },
    'question-bank': {
      title: 'Question Bank.',
      subtitle: 'Test and strengthen your clinical knowledge.',
      message: 'The Question Bank is not available in the web library yet.',
    },
    osce: {
      title: 'OSCE Practice.',
      subtitle: 'Prepare for clinical examinations and practise station skills.',
      message: 'Your imported OSCE curricula and stations will appear here.',
    },
    settings: {
      title: 'Settings.',
      subtitle: 'Make Clinical Crumbs work the way you prefer.',
      message: 'Your application preferences will appear here.',
    },
    'admin-inbox': {
      title: 'Inbox.',
      subtitle: 'Anonymous feedback and note requests.',
      message: 'Loading…',
    },
    'request-note': {
      title: 'Request a note.',
      subtitle: 'Tell us what you would like a note on.',
      message: 'Your requests will appear here.',
    },
  }

  let authMode: 'signin' | 'signup' | 'reset' = 'signin'
  let emailFormVisible = false

  function renderAuthPage(feedback = '') {
    if (!dashboardContent) return

    const isReset = authMode === 'reset'
    const isSignup = authMode === 'signup'

    dashboardContent.innerHTML = `
      <section class="auth-page">
        <div class="auth-page-card">
          <p class="eyebrow">YOUR LEARNING, CONNECTED</p>
          <h1>${isReset ? 'Reset your password.' : isSignup ? 'Set up email access.' : emailFormVisible ? 'Continue with email.' : 'Your learning, everywhere.'}</h1>
          <p class="welcome-subtitle">${isReset
            ? 'We’ll send you a link to reset your Clinical Crumbs password.'
            : emailFormVisible
              ? 'Use your Clinical Crumbs email login. This password is separate from your Google account.'
              : 'Sign in once and keep your learning connected across your devices.'}</p>

          ${feedback ? `<p class="auth-feedback" role="status">${safeText(feedback)}</p>` : ''}

          ${!emailFormVisible && !isReset ? `
            <button class="auth-google-button" type="button" data-auth-google>Continue with Google</button>
            <p class="auth-google-explanation">Your Clinical Crumbs account is created automatically the first time you continue with Google. Google securely handles your sign-in and password recovery.</p>
            <div class="auth-divider"><span>or</span></div>
            <button class="auth-email-option" type="button" data-auth-email>Continue with email</button>
          ` : ''}

          ${emailFormVisible || isReset ? `
            <form class="auth-form" data-auth-form>
              <label for="auth-email">Email address</label>
              <input id="auth-email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required />
              ${isReset ? '' : `
                <label for="auth-password">Password</label>
                <input id="auth-password" name="password" type="password" autocomplete="${isSignup ? 'new-password' : 'current-password'}" placeholder="${isSignup ? 'At least 6 characters' : 'Your password'}" minlength="${isSignup ? '6' : '1'}" required />
              `}
              <button class="auth-submit-button" type="submit">${isReset ? 'Send reset link' : isSignup ? 'Set up email access' : 'Sign in'}</button>
            </form>

            ${!isReset && !isSignup ? '<button class="auth-text-button auth-forgot" type="button" data-auth-forgot>Forgot your Clinical Crumbs password?</button>' : ''}

            <p class="auth-switch">${isSignup
              ? 'Already have email access?'
              : isReset
                ? 'Remembered your password?'
                : 'First time using email?' }
              <button class="auth-text-button" type="button" data-auth-mode="${isReset || isSignup ? 'signin' : 'signup'}">${isReset || isSignup ? 'Sign in' : 'Set up email access'}</button>
            </p>
            <button class="auth-text-button auth-back-options" type="button" data-auth-options>Back to sign-in options</button>
          ` : ''}

          <button class="auth-offline-button" type="button" data-auth-offline>Not now — continue offline</button>
        </div>
      </section>
    `
  }

  function escapeHistoryText(value: string): string {
    return value.replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character] ?? character)
  }

  function dashboardResourceType(format: 'pdf' | 'htmlLesson'): string {
    return format === 'pdf' ? 'NOTE' : 'LESSON'
  }

  async function renderRecentReadingHistory() {
    const target = dashboardContent?.querySelector<HTMLElement>('[data-recent-reading-history]')
    if (!target && !isAndroidApp) return

    try {
      const entries = await getReadingHistory(4)
      const latestEntry = entries[0]

      const resumeTitle = dashboardContent?.querySelector<HTMLElement>('[data-resume-title]')
      const resumeKind = dashboardContent?.querySelector<HTMLElement>('[data-resume-kind]')
      const resumeAction = dashboardContent?.querySelector<HTMLButtonElement>('.resume-action')
      const count = dashboardContent?.querySelector<HTMLElement>('[data-reading-count]')

      if (count) count.textContent = `${entries.length} RECENT`

      if (latestEntry) {
        if (resumeTitle) resumeTitle.textContent = latestEntry.title
        if (resumeKind) resumeKind.textContent = dashboardResourceType(latestEntry.format)
        if (resumeAction) {
          resumeAction.dataset.recentResource = latestEntry.resourceUuid
          resumeAction.disabled = false
        }
      } else {
        if (resumeTitle) resumeTitle.textContent = 'Resume Reading'
        if (resumeKind) resumeKind.textContent = 'Note'
        if (resumeAction) {
          delete resumeAction.dataset.recentResource
          resumeAction.disabled = true
        }
      }

      if (!target) return

      if (!entries.length) {
        target.innerHTML = '<p class="recent-history-empty">Your recently opened learning materials will appear here.</p>'
        return
      }

      target.innerHTML = entries.map(entry => `
        <button class="item" type="button" data-recent-resource="${escapeHistoryText(entry.resourceUuid)}">
          <div class="type">${dashboardResourceType(entry.format)}</div>
          <div class="name">${escapeHistoryText(entry.title)}</div>
        </button>
      `).join('')
    } catch (error) {
      if (!target) return
      target.innerHTML = `<p class="recent-history-empty">${escapeHistoryText(error instanceof Error ? error.message : 'Reading history could not be loaded.')}</p>`
    }
  }

  async function renderDashboardBookmarks() {
    let target = dashboardContent?.querySelector<HTMLElement>('[data-dashboard-bookmarks]')
    const androidCount = dashboardContent?.querySelector<HTMLElement>('[data-bookmark-count]')
    if (!target && !androidCount) return

    try {
      const allEntries = await getBookmarks()
      const entries = allEntries.slice(0, 4)

      target = dashboardContent?.querySelector<HTMLElement>('[data-dashboard-bookmarks]')
      const count = dashboardContent?.querySelector<HTMLElement>('[data-bookmark-count]')
      if (count) {
        count.textContent = isAndroidApp
          ? String(allEntries.length)
          : `${allEntries.length} SAVED`
      }
      if (!target) return

      if (!entries.length) {
        target.innerHTML = '<p class="recent-history-empty">No bookmarks yet. Save a resource while reading to find it here.</p>'
        return
      }

      target.innerHTML = entries.map(entry => `
        <button class="item" type="button" data-bookmark-resource="${escapeHistoryText(entry.resourceUuid)}">
          <svg class="ribbon" viewBox="0 0 12 18" aria-hidden="true"><path d="M0 0h12v18l-6-4.5L0 18z"/></svg>
          <div class="type">${dashboardResourceType(entry.format)}</div>
          <div class="name">${escapeHistoryText(entry.title)}</div>
        </button>
      `).join('')
    } catch (error) {
      target = dashboardContent?.querySelector<HTMLElement>('[data-dashboard-bookmarks]')
      if (!target) return
      target.innerHTML = `<p class="recent-history-empty">${escapeHistoryText(error instanceof Error ? error.message : 'Bookmarks could not be loaded.')}</p>`
    }
  }


    async function renderQuestionBankDashboard() {
    const host = dashboardContent?.querySelector<HTMLElement>(
      '[data-question-bank-dashboard]',
    )
    if (!host) return

    host.innerHTML = '<p class="recent-history-empty">Loading Question Bank activity…</p>'

    try {
      const [stats, sessions, progressRecords] = await Promise.all([
        getQuestionBankDashboardStats(),
        questionBankSessionRepository.getAll(),
        getAllLessonProgress(),
      ])

      const today = new Date()
      const dateKey = [
        today.getFullYear(),
        String(today.getMonth() + 1).padStart(2, '0'),
        String(today.getDate()).padStart(2, '0'),
      ].join('-')
      const currentUserResponse = accountUser?.id ? null : await auth.currentUser
      const dailyQuestionUserId =
        accountUser?.id ?? currentUserResponse?.data.user?.id ?? 'anonymous'
      const dailyQueueStorageKey =
        `clinical-crumbs:question-of-day:${dailyQuestionUserId}`

      type DailyQuestionId = { sessionUuid: string; questionId: string }
      type DailyQuestionQueue = {
        dateKey: string
        questionIds: DailyQuestionId[]
        currentIndex: number
      }

      const questionKey = (item: DailyQuestionId) =>
        `${item.sessionUuid}::${item.questionId}`
      const availableQuestions = new Map(
        stats.questions.map((question) => [questionKey(question), question]),
      )

      let dailyQueue: DailyQuestionQueue | null = null
      try {
        const saved = localStorage.getItem(dailyQueueStorageKey)
        if (saved) {
          const parsed = JSON.parse(saved) as DailyQuestionQueue
          if (
            parsed.dateKey === dateKey &&
            Array.isArray(parsed.questionIds) &&
            Number.isInteger(parsed.currentIndex)
          ) {
            const seen = new Set<string>()
            const validIds = parsed.questionIds.filter((item) => {
              if (
                !item ||
                typeof item.sessionUuid !== 'string' ||
                typeof item.questionId !== 'string'
              ) return false

              const key = questionKey(item)
              if (!availableQuestions.has(key) || seen.has(key)) return false
              seen.add(key)
              return true
            }).slice(0, 5)

            dailyQueue = {
              dateKey,
              questionIds: validIds,
              currentIndex: validIds.length
                ? ((parsed.currentIndex % validIds.length) + validIds.length) % validIds.length
                : 0,
            }
          }
        }
      } catch (error) {
        console.warn('Could not restore the daily question queue.', error)
      }

      const targetDailyQuestionCount = Math.min(5, stats.questions.length)

      const shuffleQuestions = (items: typeof stats.questions) => {
        const shuffled = [...items]
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1))
          ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
        }
        return shuffled
      }

      if (!dailyQueue || dailyQueue.questionIds.length === 0) {
        const shuffled = shuffleQuestions(stats.questions)

        dailyQueue = {
          dateKey,
          questionIds: shuffled.slice(0, targetDailyQuestionCount).map((question) => ({
            sessionUuid: question.sessionUuid,
            questionId: question.questionId,
          })),
          currentIndex: 0,
        }
      } else if (dailyQueue.questionIds.length < targetDailyQuestionCount) {
        const selectedKeys = new Set(dailyQueue.questionIds.map(questionKey))
        const remaining = shuffleQuestions(
          stats.questions.filter((question) => !selectedKeys.has(questionKey(question))),
        )

        dailyQueue.questionIds.push(
          ...remaining.slice(
            0,
            targetDailyQuestionCount - dailyQueue.questionIds.length,
          ).map((question) => ({
            sessionUuid: question.sessionUuid,
            questionId: question.questionId,
          })),
        )
      }

      dailyQueue ??= { dateKey, questionIds: [], currentIndex: 0 }

      const saveDailyQueue = () => {
        try {
          localStorage.setItem(dailyQueueStorageKey, JSON.stringify(dailyQueue))
        } catch (error) {
          console.warn('Could not save the daily question queue.', error)
        }
      }
      saveDailyQueue()

      const getActiveQuestion = () => {
        const id = dailyQueue!.questionIds[dailyQueue!.currentIndex]
        return id ? availableQuestions.get(questionKey(id)) ?? null : null
      }

      let activeQuestion = getActiveQuestion()
      let activeProgress = activeQuestion
        ? await getLessonProgress(activeQuestion.sessionUuid)
        : null
      let selectedAnswer = activeQuestion && activeProgress
        ? activeProgress.answers[activeQuestion.questionId]
        : undefined
      let revealed = selectedAnswer !== undefined

      const sessionsByUuid = new Map(sessions.map((session) => [session.uuid, session]))

      const latestProgress = progressRecords
        .filter((record) => record.lastOpenedAt && sessionsByUuid.has(record.sessionUuid))
        .sort((a, b) =>
          new Date(b.lastOpenedAt!).getTime() - new Date(a.lastOpenedAt!).getTime(),
        )[0]

      const lastSession = latestProgress
        ? sessionsByUuid.get(latestProgress.sessionUuid)
        : undefined

      const renderDashboard = () => {
        if (!host.isConnected) return

        const questionCard = activeQuestion ? `
          <article class="question-bank-daily-card">
            <div class="card-topline">
              <span class="card-kicker">QUESTION OF THE DAY · ${dailyQueue.currentIndex + 1} OF ${dailyQueue.questionIds.length}</span>
              <span class="question-bank-daily-source">${escapeHistoryText(activeQuestion.sessionTitle)}</span>
            </div>
            <h3>${escapeHistoryText(activeQuestion.prompt)}</h3>
            <div class="question-bank-options">
              ${activeQuestion.options.map((option, index) => `
                <button
                  class="question-bank-option ${selectedAnswer === index ? 'is-selected' : ''}"
                  type="button"
                  data-dashboard-answer="${index}"
                  ${revealed ? 'disabled' : ''}
                >
                  <span class="question-bank-option-letter">${String.fromCharCode(65 + index)}</span>
                  <span>${escapeHistoryText(option)}</span>
                </button>
              `).join('')}
            </div>
            ${revealed ? `
              <p class="question-bank-feedback">
                ${selectedAnswer === activeQuestion.answer ? 'Correct.' : 'Not quite.'}
                ${escapeHistoryText(activeQuestion.explanation)}
              </p>
            ` : `
              <div class="question-bank-daily-actions">
                <button class="primary-button" type="button" data-dashboard-reveal
                  ${selectedAnswer === undefined ? 'disabled' : ''}>
                  Reveal answer
                </button>
                <button class="secondary-button" type="button" data-dashboard-skip>
                  Skip →
                </button>
              </div>
              <p class="question-bank-daily-hint">Select an option, then reveal your answer when ready.</p>
            `}
            ${revealed ? `
              <div class="question-bank-daily-actions">
                <button class="secondary-button" type="button" data-dashboard-skip>
                  Next question →
                </button>
              </div>
            ` : ''}
          </article>
        ` : stats.questions.length > 0 && dailyQueue.currentIndex >= dailyQueue.questionIds.length ? `
          <article class="question-bank-daily-card question-bank-daily-empty">
            <span class="card-kicker">DAILY PRACTICE COMPLETE</span>
            <h3>That’s your practice for today.</h3>
            <p>You’ve completed today’s set of ${dailyQueue.questionIds.length} questions. Come back tomorrow for a fresh random selection from the Question Bank.</p>
          </article>
        ` : `
          <article class="question-bank-daily-card question-bank-daily-empty">
            <h3>Your daily question will appear here.</h3>
            <p>Import lessons containing multiple-choice questions to begin practising.</p>
          </article>
        `

        host.innerHTML = `
          <section class="question-bank-dashboard-section">

            <div class="question-bank-dashboard-layout">
              <div class="question-bank-dashboard-main">
                <div class="question-bank-dashboard-heading">
                  <div>
                    <p class="eyebrow">YOUR PRACTICE</p>
                    <h2>Question Bank</h2>
                  </div>
                  <button class="question-bank-continue-button" type="button" data-open-question-bank>
                    <span>Open Question Bank</span>
                    <span aria-hidden="true">→</span>
                  </button>
                </div>
                ${questionCard}
              </div>

              <aside class="question-bank-dashboard-aside">
                <p class="eyebrow">YOUR PROGRESS</p>
                <h3>Your question bank</h3>

                <div class="question-bank-stat-grid">
                  <article class="question-bank-stat">
                    <span>Sessions</span>
                    <strong>${stats.sessionCount}</strong>
                  </article>
                  <article class="question-bank-stat">
                    <span>Available questions</span>
                    <strong>${stats.totalQuestions}</strong>
                  </article>
                  <article class="question-bank-stat">
                    <span>Attempts</span>
                    <strong>${stats.attemptedQuestions}</strong>
                  </article>
                  <article class="question-bank-stat">
                    <span>Accuracy</span>
                    <strong>${stats.accuracy === null ? '—' : `${stats.accuracy}%`}</strong>
                  </article>
                </div>

                <div class="question-bank-continue">
                  <button
                    class="question-bank-continue-button"
                    type="button"
                    ${lastSession
                      ? `data-dashboard-continue="${escapeHistoryText(lastSession.uuid)}"`
                      : 'disabled title="Open a quiz session first"'}
                  >
                    <span>Continue last quiz</span>
                    <span aria-hidden="true">→</span>
                  </button>
                </div>
              </aside>
            </div>
          </section>
        `

        host.querySelectorAll<HTMLButtonElement>('[data-open-question-bank]')
          .forEach((button) => {
            button.addEventListener('click', () => navigateTo('question-bank'))
          })

        host.querySelector<HTMLButtonElement>('[data-dashboard-continue]')
          ?.addEventListener('click', (event) => {
            const uuid = (event.currentTarget as HTMLButtonElement)
              .dataset.dashboardContinue
            if (!uuid || !dashboardContent) return
            dashboardContent.dispatchEvent(new CustomEvent('question-bank-open-session', {
              bubbles: true,
              detail: { uuid },
            }))
          })

        host.querySelectorAll<HTMLButtonElement>('[data-dashboard-answer]')
          .forEach((button) => {
            button.addEventListener('click', () => {
              if (!activeQuestion || revealed) return
              const answer = Number(button.dataset.dashboardAnswer)
              if (!Number.isInteger(answer) || answer < 0 || answer >= activeQuestion.options.length) return

              selectedAnswer = answer
              renderDashboard()
            })
          })

        host.querySelector<HTMLButtonElement>('[data-dashboard-reveal]')
          ?.addEventListener('click', () => {
            if (!activeQuestion || selectedAnswer === undefined || revealed) return

            void (async () => {
              const progress = activeProgress ??
                await getLessonProgress(activeQuestion!.sessionUuid)
              const wasAnswered =
                progress.answers[activeQuestion!.questionId] !== undefined

              progress.answers[activeQuestion!.questionId] = selectedAnswer!
              await saveLessonProgress(activeQuestion!.sessionUuid, progress)
              activeProgress = progress

              if (!wasAnswered) {
                stats.attemptedQuestions += 1
                if (selectedAnswer === activeQuestion!.answer) {
                  stats.correctAnswers += 1
                }
                stats.accuracy = Math.round(
                  (stats.correctAnswers / stats.attemptedQuestions) * 100,
                )
              }

              revealed = true
              renderDashboard()
            })().catch((error) => {
              console.warn('Could not save the Question of the Day answer.', error)
            })
          })

        host.querySelector<HTMLButtonElement>('[data-dashboard-skip]')
          ?.addEventListener('click', () => {
            if (dailyQueue!.questionIds.length === 0) return

            void (async () => {
              dailyQueue!.currentIndex =
                (dailyQueue!.currentIndex + 1) % dailyQueue!.questionIds.length
              saveDailyQueue()
              activeQuestion = getActiveQuestion()
              activeProgress = activeQuestion
                ? await getLessonProgress(activeQuestion.sessionUuid)
                : null
              selectedAnswer = activeQuestion && activeProgress
                ? activeProgress.answers[activeQuestion.questionId]
                : undefined
              revealed = selectedAnswer !== undefined
              renderDashboard()
            })().catch((error) => {
              console.warn('Could not load the next Question of the Day.', error)
            })
          })
      }

      renderDashboard()
    } catch (error) {
      host.innerHTML = `<p class="recent-history-empty">${escapeHistoryText(
        error instanceof Error ? error.message : 'Question Bank activity could not be loaded.',
      )}</p>`
    }
  }

  async function renderBookmarksPage() {
    if (!dashboardContent) return

    try {
      const entries = await getBookmarks()
      dashboardContent.innerHTML = `
        <section class="welcome-section">
          <p class="eyebrow">CLINICAL CRUMBS</p>
          <h1>Your bookmarks.</h1>
          <p class="welcome-subtitle">The learning resources you have saved for later.</p>
        </section>
        <section class="dashboard-card reading-history-page">
          ${entries.length ? `
            <button class="${isAndroidApp ? 'android-bookmarks-clear-all' : 'card-action'}" type="button" data-clear-bookmarks>
              ${isAndroidApp ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6h17M9 6V4h6v2m3 0-.8 14H6.8L6 6m4 4v6m4-6v6"/></svg> Clear all bookmarks' : 'Clear all bookmarks <span aria-hidden="true">×</span>'}
            </button>
            <div class="reading-history-list ${isAndroidApp ? 'android-bookmark-list' : ''}">
              ${entries.map(entry => isAndroidApp ? `
                <div class="android-bookmark-entry">
                  <button class="reading-history-entry" type="button" data-bookmark-resource="${escapeHistoryText(entry.resourceUuid)}">
                    <strong>${escapeHistoryText(entry.title)}</strong>
                    <span class="reading-history-entry-date">Saved ${new Date(entry.dateAdded).toLocaleDateString()}</span>
                    <span aria-hidden="true">↗</span>
                  </button>
                  <button class="android-bookmark-remove" type="button" data-remove-bookmark="${escapeHistoryText(entry.resourceUuid)}" aria-label="Remove ${escapeHistoryText(entry.title)}" title="Remove bookmark">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6h17M9 6V4h6v2m3 0-.8 14H6.8L6 6m4 4v6m4-6v6"/></svg>
                  </button>
                </div>
              ` : `
                <button class="reading-history-entry" type="button" data-bookmark-resource="${escapeHistoryText(entry.resourceUuid)}">
                  <strong>${escapeHistoryText(entry.title)}</strong>
                  <span class="reading-history-entry-date">Saved ${new Date(entry.dateAdded).toLocaleDateString()}</span>
                  <span aria-hidden="true">↗</span>
                </button>
              `).join('')}
            </div>
          ` : '<div class="notes-empty"><h2>No bookmarks yet.</h2><p>Open a PDF or interactive lesson and use the Bookmark control to save it here.</p></div>'}
        </section>
      `
    } catch (error) {
      dashboardContent.innerHTML = `
        <section class="welcome-section">
          <p class="eyebrow">CLINICAL CRUMBS</p>
          <h1>Your bookmarks.</h1>
        </section>
        <section class="dashboard-card"><h2>Unable to load bookmarks.</h2>
          <p>${escapeHistoryText(error instanceof Error ? error.message : 'An unexpected error occurred.')}</p>
        </section>
      `
    }
  }

  async function renderAndroidReadingHistory() {
    if (!isAndroidApp || !dashboardContent) return

    const target = dashboardContent.querySelector<HTMLElement>('[data-android-reading-history]')
    if (!target) return

    try {
      const entries = await getReadingHistory()
      target.innerHTML = entries.length ? `
        <div class="reading-history-list">
          ${entries.map(entry => `
            <button class="reading-history-entry" type="button" data-history-resource="${escapeHistoryText(entry.resourceUuid)}">
              <strong>${escapeHistoryText(entry.title)}</strong>
              <span class="reading-history-entry-date">${new Date(entry.lastOpenedAt).toLocaleString()}</span>
              <span aria-hidden="true">↗</span>
            </button>
          `).join('')}
        </div>
      ` : '<div class="notes-empty"><h2>No reading history yet.</h2><p>Open a PDF or interactive lesson in your library and it will appear here.</p></div>'
    } catch (error) {
      target.innerHTML = `
        <div class="notes-empty"><h2>Unable to load reading history.</h2>
          <p>${escapeHistoryText(error instanceof Error ? error.message : 'An unexpected error occurred.')}</p>
        </div>
      `
    }
  }

  async function renderReadingHistoryPage() {
    if (!dashboardContent) return

    try {
      const entries = await getReadingHistory()
      dashboardContent.innerHTML = `
        <section class="welcome-section">
          <p class="eyebrow">CLINICAL CRUMBS</p>
          <h1>Reading history.</h1>
          <p class="welcome-subtitle">Pick up where you left off.</p>
        </section>
        <section class="dashboard-card reading-history-page">
          ${entries.length ? `
            <div class="reading-history-list">
              ${entries.map(entry => `
                <button class="reading-history-entry" type="button" data-history-resource="${escapeHistoryText(entry.resourceUuid)}">
                  <strong>${escapeHistoryText(entry.title)}</strong>
                  <span class="reading-history-entry-date">${new Date(entry.lastOpenedAt).toLocaleString()}</span>
                  <span aria-hidden="true">↗</span>
                </button>
              `).join('')}
            </div>
          ` : '<div class="notes-empty"><h2>No reading history yet.</h2><p>Open a PDF or interactive lesson in your library and it will appear here.</p></div>'}
        </section>
      `
    } catch (error) {
      dashboardContent.innerHTML = `
        <section class="welcome-section">
          <p class="eyebrow">CLINICAL CRUMBS</p>
          <h1>Reading history.</h1>
        </section>
        <section class="dashboard-card"><h2>Unable to load reading history.</h2>
          <p>${escapeHistoryText(error instanceof Error ? error.message : 'An unexpected error occurred.')}</p>
        </section>
      `
    }
  }

  let questionBankPage: QuestionBankPage | null = null
let questionBankReader: QuestionBankReader | null = null
let questionBankView: DocumentFragment | null = null
let questionBankReaderView: DocumentFragment | null = null

let oscePage: OscePage | null = null
let osceReader: OsceReader | null = null
let osceView: DocumentFragment | null = null
let osceReaderView: DocumentFragment | null = null

dashboardContent.addEventListener('question-bank-open-session', async (event: Event) => {
  const detail = (event as CustomEvent<{ uuid: string }>).detail
  if (!detail?.uuid) return

  const currentPage = document.querySelector<HTMLAnchorElement>(
    '.nav-item[data-page].active',
  )?.dataset.page

  if (questionBankReader?.sessionUuid === detail.uuid) {
    if (currentPage !== 'question-bank' && questionBankReaderView) {
      await navigateTo('question-bank')
    }
    return
  }

  if (questionBankReader) {
    try {
      await questionBankReader.flushProgress()
    } catch (error) {
      console.warn('Could not save the current paper before opening another', error)
      window.alert(
        'Your current paper progress could not be saved. Please try again before opening another paper.',
      )
      return
    }

    questionBankReaderView = null
    questionBankReader.destroy()
    questionBankReader = null
  }

  const returnToHome = currentPage !== 'question-bank'

  questionBankReader = new QuestionBankReader(dashboardContent, () => {
    questionBankReaderView = null
    questionBankReader?.destroy()
    questionBankReader = null

    if (returnToHome) {
      void navigateTo('question-bank')
    } else {
      void questionBankPage?.render()
    }
  })
  void questionBankReader.open(detail.uuid)
})

// Opens the OSCE reader under the OSCE page, wherever the request came from
// (e.g. the dashboard tile). Returns false when an already-open reader was
// brought back instead, so no second reader is created.
// Moves a node without reloading iframes inside it (Element.moveBefore keeps a
// frame's page, theme and progress alive); older browsers fall back to append.
function moveKeepingFrameState(parent: Element, node: Node): void {
  const mover = (parent as unknown as {
    moveBefore?: (node: Node, child: Node | null) => void
  }).moveBefore
  if (typeof mover === 'function') {
    try {
      mover.call(parent, node, null)
      return
    } catch {
      /* fall through to a normal move */
    }
  }
  parent.append(node)
}

let osceReaderOrigin: string | null = null

const mountOsceReader = async (forceFresh = false): Promise<boolean> => {
  const currentPage =
    document.querySelector<HTMLAnchorElement>('.nav-item[data-page].active')
      ?.dataset.page ?? 'home'

  if (currentPage !== 'osce') {
    const parked = document.getElementById('osce-reader-keepalive')
    if (osceReader && parked && !forceFresh) {
      await navigateTo('osce')
      return false
    }
    if (osceReader && parked && forceFresh) {
      try {
        await osceReader.flushProgress()
      } catch {
        /* progress is saved on every change already */
      }
      parked.remove()
    }

    osceReader?.destroy()
    osceReader = null
    osceView = null
    osceReaderView = null
    osceReaderOrigin = currentPage
    await navigateTo('osce')
    oscePage?.destroy()
    oscePage = null
  } else {
    osceReaderOrigin = null
    osceReader?.destroy()
    osceView = document.createDocumentFragment()
    while (dashboardContent.firstChild) {
      osceView.append(dashboardContent.firstChild)
    }
  }

  document.querySelector('.app-shell')?.classList.add('osce-reader-active')

  osceReader = new OsceReader(dashboardContent, () => {
    osceReader?.destroy()
    osceReader = null
    document.querySelector('.app-shell')?.classList.remove('osce-reader-active')

    if (osceView) {
      dashboardContent.replaceChildren(osceView)
      osceView = null
    } else if (osceReaderOrigin) {
      const origin = osceReaderOrigin
      osceReaderOrigin = null
      void navigateTo(origin)
    }
  })

  return true
}

dashboardContent.addEventListener('osce-open-station', async (event: Event) => {
  const detail = (event as CustomEvent<{
    packageUuid: string
    sectionId: string
    stationId: string
  }>).detail

  if (!detail?.packageUuid || !detail.sectionId || !detail.stationId) return

  if (!(await mountOsceReader())) return


  void osceReader?.open(
    detail.packageUuid,
    detail.sectionId,
    detail.stationId,
  )
})

dashboardContent.addEventListener('osce-open-experience', async (event: Event) => {
  const detail = (event as CustomEvent<{
    packageUuid: string
    entry: string
    caseId?: string
  }>).detail

  if (!detail?.packageUuid || !detail.entry) return

  if (!(await mountOsceReader(Boolean(detail.caseId)))) return


  void osceReader?.openExperience(detail.packageUuid, detail.entry, detail.caseId)
})

  function renderSettingsPage() {
    if (!dashboardContent) return

    const themeChoices = Object.entries(themeOptions).map(([id, theme]) => {
      const selected = id === activeThemeId
      return `
        <button
          class="theme-choice${selected ? ' is-selected' : ''}"
          type="button"
          data-theme-choice="${id}"
          aria-label="${theme.label}. ${theme.description}"
          title="${theme.description}"
          aria-pressed="${selected}"
        >
          <span class="theme-choice-preview theme-preview-${id}" aria-hidden="true">
            <span></span><span></span><span></span>
          </span>
          <span class="theme-choice-copy"><strong>${theme.label}</strong></span>
          <span class="theme-choice-indicator" aria-hidden="true">${selected ? '✓' : ''}</span>
        </button>
      `
    }).join('')

    dashboardContent.innerHTML = `
      <section class="welcome-section">
        <p class="eyebrow">MAKE IT YOURS</p>
        <h1>Settings.</h1>
        <p class="welcome-subtitle">Personalise how Clinical Crumbs looks on your device.</p>
      </section>

      <section class="settings-section">
        <div class="settings-section-heading">
          <div>
            <p class="eyebrow">APPEARANCE</p>
            <h2>Your theme.</h2>
            <p>Choose the colours that make reading comfortable.</p>
          </div>
          <span class="settings-current-theme">Currently using ${themeOptions[activeThemeId].label}</span>
        </div>

        <div class="settings-theme-grid">
          ${themeChoices}
        </div>

        <p class="settings-theme-note">
          The theme is saved on this device. Choose the appearance that suits
          your reading environment.
        </p>
      </section>

      <section class="settings-section">
        <div class="settings-section-heading">
          <div>
            <p class="eyebrow">READING</p>
            <h2>Reading comfort.</h2>
            <p>Adjust how text and paragraphs appear in HTML lessons.</p>
          </div>
        </div>

        <div class="settings-reading-preferences">
          <div class="settings-font-row">
            <div class="settings-font-copy">
              <strong>Font size</strong>
              <small>Adjust text size throughout the app.</small>
            </div>
            <div class="settings-font-control">
              <output data-reading-font-scale-value for="reading-font-scale">100%</output>
              <input
                id="reading-font-scale"
                type="range"
                min="80"
                max="140"
                step="5"
                value="100"
                data-reading-font-scale
                aria-label="App font size"
              >
              <div class="settings-font-range-labels" aria-hidden="true">
                <span>80%</span><span>140%</span>
              </div>
            </div>
          </div>

          <label class="settings-preference-row">
            <span>
              <strong>Line spacing</strong>
              <small>Adjust the space between lines in HTML lessons.</small>
            </span>
            <select data-reading-line-spacing aria-label="Reading line spacing">
              <option value="compact">Compact</option>
              <option value="comfortable">Comfortable</option>
              <option value="relaxed">Relaxed</option>
            </select>
          </label>
        </div>

        <p class="settings-theme-note">
          Your font size is saved on this device and applies across the app and HTML lessons.
          PDF documents keep their independent zoom controls.
        </p>
      </section>

      ${isAdminBuild ? '' : `<section class="settings-section">
        <div class="settings-section-heading">
          <div>
            <p class="eyebrow">LIBRARY</p>
            <h2>Content updates.</h2>
            <p>Check for the latest Clinical Crumbs learning content.</p>
          </div>
        </div>

        <div class="settings-update-panel">
          <p class="settings-update-version">
            Installed version
            <strong data-installed-content-version>Loading…</strong>
          </p>
          <p
            class="settings-update-status"
            data-content-update-status
            role="status"
            aria-live="polite"
          >Checking for updates…</p>
          <div class="settings-update-actions">
            <button class="account-secondary-action settings-update-button" type="button" data-check-content-updates>
              Check for updates
            </button>
          </div>
        </div>
      </section>`}
    `

    if (!isAdminBuild) mountFeedbackSection(dashboardContent)
    const readingPreferences = getReadingPreferences()
    const fontScaleInput = dashboardContent.querySelector<HTMLInputElement>(
      '[data-reading-font-scale]',
    )
    const fontScaleValue = dashboardContent.querySelector<HTMLOutputElement>(
      '[data-reading-font-scale-value]',
    )
    const lineSpacingSelect = dashboardContent.querySelector<HTMLSelectElement>(
      '[data-reading-line-spacing]',
    )

    if (fontScaleInput) fontScaleInput.value = String(readingPreferences.fontScale)
    if (fontScaleValue) fontScaleValue.value = `${readingPreferences.fontScale}%`
    if (lineSpacingSelect) lineSpacingSelect.value = readingPreferences.lineSpacing

    const saveCurrentReadingPreferences = () => {
      const updatedPreferences = saveReadingPreferences({
        fontScale: Number(fontScaleInput?.value ?? readingPreferences.fontScale),
        lineSpacing: lineSpacingSelect?.value as 'compact' | 'comfortable' | 'relaxed',
      })

      if (fontScaleValue) fontScaleValue.value = `${updatedPreferences.fontScale}%`
      applyAppFontScale(updatedPreferences.fontScale)
      updateActiveLessonReadingPreferences(updatedPreferences)
    }

    fontScaleInput?.addEventListener('input', saveCurrentReadingPreferences)
    lineSpacingSelect?.addEventListener('change', saveCurrentReadingPreferences)

    dashboardContent.querySelectorAll<HTMLButtonElement>('[data-theme-choice]').forEach(button => {
      button.addEventListener('click', () => {
        const selectedId = button.dataset.themeChoice as ThemeId | undefined
        if (!selectedId || !(selectedId in themeOptions)) return
        applyTheme(selectedId)
        renderSettingsPage()
      })
    })

    if (!isAdminBuild) {
    const installedVersionElement = dashboardContent.querySelector<HTMLElement>(
      '[data-installed-content-version]',
    )
    const updateStatusElement = dashboardContent.querySelector<HTMLElement>(
      '[data-content-update-status]',
    )
    const checkUpdatesButton = dashboardContent.querySelector<HTMLButtonElement>(
      '[data-check-content-updates]',
    )

    const controlsAreCurrent = () =>
      Boolean(
        installedVersionElement?.isConnected &&
        updateStatusElement?.isConnected &&
        dashboardContent?.querySelector('[data-content-update-status]') === updateStatusElement,
      )

    const showInstalledVersion = (version: string | null) => {
      if (controlsAreCurrent() && installedVersionElement) {
        installedVersionElement.textContent = version ?? 'Not installed'
      }
    }

    let unsubscribeFromUpdates = () => {}

    unsubscribeFromUpdates = subscribeToContentUpdates(updateState => {
      if (!controlsAreCurrent()) {
        unsubscribeFromUpdates()
        return
      }

      if (updateState.installedVersion !== null) {
        showInstalledVersion(updateState.installedVersion)
      }

      if (updateStatusElement) {
        updateStatusElement.textContent = updateState.error
          ? `${updateState.message} ${updateState.error}`
          : updateState.message
      }

      const busy = ['checking', 'downloading', 'installing'].includes(
        updateState.phase,
      )

      if (checkUpdatesButton) {
        checkUpdatesButton.disabled = busy
      }
    })

    checkUpdatesButton?.addEventListener('click', () => {
      void retiredOsceCleanupPromise
        .then((retirementComplete) => {
          if (!retirementComplete) {
            console.warn('Manual content update skipped because retired OSCE cleanup did not complete.')
            return
          }
          return checkAndInstallContentUpdate('manual')
        })
        .catch((error) => {
          console.error('Manual content update check failed:', error)
        })
    })

    void getInstalledContentVersion()
      .then(showInstalledVersion)
      .catch(() => showInstalledVersion(null))
    }

  }

  let navigationQueue: Promise<void> = Promise.resolve()

  function navigateTo(page: string): Promise<void | undefined> {
    const nextNavigation = navigationQueue.then(() => performNavigation(page))
    navigationQueue = nextNavigation.then(
      () => undefined,
      () => undefined,
    )
    return nextNavigation
  }

  async function performNavigation(page: string): Promise<void | undefined> {
    if (!dashboardContent) return

    let pendingNavigation: Promise<void> | undefined

    const currentPage = document.querySelector<HTMLAnchorElement>(
      '.nav-item[data-page].active',
    )?.dataset.page

    if (
      page === 'question-bank' &&
      currentPage === 'question-bank' &&
      questionBankReader !== null &&
      questionBankReaderView === null
    ) {
      return
    }

    if (currentPage === 'library' && page !== 'library') {
      window.dispatchEvent(
        new Event('clinical-crumbs-flush-reading-progress'),
      )
      
      // Wait for the iframe to confirm it has flushed and saved its state
      if (document.querySelector('.library-document-frame')) {
        await new Promise<void>((resolve) => {
          let resolved = false
          const handler = (e: MessageEvent) => {
            if (e.data?.type === 'clinical-crumbs-reading-flushed') {
              if (!resolved) { resolved = true; window.removeEventListener('message', handler); resolve(); }
            }
          }
          window.addEventListener('message', handler)
          setTimeout(() => {
            if (!resolved) { resolved = true; window.removeEventListener('message', handler); resolve(); }
          }, 1000) // 1s fallback timeout
        })
      }

      libraryView = document.createDocumentFragment()
      while (dashboardContent.firstChild) {
        libraryView.append(dashboardContent.firstChild)
      }
      libraryLoadGeneration += 1
    }

    if (
      questionBankReader !== null &&
      questionBankReaderView === null &&
      (currentPage !== 'question-bank' || page !== 'question-bank')
    ) {
      try {
        await questionBankReader.flushProgress()
      } catch (error) {
        console.warn('Could not save Question Bank progress before navigation', error)
        window.alert(
          'Your Question Bank progress could not be saved. Please try again before leaving this paper.',
        )
        return
      }

      questionBankReaderView = document.createDocumentFragment()
      while (dashboardContent.firstChild) {
        questionBankReaderView.append(dashboardContent.firstChild)
      }
    } else if (currentPage === 'question-bank' && page !== 'question-bank') {
      questionBankView = document.createDocumentFragment()
      while (dashboardContent.firstChild) {
        questionBankView.append(dashboardContent.firstChild)
      }
    }

    if (currentPage === 'osce' && osceReader !== null && page !== 'osce') {
      await osceReader.flushProgress()
      document.querySelector('.app-shell')?.classList.remove('osce-reader-active')
      // Keep the OSCE DOM attached (hidden) so the iframe's browsing context survives.
      // Fragment-detach would reload srcdoc and destroy the HTML experience's state.
      const keepalive = document.createElement('div')
      keepalive.id = 'osce-reader-keepalive'
      keepalive.style.display = 'none'
      document.body.append(keepalive)
      while (dashboardContent.firstChild) {
        moveKeepingFrameState(keepalive, dashboardContent.firstChild)
      }
      osceReaderView = null
    } else if (currentPage === 'osce' && page !== 'osce') {
      osceView = document.createDocumentFragment()
      while (dashboardContent.firstChild) {
        osceView.append(dashboardContent.firstChild)
      }
    }

    const selectedPage = pages[page]

    if (page === 'home') {
      if (isAndroidApp) {
        installAndroidHomeShell()
        void renderRecentReadingHistory()
        void renderDashboardBookmarks()
        void renderAndroidReadingHistory()
        void renderQuestionBankDashboard()
      } else {
        dashboardContent.innerHTML = homeContent
        dashboardContent.insertAdjacentHTML(
          'beforeend',
          '<div data-question-bank-dashboard></div>',
        )
        void renderRecentReadingHistory()
        void renderDashboardBookmarks()
        void renderQuestionBankDashboard()
      }
    } else if (page === 'account') {
      authMode = 'signin'
      emailFormVisible = false
      renderAuthPage()
    } else if (page === 'library') {
      if (libraryView) {
        dashboardContent.replaceChildren(libraryView)
        libraryView = null
        window.dispatchEvent(new Event('clinical-crumbs-restore-reading-progress'))
      } else if (currentPage !== 'library') {
        pendingNavigation = openLibrary()
      }
    } else if (page === 'bookmarks') {
      void renderBookmarksPage()
    } else if (page === 'history') {
      void renderReadingHistoryPage()
    } else if (page === 'question-bank') {
      if (questionBankReaderView) {
        dashboardContent.replaceChildren(questionBankReaderView)
        questionBankReaderView = null
      } else if (questionBankView) {
        dashboardContent.replaceChildren(questionBankView)
        questionBankView = null
      } else {
        questionBankPage?.destroy()
        questionBankPage = new QuestionBankPage(dashboardContent)
        void questionBankPage.render()
      }
    } else if (page === 'osce') {
      const preserved = document.getElementById('osce-reader-keepalive')
      if (preserved) {
        const parked = Array.from(preserved.childNodes)
        dashboardContent.replaceChildren()
        for (const node of parked) moveKeepingFrameState(dashboardContent, node)
        preserved.remove()
        document.querySelector('.app-shell')?.classList.add('osce-reader-active')
      } else if (osceReaderView) {
        dashboardContent.replaceChildren(osceReaderView)
        document.querySelector('.app-shell')?.classList.add('osce-reader-active')
        osceReaderView = null
      } else if (osceView) {
        dashboardContent.replaceChildren(osceView)
        osceView = null
      } else {
        oscePage?.destroy()
        oscePage = new OscePage(dashboardContent)
        void oscePage.render()
      }
    } else if (page === 'admin-inbox') {
      void renderAdminInbox(dashboardContent)
    } else if (page === 'request-note') {
      renderRequestNotePage(dashboardContent)
    } else if (page === 'settings') {
      renderSettingsPage()
    } else if (selectedPage) {
      dashboardContent.innerHTML = `
        <section class="welcome-section">
          <p class="eyebrow">CLINICAL CRUMBS</p>
          <h1>${selectedPage.title}</h1>
          <p class="welcome-subtitle">${selectedPage.subtitle}</p>
        </section>
        <section class="dashboard-card" style="min-height:240px; padding:36px;">
          <h2>${selectedPage.message}</h2>
        </section>
      `
    } else {
      return
    }

    document.querySelectorAll<HTMLAnchorElement>('.nav-item[data-page]').forEach((item) => {
      item.classList.toggle('active', item.dataset.page === page)
    })

    updateSearchPresentation()
    return pendingNavigation
  }

  const androidDrawer = document.querySelector<HTMLElement>('#android-navigation-drawer')
  const androidDrawerBackdrop = document.querySelector<HTMLElement>('[data-android-drawer-backdrop]')
  const androidMenuToggle = document.querySelector<HTMLButtonElement>('[data-android-menu-toggle]')

  const closeAndroidDrawer = () => {
    if (!androidDrawer || !androidDrawerBackdrop || !androidMenuToggle) return
    androidDrawer.classList.remove('is-open')
    androidDrawer.setAttribute('aria-hidden', 'true')
    androidDrawer.inert = true
    androidDrawerBackdrop.hidden = true
    androidMenuToggle.setAttribute('aria-expanded', 'false')
  }

  const openAndroidDrawer = () => {
    if (!isAndroidApp || !androidDrawer || !androidDrawerBackdrop || !androidMenuToggle) return
    androidDrawerBackdrop.hidden = false
    androidDrawer.classList.add('is-open')
    androidDrawer.setAttribute('aria-hidden', 'false')
    androidDrawer.inert = false
    androidMenuToggle.setAttribute('aria-expanded', 'true')
  }

  androidMenuToggle?.addEventListener('click', () => {
    if (androidDrawer?.classList.contains('is-open')) {
      closeAndroidDrawer()
    } else {
      openAndroidDrawer()
    }
  })

  androidDrawerBackdrop?.addEventListener('click', closeAndroidDrawer)

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAndroidDrawer()
  })

  document.querySelectorAll<HTMLAnchorElement>('.nav-item[data-page]').forEach((item) => {
    item.addEventListener('click', (event) => {
      event.preventDefault()
      closeAndroidDrawer()
      navigateTo(item.dataset.page ?? 'home')
    })
  })

  document.querySelector<HTMLButtonElement>('[data-view-all-history]')
    ?.addEventListener('click', () => { void navigateTo('history') })

  document.querySelector<HTMLButtonElement>('[data-view-all-bookmarks]')
    ?.addEventListener('click', () => { void navigateTo('bookmarks') })

  window.addEventListener('clinical-crumbs:navigate-settings', () => {
    void navigateTo('settings')
  })

  const searchInput = document.querySelector<HTMLInputElement>('#library-search-input')
  const searchResults = document.querySelector<HTMLDivElement>('#search-results')
  const mobileSearchToggle = document.querySelector<HTMLButtonElement>('.mobile-search-toggle')

  let activeSearchIndex = -1

  function updateSearchPresentation() {
    const activePage = document.querySelector<HTMLAnchorElement>(
      '.nav-item[data-page].active',
    )?.dataset.page

    const libraryLevel = dashboardContent?.dataset.libraryLevel
    const mode = activePage === 'home'
      ? 'home'
      : activePage === 'library' && libraryLevel === 'subjects'
        ? 'library'
        : activePage === 'library'
          ? 'viewer'
          : 'hidden'

    document.documentElement.dataset.mobileSearchMode = mode

    delete document.documentElement.dataset.mobileSearchOpen
    mobileSearchToggle?.setAttribute('aria-expanded', 'false')
    closeSearchResults()

    if (searchInput) {
      searchInput.value = ''
      searchInput.blur()
    }
  }

  mobileSearchToggle?.addEventListener('click', () => {
    const root = document.documentElement
    const isOpen = root.dataset.mobileSearchOpen === 'true'
    root.dataset.mobileSearchOpen = String(!isOpen)
    mobileSearchToggle.setAttribute('aria-expanded', String(!isOpen))

    if (!isOpen) {
      searchInput?.focus()
    } else {
      closeSearchResults()
      searchInput?.blur()
    }
  })

  updateSearchPresentation()

  let searchDebounce: ReturnType<typeof setTimeout> | undefined

  function closeSearchResults() {
    if (!searchResults || !searchInput) return
    searchResults.hidden = true
    searchInput.setAttribute('aria-expanded', 'false')
    activeSearchIndex = -1
  }

  if (isAndroidApp) {
    void App.addListener('backButton', async () => {
      if (androidDrawer?.classList.contains('is-open')) {
        closeAndroidDrawer()
        return
      }

      if (accountOverlay?.classList.contains('is-open')) {
        closeAccountPanel()
        return
      }

      if (notificationsOverlay?.classList.contains('is-open')) {
        closeNotificationsPanel()
        return
      }

      if (searchResults && !searchResults.hidden) {
        closeSearchResults()
        return
      }

      const openPdfMenu = dashboardContent?.querySelector<HTMLDetailsElement>(
        '.library-pdf-menu[open]',
      )
      if (openPdfMenu) {
        openPdfMenu.open = false
        return
      }

      if (document.querySelector('.nav-item[data-page="home"].active')) {
        const activeHomePanel = dashboardContent?.querySelector<HTMLElement>(
          '[data-android-home-view]:not([hidden])',
        )?.dataset.androidHomeView

        if (activeHomePanel && activeHomePanel !== 'home') {
          switchAndroidHomePanel('home')
          return
        }
      }

      if (questionBankReader && questionBankReaderView === null) {
        void questionBankReader.goBack()
        return
      }

      const activePage = document.querySelector<HTMLAnchorElement>(
        '.nav-item[data-page].active',
      )?.dataset.page

      if (activePage === 'library' && dashboardContent) {
        const moved = await goBackInLibrary(dashboardContent)
        if (!moved) await navigateTo('home')
        updateSearchPresentation()
        return
      }

      if (activePage === 'question-bank') {
        const moved = await questionBankPage?.goBack()
        if (moved) return
        await navigateTo('home')
        return
      }

      if (activePage === 'osce') {
        if (osceReader) {
          await osceReader.goBack()
          return
        }

        const moved = await oscePage?.goBack()
        if (moved) return
        await navigateTo('home')
        return
      }

      if (activePage !== 'home') {
        await navigateTo('home')
        return
      }

      await App.exitApp()
    })
  }

  function activateSearchResult(index: number) {
    if (!searchResults) return
    const buttons = Array.from(
      searchResults.querySelectorAll<HTMLButtonElement>('.search-result'),
    )
    if (!buttons.length) return

    activeSearchIndex = (index + buttons.length) % buttons.length
    buttons.forEach((button, buttonIndex) => {
      button.classList.toggle('is-active', buttonIndex === activeSearchIndex)
      button.setAttribute('aria-selected', String(buttonIndex === activeSearchIndex))
    })
    buttons[activeSearchIndex].scrollIntoView({ block: 'nearest' })
  }

  async function runSearch(query: string) {
    if (!searchResults || !searchInput) return

    if (query.trim().length < 2) {
      searchResults.innerHTML = ''
      closeSearchResults()
      return
    }

    searchResults.hidden = false
    searchInput.setAttribute('aria-expanded', 'true')
    searchResults.innerHTML = '<p class="search-message">Searching your library…</p>'

    try {
      const results = await searchLibraryAndNotes(query)

      if (searchInput.value.trim() !== query.trim()) return

      if (!results.length) {
        searchResults.innerHTML = isAdminBuild
          ? '<p class="search-message">No matching notes or learning materials found.</p>'
          : `<p class="search-message">No matching notes or learning materials found.</p>
             <button class="search-request-button" type="button" data-request-from-search="${safeText(query.trim())}">Request this note</button>`
        return
      }

      searchResults.innerHTML = results.map(result => `
        <button
          class="search-result"
          type="button"
          role="option"
          aria-selected="false"
          data-search-kind="${result.kind}"
          data-search-uuid="${safeText(result.uuid)}"
        >
          <span class="search-result-content">
            <strong>${safeText(result.title)}</strong>
            <small>${safeText(result.snippet)}</small>
          </span>
          <span class="search-result-type">${safeText(result.format)}</span>
        </button>
      `).join('')

      activeSearchIndex = -1
    } catch (error) {
      searchResults.innerHTML = `<p class="search-message">${safeText(
        error instanceof Error ? error.message : 'Search could not be completed.',
      )}</p>`
    }
  }

  searchResults?.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-request-from-search]')
    if (!button) return
    setRequestPrefill(button.dataset.requestFromSearch ?? '')
    if (searchInput) searchInput.value = ''
    closeSearchResults()
    void navigateTo('request-note')
  })

  searchInput?.addEventListener('input', () => {
    if (searchDebounce) clearTimeout(searchDebounce)
    const query = searchInput.value
    searchDebounce = setTimeout(() => void runSearch(query), 250)
  })

  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      searchInput?.focus()
      searchInput?.select()
    }
  })

  searchInput?.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      activateSearchResult(activeSearchIndex + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      activateSearchResult(activeSearchIndex < 0 ? 0 : activeSearchIndex - 1)
    } else if (event.key === 'Enter' && searchResults && !searchResults.hidden) {
      event.preventDefault()
      const buttons = searchResults.querySelectorAll<HTMLButtonElement>('.search-result')
      if (activeSearchIndex >= 0) buttons[activeSearchIndex]?.click()
      else buttons[0]?.click()
    } else if (event.key === 'Escape') {
      closeSearchResults()
      searchInput.blur()
    }
  })

  document.addEventListener('keydown', event => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return

    const isEditing = target.isContentEditable ||
      target.matches('input, textarea, select, [contenteditable="true"]')

    if (isEditing) return

    if (event.key === 'Backspace') {
      const activePage = document.querySelector<HTMLAnchorElement>(
        '.nav-item.active[data-page]',
      )?.dataset.page

      if (activePage === 'library') {
        event.preventDefault()
        void goBackInLibrary(dashboardContent).then(moved => {
          if (!moved) navigateTo('home')
        })
      }
      return
    }

    const direction = {
      ArrowDown: 1,
      ArrowRight: 1,
      ArrowUp: -1,
      ArrowLeft: -1,
    }[event.key]

    if (!direction) return

    if (!dashboardContent) return

    const controls = Array.from(dashboardContent.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), [role="button"], [tabindex]:not([tabindex="-1"])',
    )).filter(control =>
      control.getClientRects().length > 0 &&
      control.getAttribute('aria-hidden') !== 'true',
    )

    if (!controls.length) return

    const currentIndex = controls.indexOf(document.activeElement as HTMLElement)
    const nextIndex = currentIndex < 0
      ? 0
      : (currentIndex + direction + controls.length) % controls.length

    event.preventDefault()
    controls[nextIndex].focus()
  })

  searchResults?.addEventListener('click', async event => {
    if (!(event.target instanceof Element)) return
    const button = event.target.closest<HTMLButtonElement>('.search-result')
    if (!button || !dashboardContent) return

    const uuid = button.dataset.searchUuid
    const kind = button.dataset.searchKind
    if (!uuid) return

    closeSearchResults()
    searchInput!.value = ''

    if (kind === 'resource') {
      await navigateTo('library')
      await openLibraryResource(uuid, dashboardContent)
      updateSearchPresentation()
    }
  })

  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return
    if (event.target.closest('.search-container, .mobile-search-toggle')) return

    closeSearchResults()

    if (searchInput && document.activeElement === searchInput) {
      searchInput.blur()
    }

    const root = document.documentElement
    const shouldDismissMobileSearch = isAndroidApp
      ? root.dataset.mobileSearchMode !== 'library'
      : root.dataset.mobileSearchMode === 'home'

    if (shouldDismissMobileSearch && root.dataset.mobileSearchOpen === 'true') {
      delete root.dataset.mobileSearchOpen
      mobileSearchToggle?.setAttribute('aria-expanded', 'false')
    }
  })

  dashboardContent.addEventListener('click', async (event) => {
    if (!(event.target instanceof Element)) return

    if (isAndroidApp) {
      const panelButton = event.target.closest<HTMLButtonElement>('[data-android-home-panel]')
      if (panelButton) {
        const panelId = panelButton.dataset.androidHomePanel
        if (panelId) switchAndroidHomePanel(panelId, true)
        return
      }

      if (event.target.closest('[data-android-view-bookmarks]')) {
        await navigateTo('bookmarks')
        return
      }

    }

    if (event.target.closest('[data-library-retry]')) {
      void openLibrary()
      return
    }
    if (event.target.closest('[data-clear-bookmarks]')) {
      const confirmed = window.confirm('Delete all your bookmarks? This cannot be undone.')
      if (!confirmed) return

      try {
        await clearAllBookmarks()
        const page = document.querySelector<HTMLAnchorElement>('.nav-item.active[data-page]')?.dataset.page
        if (page === 'bookmarks') await renderBookmarksPage()
        else await renderDashboardBookmarks()
      } catch (error) {
        window.alert(error instanceof Error ? error.message : 'Bookmarks could not be deleted.')
      }
      return
    }


    const removeButton = event.target.closest<HTMLButtonElement>('[data-remove-bookmark]')
    if (removeButton) {
      const uuid = removeButton.dataset.removeBookmark
      if (!uuid) return
      try {
        await removeBookmark(uuid)
        const page = document.querySelector<HTMLAnchorElement>('.nav-item.active[data-page]')?.dataset.page
        if (page === 'bookmarks') await renderBookmarksPage()
        else await renderDashboardBookmarks()
      } catch (error) {
        window.alert(error instanceof Error ? error.message : 'The bookmark could not be removed.')
      }
      return
    }

    const recentResource = event.target.closest<HTMLElement>('[data-recent-resource], [data-history-resource], [data-bookmark-resource]')
    const recentResourceUuid = recentResource?.dataset.recentResource ?? recentResource?.dataset.historyResource ?? recentResource?.dataset.bookmarkResource
    if (recentResourceUuid) {
      try {
        await navigateTo('library')
        const opened = await openLibraryResource(recentResourceUuid, dashboardContent)
        if (opened) {
          document.querySelectorAll<HTMLAnchorElement>('.nav-item[data-page]').forEach(item => {
            item.classList.toggle('active', item.dataset.page === 'library')
          })
          updateSearchPresentation()
        }
      } catch (error) {
        window.alert(error instanceof Error ? error.message : 'The learning material could not be opened.')
      }
      return
    }

    if (event.target.closest(
      '[data-library-home], [data-library-subject], [data-library-system], ' +
      '[data-library-node], [data-library-resource], [data-library-viewer-back], ' +
      '[data-admin-create-node], [data-admin-edit-node], [data-admin-delete-node], ' +
      '[data-admin-edit-resource], [data-admin-delete-resource]',
    )) {
      await handleLibraryClick(event.target, dashboardContent)
      updateSearchPresentation()
      return
    }

    if (event.target.closest('[data-auth-email]')) {
      emailFormVisible = true
      authMode = 'signin'
      renderAuthPage()
      return
    }
    if (event.target.closest('[data-auth-options]')) {
      emailFormVisible = false
      authMode = 'signin'
      renderAuthPage()
      return
    }
    if (event.target.closest('[data-auth-mode]')) {
      const mode = event.target.closest<HTMLElement>('[data-auth-mode]')?.dataset.authMode
      emailFormVisible = true
      authMode = mode === 'signup' ? 'signup' : 'signin'
      renderAuthPage()
      return
    }
    if (event.target.closest('[data-auth-forgot]')) {
      authMode = 'reset'
      emailFormVisible = true
      renderAuthPage()
      return
    }
    if (event.target.closest('[data-auth-offline]')) {
      navigateTo('home')
      return
    }
    if (event.target.closest('[data-auth-google]')) {
      const button = event.target.closest<HTMLButtonElement>('[data-auth-google]')
      if (button) {
        button.disabled = true
        button.textContent = 'Connecting…'
      }
      try {
        const { error } = await auth.signInWithGoogle()
        if (error) renderAuthPage(error.message)
      } catch (error) {
        renderAuthPage(error instanceof Error ? error.message : 'Google sign-in could not be started.')
      }
      return
    }

    if (event.target.closest('.resume-card .card-action')) {
      try {
        const [lastRead] = await getReadingHistory(1)

        if (!lastRead) {
          window.alert('You have not opened a learning resource yet.')
          return
        }

        const currentPage = document.querySelector<HTMLAnchorElement>(
          '.nav-item[data-page].active',
        )?.dataset.page

        if (currentPage !== 'library') {
          await navigateTo('library')
        }

        const opened = await openLibraryResource(
          lastRead.resourceUuid,
          dashboardContent,
        )

        if (!opened) {
          window.alert('Your last-read resource could not be found in the library.')
        } else {
          updateSearchPresentation()
        }

      } catch (error) {
        window.alert(
          error instanceof Error
            ? error.message
            : 'Your last-read resource could not be opened.',
        )
      }
      return
    }

    if (event.target.closest('.library-card .card-action')) {
      navigateTo('library')
    } else if (event.target.closest('.bookmarks-card .card-action')) {
      navigateTo('bookmarks')
    } else if (event.target.closest('[data-action="view-history"]')) {
      navigateTo('history')
    }
  })

  dashboardContent.addEventListener('submit', async event => {
    const form = event.target
    if (!(form instanceof HTMLFormElement)) return

    if (!form.matches('[data-auth-form]')) return
    event.preventDefault()

    const values = new FormData(form)
    const email = String(values.get('email') ?? '').trim()
    const password = String(values.get('password') ?? '')
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (submit) {
      submit.disabled = true
      submit.textContent = 'Please wait…'
    }

    try {
      if (authMode === 'reset') {
        const { error } = await auth.resetPassword(email)
        renderAuthPage(error
          ? error.message
          : 'If an account exists for that email, a password-reset link has been sent.')
      } else if (authMode === 'signup') {
        if (password.length < 6) {
          renderAuthPage('Please use a password with at least 6 characters.')
          return
        }
        const { data, error } = await auth.signUp(email, password)
        if (error) renderAuthPage(error.message)
        else if (!data.session) {
          renderAuthPage('Your account has been created. Check your email for a confirmation link, then return here to sign in.')
        } else {
          navigateTo('home')
        }
      } else {
        const { error } = await auth.signIn(email, password)
        if (error) renderAuthPage(error.message)
        else navigateTo('home')
      }
    } catch (error) {
      renderAuthPage(error instanceof Error ? error.message : 'Something went wrong. Please try again.')
    }
  })

  const homeIsActive = document.querySelector('.nav-item[data-page="home"]')?.classList.contains('active')

  if (isAndroidApp) {
    if (homeIsActive) {
      installAndroidHomeShell()
      void renderRecentReadingHistory()
      void renderDashboardBookmarks()
      void renderAndroidReadingHistory()
      void renderQuestionBankDashboard()
    }
  } else {
    void renderRecentReadingHistory()
    void renderDashboardBookmarks()

    if (homeIsActive) {
      dashboardContent.insertAdjacentHTML(
        'beforeend',
        '<div data-question-bank-dashboard></div>',
      )
      void renderQuestionBankDashboard()
    }
  }

  window.addEventListener('clinical-crumbs:bookmarks-changed', () => {
    void renderDashboardBookmarks()
  })

  window.addEventListener('clinical-crumbs:navigate-account', () => navigateTo('account'))

  window.addEventListener('clinical-crumbs:navigate-account-email', () => {
    navigateTo('account')
    emailFormVisible = true
    authMode = 'signin'
    renderAuthPage()
  })
}

// Check without blocking the initial UI, then check again when the app returns.
if (!isAdminBuild) {
runAutomaticContentUpdateCheck()

// ============================================================
// Auto-sync triggers: on visibility, on online, every 60s, on start
// ============================================================
let lastAutoSyncAt = 0
async function maybeAutoSync(): Promise<void> {
  if (!isSupabaseConfigured) return
  if (Date.now() - lastAutoSyncAt < 30_000) return
  try {
    const { supabase: s } = await import('./lib/supabase')
    if (!s) return
    const { data } = await s.auth.getSession()
    if (!data.session) return
    lastAutoSyncAt = Date.now()
    const { syncCoordinator } = await import('./lib/sync/sync-coordinator')
    await syncCoordinator.sync()
    window.dispatchEvent(new Event('clinical-crumbs:sync-applied'))
  } catch (err) {
    console.warn('Auto-sync failed:', err)
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void maybeAutoSync()
})
window.addEventListener('online', () => void maybeAutoSync())
setInterval(() => {
  if (document.visibilityState === 'visible') void maybeAutoSync()
}, 60_000)
// Android user app: tell people when a newer APK is available.
void startAppUpdateChecks()
// Fast sync: upload soon after a change, pull when another device writes.
void startSyncScheduler()
// OSCE packages withdrawn from the published library. A device that installed one
// of them earlier keeps it until this removes it. User builds only: the admin app
// returns immediately, so packages imported in the admin app are never touched.
const RETIRED_OSCE_PACKAGE_UUIDS: readonly string[] = [
  '58f3c257-8c23-426e-8edf-7cf368480eb2', // "paediatrics-and-child-health", imported 27 Nov 2026
]
void (async () => {
  if (isAdminBuild) return
  try {
    for (const uuid of RETIRED_OSCE_PACKAGE_UUIDS) {
      if (await oscePackageRepository.get(uuid)) {
        await oscePackageRepository.delete(uuid)
      }
    }
  } catch (error) {
    console.warn('Could not remove a retired OSCE package.', error)
  }
})()

void maybeAutoSync()

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    runAutomaticContentUpdateCheck()
  }
})

window.addEventListener('online', runAutomaticContentUpdateCheck)

if (isAndroidApp) {
  void App.addListener('appStateChange', ({ isActive }) => {
    if (isActive) runAutomaticContentUpdateCheck()
  }).catch((error) => {
    console.error('Could not register Android app-state listener:', error)
  })
}
}

// Account panel shared by the sidebar and top-right avatar.
document.body.insertAdjacentHTML('beforeend', `
  <div class="account-overlay" data-account-overlay aria-hidden="true">
    <section class="account-panel" role="dialog" aria-modal="true" aria-labelledby="account-panel-title">
      <div class="account-panel-heading">
        <div><p class="eyebrow">CLINICAL CRUMBS</p><h2 id="account-panel-title">Your account</h2></div>
        <button class="account-close" type="button" aria-label="Close account panel">×</button>
      </div>
      <div data-account-body class="account-panel-body">
        <div class="account-loading">Checking account…</div>
      </div>
    </section>
  </div>
`)

// Notification history shared across all app screens.
document.body.insertAdjacentHTML('beforeend', `
  <div class="notifications-overlay" data-notifications-overlay aria-hidden="true">
    <section class="notifications-panel" id="notifications-panel"
      role="dialog" aria-modal="true" aria-labelledby="notifications-panel-title">
      <div class="notifications-heading">
        <div>
          <p class="eyebrow">CLINICAL CRUMBS</p>
          <h2 id="notifications-panel-title">Notifications</h2>
        </div>
        <button class="notifications-close" type="button"
          data-notifications-close aria-label="Close notifications">×</button>
      </div>
      <div class="notifications-toolbar">
        <span data-notifications-summary>Recent activity</span>
        <button type="button" data-notifications-mark-all>Mark all as read</button>
      </div>
      <div class="notifications-list" data-notifications-list aria-live="polite">
        <div class="notifications-empty">Loading notifications…</div>
      </div>
    </section>
  </div>
`)

const accountOverlay = document.querySelector<HTMLDivElement>('[data-account-overlay]')
const accountBody = document.querySelector<HTMLDivElement>('[data-account-body]')
const accountTriggers = document.querySelectorAll<HTMLButtonElement>(
  '.account-summary, .profile-button',
)

let accountUser: { id?: string; email?: string; user_metadata?: Record<string, unknown> } | null = null
let accountBusy = false
let accountSyncMessage = ''
let accountAuthError = ''

function safeText(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;',
    '"': '&quot;', "'": '&#39;',
  })[character] ?? character)
}

function accountAvatarMarkup(name: string, imageClass: string): string {
  const metadata = accountUser?.user_metadata ?? {}
  const candidate = metadata.avatar_url ?? metadata.picture
  const photoUrl =
    typeof candidate === 'string' && /^https?:\/\//i.test(candidate)
      ? candidate
      : ''

  if (photoUrl) {
    return `<img class="${imageClass}" src="${safeText(photoUrl)}" alt="" data-avatar-fallback="${safeText(name.charAt(0).toUpperCase() || '?')}" referrerpolicy="no-referrer" />`
  }

  return safeText(name.charAt(0).toUpperCase() || '?')
}

function attachAvatarFallbacks(root: ParentNode): void {
  root.querySelectorAll<HTMLImageElement>('img[data-avatar-fallback]').forEach(image => {
    image.addEventListener('error', () => {
      image.replaceWith(document.createTextNode(image.dataset.avatarFallback ?? '?'))
    }, { once: true })
  })
}

function updateAccountIndicators() {
  const email = accountUser?.email ?? ''
  const summary = document.querySelector<HTMLElement>('.account-summary .account-copy')
  const avatar = document.querySelector<HTMLElement>('.account-summary .account-avatar')
  const profile = document.querySelector<HTMLElement>('.profile-button')
  const drawerStatus = document.querySelector<HTMLElement>('[data-drawer-account-status]')

  if (drawerStatus) {
    drawerStatus.textContent = accountUser
      ? `Signed in · ${email}`
      : 'Signed out · Sign in to sync'
  }

  if (summary) {
    summary.innerHTML = accountUser
      ? `<strong>${safeText(email)}</strong><small>Signed in</small>`
      : '<strong>Your account</strong><small>Sign in to sync</small>'
  }

  const initial = accountUser ? email.charAt(0).toUpperCase() : '?'
  if (avatar) {
    avatar.innerHTML = accountUser
      ? accountAvatarMarkup(email, 'account-avatar-image')
      : initial
  }
  if (profile) {
    profile.innerHTML = accountUser
      ? accountAvatarMarkup(email, 'profile-avatar-image')
      : initial
  }

  if (avatar) attachAvatarFallbacks(avatar)
  if (profile) attachAvatarFallbacks(profile)
}

function renderAccountPanel() {
  if (!accountBody) return

  if (accountBusy) {
    accountBody.innerHTML = '<div class="account-loading">Please wait…</div>'
    return
  }

  if (accountUser) {
    const email = accountUser.email ?? 'Signed-in account'
    const metadata = accountUser.user_metadata ?? {}
    const name = String(metadata.full_name ?? metadata.name ?? email.split('@')[0])

    accountBody.innerHTML = `
      <div class="account-identity">
        <span class="account-panel-avatar">${accountAvatarMarkup(name, 'account-panel-avatar-image')}</span>
        <div><strong>${safeText(name)}</strong><span>${safeText(email)}</span></div>
      </div>
      <p class="account-status"><span></span> Signed in</p>
      <div class="account-sync-info">
        <strong>Keep your learning in sync</strong>
        <p>Your notes and learning activity can be synchronised across your devices.</p>
        ${accountSyncMessage ? `<p class="account-sync-message">${safeText(accountSyncMessage)}</p>` : ''}
      </div>
      <button class="account-primary-action" type="button" data-account-sync>Sync now</button>
      <button class="account-secondary-action" type="button" data-account-signout>Sign out</button>
    `
  } else {
    accountBody.innerHTML = `
      <div class="account-identity">
        <span class="account-panel-avatar">?</span>
        <div><strong>Welcome to Clinical Crumbs</strong><span>Not signed in</span></div>
      </div>
      <p class="account-intro">Sign in to connect your Clinical Crumbs library and keep your learning in sync.</p>
      ${accountAuthError ? `<p class="account-error">${safeText(accountAuthError)}</p>` : ""}
      <button class="account-primary-action" type="button" data-account-google>Continue with Google</button>
      <button class="account-secondary-action" type="button" data-account-email>Continue with email</button>
    `
  }

  attachAvatarFallbacks(accountBody)
}

function openAccountPanel() {
  renderAccountPanel()
  accountOverlay?.classList.add('is-open')
  accountOverlay?.setAttribute('aria-hidden', 'false')
}

function closeAccountPanel() {
  accountOverlay?.classList.remove('is-open')
  accountOverlay?.setAttribute('aria-hidden', 'true')
}

accountTriggers.forEach(trigger => trigger.addEventListener('click', openAccountPanel))
document.querySelector('.account-close')?.addEventListener('click', closeAccountPanel)

accountOverlay?.addEventListener('click', event => {
  if (event.target === accountOverlay) closeAccountPanel()
})

const notificationsOverlay = document.querySelector<HTMLDivElement>('[data-notifications-overlay]')
const notificationsList = document.querySelector<HTMLDivElement>('[data-notifications-list]')
const notificationsToggle = document.querySelector<HTMLButtonElement>('[data-notifications-toggle]')
const notificationsBadge = document.querySelector<HTMLElement>('[data-notification-count]')
const notificationsSummary = document.querySelector<HTMLElement>('[data-notifications-summary]')
const notificationsMarkAll = document.querySelector<HTMLButtonElement>('[data-notifications-mark-all]')

function closeNotificationsPanel() {
  notificationsOverlay?.classList.remove('is-open')
  notificationsOverlay?.setAttribute('aria-hidden', 'true')
  notificationsToggle?.setAttribute('aria-expanded', 'false')
}

async function refreshNotificationBadge() {
  try {
    const count = await getUnreadNotificationCount()
    if (!notificationsBadge) return

    notificationsBadge.textContent = count > 99 ? '99+' : String(count)
    notificationsBadge.hidden = count === 0
    notificationsToggle?.setAttribute(
      'aria-label',
      count > 0 ? `Notifications, ${count} unread` : 'Notifications',
    )
  } catch (error) {
    console.error('Could not load notification count:', error)
  }
}

function formatNotificationDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
}

async function renderNotifications() {
  if (!notificationsList) return

  notificationsList.innerHTML = '<div class="notifications-empty">Loading notifications…</div>'

  try {
    const notifications = await getNotifications()

    if (notificationsSummary) {
      notificationsSummary.textContent = notifications.length
        ? `${notifications.length} recent ${notifications.length === 1 ? 'notification' : 'notifications'}`
        : 'Recent activity'
    }

    if (notificationsMarkAll) {
      notificationsMarkAll.disabled = !notifications.some(item => item.readAt === null)
    }

    if (notifications.length === 0) {
      notificationsList.innerHTML = '<div class="notifications-empty">You’re all caught up. Updates and important activity will appear here.</div>'
      return
    }

    notificationsList.innerHTML = notifications.map(notification => `
      <button class="notification-item${notification.readAt === null ? ' is-unread' : ''}"
        type="button" data-notification-id="${safeText(notification.id)}"
        aria-label="${notification.readAt === null ? 'Unread: ' : ''}${safeText(notification.title)}">
        <span class="notification-item-indicator" aria-hidden="true"></span>
        <span class="notification-item-content">
          <strong>${safeText(notification.title)}</strong>
          <span>${safeText(notification.message)}</span>
          <small>${safeText(formatNotificationDate(notification.createdAt))}</small>
        </span>
      </button>
    `).join('')
  } catch (error) {
    console.error('Could not load notification history:', error)
    notificationsList.innerHTML = '<div class="notifications-empty">Notifications could not be loaded. Please try again.</div>'
  }
}

async function openNotificationsPanel() {
  notificationsOverlay?.classList.add('is-open')
  notificationsOverlay?.setAttribute('aria-hidden', 'false')
  notificationsToggle?.setAttribute('aria-expanded', 'true')
  await renderNotifications()
}

notificationsToggle?.addEventListener('click', () => {
  if (notificationsOverlay?.classList.contains('is-open')) {
    closeNotificationsPanel()
  } else {
    void openNotificationsPanel()
  }
})

document.querySelector('[data-notifications-close]')?.addEventListener(
  'click',
  closeNotificationsPanel,
)

notificationsOverlay?.addEventListener('click', event => {
  if (event.target === notificationsOverlay) closeNotificationsPanel()
})

notificationsList?.addEventListener('click', async event => {
  if (!(event.target instanceof Element)) return
  const item = event.target.closest<HTMLElement>('[data-notification-id]')
  const id = item?.dataset.notificationId
  if (!id) return

  try {
    await markNotificationRead(id)
    await renderNotifications()
    await refreshNotificationBadge()
  } catch (error) {
    console.error('Could not mark notification as read:', error)
  }
})

notificationsMarkAll?.addEventListener('click', async () => {
  try {
    await markAllNotificationsRead()
    await renderNotifications()
    await refreshNotificationBadge()
  } catch (error) {
    console.error('Could not mark all notifications as read:', error)
  }
})

window.addEventListener('clinical-crumbs:notifications-changed', () => {
  void refreshNotificationBadge()
  if (notificationsOverlay?.classList.contains('is-open')) {
    void renderNotifications()
  }
})

void refreshNotificationBadge()

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    closeAccountPanel()
    closeNotificationsPanel()
  }
})

accountBody?.addEventListener('click', async event => {
  if (!(event.target instanceof Element)) return

  if (event.target.closest('[data-account-sync]')) {
    accountBusy = true
    accountSyncMessage = ''
    renderAccountPanel()

    try {
      const { syncCoordinator } = await import('./lib/sync/sync-coordinator')
      const result = await syncCoordinator.sync()

      accountSyncMessage =
        `Sync complete · ${result.uploaded} uploaded · ` +
        `${result.downloaded} downloaded · ${result.unchanged} unchanged · ` +
        `${result.conflicts} conflicts · ${result.ignored} ignored` +
        (result.conflictDetails.length
          ? `\\n${result.conflictDetails.join('\\n')}`
          : '')
    } catch (error) {
      accountSyncMessage = error instanceof Error
        ? `Sync failed: ${error.message}`
        : 'Sync failed. Please try again.'
    } finally {
      accountBusy = false
      renderAccountPanel()
    }
  } else if (event.target.closest('[data-account-signout]')) {
    accountBusy = true
    renderAccountPanel()

    const { error } = await auth.signOut()
    accountBusy = false

    if (error) {
      accountBody.innerHTML = `<p class="account-error">${safeText(error.message)}</p><button class="account-secondary-action" type="button" data-account-back>Back</button>`
    }
  } else if (event.target.closest('[data-account-google]')) {
    accountBusy = true
    accountAuthError = ''
    renderAccountPanel()

    const { error } = await auth.signInWithGoogle()
    accountBusy = false
    if (error) {
      accountAuthError = `Google sign-in could not start: ${error.message}`
    }
    renderAccountPanel()
  } else if (event.target.closest('[data-account-email]')) {
    closeAccountPanel()
    window.dispatchEvent(new Event('clinical-crumbs:navigate-account-email'))
  } else if (event.target.closest('[data-account-back]')) {
    renderAccountPanel()
  }
})

if (isSupabaseConfigured) {
  const currentUserRequest = auth.currentUser
  if (currentUserRequest) {
    void currentUserRequest.then(({ data, error }) => {
      if (!error) {
        accountUser = data.user
        updateAccountIndicators()
        renderAccountPanel()
      }
    })
  }

  auth.onStateChange((_event, session) => {

    accountUser = session?.user ?? null
    updateAccountIndicators()
    renderAccountPanel()
  })

  if (isAndroidApp) {
    let handledAuthCallbackUrl: string | null = null

    const handleAuthCallback = async (url: string) => {
      if (!url.startsWith(androidAuthCallbackUrl)) return


      if (handledAuthCallbackUrl === url) return
      handledAuthCallbackUrl = url
      accountBusy = true
      accountAuthError = ''
      renderAccountPanel()

      try {
        const callbackUrl = new URL(url)
        const callbackError =
          callbackUrl.searchParams.get('error_description') ??
          callbackUrl.searchParams.get('error')

        if (callbackError) throw new Error(callbackError)

        const code = callbackUrl.searchParams.get('code')
        if (!code) {
          throw new Error(
            'The Google sign-in callback did not contain an authorization code.',
          )
        }

        if (!supabase) {
          throw new Error('Online account services are not configured.')
        }

        const { data, error } = await supabase.auth.exchangeCodeForSession(code)
        if (error) throw error


        if (!data.session) {
          throw new Error('Google sign-in returned without an authenticated session.')
        }

        await Browser.close().catch(() => undefined)
        closeAccountPanel()
        document.querySelector<HTMLAnchorElement>(
          '.nav-item[data-page="home"]',
        )?.click()
      } catch (error) {
        await Browser.close().catch(() => undefined)
        accountBusy = false

        const message = error instanceof Error
          ? error.message
          : 'Google sign-in could not be completed.'
        accountAuthError = `Google sign-in failed: ${message}`

        if (accountBody) {
          renderAccountPanel()
          accountBody.innerHTML +=
            '<button class="account-secondary-action" type="button" data-account-back>Back</button>'
          accountOverlay?.classList.add('is-open')
          accountOverlay?.setAttribute('aria-hidden', 'false')
        }
      }
    }

    void App.addListener('appUrlOpen', ({ url }) => {
      void handleAuthCallback(url)
    }).catch((error) => {
      console.error('Could not register Android appUrlOpen listener:', error)
    })

    void App.getLaunchUrl()
      .then((launchUrl) => {
        if (launchUrl?.url) {
          void handleAuthCallback(launchUrl.url)
        }
      })
      .catch((error) => {
        console.error('Could not read the Android launch URL:', error)
      })
  }
}

void setRequestPrefill
