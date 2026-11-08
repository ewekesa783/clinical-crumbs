import { databasePromise } from '../sync/database'

export interface BookmarkEntry {
  resourceUuid: string
  title: string
  format: 'pdf' | 'htmlLesson'
  dateAdded: number
}

export async function addBookmark(resource: {
  uuid: string
  title: string
  format: 'pdf' | 'htmlLesson'
}): Promise<void> {
  const db = await databasePromise

  await db.put('bookmarks', {
    resourceUuid: resource.uuid,
    title: resource.title,
    format: resource.format,
    dateAdded: Date.now(),
  } satisfies BookmarkEntry)
}

export async function removeBookmark(resourceUuid: string): Promise<void> {
  const db = await databasePromise
  await db.delete('bookmarks', resourceUuid)
}

export async function isBookmarked(resourceUuid: string): Promise<boolean> {
  const db = await databasePromise
  return (await db.get('bookmarks', resourceUuid)) !== undefined
}

export async function getBookmarks(): Promise<BookmarkEntry[]> {
  const db = await databasePromise
  const entries = await db.getAll('bookmarks') as BookmarkEntry[]

  return entries.sort((a, b) => b.dateAdded - a.dateAdded)
}

export async function clearAllBookmarks(): Promise<void> {
  const db = await databasePromise
  await db.clear('bookmarks')
}
