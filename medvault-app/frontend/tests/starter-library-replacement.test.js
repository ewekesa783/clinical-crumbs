import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createStarterResourceReplacementPlan,
  hasStarterResourceReplacements,
} from '../src/lib/library/starter-library-replacement.ts'

test('retires old UUIDs when titles match after trimming and case folding', () => {
  const plan = createStarterResourceReplacementPlan(
    [
      { uuid: 'old-1', title: ' Parkinson’s Disease ' },
      { uuid: 'old-2', title: 'PARKINSON’S DISEASE' },
      { uuid: 'unrelated', title: 'Stroke' },
    ],
    [{ uuid: 'new-1', title: 'parkinson’s disease', format: 'pdf' }],
    [],
    [],
  )

  assert.deepEqual(new Set(plan.retiredUuids), new Set(['old-1', 'old-2']))
})

test('does not collapse internal whitespace or replace different titles', () => {
  const plan = createStarterResourceReplacementPlan(
    [
      { uuid: 'old-1', title: 'Parkinson  Disease' },
      { uuid: 'old-2', title: 'Stroke' },
    ],
    [{ uuid: 'new-1', title: 'Parkinson Disease', format: 'pdf' }],
    [],
    [],
  )

  assert.deepEqual(plan.retiredUuids, [])
})

test('does not retire a UUID already present in incoming content', () => {
  const plan = createStarterResourceReplacementPlan(
    [
      { uuid: 'old-1', title: 'Parkinson’s Disease' },
      { uuid: 'new-2', title: 'Stroke' },
    ],
    [
      { uuid: 'new-1', title: 'Parkinson’s Disease', format: 'pdf' },
      { uuid: 'new-2', title: 'Stroke', format: 'pdf' },
    ],
    [],
    [],
  )

  assert.deepEqual(plan.retiredUuids, ['old-1'])
})

test('migrates bookmarks and retains the earliest date when records converge', () => {
  const plan = createStarterResourceReplacementPlan(
    [{ uuid: 'old-1', title: 'Parkinson’s Disease' }],
    [{ uuid: 'new-1', title: 'Parkinson’s Disease', format: 'pdf' }],
    [
      { resourceUuid: 'old-1', title: 'Old title', format: 'pdf', dateAdded: 30 },
      { resourceUuid: 'new-1', title: 'Current title', format: 'pdf', dateAdded: 10 },
    ],
    [],
  )

  assert.deepEqual(plan.bookmarksToWrite, [{
    resourceUuid: 'new-1',
    title: 'Parkinson’s Disease',
    format: 'pdf',
    dateAdded: 10,
  }])
})

test('migrates the most recent history and falls back to older available progress', () => {
  const olderProgress = { kind: 'pdf', page: 8, pageOffset: 0.4 }

  const plan = createStarterResourceReplacementPlan(
    [{ uuid: 'old-1', title: 'Parkinson’s Disease' }],
    [{ uuid: 'new-1', title: 'Parkinson’s Disease', format: 'pdf' }],
    [],
    [
      {
        resourceUuid: 'old-1',
        title: 'Old title',
        format: 'pdf',
        lastOpenedAt: 20,
        progress: olderProgress,
      },
      {
        resourceUuid: 'new-1',
        title: 'Current title',
        format: 'pdf',
        lastOpenedAt: 30,
      },
    ],
  )

  assert.equal(plan.historyToWrite.length, 1)
  assert.equal(plan.historyToWrite[0].resourceUuid, 'new-1')
  assert.equal(plan.historyToWrite[0].lastOpenedAt, 30)
  assert.deepEqual(plan.historyToWrite[0].progress, olderProgress)
})

test('prefers progress from the most recent history record when available', () => {
  const newerProgress = { kind: 'pdf', page: 12, pageOffset: 0.2 }

  const plan = createStarterResourceReplacementPlan(
    [{ uuid: 'old-1', title: 'Parkinson’s Disease' }],
    [{ uuid: 'new-1', title: 'Parkinson’s Disease', format: 'pdf' }],
    [],
    [
      {
        resourceUuid: 'old-1',
        title: 'Old title',
        format: 'pdf',
        lastOpenedAt: 20,
        progress: { kind: 'pdf', page: 8, pageOffset: 0.4 },
      },
      {
        resourceUuid: 'new-1',
        title: 'Current title',
        format: 'pdf',
        lastOpenedAt: 30,
        progress: newerProgress,
      },
    ],
  )

  assert.deepEqual(plan.historyToWrite[0].progress, newerProgress)
})

test('accepts duplicate incoming titles and preserves both resources', () => {
  const plan = createStarterResourceReplacementPlan(
    [],
    [
      {
        uuid: 'paediatric',
        title: 'Gastroesophageal reflux disease',
        topicUuid: 'paediatric-topic',
        format: 'htmlLesson',
      },
      {
        uuid: 'adult',
        title: ' gastroesophageal reflux disease ',
        topicUuid: 'adult-topic',
        format: 'htmlLesson',
      },
    ],
    [],
    [],
  )

  assert.deepEqual(plan.retiredUuids, [])
  assert.deepEqual(plan.bookmarksToWrite, [])
  assert.deepEqual(plan.historyToWrite, [])
})

test('matches duplicate titles by topic and migrates personal data to the correct lesson', () => {
  const plan = createStarterResourceReplacementPlan(
    [
      {
        uuid: 'old-paediatric',
        title: 'Gastroesophageal reflux disease',
        topicUuid: 'paediatric-topic',
      },
      {
        uuid: 'old-adult',
        title: 'Gastroesophageal reflux disease',
        topicUuid: 'adult-topic',
      },
    ],
    [
      {
        uuid: 'new-paediatric',
        title: 'Gastroesophageal reflux disease',
        topicUuid: 'paediatric-topic',
        format: 'htmlLesson',
      },
      {
        uuid: 'new-adult',
        title: 'Gastroesophageal reflux disease',
        topicUuid: 'adult-topic',
        format: 'htmlLesson',
      },
    ],
    [
      {
        resourceUuid: 'old-paediatric',
        title: 'Gastroesophageal reflux disease',
        format: 'htmlLesson',
        dateAdded: 10,
      },
      {
        resourceUuid: 'old-adult',
        title: 'Gastroesophageal reflux disease',
        format: 'htmlLesson',
        dateAdded: 20,
      },
    ],
    [
      {
        resourceUuid: 'old-paediatric',
        title: 'Gastroesophageal reflux disease',
        format: 'htmlLesson',
        lastOpenedAt: 100,
        progress: { section: 'infant-reflux' },
      },
      {
        resourceUuid: 'old-adult',
        title: 'Gastroesophageal reflux disease',
        format: 'htmlLesson',
        lastOpenedAt: 200,
        progress: { section: 'adult-gerd' },
      },
    ],
  )

  assert.deepEqual(
    new Set(plan.retiredUuids),
    new Set(['old-paediatric', 'old-adult']),
  )
  assert.deepEqual(
    plan.bookmarksToWrite.map((entry) => [entry.resourceUuid, entry.dateAdded]),
    [['new-paediatric', 10], ['new-adult', 20]],
  )
  assert.deepEqual(
    plan.historyToWrite.map((entry) => [entry.resourceUuid, entry.progress]),
    [
      ['new-paediatric', { section: 'infant-reflux' }],
      ['new-adult', { section: 'adult-gerd' }],
    ],
  )
})

test('does not guess when a duplicate title has no unique topic match', () => {
  const plan = createStarterResourceReplacementPlan(
    [
      {
        uuid: 'old-resource',
        title: 'Gastroesophageal reflux disease',
        topicUuid: 'unknown-topic',
      },
    ],
    [
      {
        uuid: 'new-paediatric',
        title: 'Gastroesophageal reflux disease',
        topicUuid: 'paediatric-topic',
        format: 'htmlLesson',
      },
      {
        uuid: 'new-adult',
        title: 'Gastroesophageal reflux disease',
        topicUuid: 'adult-topic',
        format: 'htmlLesson',
      },
    ],
    [
      {
        resourceUuid: 'old-resource',
        title: 'Gastroesophageal reflux disease',
        format: 'htmlLesson',
        dateAdded: 10,
      },
    ],
    [],
  )

  assert.deepEqual(plan.retiredUuids, [])
  assert.deepEqual(plan.bookmarksToWrite, [])
})

console.log('Created seven starter-library replacement regression tests.')

test('detects legacy title matches even when the incoming UUID is already installed', () => {
  assert.equal(
    hasStarterResourceReplacements(
      [
        { uuid: 'old-uuid', title: ' Parkinson’s Disease ' },
        { uuid: 'new-uuid', title: 'Parkinson’s Disease' },
      ],
      [{ uuid: 'new-uuid', title: 'parkinson’s disease', format: 'pdf' }],
    ),
    true,
  )
})

test('does not flag same-version content when no legacy UUID remains', () => {
  assert.equal(
    hasStarterResourceReplacements(
      [{ uuid: 'new-uuid', title: 'Parkinson’s Disease' }],
      [{ uuid: 'new-uuid', title: 'parkinson’s disease', format: 'pdf' }],
    ),
    false,
  )
})
