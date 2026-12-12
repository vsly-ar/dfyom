// Keys typed while a menu opened by a shortcut is still on its way (QoL research 2026-12-12 Q9,
// hardening DF659): Cmd/Ctrl+Shift+A on a fresh part, then "p" at once, reached the page before
// the Add menu took the focus, so Enter added the first item (Facing), not Pocket. From the
// request until focus is in a menu, typeahead keys (a letter, Enter, the arrows, Home, End,
// Escape) are held and then given to the menu in order; a shortcut, Tab or any other key ends the
// hold and acts as usual. Without a menu within the time, the held keys are dropped, never sent
// elsewhere late. Doc: docs/conventions/ui.md#keyboard-and-focus

/** Keys the menu takes: a printable character, Enter, the arrows, Home, End and Escape. */
const MENU_KEY = /^(.|Enter|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|Escape)$/u
/** Modifier keys alone (Shift for a capital) neither end the hold nor are held. */
const MODIFIER = new Set(['Shift', 'Control', 'Meta', 'Alt', 'CapsLock'])
const MENU = '[role="menu"]'

/** The hold's default length: a menu not focused by then is not coming. */
export const MENU_KEY_HOLD_MS = 1000

/**
 * Holds the typeahead keys of `doc`'s window until focus is in a menu, then sends them to the
 * focused menu element one per task (Radix moves the typeahead's focus in a timeout, so Enter
 * after "p" lands on Pocket). Returns a cancel; nothing is held when a menu has focus already.
 */
export function holdKeysForMenu(doc: Document = document, ms = MENU_KEY_HOLD_MS): () => void {
  const win = doc.defaultView
  const inMenu = (): boolean => doc.activeElement?.closest(MENU) != null
  if (win === null || inMenu()) return () => undefined
  const held: KeyboardEventInit[] = []
  const stop = (): void => {
    win.removeEventListener('keydown', onKey, true)
    doc.removeEventListener('focusin', onFocus, true)
    win.clearTimeout(timer)
  }
  const onKey = (e: KeyboardEvent): void => {
    if (MODIFIER.has(e.key)) return
    if (e.ctrlKey || e.metaKey || e.altKey || !MENU_KEY.test(e.key)) return stop()
    e.preventDefault()
    e.stopImmediatePropagation()
    held.push({ key: e.key, code: e.code, shiftKey: e.shiftKey, bubbles: true, cancelable: true })
  }
  const send = (i: number): void => {
    const key = held[i]
    const target = doc.activeElement
    if (key === undefined || target === null || target.closest(MENU) === null) return
    target.dispatchEvent(new KeyboardEvent('keydown', key))
    win.setTimeout(() => send(i + 1), 0)
  }
  const onFocus = (): void => {
    if (!inMenu()) return
    stop()
    // after the menu's own entry focus (its first item) has settled
    win.setTimeout(() => send(0), 0)
  }
  win.addEventListener('keydown', onKey, true)
  doc.addEventListener('focusin', onFocus, true)
  // the listeners only call `stop` after this line ran
  const timer = win.setTimeout(stop, ms)
  return stop
}
