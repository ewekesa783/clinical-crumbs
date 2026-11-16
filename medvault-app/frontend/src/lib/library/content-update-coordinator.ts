import { addNotification } from '../notifications/notification-store'
import {
  checkRemoteContentUpdate,
  installRemoteContentUpdate,
} from './remote-content-updater'

export type ContentUpdatePhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'installing'
  | 'up-to-date'
  | 'completed'
  | 'error'

export interface ContentUpdateState {
  phase: ContentUpdatePhase
  installedVersion: string | null
  availableVersion: string | null
  message: string
  error: string | null
}

export interface ContentUpdateResult {
  status: 'up-to-date' | 'updated'
  installedVersion: string | null
  availableVersion: string
}

const listeners = new Set<(state: ContentUpdateState) => void>()

let state: ContentUpdateState = {
  phase: 'idle',
  installedVersion: null,
  availableVersion: null,
  message: 'Content updates have not been checked yet.',
  error: null,
}

let activeOperation: Promise<ContentUpdateResult> | null = null

function publish(next: ContentUpdateState): void {
  state = next

  for (const listener of listeners) listener(state)

  window.dispatchEvent(
    new CustomEvent<ContentUpdateState>('clinical-crumbs:content-update-state', {
      detail: state,
    }),
  )
}

async function recordUpdateNotification(
  title: string,
  message: string,
): Promise<void> {
  try {
    await addNotification({ type: 'update', title, message })
  } catch (error) {
    console.error('Could not save content update notification.', error)
  }
}

export function getContentUpdateState(): ContentUpdateState {
  return state
}

export function subscribeToContentUpdates(
  listener: (state: ContentUpdateState) => void,
): () => void {
  listeners.add(listener)
  listener(state)
  return () => listeners.delete(listener)
}

export function checkAndInstallContentUpdate(
  source: 'automatic' | 'manual' = 'automatic',
): Promise<ContentUpdateResult> {
  if (activeOperation) return activeOperation

  activeOperation = (async () => {
    let updateDetected = false

    publish({
      phase: 'checking',
      installedVersion: state.installedVersion,
      availableVersion: null,
      message: 'Checking for content updates…',
      error: null,
    })

    try {
      const check = await checkRemoteContentUpdate()

      if (check.status === 'up-to-date') {
        publish({
          phase: 'up-to-date',
          installedVersion: check.installedVersion,
          availableVersion: check.availableVersion,
          message: 'Your content library is up to date.',
          error: null,
        })

        return {
          status: 'up-to-date',
          installedVersion: check.installedVersion,
          availableVersion: check.availableVersion,
        }
      }

      updateDetected = true

      publish({
        phase: 'downloading',
        installedVersion: check.installedVersion,
        availableVersion: check.availableVersion,
        message: `Version ${check.availableVersion} is available. Downloading and verifying…`,
        error: null,
      })

      await recordUpdateNotification(
        'Content update started',
        `Clinical Crumbs version ${check.availableVersion} is being downloaded and verified.`,
      )

      publish({
        phase: 'installing',
        installedVersion: check.installedVersion,
        availableVersion: check.availableVersion,
        message: `Installing content version ${check.availableVersion}…`,
        error: null,
      })

      const result = await installRemoteContentUpdate()

      publish({
        phase: 'completed',
        installedVersion: result.contentVersion,
        availableVersion: result.contentVersion,
        message: `Content successfully updated to version ${result.contentVersion}.`,
        error: null,
      })

      await recordUpdateNotification(
        'Content update complete',
        `Your Clinical Crumbs library is now at version ${result.contentVersion}.`,
      )

      return {
        status: 'updated',
        installedVersion: result.contentVersion,
        availableVersion: result.contentVersion,
      }
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : 'An unexpected error occurred.'

      publish({
        phase: 'error',
        installedVersion: state.installedVersion,
        availableVersion: state.availableVersion,
        message: source === 'automatic'
          ? 'The automatic content update could not be completed.'
          : 'The content update could not be completed.',
        error: message,
      })

      if (updateDetected) {
        await recordUpdateNotification(
          'Content update failed',
          `The content update could not be installed: ${message}`,
        )
      }

      throw error
    } finally {
      activeOperation = null
    }
  })()

  return activeOperation
}
