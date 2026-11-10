import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createQuestionBankReconciliationPlan,
} from '../src/lib/library/question-bank-reconciliation.ts'

const folder = (uuid, name, parentUuid = null) => ({
  uuid,
  name,
  parentUuid,
  sortOrder: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

const session = (uuid, title, folderUuid) => ({
  uuid,
  folderUuid,
  title,
  originalFileName: `${title}.zip`,
  relativeFilePath: `question_bank/sessions/${uuid}.zip`,
  fileSizeBytes: 100,
  importedAt: '2026-01-01T00:00:00.000Z',
})

const packageRecord = (uuid) => ({
  uuid,
  bytes: new ArrayBuffer(100),
  importedAt: '2026-01-01T00:00:00.000Z',
})

test('preserves an existing paper UUID when the incoming UUID changes', () => {
  const oldPaper = session('old-paper', 'End of Year Paper', 'folder')
  const plan = createQuestionBankReconciliationPlan(
    [folder('folder', 'Community Health')],
    [oldPaper],
    [folder('folder', 'Community Health')],
    [session('new-paper', 'End of Year Paper', 'folder')],
    [packageRecord('new-paper')],
  )

  assert.equal(plan.sessionsToWrite[0].uuid, 'old-paper')
  assert.equal(
    plan.sessionsToWrite[0].relativeFilePath,
    oldPaper.relativeFilePath,
  )
  assert.equal(plan.packagesToWrite[0].uuid, 'old-paper')
  assert.deepEqual(plan.sessionUuidsToDelete, [])
  assert.deepEqual(plan.packageUuidsToDelete, ['new-paper'])
})

test('moves a matched paper to its incoming folder while preserving its identity', () => {
  const oldPaper = session('old-paper', 'End of Year Paper', 'old-folder')
  const plan = createQuestionBankReconciliationPlan(
    [
      folder('old-folder', 'Old Folder'),
      folder('other-folder', 'New Folder'),
    ],
    [oldPaper],
    [
      folder('old-folder', 'Old Folder'),
      folder('other-folder', 'New Folder'),
    ],
    [session('new-paper', 'End of Year Paper', 'other-folder')],
    [packageRecord('new-paper')],
  )

  assert.equal(plan.sessionsToWrite[0].uuid, 'old-paper')
  assert.equal(plan.sessionsToWrite[0].folderUuid, 'other-folder')
})

test('retains unrelated existing papers not included in the cumulative release', () => {
  const unrelated = session('legacy-paper', 'Older Paper', 'folder')
  const plan = createQuestionBankReconciliationPlan(
    [folder('folder', 'Community Health')],
    [unrelated],
    [folder('folder', 'Community Health')],
    [session('new-paper', 'New Paper', 'folder')],
    [packageRecord('new-paper')],
  )

  assert.deepEqual(plan.sessionUuidsToDelete, [])
  assert.equal(plan.sessionsToWrite.length, 1)
})

test('aborts when an incoming title matches multiple existing papers', () => {
  assert.throws(
    () => createQuestionBankReconciliationPlan(
      [folder('folder', 'Community Health')],
      [
        session('old-a', 'End of Year Paper', 'folder'),
        session('old-b', ' End of Year Paper ', 'folder'),
      ],
      [folder('folder', 'Community Health')],
      [session('new-paper', 'End of Year Paper', 'folder')],
      [packageRecord('new-paper')],
    ),
    /multiple existing papers have the same title/,
  )
})

test('aborts when duplicate incoming titles make a legacy match ambiguous', () => {
  assert.throws(
    () => createQuestionBankReconciliationPlan(
      [folder('folder', 'Community Health')],
      [session('old-paper', 'End of Year Paper', 'folder')],
      [folder('folder', 'Community Health')],
      [
        session('new-a', 'End of Year Paper', 'folder'),
        session('new-b', ' End of Year Paper ', 'folder'),
      ],
      [packageRecord('new-a'), packageRecord('new-b')],
    ),
    /title is not unique in the incoming release/,
  )
})

test('recognizes an already-installed incoming UUID alongside its legacy duplicate', () => {
  const plan = createQuestionBankReconciliationPlan(
    [folder('folder', 'Community Health')],
    [
      session('old-paper', 'End of Year Paper', 'folder'),
      session('new-paper', 'End of Year Paper', 'folder'),
    ],
    [folder('folder', 'Community Health')],
    [session('new-paper', 'End of Year Paper', 'folder')],
    [packageRecord('new-paper')],
  )

  assert.equal(plan.sessionsToWrite[0].uuid, 'old-paper')
  assert.deepEqual(plan.sessionUuidsToDelete, ['new-paper'])
  assert.deepEqual(plan.packageUuidsToDelete, ['new-paper'])
})

test('preserves a renamed folder identity using its matched papers', () => {
  const plan = createQuestionBankReconciliationPlan(
    [
      folder('parent', 'Community Health'),
      folder('old-folder', 'End of Rotation Exam', 'parent'),
    ],
    [session('old-paper', 'Paper A', 'old-folder')],
    [
      folder('parent', 'Community Health'),
      folder('new-folder', 'End of Year Exam', 'parent'),
    ],
    [session('new-paper', 'Paper A', 'new-folder')],
    [packageRecord('new-paper')],
  )

  assert.equal(plan.foldersToWrite[1].uuid, 'old-folder')
  assert.equal(plan.foldersToWrite[1].name, 'End of Year Exam')
  assert.equal(plan.sessionsToWrite[0].folderUuid, 'old-folder')
})

test('identifies an obsolete folder duplicate when the incoming UUID is already installed', () => {
  const plan = createQuestionBankReconciliationPlan(
    [
      folder('parent', 'Community Health'),
      folder('old-folder', 'End of Year Exam', 'parent'),
      folder('new-folder', 'End of Year Exam', 'parent'),
    ],
    [
      session('old-paper', 'Paper A', 'old-folder'),
      session('new-paper', 'Paper A', 'new-folder'),
    ],
    [
      folder('parent', 'Community Health'),
      folder('new-folder', 'End of Year Exam', 'parent'),
    ],
    [session('new-paper', 'Paper A', 'new-folder')],
    [packageRecord('new-paper')],
  )

  assert.equal(plan.foldersToWrite[1].uuid, 'old-folder')
  assert.deepEqual(plan.sessionUuidsToDelete, ['new-paper'])
  assert.deepEqual(plan.folderUuidsToDelete, ['new-folder'])
})
