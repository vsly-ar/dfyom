// Keeps Tab's focus move inside a modal dialog when the field being left removes DOM nodes on blur
// (DF235: Tab from Length in the Stock dialog never reached Width). Radix's trapped FocusScope
// watches the dialog for removed nodes and, while focus is on the body, focuses the dialog
// container. During a Tab the browser blurs the old field first (focus is on the body), the
// field's blur handler closes its adjust panel (nodes removed), the observer's microtask runs
// before the browser focuses the next field, and the browser then drops its own focus move
// because focus already changed. The guard remembers where focus was going (the blur's
// `relatedTarget`) and, when the container takes focus in that same task, passes it on.
// Doc: docs/conventions/ui.md#keyboard-and-focus
import { useRef, type FocusEvent } from 'react'

/** Handlers for a trapped dialog's content element (`Dialog`, `ConfirmDialog`). */
export function useFocusMoveGuard(): {
  onBlurCapture: (e: FocusEvent<HTMLElement>) => void
  onFocus: (e: FocusEvent<HTMLElement>) => void
} {
  const going = useRef<HTMLElement | null>(null)
  return {
    onBlurCapture: (e) => {
      const to = e.relatedTarget
      if (!(to instanceof HTMLElement) || to === e.currentTarget) return
      if (!e.currentTarget.contains(to)) return
      going.current = to
      // only the focus move of this task: a later focus of the container is the user's
      setTimeout(() => {
        if (going.current === to) going.current = null
      }, 0)
    },
    onFocus: (e) => {
      const to = going.current
      if (e.target !== e.currentTarget || to === null) return
      going.current = null
      if (to.isConnected && e.currentTarget.contains(to)) to.focus()
    },
  }
}
