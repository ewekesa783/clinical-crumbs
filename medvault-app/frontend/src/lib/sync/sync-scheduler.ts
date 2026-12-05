import { isSupabaseConfigured, supabase } from '../supabase'
import { deviceIdentityRepository } from './device-identity'
import { syncCoordinator, type SyncResult } from './sync-coordinator'

// Sending: a change is uploaded about a second and a half after it is made.
// Receiving: Supabase Realtime tells this device the moment another device
// writes, so it pulls straight away. The old one-minute timer in main.ts stays
// as a safety net.

const PUSH_DELAY_MS = 1500
const PULL_DELAY_MS = 300
const MIN_GAP_MS = 2000

let started = false
let timer: ReturnType<typeof setTimeout> | null = null
let running = false
let again = false
let lastFinished = 0
let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null
let channelUser: string | null = null

async function signedIn(): Promise<boolean> {
  if (!supabase) return false
  const { data } = await supabase.auth.getSession()
  return Boolean(data.session)
}

async function run(): Promise<void> {
  if (running) {
    again = true
    return
  }
  running = true

  try {
    if (!(await signedIn())) return
    await syncCoordinator.sync()
  } catch (error) {
    console.warn('Sync failed:', error)
  } finally {
    running = false
    lastFinished = Date.now()
    if (again) {
      again = false
      requestSync(PUSH_DELAY_MS)
    }
  }
}

export function requestSync(delayMs = PUSH_DELAY_MS): void {
  if (!started) return
  if (timer) clearTimeout(timer)

  const wait = Math.max(delayMs, MIN_GAP_MS - (Date.now() - lastFinished))
  timer = setTimeout(() => {
    timer = null
    void run()
  }, wait)
}

/** For a "Sync now" button. Shares the sync that is already running, if any. */
export function syncNow(): Promise<SyncResult> {
  return syncCoordinator.sync()
}

function disconnectRealtime(): void {
  if (channel && supabase) void supabase.removeChannel(channel)
  channel = null
  channelUser = null
}

function connectRealtime(userId: string): void {
  if (!supabase || channelUser === userId) return
  disconnectRealtime()
  channelUser = userId

  try {
    channel = supabase
      .channel(`sync:${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'user_sync_records',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          void (async () => {
            try {
              // Our own uploads come back as events too: ignore those.
              const row = payload.new as { device_uuid?: string } | undefined
              const own = (await deviceIdentityRepository.getOrCreate()).deviceId
              if (row?.device_uuid === own) return
            } catch {
              /* if in doubt, sync */
            }
            requestSync(PULL_DELAY_MS)
          })()
        },
      )
      .subscribe()
  } catch (error) {
    console.warn('Live sync is unavailable; falling back to the timer.', error)
  }
}

export function startSyncScheduler(): void {
  if (started || !isSupabaseConfigured || !supabase) return
  started = true

  window.addEventListener('clinical-crumbs:local-change', () => requestSync())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestSync(PULL_DELAY_MS)
  })
  window.addEventListener('online', () => requestSync(PULL_DELAY_MS))

  supabase.auth.onAuthStateChange((_event, session) => {
    const userId = session?.user?.id
    // Never call back into Supabase from inside this callback.
    setTimeout(() => {
      if (userId) {
        connectRealtime(userId)
        requestSync(500)
      } else {
        disconnectRealtime()
      }
    }, 0)
  })

  void supabase.auth.getSession().then(({ data }) => {
    const userId = data.session?.user?.id
    if (userId) {
      connectRealtime(userId)
      requestSync(1000)
    }
  })
}
