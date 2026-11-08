export type ReadingTextSize = 'small' | 'medium' | 'large'
export type ReadingLineSpacing = 'compact' | 'comfortable' | 'relaxed'

export interface ReadingPreferences {
  textSize: ReadingTextSize
  lineSpacing: ReadingLineSpacing
}

const STORAGE_KEY = 'clinical-crumbs-reading-preferences'

const DEFAULT_PREFERENCES: ReadingPreferences = {
  textSize: 'medium',
  lineSpacing: 'comfortable',
}

export function getReadingPreferences(): ReadingPreferences {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (!stored) return { ...DEFAULT_PREFERENCES }

    const parsed = JSON.parse(stored) as Partial<ReadingPreferences>

    return {
      textSize: parsed.textSize === 'small' || parsed.textSize === 'large'
        ? parsed.textSize
        : 'medium',
      lineSpacing: parsed.lineSpacing === 'compact' || parsed.lineSpacing === 'relaxed'
        ? parsed.lineSpacing
        : 'comfortable',
    }
  } catch {
    return { ...DEFAULT_PREFERENCES }
  }
}

export function saveReadingPreferences(
  preferences: ReadingPreferences,
): ReadingPreferences {
  const validated: ReadingPreferences = {
    textSize: preferences.textSize === 'small' || preferences.textSize === 'large'
      ? preferences.textSize
      : 'medium',
    lineSpacing: preferences.lineSpacing === 'compact' || preferences.lineSpacing === 'relaxed'
      ? preferences.lineSpacing
      : 'comfortable',
  }

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(validated))
  } catch {
    // Keep the selected preferences active for this session.
  }

  return validated
}
