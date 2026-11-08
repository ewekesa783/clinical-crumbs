export interface ResourceIdentity {
  uuid: string
  title: string
  topicUuid?: string
}

export interface IncomingResource extends ResourceIdentity {
  format: 'pdf' | 'htmlLesson'
}

export interface BookmarkRecord {
  resourceUuid: string
  title: string
  format: 'pdf' | 'htmlLesson'
  dateAdded: number
}

export interface HistoryRecord {
  resourceUuid: string
  title: string
  format: 'pdf' | 'htmlLesson'
  lastOpenedAt: number
  progress?: unknown
}

export interface StarterResourceReplacementPlan {
  retiredUuids: string[]
  bookmarksToWrite: BookmarkRecord[]
  historyToWrite: HistoryRecord[]
}

function normalizeTitle(title: string): string {
  return title.trim().toLowerCase()
}

function findReplacements(
  existingResources: ResourceIdentity[],
  incomingResources: IncomingResource[],
): Map<string, ResourceIdentity[]> {
  const incomingUuids = new Set(
    incomingResources.map((resource) => resource.uuid),
  )
  const incomingByTitle = new Map<string, IncomingResource[]>()

  for (const incoming of incomingResources) {
    const title = normalizeTitle(incoming.title)
    const group = incomingByTitle.get(title) ?? []
    group.push(incoming)
    incomingByTitle.set(title, group)
  }

  const replacements = new Map<string, ResourceIdentity[]>()

  for (const incoming of incomingResources) {
    const title = normalizeTitle(incoming.title)
    const sameTitleIncoming = incomingByTitle.get(title) ?? []

    // A unique title remains a sufficient match. For duplicate titles,
    // topic identity must identify exactly one incoming resource.
    if (
      sameTitleIncoming.length > 1 &&
      (
        !incoming.topicUuid ||
        sameTitleIncoming.filter(
          (candidate) => candidate.topicUuid === incoming.topicUuid,
        ).length !== 1
      )
    ) {
      continue
    }

    const replaced = existingResources.filter((existing) => {
      if (
        incomingUuids.has(existing.uuid) ||
        normalizeTitle(existing.title) !== title
      ) {
        return false
      }

      return sameTitleIncoming.length === 1 ||
        (
          Boolean(incoming.topicUuid) &&
          existing.topicUuid === incoming.topicUuid
        )
    })

    if (replaced.length > 0) {
      replacements.set(incoming.uuid, replaced)
    }
  }

  return replacements
}

export function hasStarterResourceReplacements(
  existingResources: ResourceIdentity[],
  incomingResources: IncomingResource[],
): boolean {
  return findReplacements(existingResources, incomingResources).size > 0
}

export function createStarterResourceReplacementPlan(
  existingResources: ResourceIdentity[],
  incomingResources: IncomingResource[],
  existingBookmarks: BookmarkRecord[],
  existingHistory: HistoryRecord[],
): StarterResourceReplacementPlan {
  const replacements = findReplacements(
    existingResources,
    incomingResources,
  )

  const retiredUuids = new Set<string>()
  const bookmarksToWrite = new Map<string, BookmarkRecord>()
  const historyToWrite = new Map<string, HistoryRecord>()

  for (const incoming of incomingResources) {
    const replaced = replacements.get(incoming.uuid) ?? []
    if (replaced.length === 0) continue

    const oldUuids = new Set(replaced.map((resource) => resource.uuid))
    for (const uuid of oldUuids) retiredUuids.add(uuid)

    const bookmarkCandidates = existingBookmarks.filter(
      (entry) =>
        oldUuids.has(entry.resourceUuid) ||
        entry.resourceUuid === incoming.uuid,
    )

    if (bookmarkCandidates.length > 0) {
      bookmarksToWrite.set(incoming.uuid, {
        resourceUuid: incoming.uuid,
        title: incoming.title,
        format: incoming.format,
        dateAdded: Math.min(
          ...bookmarkCandidates.map((entry) => entry.dateAdded),
        ),
      })
    }

    const historyCandidates = existingHistory.filter(
      (entry) =>
        oldUuids.has(entry.resourceUuid) ||
        entry.resourceUuid === incoming.uuid,
    )

    if (historyCandidates.length > 0) {
      const mostRecent = [...historyCandidates].sort(
        (a, b) => b.lastOpenedAt - a.lastOpenedAt,
      )[0]
      const latestProgress = historyCandidates
        .filter((entry) => entry.progress !== undefined)
        .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0]?.progress

      historyToWrite.set(incoming.uuid, {
        ...mostRecent,
        resourceUuid: incoming.uuid,
        title: incoming.title,
        format: incoming.format,
        progress: mostRecent.progress ?? latestProgress,
      })
    }
  }

  return {
    retiredUuids: [...retiredUuids],
    bookmarksToWrite: [...bookmarksToWrite.values()],
    historyToWrite: [...historyToWrite.values()],
  }
}
