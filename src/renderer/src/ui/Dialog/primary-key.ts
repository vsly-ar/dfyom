// Cmd/Ctrl+Enter in a modal Dialog presses its footer's primary button (QoL research 2026-12-12
// Q3, hardening DF656): after the focused field commits, exactly as a click would, so the button's
// own checks still run (a disabled primary – Start run before its pre-flight passed – is never
// pressed). ConfirmDialog has no such key: a confirmation is answered by its own buttons.
// Doc: docs/conventions/ui.md#keyboard-and-focus, docs/architecture/apply.md#keyboard
import { createContext, useContext } from 'react'

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

/** The key's `aria-keyshortcuts` ("Meta+Enter" on macOS, "Control+Enter" elsewhere). */
export const DIALOG_PRIMARY_KEY_SHORTCUTS = IS_MAC ? 'Meta+Enter' : 'Control+Enter'

/** Inside a Dialog's footer: a primary `Button` there names the key in `aria-keyshortcuts`. */
export const DialogFooterKeyContext = createContext<string | undefined>(undefined)

/** The `aria-keyshortcuts` a primary button in a dialog footer carries, if any. */
export function useDialogFooterKey(): string | undefined {
  return useContext(DialogFooterKeyContext)
}

/** Marks a dialog's primary button (`Button` sets it from its variant). */
const PRIMARY = 'button[data-variant="primary"]'

/** Keydown events a dialog took as its primary key: the window's own Cmd/Ctrl+Enter skips them. */
const handled = new WeakSet<Event>()

/** Whether a dialog pressed its primary for this key (Apply and Save must not run too). */
export function dialogTookKey(e: Event): boolean {
  return handled.has(e)
}

/** Cmd+Enter on macOS, Ctrl+Enter elsewhere; no other modifier, no auto-repeat. */
export function isPrimaryKey(e: {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat: boolean
}): boolean {
  if (e.key !== 'Enter' || e.altKey || e.shiftKey || e.repeat) return false
  return IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
}

/** The footer's one enabled primary button, or undefined (none, disabled, or more than one). */
export function footerPrimary(
  content: HTMLElement,
  footerSelector: string,
): HTMLButtonElement | undefined {
  const all = [...content.querySelectorAll<HTMLButtonElement>(`${footerSelector} ${PRIMARY}`)]
  const [only] = all
  if (all.length !== 1 || only === undefined) return undefined
  if (only.disabled || only.getAttribute('aria-disabled') === 'true') return undefined
  return only
}

/**
 * The Cmd/Ctrl+Enter of a keydown in `content`: commits the focused field (blur, as Enter or a
 * click on the button would), then, once the commit rendered, presses the primary if it is still
 * enabled. Keys from a portalled layer (a select's list) are not the dialog's.
 */
export function onDialogPrimaryKey(
  e: KeyboardEvent,
  content: HTMLElement | null,
  footerSelector: string,
): void {
  if (content === null || !isPrimaryKey(e)) return
  if (!(e.target instanceof Node) || !content.contains(e.target)) return
  handled.add(e)
  e.preventDefault()
  const field = document.activeElement
  if (field instanceof HTMLElement && content.contains(field) && field.matches('input, textarea')) {
    field.blur()
    field.focus()
  }
  // after React rendered the commit (its click handler and `disabled` are then current)
  setTimeout(() => {
    if (!content.isConnected) return
    footerPrimary(content, footerSelector)?.click()
  }, 0)
}
