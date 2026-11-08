import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const seedDir = path.resolve(frontendDir, '../lib/features/library/data/seed')

async function readRecords(filename, constructorName, fields) {
  const source = await readFile(path.join(seedDir, filename), 'utf8')
  const records = []
  const pattern = new RegExp(`${constructorName}\\(([\\s\\S]*?)\\)`, 'g')

  for (const match of source.matchAll(pattern)) {
    const record = {}
    for (const field of fields) {
      const value = match[1].match(new RegExp(`${field}:\\s*'([^']*)'`))
      if (value) record[field] = value[1]
    }
    if (fields.every((field) => record[field])) records.push(record)
  }

  return records
}

const units = await readRecords(
  'initial_taxonomy_units.dart',
  'InitialTaxonomyUnit',
  ['uuid', 'slug', 'title'],
)

const subunits = await readRecords(
  'initial_taxonomy_subunits.dart',
  'InitialTaxonomySubunit',
  ['uuid', 'parentSlug', 'slug', 'title'],
)

const topics = await readRecords(
  'initial_taxonomy_topics.dart',
  'InitialTaxonomyTopic',
  ['uuid', 'parentUuid', 'title'],
)

if (!units.length || !subunits.length || !topics.length) {
  throw new Error('Published taxonomy generation failed: a seed catalogue is empty.')
}

const unitUuidsBySlug = new Map(units.map((unit) => [unit.slug, unit.uuid]))
const unitUuids = new Set(units.map((unit) => unit.uuid))
const subunitUuids = new Set()

for (const subunit of subunits) {
  if (!unitUuidsBySlug.has(subunit.parentSlug)) {
    throw new Error(`Unknown unit slug "${subunit.parentSlug}" in subunit ${subunit.uuid}`)
  }
  subunitUuids.add(subunit.uuid)
}

for (const topic of topics) {
  if (!subunitUuids.has(topic.parentUuid)) {
    throw new Error(`Unknown subunit UUID "${topic.parentUuid}" in topic ${topic.uuid}`)
  }
}

const unitsBySlug = new Map(units.map((unit) => [unit.slug, unit]))
const subunitsByUuid = new Map(subunits.map((subunit) => [subunit.uuid, subunit]))

const uuids = [...unitUuids, ...subunitUuids, ...topics.map((topic) => topic.uuid)]
if (new Set(uuids).size !== uuids.length) {
  throw new Error('Duplicate UUID found in published taxonomy.')
}

const topicCatalogue = topics.map((topic) => {
  const subunit = subunitsByUuid.get(topic.parentUuid)
  const unit = subunit ? unitsBySlug.get(subunit.parentSlug) : undefined

  if (!subunit || !unit) {
    throw new Error(`Could not resolve curriculum path for topic ${topic.uuid}`)
  }

  return {
    uuid: topic.uuid,
    title: topic.title,
    path: `${unit.title} / ${subunit.title} / ${topic.title}`,
  }
})

const output = `// Generated from Flutter's initial taxonomy seed files. Do not edit manually.

export const PUBLISHED_TAXONOMY_UUIDS: ReadonlySet<string> = new Set([
${uuids.map((uuid) => `  ${JSON.stringify(uuid)},`).join('\n')}
])

export interface PublishedTaxonomyTopic {
  uuid: string
  title: string
  path: string
}

export const PUBLISHED_TAXONOMY_TOPICS: readonly PublishedTaxonomyTopic[] = ${JSON.stringify(topicCatalogue, null, 2)}
`

await writeFile(
  path.join(frontendDir, 'src/lib/sync/published-taxonomy.ts'),
  output,
)

console.log(
  `Generated published taxonomy: ${units.length} units, ${subunits.length} subunits, ${topics.length} topics (${uuids.length} UUIDs).`,
)
