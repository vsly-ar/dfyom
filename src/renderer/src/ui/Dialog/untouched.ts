// DF1542: a dialog opens with the focus in it, set by itself or by a field of it. That focus opens
// no tooltip: the tip over a first field covered the dialog's title before anyone read it. The
// first key or press in the dialog ends this; hovering shows a tip at any time.
// Doc: docs/conventions/ui.md#radix-wrapping-pattern

const ATTR = 'data-untouched'
const seen = new WeakSet<Element>()

/**
 * The mark, rendered with the dialog: an `autoFocus` field gets its focus before the dialog's ref
 * runs. React never writes it again, as it does not change.
 */
export const UNTOUCHED = { [ATTR]: '' }

/** Takes the mark away at the dialog's first key or press (once per dialog element). */
export function noteUntouched(el: HTMLElement): void {
  if (seen.has(el)) return
  seen.add(el)
  // in the capture phase: Tab ends it before it moves the focus
  const events = ['keydown', 'pointerdown'] as const
  const end = (): void => {
    el.removeAttribute(ATTR)
    for (const e of events) el.removeEventListener(e, end, true)
  }
  for (const e of events) el.addEventListener(e, end, true)
}

/** Whether `el` is in a dialog nobody has used yet. */
export const inUntouchedDialog = (el: Element | null): boolean => el?.closest(`[${ATTR}]`) != null
