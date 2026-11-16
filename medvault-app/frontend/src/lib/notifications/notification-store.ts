import { databasePromise } from '../sync/database'

export type AppNotificationType = 'update' | 'system'

export interface AppNotification {
  id: string
  type: AppNotificationType
  title: string
  message: string
  createdAt: string
  readAt: string | null
}

const MAX_NOTIFICATIONS = 100

function announceChange(): void {
  window.dispatchEvent(new CustomEvent('clinical-crumbs:notifications-changed'))
}

export async function getNotifications(): Promise<AppNotification[]> {
  const db = await databasePromise
  const records = await db.getAll('notifications') as AppNotification[]

  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export async function getUnreadNotificationCount(): Promise<number> {
  const notifications = await getNotifications()
  return notifications.filter((item) => item.readAt === null).length
}

export async function addNotification(
  input: Pick<AppNotification, 'type' | 'title' | 'message'>,
): Promise<AppNotification> {
  const db = await databasePromise
  const notification: AppNotification = {
    id: crypto.randomUUID(),
    ...input,
    createdAt: new Date().toISOString(),
    readAt: null,
  }

  const transaction = db.transaction('notifications', 'readwrite')
  const store = transaction.objectStore('notifications')

  await store.put(notification)

  const records = await store.getAll() as AppNotification[]
  records.sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  await Promise.all(
    records.slice(MAX_NOTIFICATIONS).map((record) => store.delete(record.id)),
  )
  await transaction.done

  announceChange()
  return notification
}

export async function markNotificationRead(id: string): Promise<void> {
  const db = await databasePromise
  const transaction = db.transaction('notifications', 'readwrite')
  const store = transaction.objectStore('notifications')
  const notification = await store.get(id) as AppNotification | undefined

  if (notification && notification.readAt === null) {
    notification.readAt = new Date().toISOString()
    await store.put(notification)
  }

  await transaction.done
  announceChange()
}

export async function markAllNotificationsRead(): Promise<void> {
  const db = await databasePromise
  const transaction = db.transaction('notifications', 'readwrite')
  const store = transaction.objectStore('notifications')
  const records = await store.getAll() as AppNotification[]
  const readAt = new Date().toISOString()

  await Promise.all(
    records
      .filter((record) => record.readAt === null)
      .map((record) => store.put({ ...record, readAt })),
  )

  await transaction.done
  announceChange()
}
