// App hotkeys (hardening DF677): Jog from anywhere, Run's dock, Start run, Stop, Go to work zero,
// Probe Z and Home, with the keys chosen in Settings › Hotkeys (src/shared/hotkeys.ts).
//
// Safety rules (docs/plans/proposal-hotkeys.md#rules):
// - A key never does more than its button: it presses the action's button (`data-hotkey`), so the
//   same handler, gates and confirmations run; a disabled button is not pressed and its reason
//   shows in a notice. Stop calls the Stop button's handler (`stopGate`, run store `stop`) itself,
//   so it works in every mode, in a text field and over any dialog.
// - DF1518: a key that can move an axis has Ctrl/Cmd (Shift too, by default); an Alt key never moves
//   one. Start opens its dialog. Keys ignore auto-repeat.
// - Probing: Alt+P only opens "Probe Z?" or goes to a dialog's inline Probe Z; Ctrl/Cmd+Shift+P opens
//   it too, and presses Probe or the inline Probe Z (DF980). Both buttons wait for a fresh touch of
//   the plate (DF168), so presses in a row never probe.
// - Typing in a field: no Run key acts but Start and Stop (Ctrl/Cmd+Shift+Z is the field's redo).
// - Behind a modal dialog only Stop, Jog (the dialog's jog pad, else the overlay on top), the keys
//   of the dialog's own jog pad and those of its own Probe Z and zero buttons act; Start's key is
//   then the dialog's primary key. A dialog that opened by itself takes them after a moment only.
// - DF1477: the Alt keys are for a small keyboard at the machine: they open a dialog, set a zero,
//   change the next jog's step or feed, or slow the run down.
// Doc: docs/conventions/ui.md#app-hotkeys-df677
import { useCallback, useMemo } from 'react'
import {
  chordAria,
  chordLabel,
  chordMatches,
  hotkeyChords,
  hotkeyOf,
  HOTKEYS,
  isModifierCode,
  JOG_STEP_IDS,
  type Chord,
  type HotkeyId,
  type KeyLike,
} from '../../../shared/hotkeys'
import { shellMessages } from '../messages/shell'
import type { RunStatus } from '../../../core/run/service'
import { goToOpenGate, stopGate, type GoToOptions } from '../modes/run/machine-state'
import { customStepActions, jogFeedActions } from '../modes/run/jog-pad-actions'
import { isStarting, type RunStore } from '../modes/run/run-store'
import { MODAL_ATTR } from '../ui/ApplyButton/ApplyScope'
import { JOG_OVERLAY_ATTR } from '../ui/Dialog/modal-stack'
import { dialogArmed } from '../ui/Dialog/primary-key'
import { revealInInspector } from '../ui/InspectorGroup/memory'
import type { PendingStore } from '../state/pending'
import type { SettingsStore } from '../state/settings'
import type { UiStore } from '../state/ui-store'
import { noteKeyAction } from './key-echo'
import { useSettings } from './ShellContext'
import { IS_MAC, isEditableTarget } from './shortcuts'

const m = shellMessages.hotkeys

/** Marks the button a hotkey presses (`data-hotkey="probeZ"`). */
export const HOTKEY_ATTR = 'data-hotkey'

/** DF1661: marks the "Go to…" button of the tool and setup change dialogs. */
export const GO_TO_ATTR = 'data-go-to'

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
  return useHotkeyMarks()(id)
}

/** `useHotkey` for several actions of one component. */
export function useHotkeyMarks(): (id: HotkeyId) => HotkeyMarks {
  const chords = useHotkeyChords()
  return useCallback(
    (id) => {
      const aria = chordAria(chords[id], IS_MAC)
      return {
        shortcut: chordLabel(chords[id], IS_MAC),
        aria,
        attrs: { 'data-hotkey': id, 'aria-keyshortcuts': aria },
      }
    },
    [chords],
  )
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

/** DF1674: marks the Run navigator's scrolling panel, whose sections fold. */
export const RUN_PANEL_ATTR = 'data-run-panel'

/** The first match in a folded section of Run's navigator: there, only not shown. */
function findFolded<T extends HTMLElement>(selector: string): T | undefined {
  return [...document.querySelectorAll<T>(`[${RUN_PANEL_ATTR}] ${selector}`)].find((b) => {
    const hidden = b.closest('[hidden]')
    // (in another mode the whole panel is hidden)
    return hidden?.parentElement?.closest(`[${RUN_PANEL_ATTR}]`) != null
  })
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
  const gate = stopGate(run.status, run.pending, isStarting(run.starting))
  if (gate !== null) return notify(ctx, 'stop', gate)
  void run.stop()
}

/** The jog pad part a key acts on: the jog overlay's, else the open dialog's, else the window's. */
function padPart(selector: string): HTMLElement | undefined {
  const within = overlay() ?? topModal()
  return within === undefined
    ? (findOutsideDialogs<HTMLElement>(selector) ?? findFolded<HTMLElement>(selector))
    : (within.querySelector<HTMLElement>(selector) ?? undefined)
}

/** Held this long, the custom step's key opens its field (DF1518). */
export const CUSTOM_HOLD_MS = 2500

/**
 * The custom step's key while it is down: its auto-repeat reaches nothing (no digit in the field),
 * and `timer` runs until the field opens. One at a time: a second press is a new one.
 */
let held: { readonly code: string; timer?: ReturnType<typeof setTimeout> | undefined } | undefined

function dropHold(): void {
  clearTimeout(held?.timer)
  if (held !== undefined) held.timer = undefined
}

/** Capture phase: swallows the held key's auto-repeat; any other key ends the wait. */
export function heldKeydown(e: KeyboardEvent): void {
  if (held === undefined) return
  if (e.code === held.code && e.repeat) {
    e.preventDefault()
    e.stopPropagation()
    return
  }
  dropHold()
  // pressed anew: its release got lost (a wireless keyboard)
  if (e.code === held.code) held = undefined
}

export function heldKeyup(e: KeyboardEvent): void {
  if (held === undefined) return
  if (e.code === held.code || isModifierCode(e.code)) dropHold()
  if (e.code === held.code) held = undefined
}

/** The window lost the focus: no field opens behind the user's back. */
export const heldBlur = dropHold

const CUSTOM: HotkeyId = 'jogStepCustom'
const FEED: Readonly<Partial<Record<HotkeyId, 1 | -1>>> = { jogFeedDown: -1, jogFeedUp: 1 }
/** The keys of the jog pad: they move nothing, they change the next jog. */
const isPadKey = (id: HotkeyId): boolean =>
  id === CUSTOM ||
  id === 'jogStepTool' ||
  FEED[id] !== undefined ||
  (JOG_STEP_IDS as readonly HotkeyId[]).includes(id)

/**
 * DF1518: a jog pad key: a step of the ladder, the tool's step, the custom step or the jog feed. It
 * names what is chosen now (the keyboard may be far from the screen). False: no jog pad is shown.
 */
function padAction(ctx: HotkeyContext, id: HotkeyId): boolean {
  const sign = FEED[id]
  if (sign !== undefined) {
    const pad = padPart('[data-jog-pad]')
    const text = pad === undefined ? undefined : jogFeedActions.get(pad)?.by(sign)
    if (text !== undefined) notify(ctx, id, text)
    return pad !== undefined
  }
  const steps = padPart('[data-jog-steps]')
  if (steps === undefined) return false
  if (id === CUSTOM) {
    // its field may open: a folded Jog section unfolds
    revealInInspector(steps)
    const custom = customStepActions.get(steps)
    const name = custom?.choose()
    // no custom step yet: straight to its field
    if (name === undefined) custom?.edit()
    else {
      notify(ctx, id, name)
      // the same pad still in front after the wait, not one that opened meanwhile
      if (held !== undefined)
        held.timer = setTimeout(() => {
          if (padPart('[data-jog-steps]') === steps) custom?.edit()
        }, CUSTOM_HOLD_MS)
    }
    return true
  }
  const button = steps.querySelector<HTMLButtonElement>(`button[${HOTKEY_ATTR}="${id}"]`)
  if (button === null) {
    notify(ctx, id, m.noStep)
    return true
  }
  const name = button.getAttribute('aria-label') ?? ''
  press(ctx, id, button)
  // a disabled one said why instead
  if (!button.disabled) notify(ctx, id, name)
  return true
}

/** The keys that press a modal dialog's own button, where it has one. */
const IN_DIALOG: readonly HotkeyId[] = [
  'probeStart',
  'zeroX',
  'zeroY',
  'zeroZ',
  'goZeroX',
  'goZeroY',
  'goZeroZ',
]

/** A Run key behind a modal dialog (`top`). */
function dialogAction(ctx: HotkeyContext, id: HotkeyId, top: HTMLElement): void {
  const own = (of: HotkeyId) =>
    top.querySelector<HTMLButtonElement>(`button[${HOTKEY_ATTR}="${of}"]`)
  if (id === 'probeZ') {
    const opens = own('probeZ')
    if (opens !== null) return press(ctx, id, opens)
    // DF1518: an inline Probe Z probes at once, and this key never moves an axis: it only goes to
    // the button. "Probe Z?" itself is open already
    const inline = top.getAttribute('role') === 'alertdialog' ? null : own('probeStart')
    if (inline === null) return
    inline.scrollIntoView?.({ block: 'nearest' })
    if (inline.disabled) return notify(ctx, id, buttonReason(inline))
    return inline.focus({ preventScroll: true })
  }
  const button = IN_DIALOG.includes(id) ? own(id) : null
  if (button === null) return
  // opened by itself a moment ago: the key was meant for the window below
  if (!dialogArmed(top)) return notify(ctx, id, m.justOpened)
  press(ctx, id, button)
}

/** What `G` and Ctrl/Cmd+G (DF1661, `goToFromKey`) wait for, whichever key it was. */
export function goToMayOpen(
  target: EventTarget | null,
  status: RunStatus,
  open: boolean,
  options: GoToOptions = {},
): boolean {
  if (open || isEditableTarget(target)) return false
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null)
    return false
  return goToOpenGate(status, options) === null
}

/**
 * DF1661: Ctrl/Cmd+G in Run, wherever the focus is but in a field: opens the Go to dialog where its
 * button would, and never more: an open one stays as it is. Behind a modal dialog it presses that
 * dialog's own "Go to…". In Plan the key is Generate toolpaths (`useAppCommands`).
 * Doc: docs/modes/run-goto.md#keyboard
 */
export function goToFromKey(
  ctx: Pick<HotkeyContext, 'run' | 'settings'>,
  target: EventTarget | null,
): void {
  const run = ctx.run.getState()
  const top = topModal()
  if (top !== undefined) {
    const button = top.querySelector<HTMLButtonElement>(`button[${GO_TO_ATTR}]`)
    if (button === null || button.disabled || isEditableTarget(target) || !dialogArmed(top)) return
    return button.click()
  }
  const storedZero = ctx.settings.getState().settings.storedWorkZeroUnhomed
  if (goToMayOpen(target, run.status, run.goTo !== undefined, { storedZero }))
    run.openGoTo({ frame: 'work', axis: 'x' })
}

/** Frames to wait for a button after showing its panel (the inspector, the jog overlay). */
const SHOW_WAIT_FRAMES = 10

/**
 * A Run action's key: behind a modal dialog only what that dialog shows itself acts
 * (`dialogAction`, and the keys of its jog pad); else its button is pressed. Where the button is not
 * shown, its panel is shown first: the inspector (Start, Set work position, the axes' zeros), the
 * navigator (Home, Feed −10 %), the dock's Probing tab (Set X/Y zero, Check alignment), the jog overlay (Go to work zero,
 * Probe Z, the jog pad's keys).
 */
export function runAction(ctx: HotkeyContext, key: HotkeyId): void {
  const isPad = isPadKey(key)
  if (isPad && padAction(ctx, key)) return
  const top = topModal()
  if (top !== undefined) return dialogAction(ctx, key, top)
  // DF1518: without its dialog the probing key opens "Probe Z?", which waits for a fresh touch
  const id = key === 'probeStart' ? 'probeZ' : key
  const button = findHotkeyButton(id)
  if (button !== undefined) return press(ctx, id, button)
  // DF1674: in a folded section: unfolded first; one that may not act says why, still folded
  const folded = findFolded<HTMLButtonElement>(`button[${HOTKEY_ATTR}="${id}"]`)
  if (folded !== undefined) {
    if (!folded.disabled) revealInInspector(folded)
    return press(ctx, id, folded)
  }
  if (id === 'start' || id === 'workPosition' || IN_DIALOG.includes(id))
    ctx.ui.getState().showInspector()
  else if (id === 'feedDown' || id === 'home') ctx.ui.getState().showNavigator()
  else if (id === 'xyZero' || id === 'checkAlign') ctx.run.getState().showProbing()
  else if (isPad || id === 'goToZero' || id === 'probeZ') ctx.ui.getState().setJogOverlayOpen(true)
  else return notify(ctx, id, m.notShown)
  let frames = 0
  const retry = () => {
    // a dialog opened meanwhile: the key was not for what is behind it
    if (topModal() !== undefined) return
    if (isPad && padAction(ctx, id)) return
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
  const stored = ctx.settings.getState().settings.hotkeys
  const id = hotkeyOf(e, stored, IS_MAC)
  if (id === undefined || id === 'stop') return false
  // the field's while typing: a key without Ctrl/Cmd (Alt+P picks in a field) and the machine's
  // (Ctrl/Cmd+Shift+Z is its redo)
  const plain = !hotkeyChords(stored)[id].mod
  if ((plain || isMachineKey(id)) && isEditableTarget(e.target)) return false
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
  if (e.repeat) return true
  if (id === CUSTOM) held = { code: e.code }
  runAction(ctx, id)
  return true
}

/** Run's keys but Start, whose key is Apply's too. */
const isMachineKey = (id: HotkeyId): boolean =>
  id !== 'start' && HOTKEYS.find((h) => h.id === id)?.where === 'run'

/**
 * DF1518: whether `e` is a Run key now (Ctrl/Cmd+Shift+Z: Go to work Z zero), also behind a dialog
 * where it does nothing: it is then never Redo, whichever handler sees it first.
 */
export function runKeyTakes(e: KeyLike, ctx: Pick<HotkeyContext, 'ui' | 'settings'>): boolean {
  if (ctx.ui.getState().mode !== 'run') return false
  const id = hotkeyOf(e, ctx.settings.getState().settings.hotkeys, IS_MAC)
  return id !== undefined && isMachineKey(id)
}

/** Redo's key with Shift, as an event. */
export const SHIFT_REDO_KEY: KeyLike = {
  key: 'Z',
  code: 'KeyZ',
  ctrlKey: !IS_MAC,
  metaKey: IS_MAC,
  altKey: false,
  shiftKey: true,
}
