export type JsonPrimitive = string | number | boolean | null

export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue }

export interface OsceManifest {
  packageId: string
  packageVersion: string
  format: string
  formatVersion: string
  entry: string
}

export interface OsceSourceReference {
  page: number
  edition: string
}

export interface OsceCandidateInstructions {
  information: string
  task: string
}

export interface OsceHiddenInformation {
  id: string
  triggerType: string
  triggerAction: string
  label: string
  content: string
}

export interface OsceMarkingDomain {
  domain: string
  marks: number
}

export interface OsceMarking {
  domains: OsceMarkingDomain[]
  totalMarks: number
}

export interface OsceReasoning {
  interpretation: string
  differentials: string[]
  initialManagement: string
  highYield: string
}

export interface OsceStationIndexEntry {
  order: number
  id: string
  slug: string
  title: string
  category: string
  difficulty: number
  status: string
}

export interface OsceStationImage {
  path: string
  alt: string
  caption?: string
}

export interface OsceStationVisuals {
  emoji?: string
  images?: OsceStationImage[]
}

export interface OsceStation {
  id: string
  order: number
  slug: string
  title: string
  category: string
  difficulty: number
  status: string
  version: string
  sourceRef: OsceSourceReference
  tags: string[]
  visuals?: OsceStationVisuals
  candidate: OsceCandidateInstructions
  hiddenInformation: OsceHiddenInformation[]
  checklist: string[]
  marking: OsceMarking
  criticalError: string[]
  majorOmissions: string[]
  minorOmissions: string[]
  modelAnswer: string[]
  reasoning: OsceReasoning
  examinerQuestions: string[]
  takeaways: string[]
  [key: string]: JsonValue | OsceSourceReference | OsceCandidateInstructions
    | OsceHiddenInformation[] | OsceMarking | OsceReasoning
    | string[] | number | OsceStationVisuals | undefined
}

export interface OsceSectionHowToUse {
  targetPerformance: string[]
  passes: Array<{ pass: number; instruction: string }>
  errorRecording: string[]
  rules: string[]
}

export interface OsceSectionMeta {
  schemaVersion: string
  bankId: string
  edition: string
  title: string
  subtitle: string
  program: string
  institution: string
  context: string
  workingReferenceDate: string
  disclaimer: string
  howToUse: OsceSectionHowToUse
  emergencyOpening: string[]
  guidelineHierarchy: Array<{
    priority: number
    use: string
    examImplication: string
  }>
  kenyanAnchor: string
  immunisationVersionControl: {
    schedule: string
    tcvIntroducedYear: number
    tcvNote: string
    verificationNote: string
  }
  universalFramework: {
    historySequence: string[]
    examinationPrinciples: string[]
    emergencySequence: string[]
  }
  markingStandard: {
    bands: {
      excellent: number
      pass: number
      borderline: number
      fail: number
    }
    criticalErrorOverride: string
    globalRatings: Array<{ rating: string; performance: string }>
    criticalErrors: string[]
  }
  randomisedMode: {
    command: string
    rules: string[]
  }
  mockCircuit: {
    stationCount: number
    stations: Array<{
      position: number
      domain: string
      examples: string
    }>
  }
  futureBatches: Array<{
    batch: number
    focus: string
    stations: number
  }>
  references: Array<{ citation: string; use: string }>
  webVerification: JsonValue[]
  coverage: JsonValue
  [key: string]: JsonValue | OsceSectionHowToUse | string[] | number
    | Array<{ priority: number; use: string; examImplication: string }>
}

export interface OsceSection {
  id: string
  name: string
  description: string
  contentType: string
  workingReferenceDate: string
  meta: OsceSectionMeta
  index: OsceStationIndexEntry[]
  stations: OsceStation[]
  [key: string]: JsonValue | OsceSectionMeta
    | OsceStationIndexEntry[] | OsceStation[] | string
}

export interface OsceCurriculum {
  id: string
  name: string
  description: string
  sections: OsceSection[]
  [key: string]: JsonValue | OsceSection[] | string
}

export interface OsceHtmlExperience {
  type: 'html'
  entry: string
}

export interface OsceCurriculumPackage {
  format: string
  formatVersion: string
  packageId: string
  packageVersion: string
  packageName: string
  generatedAt: string
  description: string
  disclaimer: string
  publisher: JsonValue
  curriculum: OsceCurriculum
  experience?: OsceHtmlExperience
  [key: string]: JsonValue | OsceCurriculum | OsceHtmlExperience | string | undefined
}

export interface OscePackageRecord {
  uuid: string
  packageId: string
  packageVersion: string
  packageName: string
  originalFileName: string
  curriculumJson: string
  manifest: OsceManifest | null
  importedAt: string
}

export interface OsceStationProgress {
  key: string
  packageUuid: string
  sectionId: string
  stationId: string
  checklistCompleted: boolean[]
  revealedHiddenInformation: string[]
  candidateNotes: string
  examinerResponses: Record<string, string>
  startedAt: string | null
  lastOpenedAt: string
  completedAt: string | null
  attempts: number
  resetRevision?: number
}

export interface OsceBookmark {
  key: string
  packageUuid: string
  sectionId: string
  stationId: string
  dateAdded: string
}

export interface OsceAssetRecord {
  key: string
  packageUuid: string
  path: string
  blob: Blob
  mimeType: string
}
