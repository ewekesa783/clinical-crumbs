import { databasePromise } from '../sync/database'
import {
  enqueueHighlight,
  enqueueHighlightDeletion,
} from '../sync/highlight-sync'

export interface LessonHighlight {
  id: string
  resourceUuid: string
  quote: string
  prefix: string
  suffix: string
  startOffset: number
  endOffset: number
  color: string
  createdAt: number
  updatedAt: number
}

export async function getHighlights(
  resourceUuid: string,
): Promise<LessonHighlight[]> {
  const db = await databasePromise

  const highlights = await db.getAllFromIndex(
    'highlights',
    'by_resource',
    resourceUuid,
  ) as LessonHighlight[]

  return highlights.sort((a, b) => a.startOffset - b.startOffset)
}

export async function saveHighlight(
  highlight: LessonHighlight,
): Promise<void> {
  const db = await databasePromise
  await db.put('highlights', highlight)
  void enqueueHighlight(highlight)
}

export async function deleteHighlight(
  highlightId: string,
): Promise<void> {
  const db = await databasePromise
  await db.delete('highlights', highlightId)
  void enqueueHighlightDeletion(highlightId)
}
