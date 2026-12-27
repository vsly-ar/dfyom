// App hotkeys (hardening DF677): Jog from anywhere, Run's dock, Start run, Stop, Go to work zero,
// Probe Z and Home, with the keys chosen in Settings › Hotkeys (src/shared/hotkeys.ts).
//
// Safety rules (docs/plans/proposal-hotkeys.md#rules):
// - A key never does more than its button: it presses the action's button (`data-hotkey`), so the
//   same handler, gates and confirmations run; a disabled button is not pressed and its reason
//   shows in a notice. Stop calls the Stop button's handler (`stopGate`, run store `stop`) itself,
//   so it works in every mode, in a text field and over any dialog.
// - No motion from one press: Start and Probe Z open their dialogs; keys ignore auto-repeat. In a
//   dialog with its own Probe Z the key presses it (DF980): that button waits for a fresh touch of
//   the plate (DF168) and takes the touch with it, so a second press does nothing.
// - A key without Ctrl/Cmd (the Alt keys) does nothing while typing in a field.
// - Behind a modal dialog only Stop, Jog (the dialog's jog pad, else the overlay on top) and Probe
//   Z (the dialog's own Probe Z) act; Start's key is then the dialog's primary key. DF1477: the jog
//   step keys too, on the dialog's own jog pad.
// - DF1477: the keys for a small keyboard at the machine move nothing: three open a dialog, the jog
//   step counts for the next jog only, and the feed override's key only slows down.
// Doc: docs/conventions/ui.md#app-hotkeys-df677
import { useMemo } from 'react'
import {
  chordAria,
  chordLabel,
  chordMatches,
  hotkeyChords,
  HOTKEYS,
  type Chord,
  type HotkeyId,
} from '../../../shared/hotkeys'
import { shellMessages } from '../messages/shell'
import { stopGate } from '../modes/run/machine-state'
import type { RunStore } from '../modes/run/run-store'
import { MODAL_ATTR } from '../ui/ApplyButton/ApplyScope'
import { JOG_OVERLAY_ATTR } from '../ui/Dialog/modal-stack'
import type { PendingStore } from '../state/pending'
import type { SettingsStore } from '../state/settings'
import type { UiStore } from '../state/ui-store'
import { noteKeyAction } from './key-echo'
import { useSettings } from './ShellContext'
import { IS_MAC, isEditableTarget } from './shortcuts'

const m = shellMessages.hotkeys

/** Marks the button a hotkey presses (`data-hotkey="probeZ"`). */
export const HOTKEY_ATTR = 'data-hotkey'

/** The chosen chord of every action (Settings › Hotkeys over the defaults). */
export function useHotkeyChords(): Readonly<Record<HotkeyId, Chord>> {
  const stored = useSettings((s) => s.settings.hotkeys)
  return useMemo(() => hotkeyChords(stored), [stored])
}

/** A button's hotkey: what `useHotkey` gives, for a component that gets it as a prop. */
export interface HotkeyMarks {
  readonly shortcut: string
  readonly aria: string
  readonly attrs: { readonly 'data-hotkey': HotkeyId; readonly 'aria-keyshortcuts': string }
}

/**
 * An action's key for its button: `shortcut` for the tooltip, `aria` for `aria-keyshortcuts` and
 * the `data-hotkey` mark the key handler finds the button by.
 */
export function useHotkey(id: HotkeyId): HotkeyMarks {
  const chord = useHotkeyChords()[id]
  const aria = chordAria(chord, IS_MAC)
  return {
    shortcut: chordLabel(chord, IS_MAC),
    aria,
    attrs: { 'data-hotkey': id, 'aria-keyshortcuts': aria },
  }
}

let recording = false
/** Settings › Hotkeys records a key: no app hotkey but Stop acts meanwhile. */
export function setHotkeyRecording(on: boolean): void {
  recording = on
}
export function hotkeyRecording(): boolean {
  return recording
}

/** The innermost open modal dialog's content (Dialog, ConfirmDialog), if any. */
function topModal(): HTMLElement | undefined {
  const all = document.querySelectorAll<HTMLElement>(`[${MODAL_ATTR}], [role="alertdialog"]`)
  return all[all.length - 1]
}

/** The jog overlay's content, when it is open. */
function overlay(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${JOG_OVERLAY_ATTR}]`)
}

/**
 * The button of `id` outside dialogs: the jog overlay's first, then the window's (navigator,
 * inspector, dock) in document order; never one inside a modal dialog.
 */
export function findHotkeyButton(id: HotkeyId): HTMLButtonElement | undefined {
  return findOutsideDialogs<HTMLButtonElement>(`button[${HOTKEY_ATTR}="${id}"]`)
}

function findOutsideDialogs<T extends HTMLElement>(selector: string): T | undefined {
  const inOverlay = overlay()?.querySelector<T>(selector)
  if (inOverlay != null) return inOverlay
  return [...document.querySelectorAll<T>(selector)].find(
    (b) =>
      b.closest(`[${MODAL_ATTR}], [role="alertdialog"], [${JOG_OVERLAY_ATTR}]`) === null &&
      // a tooltip copy or a hidden template never counts
      b.closest('[hidden], [aria-hidden="true"]') === null,
  )
}

/** Why a disabled button is disabled: the text of its `aria-describedby`, else a fallback. */
export function buttonReason(button: HTMLElement): string {
  const ids = (button.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
  for (const id of ids) {
    const text = document.getElementById(id)?.textContent?.trim()
    if (text !== undefined && text !== '') return text
  }
  return m.unavailable
}

export interface HotkeyContext {
  readonly ui: UiStore
  readonly run: RunStore
  readonly pending: PendingStore
  readonly settings: SettingsStore
}

const notify = (ctx: HotkeyContext, id: HotkeyId, text: string) =>
  ctx.ui.getState().notifyHotkey(m.actions[id], text)

/** Presses `button` as a click does, or says why it is disabled. */
function press(ctx: HotkeyContext, id: HotkeyId, button: HTMLButtonElement): void {
  if (button.disabled || button.getAttribute('aria-disabled') === 'true')
    return notify(ctx, id, buttonReason(button))
  button.click()
}

/**
 * `Ctrl/Cmd+J` (and View › Jog): closes the open jog overlay; over a modal dialog with a jog pad
 * focuses that dialog (its jog keys jog, as when it opened); else opens the overlay (on top of a
 * dialog without one, which stays open).
 */
export function toggleJog(ui: UiStore): void {
  const s = ui.getState()
  if (s.jogOverlayOpen) return s.setJogOverlayOpen(false)
  const top = topModal()
  if (top !== undefined && top.querySelector('[data-jog-pad]') !== null) {
    top.focus({ preventScroll: true })
    top.querySelector('[data-jog-pad]')?.scrollIntoView?.({ block: 'nearest' })
    return
  }
  s.setJogOverlayOpen(true)
}

/** Stop: the Stop button's handler and gate (RunStop), from anywhere. */
export function stopFromKey(ctx: HotkeyContext): void {
  const run = ctx.run.getState()
  const gate = stopGate(run.status, run.pending)
  if (gate !== null) return notify(ctx, 'stop', gate)
  void run.stop()
}

/**
 * DF1477: Jog step smaller, Jog step larger: presses the neighbour of the chosen step, in the jog
 * overlay, else in the open dialog's jog pad, else in the navigator's, and names the new step (the
 * keyboard may be far from the screen). False: no jog pad is shown.
 */
function stepAction(ctx: HotkeyContext, id: 'jogStepDown' | 'jogStepUp'): boolean {
  const within = overlay() ?? topModal()
  const steps =
    within === undefined
      ? findOutsideDialogs<HTMLElement>('[data-jog-steps]')
      : within.querySelector<HTMLElement>('[data-jog-steps]')
  if (steps == null) return false
  const button = steps.querySelector<HTMLButtonElement>(`button[${HOTKEY_ATTR}="${id}"]`)
  if (button === null) {
    notify(ctx, id, m.stepEnd[id])
    return true
  }
  const name = button.getAttribute('aria-label') ?? ''
  press(ctx, id, button)
  // a disabled picker said why instead
  if (!button.disabled) notify(ctx, id, name)
  return true
}

/** Frames to wait for a button after showing its panel (the inspector, the jog overlay). */
const SHOW_WAIT_FRAMES = 10

/**
 * A Run action's key: behind a modal dialog only Probe Z acts (presses the dialog's own Probe Z, or
 * says what it waits for; DF980) and the jog step keys (its jog pad's); else its button is pressed.
 * Where the button is not shown, its panel is shown first: the inspector (Start, Set work position,
 * Feed −10 %), the dock's Probing tab (Set X/Y zero, Check alignment), the jog overlay (Go to work
 * zero, Probe Z, the jog steps).
 */
export function runAction(ctx: HotkeyContext, id: HotkeyId): void {
  const isStep = id === 'jogStepDown' || id === 'jogStepUp'
  if (isStep && stepAction(ctx, id)) return
  const top = topModal()
  if (top !== undefined) {
    if (id !== 'probeZ') return
    const own = top.querySelector<HTMLButtonElement>(`button[${HOTKEY_ATTR}="probeZ"]`)
    if (own !== null) press(ctx, id, own)
    return
  }
  const button = findHotkeyButton(id)
  if (button !== undefined) return press(ctx, id, button)
  // (Home's navigator button is always there)
  if (id === 'start' || id === 'workPosition' || id === 'feedDown')
    ctx.ui.getState().showInspector()
  else if (id === 'xyZero' || id === 'checkAlign') ctx.run.getState().showProbing()
  else if (isStep || id === 'goToZero' || id === 'probeZ') ctx.ui.getState().setJogOverlayOpen(true)
  else return notify(ctx, id, m.notShown)
  let frames = 0
  const retry = () => {
    if (isStep && stepAction(ctx, id)) return
    const shown = findHotkeyButton(id)
    if (shown !== undefined) return press(ctx, id, shown)
    if (++frames < SHOW_WAIT_FRAMES) return void requestAnimationFrame(retry)
    notify(ctx, id, m.notShown)
  }
  requestAnimationFrame(retry)
}

/**
 * Stop's key, from the window's capture phase so no control or dialog swallows it: every mode,
 * in a text field, over any dialog, while recording. True when it was Stop's key.
 */
export function stopKeydown(e: KeyboardEvent, ctx: HotkeyContext): boolean {
  const chords = hotkeyChords(ctx.settings.getState().settings.hotkeys)
  if (!chordMatches(chords.stop, e, IS_MAC)) return false
  e.preventDefault()
  if (e.repeat) return true
  stopFromKey(ctx)
  return true
}

/**
 * The other app hotkeys, from the window's `keydown` (bubble phase, after fields and dialogs had
 * the key). True when the key was one of them (handled or refused), false when it is not.
 */
export function appHotkeyKeydown(e: KeyboardEvent, ctx: HotkeyContext): boolean {
  if (recording) return false
  const chords = hotkeyChords(ctx.settings.getState().settings.hotkeys)
  const id = HOTKEYS.find((h) => h.id !== 'stop' && chordMatches(chords[h.id], e, IS_MAC))?.id
  if (id === undefined) return false
  const chord = chords[id]
  // a key without Ctrl/Cmd is the field's while typing (Alt+P picks in a field)
  if (!chord.mod && isEditableTarget(e.target)) return false
  const mode = ctx.ui.getState().mode
  if (id === 'start') {
    // HKQ2: Start's key in Run while nothing waits to apply; else it is Apply (or the dialog's)
    if (mode !== 'run' || e.defaultPrevented || topModal() !== undefined) return false
    const p = ctx.pending.getState()
    if (p.count > 0 || p.applying.length > 0 || p.sending) return false
    e.preventDefault()
    noteKeyAction('project.apply')
    if (!e.repeat) runAction(ctx, 'start')
    return true
  }
  if (e.defaultPrevented) return false
  if (id === 'jog') {
    e.preventDefault()
    noteKeyAction('view.jog')
    if (!e.repeat) toggleJog(ctx.ui)
    return true
  }
  if (id === 'dock') {
    e.preventDefault()
    noteKeyAction('view.dock')
    if (!e.repeat && topModal() === undefined) ctx.ui.getState().requestDock('toggle')
    return true
  }
  if (mode !== 'run') return false
  e.preventDefault()
  if (!e.repeat) runAction(ctx, id)
  return true
}
