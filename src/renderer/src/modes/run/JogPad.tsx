// JogPad (DF88): the step picker, the jog feed slider, the X/Y cross and Z column (44 px run
// controls) and "Stop jog". A press shorter than the hold delay jogs one step; a press held past
// it jogs continuously to the travel edge until released (jog cancel, `0x85`); a click never
// starts a continuous jog (`jog-press.ts`). Every other end of a press (pointer cancel, blur, the
// window losing focus or hiding, the pad turning disabled, unmounting) drops it or cancels the
// continuous jog. The same pad in the navigator and the tool-change and setup-change dialogs,
// all fed by `useJogControls`. DF133 RW3: every jog goes through the workholding guard (the run
// store); the pad's reserved notice line says where a jog stopped and offers "Jog past once".
// Doc: docs/conventions/ui.md#jog-position-and-probing-df88, docs/modes/run-machine.md#machine-readiness-m3,
// docs/modes/run-workholding.md#jogs
import { useEffect, useId, useRef, useState } from 'react'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import { runMessages } from '../../messages/run'
import type { JogHoldBy } from '../../../../core/run/host/jog-leases'
import type { HotkeyId } from '../../../../shared/hotkeys'
import { NO_MACHINE_KEY } from '../../../../shared/settings'
import { useSettings } from '../../shell/ShellContext'
import { Button, Slider, Tooltip } from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import { jogKeyHint, keyLayout, type JogKeySet } from './jog-keys'
import { createJogPress, type JogPressHandlers } from './jog-press'
import { useHotkeyMarks, type HotkeyMarks } from '../../shell/app-hotkeys'
import { jogFeedActions } from './jog-pad-actions'
import { JogStepPicker, type ToolStep } from './JogStepPicker'
import { useCurrentToolDiameter } from './useRunWorkholding'
import { useJogKeySet } from './useJogKeySet'
import {
  aimStepMm,
  aimWait,
  clampJogFeed,
  CUTTING_JOG_FEED_DEFAULT,
  formatFeed,
  jogFeedRange,
  jogStepMm,
  JOG_FEED_DEFAULT,
  type JogFeedRange,
} from './machine-state'
import { machineJog, type MachineJog } from './plan-info'
import { guardActive, guardNoticeText } from './run-guard'
import { NO_PLAN, useRun, useRunStore, useRunUnits, type Axis } from './run-store'
import styles from './Run.module.css'

const m = runMessages.navigator

/** Feeds (mm/min) of the touch-off moves (DF69): XY and Z. GRBL caps them at $110–$112. */
export const JOG_FEED = { xy: 2000, z: 500 } as const

/** What a jog pad and the jog hotkeys work with: the window's step and feed, and the jogs. */
export interface JogControls {
  readonly units: UnitSystem
  /** The step (mm). */
  readonly step: number
  /** The step picker's custom value (mm). */
  readonly custom: number | undefined
  /** DF1203: the current tool's diameter (mm), for the steps "1/2 D" and "1 D"; absent: not known. */
  readonly toolDiameter?: number | undefined
  /** The jog feed (mm/min) for X and Y. */
  readonly feed: number
  readonly feedRange: JogFeedRange
  /**
   * v0.5 RV1 (Q217): the spindle turns, so `feed` is the cutting jog feed (its own remembered
   * value, default 600 mm/min) and the slider says so.
   */
  readonly cutting?: boolean
  setStep(stepMm: number): void
  setCustom(stepMm: number): void
  setFeed(feed: number): void
  /** One step jog. */
  jog(axis: Axis, sign: 1 | -1): void
  /** DF1514: the machine host ended the last hold (said here only without the guard's line). */
  readonly leaseEnded?: string
  /** A continuous jog to the travel edge; `holdEnd` cancels it, and by key its limit (DF1513). */
  holdStart(axis: Axis, sign: 1 | -1, by: JogHoldBy): void
  holdEnd(): void
  /** "Stop jog": jog cancel. */
  cancel(): void
  /**
   * DF140: the jog hotkey style (the app setting): the buttons' key badges and tooltips, and the
   * 2-row key layout for the videogame, gSender and arrow-key styles. Absent: no keys shown.
   */
  readonly keys?: JogKeySet
  /** DF1518: the hotkeys of the steps and the jog feed. */
  readonly marks?: (id: HotkeyId) => HotkeyMarks
  /** DF1518: the tool step used last (1/2 D or 1 D), for its key. */
  readonly toolStep?: ToolStep
  setToolStep?(which: ToolStep): void
  /**
   * DF133 RW3: the workholding guard while it is on (the notice line is reserved then): its
   * notice and "Jog past once" (offered after a stop). DF213: "Turn the guard off" beside it, and
   * while the user has it off, "Workholding guard off" with "Turn it back on". Absent: no guard,
   * no line.
   */
  guard?: {
    readonly notice: string | undefined
    readonly pastOnce: (() => void) | undefined
    readonly turnOff?: (() => void) | undefined
    readonly turnOn?: (() => void) | undefined
  }
}

/** The jog limits and key of the chosen plan's machine, or the manual-control machine. */
export function useMachineJog(doc: ProjectDoc | undefined): MachineJog {
  const planId = useRun((s) => s.planId)
  const machineId = useRun((s) => s.machineId)
  const machines = useLibraryItems('machine')
  const plan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  return machineJog(plan, machines, machineId)
}

/**
 * The window's jog step and feed and its jog actions. Both are remembered in the app settings per
 * library machine (`jogFeed`, `jogStep`), under `*` while no machine is known (hardening DF140,
 * docs/conventions/ui.md#jog-pad-df140), so they come back after a restart. Before Start laser the
 * step is its own, for the pad, the hotkeys and the dialog alike, and not remembered.
 */
export function useJogControls(doc: ProjectDoc | undefined): JogControls {
  const store = useRunStore()
  const units = useRunUnits(doc)
  const windowStep = useRun((s) => s.jogStep)
  const windowCustom = useRun((s) => s.jogCustom)
  const windowFeed = useRun((s) => s.jogFeed)
  const feeds = useSettings((s) => s.settings.jogFeed)
  const cuttingFeeds = useSettings((s) => s.settings.cuttingJogFeed)
  // v0.5 RV1: while the spindle turns (whoever started it) the cutting jog feed applies
  const cutting = useRun((s) => s.status.spindle > 0)
  const steps = useSettings((s) => s.settings.jogStep)
  const update = useSettings((s) => s.update)
  const keys = useJogKeySet()
  const marks = useHotkeyMarks()
  const toolStep = useRun((s) => s.jogToolStep)
  const machine = useMachineJog(doc)
  const key = machine.key ?? NO_MACHINE_KEY
  const feedRange = jogFeedRange(units, machine.maxFeed)
  const stored = cutting ? cuttingFeeds[key] : (feeds[key] ?? windowFeed)
  const feed = clampJogFeed(
    stored ?? (cutting ? CUTTING_JOG_FEED_DEFAULT : JOG_FEED_DEFAULT),
    feedRange,
  )
  const storedStep = steps[key]
  const wait = useRun((s) => aimWait(s.status.job))
  const aimed = useRun((s) => (s.aimStep?.wait === wait ? s.aimStep : undefined))
  const custom = aimed?.custom ?? (storedStep === undefined ? windowCustom : storedStep.custom)
  const feedOf = (axis: Axis) =>
    axis === 'z' && machine.maxZ !== undefined ? Math.min(feed, machine.maxZ) : feed
  const toolDiameter = useCurrentToolDiameter()
  const a = store.getState()
  const remembered = jogStepMm(storedStep?.step ?? windowStep, units)
  const stepMm = wait === undefined ? remembered : (aimed?.step ?? aimStepMm(remembered, units))
  const notice = useRun((s) => s.guardNotice)
  const on = useRun((s) => guardActive(s.status, s.guardSetup, s.guardOff))
  // DF213: off by the user's switch, and on otherwise (not off for a state reason)
  const userOff = useRun((s) => s.guardOff && guardActive(s.status, s.guardSetup, false))
  const stopped = notice?.kind === 'stopped' || notice?.kind === 'blocked'
  return {
    units,
    keys,
    marks,
    toolStep,
    setToolStep: a.setJogToolStep,
    step: stepMm,
    custom,
    toolDiameter,
    feed,
    feedRange,
    ...(cutting ? { cutting: true } : {}),
    setStep: (mm) => {
      if (wait !== undefined) return a.setAimStep({ wait, step: mm, custom: aimed?.custom })
      a.setJogStep(mm)
      update({ jogStep: { [key]: { step: mm, ...(custom === undefined ? {} : { custom }) } } })
    },
    setCustom: (mm) => {
      if (wait !== undefined) return a.setAimStep({ wait, step: mm, custom: mm })
      a.setJogCustom(mm)
      update({ jogStep: { [key]: { step: mm, custom: mm } } })
    },
    setFeed: (f) => {
      if (cutting) return update({ cuttingJogFeed: { [key]: f } })
      a.setJogFeed(f)
      update({ jogFeed: { [key]: f } })
    },
    jog: (axis, sign) => void a.jog(axis, sign * stepMm, feedOf(axis)),
    holdStart: (axis, sign, by) => void a.jogHoldStart(axis, sign, feedOf(axis), by),
    holdEnd: a.jogHoldEnd,
    cancel: () => void a.jogCancel(),
    // without the guard's reserved line: beside Stop jog, so the pad never moves (DF34)
    ...(notice?.kind === 'leaseEnded' && !on && !userOff
      ? { leaseEnded: guardNoticeText(notice, units) }
      : {}),
    ...(on || notice?.kind === 'pastOnce'
      ? {
          guard: {
            notice: notice === undefined ? undefined : guardNoticeText(notice, units),
            pastOnce: stopped ? a.jogPastOnce : undefined,
            turnOff: stopped ? () => a.setGuardOff(true) : undefined,
          },
        }
      : userOff
        ? {
            guard: {
              notice:
                notice?.kind === 'leaseEnded'
                  ? guardNoticeText(notice, units)
                  : runMessages.guard.off,
              pastOnce: undefined,
              turnOn: () => a.setGuardOff(false),
            },
          }
        : {}),
  }
}

export interface JogPadProps {
  controls: JogControls
  /** Why jogging is not possible now (shown under the pad unless `reasonShown` is false), or null. */
  disabledReason: string | null
  /** Only the Z buttons (tool change: raise and lower). */
  zOnly?: boolean
  /** id of the reason text, for `aria-describedby`. */
  reasonId: string
  /** false: the reason is shown elsewhere (the navigator's notice) under `reasonId`. */
  reasonShown?: boolean
  /**
   * Hardening DF228 RL4: false in the navigator: "Click to jog one step; …" is the Jog section's
   * (i) and stays the pad's description, without the visible line (dialogs keep it).
   */
  hintShown?: boolean
}

export function JogPad({
  controls,
  disabledReason,
  zOnly = false,
  reasonId,
  reasonShown = true,
  hintShown = true,
}: JogPadProps): React.JSX.Element {
  const disabled = disabledReason !== null
  const { units } = controls
  const hintId = useId()
  const [holding, setHolding] = useState<string | undefined>(undefined)
  // the slider's value while dragging; committed at the end of a drag or key press
  // a drag value belongs to the feed it started from: a stored feed, or the switch to and from the
  // cutting jog feed (v0.5 RV1), ends it (Radix may report a key press's change after its commit)
  const feedKey = `${controls.feed}|${controls.cutting === true}`
  const [drag, setDrag] = useState<{ value: number; key: string } | undefined>(undefined)
  const dragFeed = drag?.key === feedKey ? drag.value : undefined
  const setDragFeed = (value: number | undefined) =>
    setDrag(value === undefined ? undefined : { value, key: feedKey })
  const latest = useRef(controls)
  useEffect(() => {
    latest.current = controls
  })
  const [press] = useState(() => {
    const handlers = (): JogPressHandlers => ({
      step: (axis, sign) => latest.current.jog(axis, sign),
      holdStart: (axis, sign, by) => {
        setHolding(p.active()?.id)
        latest.current.holdStart(axis, sign, by)
      },
      holdEnd: () => {
        setHolding(undefined)
        latest.current.holdEnd()
      },
    })
    const p = createJogPress(handlers)
    return p
  })

  // DF1518: the feed's keys, on the feed shown (jog or cutting jog feed)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (root.current === null) return
    jogFeedActions.set(root.current, {
      by: (sign) => {
        const { feed, feedRange, setFeed, cutting } = latest.current
        const next = clampJogFeed(feed + sign * feedRange.step, feedRange)
        if (next !== feed) setFeed(next)
        const value = `${formatFeed(next, units)} ${runMessages.dro.feedUnits[units]}`
        const named = cutting === true ? m.cuttingFeedNow(value) : value
        return next === feed ? m.jogFeedEnd(named, sign > 0) : named
      },
    })
  }, [units])

  // the window losing focus or hiding, the pad turning disabled, and unmounting end a press
  useEffect(() => {
    if (disabled) {
      press.abort()
      return
    }
    const abort = () => press.abort()
    const onHidden = () => {
      if (document.visibilityState === 'hidden') press.abort()
    }
    window.addEventListener('blur', abort)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      window.removeEventListener('blur', abort)
      document.removeEventListener('visibilitychange', onHidden)
      press.abort()
    }
  }, [disabled, press])

  const button = (axis: Axis, sign: 1 | -1, area: string) => {
    const dir = sign > 0 ? '+' : '−'
    const id = `${axis}${dir}`
    const mine = () => press.active()?.id === id
    const describedBy = disabled ? `${hintId} ${reasonId}` : hintId
    const name = m.jogButton(axis.toUpperCase(), dir)
    // DF140: the hotkey in the tooltip (every style), a key cap for a single key
    const key = jogKeyHint(controls.keys ?? 'off', axis, sign)
    const jogButton = (
      <Button
        size="lg"
        className={styles[area]}
        aria-label={name}
        aria-describedby={describedBy}
        {...(key === undefined ? {} : { 'aria-keyshortcuts': key.aria })}
        data-jog-dir={id}
        disabled={disabled}
        data-holding={holding === id ? '' : undefined}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture?.(e.pointerId)
          press.press(id, axis, sign, 'pointer')
        }}
        onPointerUp={() => press.release(id)}
        onPointerCancel={() => {
          if (mine()) press.abort()
        }}
        onLostPointerCapture={() => {
          if (mine()) press.abort()
        }}
        onKeyDown={(e) => {
          if (e.key !== ' ' && e.key !== 'Enter') return
          e.preventDefault()
          if (!e.repeat) press.press(id, axis, sign, 'key')
        }}
        onKeyUp={(e) => {
          if (e.key !== ' ' && e.key !== 'Enter') return
          e.preventDefault()
          press.release(id)
        }}
        onBlur={() => {
          if (mine()) press.abort()
        }}
        // a click without a press (a screen reader's activation) is one step
        onClick={(e) => {
          if (e.detail === 0 && press.active() === undefined) controls.jog(axis, sign)
        }}
      >
        <span className={styles['jogAxis']}>{axis.toUpperCase()}</span>
        <span className={styles['jogDir']}>{dir}</span>
        {key?.badge === undefined ? null : (
          // the cap is drawn from `data-jog-key` (CSS content), not text: the button's visible
          // text stays its name's "Y+" (UI audit #9, DF387; the key is aria-keyshortcuts)
          <span className={styles['jogKey']} aria-hidden="true" data-jog-key={key.badge} />
        )}
      </Button>
    )
    // the tooltip opens away from the pad, not over the opposite button (user report 2026-12-06)
    const side = axis === 'x' ? (sign > 0 ? 'right' : 'left') : sign > 0 ? 'top' : 'bottom'
    return (
      <Tooltip
        key={id}
        content={name}
        side={side}
        {...(key === undefined ? {} : { shortcut: key.text })}
      >
        {jogButton}
      </Tooltip>
    )
  }

  const feedKeys =
    controls.marks === undefined
      ? undefined
      : `${controls.marks('jogFeedDown').shortcut}  ${controls.marks('jogFeedUp').shortcut}`
  const feed = dragFeed ?? controls.feed
  const feedText = `${formatFeed(feed, units)} ${runMessages.dro.feedUnits[units]}`
  return (
    // DF140: a pointer press leaves no focus on a pad button (direction, step, Stop jog, Jog past
    // once), so the next jog key (Space: Z+) jogs instead of pressing that button again; a button
    // reached with Tab keeps its focus, and Enter/Space press it (docs/conventions/ui.md#jog-pad-df140)
    <div className={styles['jog']} data-jog-pad="" ref={root} onClick={dropPointerFocus}>
      <JogStepPicker
        units={units}
        step={controls.step}
        custom={controls.custom}
        toolDiameter={controls.toolDiameter}
        onStep={controls.setStep}
        onCustom={controls.setCustom}
        keys={controls.marks}
        toolStep={controls.toolStep}
        onToolStep={controls.setToolStep}
      />
      <div className={styles['jogFeed']}>
        <div className={styles['jogFeedHead']}>
          <span aria-hidden="true">{controls.cutting === true ? m.cuttingJogFeed : m.jogFeed}</span>
          <span className={styles['jogFeedValue']} aria-hidden="true">
            {feedText}
          </span>
        </div>
        <Tooltip
          content={controls.cutting === true ? m.cuttingJogFeed : m.jogFeed}
          side="top"
          {...(feedKeys === undefined ? {} : { shortcut: feedKeys })}
        >
          <div>
            <Slider
              size="run"
              label={controls.cutting === true ? m.cuttingJogFeed : m.jogFeed}
              min={controls.feedRange.min}
              max={controls.feedRange.max}
              step={controls.feedRange.step}
              value={feed}
              valueText={() => feedText}
              onValueChange={setDragFeed}
              onValueCommit={(v) => {
                setDragFeed(undefined)
                controls.setFeed(v)
              }}
            />
          </div>
        </Tooltip>
      </div>
      <div
        className={styles['jogPad']}
        data-z-only={zOnly ? '' : undefined}
        data-layout={keyLayout(controls.keys) ? 'keys' : undefined}
      >
        {zOnly
          ? null
          : [
              button('y', 1, 'yPlus'),
              button('x', -1, 'xMinus'),
              button('x', 1, 'xPlus'),
              button('y', -1, 'yMinus'),
            ]}
        {button('z', 1, 'zPlus')}
        {button('z', -1, 'zMinus')}
      </div>
      <div className={styles['jogFoot']}>
        {/* the default look: bordered when enabled, dimmed when disabled (DF46) */}
        <Button
          size="sm"
          className={styles['jogStop']}
          disabled={disabled}
          onClick={controls.cancel}
        >
          {m.cancelJog}
        </Button>
        {controls.leaseEnded === undefined ? null : (
          <p role="status" className={styles['jogHint']}>
            {controls.leaseEnded}
          </p>
        )}
        {hintShown && controls.leaseEnded === undefined ? (
          <p id={hintId} className={styles['jogHint']}>
            {m.jogHint}
          </p>
        ) : (
          <span id={hintId} hidden>
            {m.jogHint}
          </span>
        )}
      </div>
      {controls.guard === undefined ? null : (
        <GuardNoticeLine
          notice={controls.guard.notice}
          onPastOnce={controls.guard.pastOnce}
          onTurnOff={controls.guard.turnOff}
          onTurnOn={controls.guard.turnOn}
        />
      )}
      {disabledReason !== null && reasonShown ? (
        <p id={reasonId} className={styles['why']}>
          {disabledReason}
        </p>
      ) : null}
    </div>
  )
}

/**
 * DF140: after a pointer click (`detail` > 0) on a button inside the jog pad, the button gives up
 * the focus; a keyboard click (`detail` 0: Enter, Space, a screen reader) keeps it.
 */
export function dropPointerFocus(e: React.MouseEvent): void {
  if (e.detail === 0 || !(e.target instanceof Element)) return
  const button = e.target.closest('button')
  if (button !== null && e.currentTarget.contains(button)) button.blur()
}

/**
 * DF133 RW3: the guard's notice line under the pad (reserved height while the guard is on, DF34:
 * nothing moves): "Stopped 2 mm from Toe clamp 2 (collet nut)" and "Jog past once" (Q186: a
 * deliberate click, no hotkey). DF213: "Turn the guard off" beside it (the Jog menu's switch);
 * with the guard off by the user, "Workholding guard off" and "Turn it back on".
 */
export function GuardNoticeLine({
  notice,
  onPastOnce,
  onTurnOff,
  onTurnOn,
}: {
  notice: string | undefined
  onPastOnce: (() => void) | undefined
  onTurnOff?: (() => void) | undefined
  onTurnOn?: (() => void) | undefined
}): React.JSX.Element {
  const g = runMessages.guard
  const hintId = useId()
  const offHintId = useId()
  return (
    <div className={styles['guardNotice']} data-guard-notice="">
      <p role="status" className={styles['guardNoticeText']}>
        {notice ?? ''}
      </p>
      {onPastOnce === undefined ? null : (
        <>
          <Button size="sm" onClick={onPastOnce} aria-describedby={hintId}>
            {g.pastOnce}
          </Button>
          <span id={hintId} hidden>
            {g.pastOnceHint}
          </span>
        </>
      )}
      {onTurnOff === undefined ? null : (
        <>
          <Button size="sm" onClick={onTurnOff} aria-describedby={offHintId}>
            {g.turnOff}
          </Button>
          <span id={offHintId} hidden>
            {g.turnOffHint}
          </span>
        </>
      )}
      {onTurnOn === undefined ? null : (
        <Button size="sm" onClick={onTurnOn}>
          {g.turnOn}
        </Button>
      )}
    </div>
  )
}
