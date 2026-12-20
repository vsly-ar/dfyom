// A disclosure row's chevron (pointer only, inside the row's button): a click toggles the row
// when its press began on the chevron, wherever it ends (hardening DF999). The browser sends a
// click to the common ancestor of the press and the release, so a row that shifted under a
// still pointer (the list moved as data arrived) turned a chevron click into a row click: the row
// was selected, not opened. Keyboard clicks (`detail` 0) never toggle: the keys are → / ←.
// Doc: docs/conventions/ui.md#features-v04
import { useMemo, useRef } from 'react'

export interface ChevronPress {
  /** The row button's `onPointerDown`: remembers whether the press began on its chevron. */
  down(e: React.PointerEvent, key: string): void
  /** In the row button's `onClick`: true when this click's press began on row `key`'s chevron. */
  fromChevron(e: React.MouseEvent, key: string): boolean
}

/** The chevron inside a row's button: `data-chevron` on it. */
const CHEVRON = '[data-chevron]'

export function useChevronPress(): ChevronPress {
  const pressed = useRef<string | undefined>(undefined)
  return useMemo(
    () => ({
      down(e, key) {
        const onChevron = e.target instanceof Element && e.target.closest(CHEVRON) !== null
        pressed.current = onChevron ? key : undefined
      },
      fromChevron(e, key) {
        const was = pressed.current === key && e.detail > 0
        pressed.current = undefined
        return was
      },
    }),
    [],
  )
}
