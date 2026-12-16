// Press swell for every clickable thing: dips on press, springs back on release.
// Runs on the compositor via the Web Animations API, so it never fights a button's own CSS transitions.
const SPRING_LINEAR = 'linear(0, 0.0053, 0.0201, 0.043, 0.0727, 0.1078, 0.1473, 0.1902, 0.2356, 0.2826, 0.3306, 0.3789, 0.427, 0.4744, 0.5207, 0.5657, 0.6089, 0.6502, 0.6895, 0.7266, 0.7614, 0.7939, 0.8241, 0.852, 0.8775, 0.9008, 0.922, 0.941, 0.9581, 0.9732, 0.9865, 0.9982, 1.0082, 1.0168, 1.0241, 1.0301, 1.035, 1.0388, 1.0417, 1.0438, 1.0451, 1.0458, 1.046, 1.0456, 1.0448, 1.0437, 1.0422, 1.0406, 1.0387, 1.0367, 1.0346, 1.0324, 1.0302, 1.028, 1.0258, 1.0236, 1.0215, 1.0194, 1.0175, 1.0156, 1.0138, 1.0121, 1.0106, 1.0091, 1.0077, 1.0065, 1.0053, 1.0043, 1.0033, 1.0025, 1.0017, 1.0011, 1.0005, 1, 0.9995, 0.9991, 0.9988, 0.9986, 0.9983, 0.9982, 0.9981, 0.998, 0.9979, 0.9979, 0.9979, 0.9979, 0.998, 0.998, 0.9981, 0.9982, 0.9982, 0.9983, 0.9984, 0.9985, 0.9986, 0.9987, 0.9988, 0.9989, 0.999, 0.9991, 1)'
const SPRING_FALLBACK = 'cubic-bezier(.34, 1.4, .64, 1)'

function springEasing(): string {
  try {
    return CSS.supports('transition-timing-function', 'linear(0, 1)') ? SPRING_LINEAR : SPRING_FALLBACK
  } catch {
    return SPRING_FALLBACK
  }
}

interface Pressed {
  el: HTMLElement
  base: number
  anim: Animation
}

let current: Pressed | null = null

function findTarget(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null
  let el: Element | null = node
  for (let depth = 0; el && el !== document.body && depth < 7; depth++, el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue
    if (el.closest('[data-no-press], .android-home-switcher, .sidebar .nav-item, .android-drawer .nav-item')) return null
    if (el.matches('input, textarea, select, label, option')) return null
    const clickable = el.matches('button, [role="button"], a[href]')
      || getComputedStyle(el).cursor === 'pointer'
    if (!clickable) continue
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return null
    // Inline text can't be scaled: climb to the clickable block around it.
    let target: HTMLElement = el
    while (
      getComputedStyle(target).display === 'inline'
      && target.parentElement
      && target.parentElement !== document.body
      && (target.parentElement.matches('button, [role="button"], a[href]')
        || getComputedStyle(target.parentElement).cursor === 'pointer')
    ) {
      target = target.parentElement
    }
    return target
  }
  return null
}

function baseScale(el: HTMLElement): number {
  const value = parseFloat(getComputedStyle(el).scale)
  return Number.isFinite(value) && value > 0 ? value : 1
}

function pressDepth(el: HTMLElement): number {
  const rect = el.getBoundingClientRect()
  const biggest = Math.max(rect.width, rect.height, 1)
  return Math.max(0.94, 1 - 8 / biggest)
}

function release(): void {
  if (!current) return
  const { el, base, anim } = current
  current = null
  const now = baseScale(el)
  anim.cancel()
  el.animate(
    [{ scale: String(now) }, { scale: String(base) }],
    { duration: 560, easing: springEasing() },
  )
}

export function installPressSwell(): void {
  if (typeof document === 'undefined' || typeof Element.prototype.animate !== 'function') return
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

  document.addEventListener('pointerdown', event => {
    if (reduced.matches || (event.pointerType === 'mouse' && event.button !== 0)) return
    release()
    const el = findTarget(event.target)
    if (!el) return
    const base = baseScale(el)
    const anim = el.animate(
      [{ scale: String(base) }, { scale: String(base * pressDepth(el)) }],
      { duration: 110, easing: 'ease-out', fill: 'forwards' },
    )
    current = { el, base, anim }
  }, { capture: true, passive: true })

  const end = () => release()
  document.addEventListener('pointerup', end, { capture: true, passive: true })
  document.addEventListener('pointercancel', end, { capture: true, passive: true })
  window.addEventListener('blur', end)
  document.addEventListener('dragstart', end, { capture: true, passive: true })
}
