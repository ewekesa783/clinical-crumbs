const originalFontSizes = new WeakMap<CSSStyleDeclaration, {
  value: string
  priority: string
}>()

const FONT_SCALE_MIN = 80
const FONT_SCALE_MAX = 140

function scaleFontSize(value: string, scale: number): string {
  return value.replace(
    /(-?(?:\d+\.?\d*|\.\d+))(px|rem|em|vw|vh|vmin|vmax|pt|pc|in|cm|mm|q)\b/gi,
    (_match, amount: string, unit: string) => {
      const scaled = Number(amount) * scale
      const formatted = Number(scaled.toFixed(4)).toString()
      return `${formatted}${unit}`
    },
  )
}

function applyToStyle(style: CSSStyleDeclaration, scale: number): void {
  const currentValue = style.getPropertyValue('font-size')
  if (!currentValue) return

  let original = originalFontSizes.get(style)

  if (!original) {
    original = {
      value: currentValue,
      priority: style.getPropertyPriority('font-size'),
    }
    originalFontSizes.set(style, original)
  }

  style.setProperty(
    'font-size',
    scaleFontSize(original.value, scale),
    original.priority,
  )
}

function applyToRules(rules: CSSRuleList, scale: number): void {
  for (const rule of Array.from(rules)) {
    if ('style' in rule && rule.style instanceof CSSStyleDeclaration) {
      applyToStyle(rule.style, scale)
    }

    if (rule instanceof CSSGroupingRule) {
      applyToRules(rule.cssRules, scale)
    }
  }
}

export function applyAppFontScale(value: number): void {
  const bounded = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, value))
  const scale = Math.round(bounded / 5) / 20

  document.documentElement.dataset.fontScale = String(Math.round(scale * 100))

  for (const sheet of Array.from(document.styleSheets)) {
    try {
      if (sheet.cssRules) applyToRules(sheet.cssRules, scale)
    } catch {
      // Cross-origin stylesheets cannot be inspected; app-owned stylesheets are scaled.
    }
  }

  for (const element of Array.from(document.querySelectorAll<HTMLElement>('[style]'))) {
    applyToStyle(element.style, scale)
  }
}
