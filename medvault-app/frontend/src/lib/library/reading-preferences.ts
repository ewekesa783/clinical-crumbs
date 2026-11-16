export type ReadingLineSpacing = 'compact' | 'comfortable' | 'relaxed'

export interface ReadingPreferences {
  fontScale: number
  lineSpacing: ReadingLineSpacing
}

const STORAGE_KEY = 'clinical-crumbs-reading-preferences'

export const MIN_FONT_SCALE = 80
export const MAX_FONT_SCALE = 140
export const DEFAULT_FONT_SCALE = 100

const DEFAULT_PREFERENCES: ReadingPreferences = {
  fontScale: DEFAULT_FONT_SCALE,
  lineSpacing: 'comfortable',
}

function validateFontScale(value: unknown): number {
  const numericValue = Number(value)

  if (!Number.isFinite(numericValue)) return DEFAULT_FONT_SCALE

  const clamped = Math.min(MAX_FONT_SCALE, Math.max(MIN_FONT_SCALE, numericValue))
  return Math.round(clamped / 5) * 5
}

function validateLineSpacing(value: unknown): ReadingLineSpacing {
  return value === 'compact' || value === 'relaxed'
    ? value
    : 'comfortable'
}

export function getReadingPreferences(): ReadingPreferences {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (!stored) return { ...DEFAULT_PREFERENCES }

    const parsed = JSON.parse(stored) as Partial<ReadingPreferences>

    return {
      fontScale: validateFontScale(parsed.fontScale),
      lineSpacing: validateLineSpacing(parsed.lineSpacing),
    }
  } catch {
    return { ...DEFAULT_PREFERENCES }
  }
}

export function saveReadingPreferences(
  preferences: ReadingPreferences,
): ReadingPreferences {
  const validated: ReadingPreferences = {
    fontScale: validateFontScale(preferences.fontScale),
    lineSpacing: validateLineSpacing(preferences.lineSpacing),
  }

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(validated))
  } catch {
    // Keep the selected preferences active for this session.
  }

  return validated
}
