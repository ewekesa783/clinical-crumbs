export interface InstalledTaxonomyNode {
  uuid: string
  parentUuid?: string | null
  nodeType?: string
}

/**
 * Which installed taxonomy nodes should be removed after a content release installs?
 * Only TOPIC nodes that the release no longer lists, that hold no lesson, and that no kept
 * node depends on. Subject and system nodes are never removed.
 */
export function planTaxonomyRetirement(
  installedNodes: readonly InstalledTaxonomyNode[],
  incomingNodeUuids: ReadonlySet<string>,
  topicUuidsWithLessons: ReadonlySet<string>,
): string[] {
  // Never act on an empty or implausibly small release: it would wipe the library.
  if (incomingNodeUuids.size < 50) return []

  const parentOf = new Map<string, string | undefined>(
    installedNodes.map((node) => [node.uuid, node.parentUuid || undefined]),
  )

  const keep = new Set<string>()
  const keepWithAncestors = (uuid: string): void => {
    let current: string | undefined = uuid
    while (current && !keep.has(current)) {
      keep.add(current)
      current = parentOf.get(current)
    }
  }

  for (const uuid of incomingNodeUuids) keepWithAncestors(uuid)
  for (const uuid of topicUuidsWithLessons) keepWithAncestors(uuid)

  return installedNodes
    .filter((node) => node.nodeType === 'topic' && !keep.has(node.uuid))
    .map((node) => node.uuid)
}
