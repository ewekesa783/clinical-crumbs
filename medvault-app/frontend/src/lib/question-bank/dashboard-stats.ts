import { getAllLessonProgress } from './lesson-progress'
import { questionBankSessionRepository } from './repositories'
import { questionBankPackageStorage } from './package-storage'
import { readQuestionBankZip } from './archive-readers'

export interface QuestionBankDashboardQuestion {
  sessionUuid: string
  sessionTitle: string
  pageIndex: number
  questionId: string
  prompt: string
  options: string[]
  answer: number
  explanation: string
}

export interface QuestionBankDashboardStats {
  sessionCount: number
  totalQuestions: number
  attemptedQuestions: number
  correctAnswers: number
  accuracy: number | null
  questionOfTheDay: QuestionBankDashboardQuestion | null
  questions: QuestionBankDashboardQuestion[]
  questionOfTheDayAnswered: boolean
  questionOfTheDayCorrect: boolean | null
  diagnostic: {
    importedSessions: number
    structuredPackages: number
    htmlPackages: number
    packageErrors: number
    casePages: number
    quizPages: number
    acceptedQuestions: number
    rejectedQuestions: number
    htmlSample: string
  }
}

function displayText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value)
  }

  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['text', 'title', 'label', 'body']) {
      if (record[key] !== undefined) return displayText(record[key])
    }
  }

  return ''
}

function validQuestion(
  sessionUuid: string,
  sessionTitle: string,
  pageIndex: number,
  questionId: string,
  prompt: unknown,
  optionsValue: unknown,
  answerValue: unknown,
  explanation: unknown,
): QuestionBankDashboardQuestion | null {
  const options = Array.isArray(optionsValue)
    ? optionsValue.map(displayText).filter(Boolean)
    : []

  const answer = Number(answerValue)
  const question = displayText(prompt)

  if (
    !question ||
    options.length < 2 ||
    !Number.isInteger(answer) ||
    answer < 0 ||
    answer >= options.length
  ) {
    return null
  }

  return {
    sessionUuid,
    sessionTitle,
    pageIndex,
    questionId,
    prompt: question,
    options,
    answer,
    explanation: displayText(explanation),
  }
}

export async function getQuestionBankDashboardStats():
Promise<QuestionBankDashboardStats> {
  const [sessions, progressRecords] = await Promise.all([
    questionBankSessionRepository.getAll(),
    getAllLessonProgress(),
  ])

  const progressBySession = new Map(
    progressRecords.map((record) => [record.sessionUuid, record]),
  )

  const questions: QuestionBankDashboardQuestion[] = []
  let structuredPackages = 0
  let htmlPackages = 0
  let packageErrors = 0
  let casePages = 0
  let quizPages = 0
  let rejectedQuestions = 0
  let attemptedQuestions = 0
  let correctAnswers = 0
  let htmlSample = ''

  for (const session of sessions) {
    try {
      const bytes = await questionBankPackageStorage.readSessionPackageBytes(
        session.relativeFilePath,
      )
      const archive = await readQuestionBankZip(bytes)
      const progress = progressBySession.get(session.uuid)

      if (archive.kind === 'html') {
        htmlPackages++

        if (!htmlSample) {
          const matches = archive.html.match(
            /.{0,100}(?:question|quiz|choice|answer).{0,180}/gi,
          ) ?? []

          htmlSample = [
            `Entry: ${archive.entryPath}`,
            `HTML length: ${archive.html.length}`,
            `Title: ${new DOMParser().parseFromString(archive.html, 'text/html').title}`,
            ...matches.slice(0, 12),
      archive.html.includes('const QUESTIONS = [')
        ? archive.html.slice(
            archive.html.indexOf('const QUESTIONS = ['),
            archive.html.indexOf('const QUESTIONS = [') + 2500,
          )
        : 'QUESTIONS declaration not found',
          ].join('\\n')
        }

        const declarationStart = archive.html.indexOf('const QUESTIONS')
        const arrayStart = declarationStart >= 0
          ? archive.html.indexOf('[', declarationStart)
          : -1

        let arrayEnd = -1

        if (arrayStart >= 0) {
          let depth = 0
          let inString = false
          let escaped = false

          for (let i = arrayStart; i < archive.html.length; i++) {
            const char = archive.html[i]

            if (inString) {
              if (escaped) {
                escaped = false
              } else if (char === '\\') {
                escaped = true
              } else if (char === '"') {
                inString = false
              }
              continue
            }

            if (char === '"') {
              inString = true
            } else if (char === '[') {
              depth++
            } else if (char === ']') {
              depth--
              if (depth === 0) {
                arrayEnd = i + 1
                break
              }
            }
          }
        }

        if (arrayStart >= 0 && arrayEnd > arrayStart) {
          try {
            const htmlQuestions: unknown = JSON.parse(
              archive.html.slice(arrayStart, arrayEnd),
            )

            if (Array.isArray(htmlQuestions)) {
              quizPages++

              htmlQuestions.forEach((item, questionIndex) => {
                const candidate = item as {
                  q?: unknown
                  opts?: unknown
                  ans?: unknown
                  exp?: unknown
                }

                const questionId = `html-${questionIndex + 1}`
                const question = validQuestion(
                  session.uuid,
                  session.title,
                  0,
                  questionId,
                  typeof candidate.q === 'string' ? candidate.q : '',
                  Array.isArray(candidate.opts)
                    ? candidate.opts.filter(
                        (option): option is string =>
                          typeof option === 'string',
                      )
                    : [],
                  typeof candidate.ans === 'number' ? candidate.ans : -1,
                  typeof candidate.exp === 'string' ? candidate.exp : '',
                )

                if (!question) {
                  rejectedQuestions++
                  return
                }

                questions.push(question)

                const selected = progress?.answers[questionId]
                if (selected !== undefined) {
                  attemptedQuestions++
                  if (selected === question.answer) correctAnswers++
                }
              })
            }
          } catch (error) {
            console.warn(
              `Could not parse questions from HTML lesson: ${session.title}`,
              error,
            )
          }
        } else {
          console.warn(
            `Could not locate QUESTIONS array in HTML lesson: ${session.title}`,
          )
        }

        continue
      }

      structuredPackages++

      const pages = Array.isArray(archive.lesson.pages)
        ? archive.lesson.pages as Array<Record<string, unknown>>
        : []

      pages.forEach((page, pageIndex) => {
        const type = displayText(page.type).toLowerCase()
        const pageId = displayText(page.id) || String(pageIndex)

        if (type === 'case') {
          casePages++
          const question = validQuestion(
            session.uuid,
            session.title,
            pageIndex,
            pageId,
            page.question,
            page.options,
            page.answer,
            page.explanation,
          )

          if (!question) {
            rejectedQuestions++
            return
          }
          questions.push(question)

          const selected = progress?.answers[pageId]
          if (selected !== undefined) {
            attemptedQuestions++
            if (selected === question.answer) correctAnswers++
          }
        }

        if (type === 'quiz' && Array.isArray(page.questions)) {
          quizPages++
          page.questions.forEach((raw, questionIndex) => {
            if (!raw || typeof raw !== 'object') return
            const item = raw as Record<string, unknown>
            const questionId = `${pageId}-${questionIndex}`

            const question = validQuestion(
              session.uuid,
              session.title,
              pageIndex,
              questionId,
              item.question ?? item.prompt,
              item.options,
              item.answer,
              item.explanation,
            )

            if (!question) {
              rejectedQuestions++
              return
            }
            questions.push(question)

            const selected = progress?.answers[questionId]
            if (selected !== undefined) {
              attemptedQuestions++
              if (selected === question.answer) correctAnswers++
            }
          })
        }
      })
    } catch (error) {
      packageErrors++
      console.warn(
        `Could not include Question Bank session "${session.title}" in dashboard statistics.`,
        error,
      )
    }
  }

  let questionOfTheDay: QuestionBankDashboardQuestion | null = null

  if (questions.length > 0) {
    const date = new Date()
    const dateKey = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
    const seed = Array.from(dateKey).reduce(
      (total, character) => total + character.charCodeAt(0),
      0,
    )
    questionOfTheDay = questions[seed % questions.length]
  }

  const dailyAnswer = questionOfTheDay
    ? progressBySession.get(questionOfTheDay.sessionUuid)
      ?.answers[questionOfTheDay.questionId]
    : undefined

  return {
    sessionCount: sessions.length,
    totalQuestions: questions.length,
    attemptedQuestions,
    correctAnswers,
    accuracy: attemptedQuestions > 0
      ? Math.round((correctAnswers / attemptedQuestions) * 100)
      : null,
    questionOfTheDay,
    questions,
    questionOfTheDayAnswered: dailyAnswer !== undefined,
    questionOfTheDayCorrect: dailyAnswer === undefined
      ? null
      : dailyAnswer === questionOfTheDay?.answer,
    diagnostic: {
      importedSessions: sessions.length,
      structuredPackages,
      htmlPackages,
      packageErrors,
      casePages,
      quizPages,
      acceptedQuestions: questions.length,
      rejectedQuestions,
      htmlSample,
    },
  }
}
