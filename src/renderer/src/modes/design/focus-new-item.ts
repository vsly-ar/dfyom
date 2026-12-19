// Hardening DF594 (UX audit 3 L13): after Add › item, focus goes to the new item's first field in
// the inspector (as a dialog's autofocus does), not back to the Add trigger. Waits a few frames
// for the inspector of `id` (`data-inspector-for`, DesignInspector) and leaves the focus alone if
// it moved elsewhere meanwhile (a dialog the item opened).
// Doc: docs/conventions/ui.md#keyboard-and-focus
import { useCallback, useState } from 'react'

/** The fields focus may land on, in document order. */
const FIELD =
  'input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), button[role="combobox"]:not([disabled])'

/** Frames to wait for the inspector to show the new item (the replica follows the add). */
const MAX_FRAMES = 30

/**
 * `from`: where focus may be while the add runs (the menu item, the Add trigger, the body: the
 * menu's own return of focus is prevented); focus anywhere else is left alone. Without a field,
 * focus goes to the last of `from` (the trigger) after all.
 */
export function focusNewItem(
  id: string,
  from: readonly (Element | null)[],
  frames = MAX_FRAMES,
): void {
  const tryFocus = (left: number) => {
    const active = document.activeElement
    // DF926: the closing menu moves focus from its item to its own content (the item's pointer
    // leave), after `from` was read; under slow frames before the first try. Still the add's.
    const inMenu = (active?.closest('[role="menu"]') ?? null) !== null
    // the user or a dialog moved focus: leave it
    if (active !== null && active !== document.body && !from.includes(active) && !inMenu) return
    // DF658 (QoL 2026-12-12 Q5): a closing menu still traps the focus until it leaves (its exit
    // motion): a field focused meanwhile lost it to the body (Add › Pocket by click)
    if (left > 0 && document.querySelector('[role="menu"]') !== null)
      return void requestAnimationFrame(() => tryFocus(left - 1))
    const root = document.querySelector(`[data-inspector-for="${CSS.escape(id)}"]`)
    const field = root?.querySelector<HTMLElement>(FIELD)
    if (field !== undefined && field !== null) return field.focus()
    if (left > 0) requestAnimationFrame(() => tryFocus(left - 1))
    // no field came up: back to where the menu would have put it
    else if (active === null || active === document.body)
      (from.at(-1) as HTMLElement | null)?.focus()
  }
  requestAnimationFrame(() => tryFocus(frames))
}

/**
 * Design's Add: `run(item, fromMenu)` adds through `add` and focuses the new item (the selection
 * `selected` reads after it); the Add menu's `onCloseAutoFocus` keeps the menu from giving the
 * focus back to its trigger (`trigger`, a callback ref) after an item.
 */
export function useAddFocus<Id>(
  add: (id: Id) => Promise<void>,
  selected: () => string | null,
): {
  trigger(el: HTMLButtonElement | null): void
  run(id: Id, fromMenu?: boolean): Promise<void>
  onCloseAutoFocus(e: Event): void
} {
  // event-time state, not rendered: one mutable box for the window's Add menu
  const [box] = useState(() => ({ keep: false, trigger: null as HTMLButtonElement | null }))
  const trigger = useCallback(
    (el: HTMLButtonElement | null) => {
      box.trigger = el
    },
    [box],
  )
  const run = async (id: Id, fromMenu = false) => {
    if (fromMenu) box.keep = true
    const was = selected()
    await add(id)
    const now = selected()
    if (now !== null && now !== was) focusNewItem(now, [document.activeElement, box.trigger])
    else if (document.activeElement === document.body) box.trigger?.focus()
  }
  const onCloseAutoFocus = useCallback(
    (e: Event) => {
      if (!box.keep) return
      box.keep = false
      e.preventDefault()
    },
    [box],
  )
  return { trigger, run, onCloseAutoFocus }
}

/** A design navigator row's button carries its item id (DF658). */
export const ROW_ID_ATTR = 'data-row-id'

/** The navigator row button of `id`, if shown. */
export function rowButton(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${ROW_ID_ATTR}="${CSS.escape(id)}"]`)
}

/**
 * Hardening DF658 (QoL 2026-12-12 Q5): after Duplicate, focus goes to the copy's row; after
 * Delete, to the next row (else the previous, else `fallback`, the Add trigger). Waits a few
 * frames for the row, and leaves the focus alone if it moved anywhere but `from` (where it was:
 * the source row, a closed menu's item) or the body.
 */
export function focusRowSoon(
  id: string | undefined,
  from: readonly (Element | null)[],
  fallback?: () => HTMLElement | null,
  frames = MAX_FRAMES,
): void {
  const tryFocus = (left: number) => {
    const active = document.activeElement
    const free =
      active === null || active === document.body || !active.isConnected || from.includes(active)
    if (!free) return
    const row = id === undefined ? null : rowButton(id)
    if (row !== null) return row.focus()
    if (left > 0) requestAnimationFrame(() => tryFocus(left - 1))
    else fallback?.()?.focus()
  }
  requestAnimationFrame(() => tryFocus(frames))
}
