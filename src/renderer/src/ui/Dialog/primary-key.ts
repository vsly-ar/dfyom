// The dialog's primary keys (QoL research 2026-12-12 Q3, hardening DF656; DF674): in a modal
// Dialog, Enter – with the focus on the dialog itself, on plain content or on a control where Enter
// means nothing of its own (checkbox, switch, radio, slider) – and Cmd/Ctrl+Enter – anywhere in
// it, after the focused field commits – press the footer's one enabled primary exactly as a click
// does, so the button's own checks still run (a disabled primary – Start run before its pre-flight
// passed – is never pressed). A focused button, link, field, text area, select, menu, list, tab or
// jog pad keeps its own Enter, so nothing fires twice. ConfirmDialog presses its confirm action
// the same way unless the action loses the user's work (`enterKey={false}`).
// Doc: docs/conventions/ui.md#keyboard-and-focus, docs/architecture/apply.md#keyboard
import { createContext, useContext } from 'react'

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

/** Cmd/Ctrl+Enter's `aria-keyshortcuts` ("Meta+Enter" on macOS, "Control+Enter" elsewhere). */
const MOD_ENTER = IS_MAC ? 'Meta+Enter' : 'Control+Enter'

/** The keys' `aria-keyshortcuts`: Enter and Cmd/Ctrl+Enter (DF674). */
export const DIALOG_PRIMARY_KEY_SHORTCUTS = `Enter ${MOD_ENTER}`

/**
 * DF674: a dialog that opens by itself mid-run (tool change, program pause, setup change) takes
 * its keys only this long after it opened, so an Enter typed for something else as it appears
 * never continues the machine.
 */
export const PRIMARY_KEY_ARM_MS = 1000

/** When each open dialog's keys arm (`performance.now()` time), by its content element. */
const armTimes = new WeakMap<Element, number>()

export function noteDialogArmTime(content: Element, at: number): void {
  armTimes.set(content, at)
}

/**
 * DF1518: whether app hotkeys may act in this dialog: not in the first moment of one that opened by
 * itself, as for Enter (the key was meant for what was there before).
 */
export function dialogArmed(content: Element): boolean {
  return performance.now() >= (armTimes.get(content) ?? 0)
}

/** Inside a Dialog's footer: a primary `Button` there names the keys in `aria-keyshortcuts`. */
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

interface KeyInfo {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat: boolean
}

/** Cmd+Enter on macOS, Ctrl+Enter elsewhere; no other modifier, no auto-repeat. */
export function isPrimaryKey(e: KeyInfo): boolean {
  if (e.key !== 'Enter' || e.altKey || e.shiftKey || e.repeat) return false
  return IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
}

/** DF674: plain Enter (no modifier, no auto-repeat). */
export function isPlainEnter(e: KeyInfo): boolean {
  return e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat
}

/** Controls where Enter means nothing of its own (WAI-ARIA): Enter there is the dialog's. */
const NO_OWN_ENTER =
  '[role="checkbox"], [role="switch"], [role="radio"], [role="slider"], input[type="checkbox"], input[type="radio"], input[type="range"]'

/**
 * Where Enter is the control's own: buttons and links press themselves, fields commit (apply.md:
 * Enter in a dialog's field never presses the primary), text areas break lines, selects, menus,
 * lists, tabs and grids choose; the jog pad keeps every key (its buttons jog, its step commits).
 */
const OWN_ENTER = [
  'button',
  'a[href]',
  'summary',
  'input',
  'select',
  'textarea',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="link"]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="spinbutton"]',
  '[role="searchbox"]',
  '[role="listbox"]',
  '[role="option"]',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="tree"]',
  '[role="treeitem"]',
  '[role="grid"]',
  '[role="gridcell"]',
  '[role="row"]',
  '[role="separator"]',
].join(', ')

/**
 * DF674: whether a plain Enter on `target` is the dialog's (presses its primary): the focus is on
 * the dialog itself, on plain content, or on a checkbox, switch, radio or slider; never in the jog
 * pad, and never when the control already took the key (`defaultPrevented`: the Go to fields).
 */
export function enterIsDialogs(target: EventTarget | null, defaultPrevented: boolean): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('[data-jog-pad]') !== null) return false
  // Radix prevents Enter on its checkbox and radio (no form submit): it is still the dialog's
  if (target.matches(NO_OWN_ENTER)) return true
  if (defaultPrevented) return false
  if (target instanceof HTMLElement && target.isContentEditable) return false
  return target.closest(OWN_ENTER) === null
}

/** `button` unless it is missing or disabled. */
export function enabledButton(
  button: HTMLButtonElement | null | undefined,
): HTMLButtonElement | undefined {
  if (button == null || button.disabled || button.getAttribute('aria-disabled') === 'true')
    return undefined
  return button
}

/** The footer's one enabled primary button, or undefined (none, disabled, or more than one). */
export function footerPrimary(
  content: HTMLElement,
  footerSelector: string,
): HTMLButtonElement | undefined {
  const all = [...content.querySelectorAll<HTMLButtonElement>(`${footerSelector} ${PRIMARY}`)]
  const [only] = all
  if (all.length !== 1) return undefined
  return enabledButton(only)
}

/**
 * The primary keys of a keydown in `content`: Cmd/Ctrl+Enter commits the focused field (blur, as
 * Enter or a click on the button would); a plain Enter counts only where it is the dialog's
 * (`enterIsDialogs`). Then, once the commit rendered, presses `primary()` if it is still enabled.
 * Keys from a portalled layer (a select's list, a dialog over this one) are not this dialog's, and
 * none is before `armedAt` (`performance.now()` time; DF674).
 */
export function onDialogPrimaryKey(
  e: KeyboardEvent,
  content: HTMLElement | null,
  primary: (content: HTMLElement) => HTMLButtonElement | undefined,
  armedAt = 0,
): void {
  if (content === null) return
  const mod = isPrimaryKey(e)
  if (!mod && !(isPlainEnter(e) && enterIsDialogs(e.target, e.defaultPrevented))) return
  if (!(e.target instanceof Node) || !content.contains(e.target)) return
  if (performance.now() < armedAt) return
  // a plain Enter with nothing to press is left alone
  if (!mod && primary(content) === undefined) return
  handled.add(e)
  e.preventDefault()
  const field = document.activeElement
  if (
    mod &&
    field instanceof HTMLElement &&
    content.contains(field) &&
    field.matches('input, textarea')
  ) {
    field.blur()
    field.focus()
  }
  // after React rendered the commit (its click handler and `disabled` are then current)
  setTimeout(() => {
    if (!content.isConnected) return
    primary(content)?.click()
  }, 0)
}
