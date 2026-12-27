/**
 * Marks the box of a field whose typed value does not read, from the first wrong character on: its
 * error may still be held back (`pointerRelease.ts`) when a press on a dialog's button asks.
 */
export const UNREAD = 'data-unread'

/**
 * Focuses the first field in `root` whose typed value does not read (alpha UXD-06). A dialog's
 * main action does nothing then: the owner still has the last value that did read.
 * Doc: docs/conventions/ui.md#stock-dialog-df11df13
 */
export function focusUnread(root: ParentNode | null): boolean {
  const field = root?.querySelector<HTMLElement>(`[${UNREAD}]`)
  field?.focus()
  return field !== undefined && field !== null
}
