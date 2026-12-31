// Jog hotkeys in Run mode (DF88): the chosen style's keys jog like the pad's buttons – a press
// shorter than the hold delay jogs one step, a key held past it jogs continuously until its
// keyup (jog cancel) – and Escape stops a jog. Active only while connected, without a run job or
// at a run's tool-change wait (DF612: the tool-change dialog's jog pad), with the jog gate open and
// the Go to dialog closed (DF128); never while typing or in a dialog without a jog pad
// (`jog-keys.ts`). DF128 GT2: `G` opens the Go to dialog (`useGoToHotkey`;
// Ctrl/Cmd+G: `goToFromKey` in `shell/app-hotkeys.ts`, DF1661).
// Listens on the window in the capture phase, so a focused control cannot swallow a key.
// Doc: docs/conventions/ui.md#jog-hotkeys
import { useEffect, useRef, useState } from 'react'
import type { ProjectDoc } from '../../../../core/project/document'
import { useSettings } from '../../shell/ShellContext'
import { jogKeyOf, jogTargetAllowed, type JogKeySet } from './jog-keys'
import { useJogKeySet } from './useJogKeySet'
import { createJogPress, type JogPressHandlers } from './jog-press'
import { useJogControls, type JogControls } from './JogPad'
import { goToMayOpen } from '../../shell/app-hotkeys'
import { activeJob, isConnected, runGates, type GoToOptions } from './machine-state'
import type { RunStatus } from '../../../../core/run/service'
import type { SettledStatus } from './settled-status'
import { useRun, useRunStore } from './run-store'
import { useJogGuardSync } from './useJogGuardSync'
import { useProbeFloorSync } from './useBedMap'

/**
 * DF128 GT2 (Q157): whether a `G` key press opens the Go to dialog: the plain key (no modifier,
 * no repeat), focus not in a text field, no dialog, alert or menu open, the dialog not open yet
 * and the DRO buttons' gate open (connected, homed, no run job). Pure but for the DOM query.
 */
export function goToKeyOpens(
  e: Pick<
    KeyboardEvent,
    'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'repeat' | 'target'
  >,
  status: RunStatus,
  open: boolean,
  options: GoToOptions = {},
): boolean {
  if (e.key.toLowerCase() !== 'g' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false
  return !e.repeat && goToMayOpen(e.target, status, open, options)
}

/**
 * DF173 G3: the Go to gates' options from the app settings: the controller's stored work zero
 * before homing (`storedWorkZeroUnhomed`, off by default; docs/modes/run.md#work-zero-across-sessions-df167).
 */
export function useGoToOptions(): GoToOptions {
  const storedZero = useSettings((s) => s.settings.storedWorkZeroUnhomed)
  return { storedZero }
}

/** `G` opens the Go to dialog in the work frame with X focused (run-goto.md#keyboard). */
export function useGoToHotkey(): void {
  const store = useRunStore()
  const options = useGoToOptions()
  const optionsRef = useRef(options)
  useEffect(() => {
    optionsRef.current = options
  })
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      const s = store.getState()
      if (!goToKeyOpens(e, s.status, s.goTo !== undefined, optionsRef.current)) return
      e.preventDefault()
      s.openGoTo({ frame: 'work', axis: 'x' })
    }
    window.addEventListener('keydown', onDown)
    return () => window.removeEventListener('keydown', onDown)
  }, [store])
}

/**
 * Whether the run's job lets the machine jog: no job, or a job waiting at a tool change (the host
 * jogs there, Idle; DF612) or before Start laser (DF234 LZ4). Never while streaming, held or at a program pause (`M0`: GRBL is in
 * Hold and refuses `$J`).
 */
export function jobAllowsJog(status: SettledStatus): boolean {
  const job = activeJob(status)
  return (
    job === undefined ||
    job.phase === 'toolChange' ||
    (job.phase === 'headChange' && job.headChange?.stage === 'laser')
  )
}

/**
 * Whether the navigator pins the Jog section to its bottom edge (alpha UXR7): while jogging is
 * what comes next. Before homing, in an alarm and while a job runs the pad is disabled, and
 * pinned it covered Home, Unlock and the Time scale.
 * Doc: docs/modes/run-layout.md
 */
export const jogPinned = (s: SettledStatus): boolean =>
  isConnected(s) &&
  s.homed &&
  // GRBL reports its last state until the reset that an alarm asks for
  s.alarm === undefined &&
  !s.state.startsWith('Alarm') &&
  jobAllowsJog(s)

/**
 * Whether jog hotkeys may jog now: connected, no run job or at a tool-change wait (DF612), the jog
 * gate open (Idle or Jog, as the jog pads).
 */
export function jogHotkeysActive(status: SettledStatus, style: JogKeySet): boolean {
  return (
    style !== 'off' &&
    isConnected(status) &&
    jobAllowsJog(status) &&
    runGates(status, { planChosen: false }).jog === null
  )
}

/**
 * The hotkeys over `controls`. `stop` runs on Escape while jogging (no run job, or at a tool-change
 * wait); `jogging` says whether the machine jogs now.
 */
export function useJogHotkeyListener(opts: {
  style: JogKeySet
  active: boolean
  /**
   * DF677: the jog overlay outside Run mode: keys jog only with the focus inside this element (in
   * Design and Plan the letters are their own keys); absent: anywhere (Run mode).
   */
  within?: () => Element | null
  /** Connected without a run job or at a tool-change wait: Escape may stop a jog. */
  canStop: boolean
  jogging: boolean
  controls: JogControls
}): void {
  const latest = useRef(opts)
  useEffect(() => {
    latest.current = opts
  })
  const [press] = useState(() =>
    createJogPress((): JogPressHandlers => ({
      step: (axis, sign) => latest.current.controls.jog(axis, sign),
      holdStart: (axis, sign) => latest.current.controls.holdStart(axis, sign),
      holdEnd: () => latest.current.controls.holdEnd(),
    })),
  )
  const { active, canStop } = opts

  useEffect(() => {
    if (!canStop) {
      press.abort()
      return
    }
    const onDown = (e: KeyboardEvent) => {
      const o = latest.current
      if (e.key === 'Escape') {
        // not prevented: Escape still closes the top overlay
        // a stop, also of a held jog the status does not show yet: its own end would be none (DF1731)
        const held = press.active() !== undefined
        press.abort()
        if (held || o.jogging) o.controls.cancel()
        return
      }
      const pressed = press.active()
      // DF677, alpha UXR1: a modifier pressed after a jog key drops the press: inside the delay
      // it never jogs, a hold stops
      if (pressed !== undefined && (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)) {
        press.abort()
        return
      }
      if (pressed !== undefined && e.code === pressed.id) {
        // auto-repeat of the held key: nothing new, and no button press or page scroll
        e.preventDefault()
        return
      }
      if (!o.active || e.repeat) return
      const key = jogKeyOf(e, o.style)
      if (key === undefined || !jogTargetAllowed(e.target, key.code)) return
      const within = o.within?.()
      if (
        o.within !== undefined &&
        (within == null || !(e.target instanceof Node) || !within.contains(e.target))
      )
        return
      e.preventDefault()
      press.press(key.code, key.axis, key.sign)
    }
    const onUp = (e: KeyboardEvent) => {
      const pressed = press.active()
      if (pressed === undefined || e.code !== pressed.id) return
      // a Space keyup on a focused button would press it
      e.preventDefault()
      press.release(pressed.id)
    }
    const abort = () => press.abort()
    const onHidden = () => {
      if (document.visibilityState === 'hidden') press.abort()
    }
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    window.addEventListener('blur', abort)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
      window.removeEventListener('blur', abort)
      document.removeEventListener('visibilitychange', onHidden)
      press.abort()
    }
  }, [canStop, press])

  // a run starting, an alarm or a disconnect ends a press at once
  useEffect(() => {
    if (!active) press.abort()
  }, [active, press])
}

/**
 * Run mode's jog hotkeys, with the window's jog step and feed (mounted while in Run mode); also
 * keeps the jog guard's setup current (DF133 RW3). No key bypasses the guard.
 */
export function JogHotkeys({ doc }: { doc: ProjectDoc | undefined }): null {
  const style = useJogKeySet()
  const status = useRun((s) => s.status)
  const controls = useJogControls(doc)
  // DF128: off while the Go to dialog is open, wherever the focus is (run-goto.md#keyboard);
  // Escape still stops a jog
  const goToOpen = useRun((s) => s.goTo !== undefined)
  useJogHotkeyListener({
    style,
    active: !goToOpen && jogHotkeysActive(status, style),
    canStop: isConnected(status) && jobAllowsJog(status),
    jogging: status.state.startsWith('Jog'),
    controls,
  })
  useGoToHotkey()
  useJogGuardSync()
  // v0.5 RV11: the floor every probe on a real connection stays above (run-surface.md#uses)
  useProbeFloorSync(doc)
  return null
}
