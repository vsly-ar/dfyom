// `matchMedia` for jsdom with a switchable `prefers-reduced-motion`, so components' reduced-motion
// fallbacks can be tested (docs/conventions/ui.md#motion), and a switchable window width for
// `(min-width: …px)` queries (the dock's size classes; 0 by default: narrow).
type Listener = (e: MediaQueryListEvent) => void

let reduced = false
let width = 0
const lists = new Set<{ query: string; listeners: Set<Listener> }>()

const matches = (query: string): boolean => {
  if (query.includes('prefers-reduced-motion: reduce')) return reduced
  const min = /min-width:\s*(\d+(?:\.\d+)?)px/.exec(query)
  return min !== null && width >= Number(min[1])
}

const notify = (): void => {
  for (const l of lists) {
    for (const fn of l.listeners)
      fn({ matches: matches(l.query), media: l.query } as MediaQueryListEvent)
  }
}

/** Switch the emulated OS reduced-motion preference and notify listeners. */
export function setReducedMotion(value: boolean): void {
  if (reduced === value) return
  reduced = value
  notify()
}

/** Switch the emulated window width (px) for `min-width` queries and notify listeners. */
export function setViewportWidth(px: number): void {
  if (width === px) return
  width = px
  notify()
}

window.matchMedia = (query: string): MediaQueryList => {
  const entry = { query, listeners: new Set<Listener>() }
  lists.add(entry)
  return {
    get matches() {
      return matches(query)
    },
    media: query,
    onchange: null,
    addEventListener: (_type: string, fn: Listener) => entry.listeners.add(fn),
    removeEventListener: (_type: string, fn: Listener) => entry.listeners.delete(fn),
    addListener: (fn: Listener) => entry.listeners.add(fn),
    removeListener: (fn: Listener) => entry.listeners.delete(fn),
    dispatchEvent: () => true,
  } as unknown as MediaQueryList
}
