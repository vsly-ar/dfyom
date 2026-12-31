// Pure run-mode view logic over `RunStatus`: the machine state badge, what each control may do
// right now (and why not), DRO formatting. Doc: docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/run-v0.1.md#status. They take the settled status (DF906), so the type says that no
// gate depends on the position or another live value.
import type { ProjectDoc } from '../../../../core/project/document'
import { onUnsupportedStock } from '../../../../core/plan/stock-gate'
import type { UnitSystem } from '../../../../core/project/document'
import { limitSwitches } from '../../../../core/run/grbl/status'
import { homeFromPressed } from '../../../../core/run/back-off'
import { machineTopZ } from '../../../../core/run/goto'
import type { RunStatus } from '../../../../core/run/service'
import type { ZeroOther, ZeroTool } from '../../../../core/run/host/protocol'
import { anywayWord, zeroOtherGate } from '../../../../core/run/zero-level'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { TouchOffPlace } from '../../../../core/plan/touch-off'
import { lengthSource } from '../../messages/dfm'
import { flatnessLength } from '../../messages/library'
import { runMessages as m, type TopPlace } from '../../messages/run'
import type { MachineState } from '../../ui'
import type { SettledJob, SettledStatus } from './settled-status'

type Phase = SettledJob['phase']

/** Phases after which the run is over (the job ends with them). */
export const TERMINAL_PHASES: ReadonlySet<Phase> = new Set(['done', 'failed', 'stopped'])

/** GRBL answers nothing until a reset after these (docs/modes/run-v0.1.md#stop-errors-and-alarms). */
const CRITICAL_ALARMS: ReadonlySet<number> = new Set([1, 2])

export const isConnected = (s: SettledStatus): boolean => s.connection.state === 'open'

/**
 * DF360: a serial port's short name for the toolbar chip: the path's last segment without macOS's
 * `cu.` / `tty.` prefix (`/dev/cu.wchusbserial14220` → `wchusbserial14220`, `COM3` stays).
 */
export function serialPortName(path: string): string {
  const last =
    path
      .split(/[\\/]/)
      .filter((p) => p !== '')
      .at(-1) ?? path
  const short = last.replace(/^(cu|tty)\./, '')
  return short === '' ? last : short
}

/** The run job in progress (not yet in a terminal phase), if any. */
export function activeJob<S extends SettledStatus>(s: S): S['job'] {
  return s.job !== undefined && !TERMINAL_PHASES.has(s.job.phase) ? s.job : (undefined as S['job'])
}

/** ALARM:1/2 not yet followed by a reset: GRBL answers nothing but the reset. */
export const isCriticalAlarm = (s: SettledStatus): boolean =>
  s.alarm !== undefined && CRITICAL_ALARMS.has(s.alarm.code) && s.alarm.reset !== true

/**
 * DF173 G2: "Reset and unlock" can go out: a hard or soft limit waits for its reset, no run owns
 * the machine and the door is closed.
 */
export const canResetUnlock = (s: SettledStatus): boolean =>
  isCriticalAlarm(s) && activeJob(s) === undefined && !doorPinOpen(s)

/**
 * DF134: a critical alarm the controller was reset from: GRBL waits locked for `$H` (recommended:
 * a hard limit stops the motors at once) or `$X` (docs/modes/run-machine.md#after-a-hard-limit-df134).
 */
export const isResetAlarm = (s: SettledStatus): boolean =>
  isConnected(s) &&
  s.alarm !== undefined &&
  CRITICAL_ALARMS.has(s.alarm.code) &&
  s.alarm.reset === true &&
  s.state.startsWith('Alarm')

/**
 * DF134/DF173 G4: a pressed limit switch blocks Home unless every pressed one is known to be at its
 * axis's homing end (the host decides the end: `RunStatus.switchEnds`).
 */
export const homeBlockedBySwitch = (s: SettledStatus): boolean =>
  limitSwitches(s.pins).length > 0 &&
  !homeFromPressed(s.pins, s.switchEnds, s.envelope?.homingMask ?? 0)

/** DF173 G4: Home allowed from a pressed switch at its homing end. */
export const homeFromHomeSwitch = (s: SettledStatus): boolean =>
  limitSwitches(s.pins).length > 0 && !homeBlockedBySwitch(s)

/** DF134: the safety door's input is active (`Pn:D`): GRBL refuses `$H` and `$X`. */
export const doorPinOpen = (s: SettledStatus): boolean => s.pins?.includes('D') === true

/**
 * GRBL's start-up lock (DF46, docs/modes/run.md#run-mode-presentation-df46): `Alarm` with no
 * alarm code on a machine not homed yet. Shown as "Needs homing", not as an error; the gates are
 * those of Alarm all the same.
 */
export const needsHoming = (s: SettledStatus): boolean =>
  isConnected(s) && s.state.startsWith('Alarm') && s.alarm === undefined && !s.homed

/** The position is known only once homed (DF46): the DRO shows "—" until then. */
export const positionKnown = (s: SettledStatus): boolean => isConnected(s) && s.homed

/**
 * Badge state and label (ui.md#run-mode-safety-ui table: label and shape per state). `setupChange`:
 * the window waits for a setup change between two setups' runs (task E2); shown like a tool change
 * while the machine is idle.
 */
/**
 * Alpha UXR5: the connection was lost, not closed, and none is open again: the machine may still
 * run its buffer, the spindle may be on (docs/modes/run.md#6-lost-connection-disconnect-and-reconnect).
 */
export const connectionLost = (s: SettledStatus): boolean =>
  s.connection.state !== 'open' && s.connection.lost !== undefined

/**
 * DF1674: the Connection row's chip, always the live status: "OK" only while the machine is
 * connected and takes commands; undefined: not connected, which the open section says.
 * Doc: docs/modes/run-layout.md#connection-row-df1674
 */
export function connectionChip(
  s: SettledStatus,
): { tone: 'success' | 'neutral' | 'warning' | 'danger'; label: string } | undefined {
  const c = m.navigator.connectionChip
  if (connectionLost(s)) return { tone: 'danger', label: c.lost }
  if (s.connection.state === 'connecting') return { tone: 'neutral', label: m.state.connecting }
  if (s.connection.state !== 'open') return undefined
  // GRBL's lock at switch-on: homing is the next step, nothing went wrong
  if (needsHoming(s)) return { tone: 'warning', label: c.locked }
  if (s.state.startsWith('Alarm') || s.alarm !== undefined)
    return { tone: 'danger', label: c.alarm }
  if (s.state.startsWith('Door')) return { tone: 'warning', label: c.door }
  return { tone: 'success', label: c.ok }
}

export function machineView(
  s: SettledStatus,
  opts: { readonly setupChange?: boolean; readonly lost?: boolean } = {},
): { state: MachineState; label: string } {
  if (opts.lost === true) return { state: 'alarm', label: m.state.lost }
  if (s.connection.state === 'closed') return { state: 'offline', label: m.state.offline }
  if (s.connection.state === 'connecting') return { state: 'offline', label: m.state.connecting }
  const job = activeJob(s)
  const st = s.state
  if (needsHoming(s)) return { state: 'needsHoming', label: m.state.needsHoming }
  if (st.startsWith('Alarm') || isCriticalAlarm(s))
    return { state: 'alarm', label: m.state.alarm(s.alarm?.code) }
  if (st.startsWith('Jog')) return { state: 'moving', label: m.state.jogging }
  if (job?.phase === 'toolChange') return { state: 'action', label: m.state.toolChange }
  if (job?.phase === 'headChange') return { state: 'action', label: m.state.headChange }
  if (job?.phase === 'programPause') return { state: 'hold', label: m.state.paused }
  if (job?.phase === 'stopping') return { state: 'moving', label: m.state.stopping }
  if (st === 'Door:0') return { state: 'hold', label: m.state.doorClosed }
  if (st === 'Door:3') return { state: 'hold', label: m.state.doorResuming }
  if (st.startsWith('Door')) return { state: 'hold', label: m.state.door }
  if (isHolding(s)) return { state: 'hold', label: m.state.holding }
  // DF82: a hold DFYOM did not send (docs/modes/run.md#external-holds-df82)
  if (st.startsWith('Hold') && s.holdBy === 'machine')
    return { state: 'hold', label: m.state.heldByMachine }
  if (st.startsWith('Hold') || job?.phase === 'held') return { state: 'hold', label: m.state.hold }
  if (st.startsWith('Home')) return { state: 'moving', label: m.state.homing }
  if (st.startsWith('Run') || job?.phase === 'streaming')
    return { state: 'moving', label: m.state.running }
  if (st === 'Idle')
    return opts.setupChange === true && job === undefined
      ? { state: 'action', label: m.state.setupChange }
      : { state: 'idle', label: m.state.idle }
  return { state: 'idle', label: m.state.other(st) }
}

/**
 * A feed hold still decelerating: `Hold:1`, or the run's hold sent and no report since (`Run`).
 * `job.pause` answers once it is `Hold:0` (DF82, docs/modes/run.md#1-emergency-stop-stop-and-reset);
 * a cycle start before then would be lost, so Resume waits.
 */
export function isHolding(s: SettledStatus): boolean {
  return s.state === 'Hold:1' || (activeJob(s)?.phase === 'held' && s.state.startsWith('Run'))
}

/**
 * Held and standing still, so a cycle start would resume: `Hold:0`, or a safety door closed again
 * (`Door:0`). Not while the hold decelerates (`isHolding`) or the door is open (`Door:1`/`Door:2`,
 * GRBL ignores `~` then) or already resuming (`Door:3`). DF82, docs/modes/run.md#external-holds-df82
 */
export function canResume(s: SettledStatus): boolean {
  return !isHolding(s) && !/^Door:[123]/.test(s.state)
}

/**
 * DF234 LZ4: a run before Start laser, with no step under way: the host takes jogs then
 * (docs/modes/run-laser.md#laser-steps).
 */
export const laserAiming = (job: SettledStatus['job']): boolean =>
  job?.phase === 'headChange' &&
  job.headChange?.stage === 'laser' &&
  job.headChange.steps?.running === undefined

/** A held machine (feed hold or safety door), whoever held it. */
export const isHeld = (s: SettledStatus): boolean => /^(Hold|Door)/.test(s.state)

/** `null` = allowed; otherwise the reason shown next to the disabled control. */
export type Gate = string | null

export interface RunGates {
  readonly home: Gate
  readonly unlock: Gate
  readonly jog: Gate
  readonly workZero: Gate
  readonly start: Gate
  readonly disconnect: Gate
}

/**
 * What the controls may do now. Mirrors the host's rules (docs/modes/run-v0.1.md#commands-and-
 * queries): the host still refuses with `run.state`, these only explain it before the click.
 */
export function runGates(
  s: SettledStatus,
  /** `starting`: a start of this window is under way (DF1731). */
  opts: { planChosen: boolean; roundBar?: boolean; starting?: boolean },
): RunGates {
  // DF1532: nothing of a plan on a round bar runs, whatever the machine's state
  const bar = opts.roundBar === true ? m.why.roundBar : null
  if (!isConnected(s)) {
    const no = m.why.notConnected
    return { home: no, unlock: no, jog: no, workZero: no, start: bar ?? no, disconnect: no }
  }
  const job = activeJob(s)
  const st = s.state
  const atToolChange = job?.phase === 'toolChange'
  const aiming = laserAiming(job)
  const critical = isCriticalAlarm(s) ? m.why.criticalAlarm : null
  const alarm = st.startsWith('Alarm')
  const idle = st === 'Idle'
  const moving = !idle && !alarm
  // DF134: a pressed limit switch or an open door, said before the click (the host refuses too)
  const door = doorPinOpen(s) ? m.why.doorOpen : null
  // DF1205: the host refuses a zero, a probe and a run with it
  const offset = s.workOffset === undefined ? null : m.why.workOffset
  const limits = limitSwitches(s.pins)
  const pressed = homeBlockedBySwitch(s)
    ? limits.some((a) => s.switchEnds?.[a] !== undefined)
      ? m.why.limitFarEnd(limits.filter((a) => s.switchEnds?.[a] !== undefined))
      : m.why.limitPressed(limits)
    : null
  return {
    // v0.5 RV1: GRBL would home with the spindle turning (the host refuses it too)
    home:
      critical ??
      (job
        ? m.why.running
        : moving
          ? m.why.busy
          : s.spindle > 0
            ? m.goTo.spindleOn
            : (door ?? pressed)),
    unlock: critical ?? (job ? m.why.running : alarm ? door : moving ? m.why.busy : null),
    jog:
      critical ??
      (job && !atToolChange && !aiming
        ? m.why.running
        : alarm
          ? m.why.homeFirst
          : idle || st.startsWith('Jog')
            ? null
            : m.why.busy),
    workZero:
      critical ??
      (job && !atToolChange ? m.why.running : alarm ? m.why.homeFirst : idle ? offset : m.why.busy),
    start:
      critical ??
      bar ??
      (job
        ? m.why.running
        : opts.starting === true
          ? m.why.starting
          : alarm || !s.homed
            ? m.why.homeFirst
            : // DF143: backed off a limit switch: home before cutting (the host refuses too)
              s.positionUnverified === true
              ? m.why.unverified
              : !idle
                ? m.why.busy
                : (offset ?? (opts.planChosen ? null : m.why.noPlan))),
    disconnect: job ? m.why.running : null,
  }
}

/** DF1532: whether the plan lies on a stock Run does nothing with yet (a round bar). */
export const planOnBar = (doc: ProjectDoc | undefined, planId: string | undefined): boolean => {
  const plan = planId === undefined ? undefined : doc?.plans[planId]
  return plan !== undefined && onUnsupportedStock(plan)
}

/** Hardening DF228 RL4: the reason chip's tone (StatusChip). */
export type ReasonTone = 'neutral' | 'success' | 'busy' | 'warning' | 'danger'

/**
 * Hardening DF228 RL4: a gate's sentence as the reason chip's short words and tone
 * (docs/modes/run-layout.md#43-blocking-reasons-and-errors); null: nothing blocks ("Ready").
 */
export function shortReason(text: string | null): { label: string; tone: ReasonTone } {
  const r = m.navigator.reason
  if (text === null) return { label: r.ready, tone: 'success' }
  const known: ReadonlyArray<readonly [string, string, ReasonTone]> = [
    [m.why.notConnected, r.notConnected, 'neutral'],
    [m.why.criticalAlarm, r.alarm, 'danger'],
    [m.why.running, r.running, 'busy'],
    [m.why.starting, r.starting, 'busy'],
    [m.why.busy, r.moving, 'busy'],
    [m.why.homeFirst, r.homeFirst, 'neutral'],
    [m.why.doorOpen, r.door, 'warning'],
    [m.why.unverified, r.unverified, 'warning'],
    [m.why.workOffset, r.workOffset, 'warning'],
    [m.why.zeroLevelUnknown, r.zeroLevelUnknown, 'warning'],
    [m.why.noPlan, r.noPlan, 'neutral'],
    [m.why.roundBar, r.roundBar, 'neutral'],
    [m.goTo.spindleOn, r.spindle, 'warning'],
    // DF1230: the Laser tab's
    [m.preflight.laserMode, m.laserTab.laserMode, 'warning'],
    [m.preflight.headRestore, m.laserTab.restorePending, 'warning'],
    [m.laserTest.noLaser, m.laserTab.noLaser, 'warning'],
    [m.laserPart.why.noMarksHint, m.laserPart.reason.noMarks, 'neutral'],
    [m.laserPart.why.noZeroHint, m.laserPart.reason.noZero, 'neutral'],
    [m.preflight.noWorkZero, m.laserPart.reason.noZero, 'danger'],
    [m.preflight.softLimitsFix, m.preflight.reason.travel, 'danger'],
    [m.preflight.settingsMismatch, m.preflight.reason.settings, 'danger'],
    [m.preflight.fileSettingsMismatch, m.preflight.reason.settings, 'danger'],
    // DF1572
    [m.preflight.zeroOther, r.zeroLevelUnknown, 'danger'],
    [m.preflight.zeroUnknown, r.zeroLevelUnknown, 'danger'],
    [m.preflight.limitsRestore, m.preflight.reason.limits, 'warning'],
    [m.preflight.notFinalized, m.laserPart.reason.notFinalized, 'neutral'],
    // RL2: the dock tabs' own gates (Spindle, Probing)
    [m.spindle.runOwns, r.running, 'busy'],
    [m.spindle.notIdle, r.moving, 'busy'],
    [m.xyZero.gate.running, r.running, 'busy'],
    // DF219: Quick cuts' own gates (its status chip)
    [m.quickCuts.info.why.running, r.running, 'busy'],
    [m.quickCuts.info.why.invalid, m.quickCuts.reason.invalid, 'warning'],
    [m.quickCuts.info.why.preview, m.quickCuts.reason.preview, 'neutral'],
    [m.quickCuts.info.why.zeroUnset, m.quickCuts.reason.zeroUnset, 'warning'],
    [m.quickCuts.info.why.fixFirst, m.quickCuts.reason.fixFirst, 'danger'],
    // SO4: the Scratch outline dialog's own gates (its status chip)
    [m.scratch.why.running, r.running, 'busy'],
    [m.scratch.why.tracing, r.moving, 'busy'],
    [m.scratch.why.noTool, m.scratch.reason.noTool, 'warning'],
    [m.scratch.why.noStock, m.scratch.reason.noStock, 'warning'],
    [m.scratch.why.noFeeds, m.scratch.reason.noFeeds, 'warning'],
    [m.scratch.why.invalid, m.scratch.reason.invalid, 'warning'],
    [m.scratch.why.zeroUnset, m.scratch.reason.zeroUnset, 'warning'],
    [m.scratch.why.checking, m.scratch.reason.checking, 'busy'],
    [m.scratch.why.fixFirst, m.scratch.reason.fixFirst, 'danger'],
    // SO5: the setup change's "Check the zero" card
    [m.setupChange.scratch.info.why, m.setupChange.scratch.reason, 'warning'],
  ]
  const hit = known.find(([sentence]) => sentence === text)
  if (hit !== undefined) return { label: hit[1], tone: hit[2] }
  // DF134/DF173 G4: "Release the X limit switch first.", "… pressed at the far end …"
  if (text.includes('limit switch')) return { label: r.limit, tone: 'warning' }
  return { label: r.blocked, tone: 'warning' }
}

/**
 * DF128: whether a DRO value may open the Go to dialog (docs/modes/run-goto.md#checks): the
 * position known, no run job but one waiting at a tool change (DF1199; never at another pause).
 */
export function goToOpenGate(s: SettledStatus, o: GoToOptions = {}): Gate {
  if (!isConnected(s)) return m.why.notConnected
  if (!s.homed && !unhomedGoTo(s, o)) return m.goTo.unknown
  const job = activeJob(s)
  return job !== undefined && (o.noJob === true || job.phase !== 'toolChange')
    ? m.why.running
    : null
}

/** DF173 G3: the app setting that widens Go to before homing (`storedWorkZeroUnhomed`). */
export interface GoToOptions {
  readonly storedZero?: boolean | undefined
  /** Refused at a tool-change wait too (the recovery's moves, Check alignment). */
  readonly noJob?: boolean | undefined
}

/**
 * DF173 G3: Go to may move before homing, in the work frame: a work zero was set in this
 * connection (`RunStatus.workZeroSet`), or the setting allows the controller's stored one
 * (docs/modes/run.md#work-zero-across-sessions-df167).
 */
export const unhomedGoTo = (s: SettledStatus, o: GoToOptions = {}): boolean =>
  isConnected(s) &&
  !s.homed &&
  (s.workZeroSet === true || (o.storedZero === true && s.workZero.some((v) => v !== 0)))

/**
 * DF128: why Go cannot start now, or null: the open gate, then the jog gate's reasons (alarm,
 * hold, door, homing …), a jog still running, a spindle reported running.
 */
export function goToGate(s: SettledStatus, o: GoToOptions = {}): Gate {
  return (
    goToOpenGate(s, o) ??
    runGates(s, { planChosen: false }).jog ??
    (s.state.startsWith('Jog') ? m.goTo.jogging : s.spindle > 0 ? m.goTo.spindleOn : null)
  )
}

/**
 * v0.5 RV1: why "Start spindle" cannot act now, or null (docs/modes/run-machine.md#spindle-while-jogging-rv1):
 * connected, no run job (not even at a wait), Idle; in a jog the reason says to stop it first.
 */
export function spindleStartGate(s: SettledStatus): Gate {
  if (!isConnected(s)) return m.why.notConnected
  if (activeJob(s) !== undefined) return m.spindle.runOwns
  if (s.state.startsWith('Jog')) return m.spindle.notIdle
  // the spindle does not depend on the offsets (DF1205)
  const { workOffset: _offset, ...without } = s
  return runGates(without, { planChosen: false }).workZero
}

/**
 * DF1205: why the Console's field is off, or null: a run (also at a tool change) and a machine that
 * moves; in an alarm it stays on for the lines GRBL takes there (docs/modes/run-console.md#alarm-hold-door).
 */
export function consoleGate(s: SettledStatus): Gate {
  if (!isConnected(s)) return m.why.notConnected
  if (isCriticalAlarm(s)) return m.why.criticalAlarm
  if (activeJob(s) !== undefined) return m.why.running
  // its own move: `!` and `~` still go out
  if (s.console === true) return null
  return /^(Idle|Alarm|Hold|Door)/.test(s.state) ? null : m.why.busy
}

/** v0.5 RV1: "Stop spindle": whenever connected, except while a run streams or holds. */
export function spindleStopGate(s: SettledStatus): Gate {
  if (!isConnected(s)) return m.why.notConnected
  const job = activeJob(s)
  return job !== undefined && job.phase !== 'toolChange' ? m.spindle.runOwns : null
}

/**
 * Hardening DF243: the toolbar's "Spindle off" in a run's feed hold
 * (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243). `shown` while the run job is held
 * (not at a tool-change or `M0` wait) with the spindle turning or stopped by it, never in laser
 * mode; `pressed` while stopped; `gate`: why it cannot act now (still decelerating, the door,
 * spinning up), else null.
 */
export function holdSpindleView(s: SettledStatus): {
  shown: boolean
  pressed: boolean
  gate: Gate
} {
  const job = activeJob(s)
  const shown =
    isConnected(s) &&
    job?.phase === 'held' &&
    s.laserMode !== true &&
    (s.spindle > 0 || s.holdSpindle !== undefined)
  const why = m.controls.holdSpindleWhy
  const gate = isHolding(s)
    ? why.holding
    : /^Door/.test(s.state)
      ? why.door
      : s.holdSpindle === 'starting'
        ? why.starting
        : s.state === 'Hold:0'
          ? null
          : why.holding
  return { shown, pressed: s.holdSpindle !== undefined, gate }
}

/**
 * Hardening DF243: "Stop spindle on feed hold" acts now: the held run stands still (`Hold:0`) with
 * the spindle turning and not stopped or restored in this hold yet (the caller remembers that).
 */
export const holdSpindleAutoDue = (s: SettledStatus): boolean =>
  isConnected(s) &&
  activeJob(s)?.phase === 'held' &&
  s.state === 'Hold:0' &&
  s.laserMode !== true &&
  s.spindle > 0 &&
  s.holdSpindle === undefined

/**
 * Stop's gate (DF35, docs/modes/run.md#stop-only-when-something-can-be-stopped-df35): allowed with
 * a run job or while the machine moves or is held; otherwise why there is nothing to stop.
 * `pending`: the window's commands under way: a laser move stands between its steps too (DF1230).
 * `starting`: a start of this window that no status names yet (DF1731).
 */
export function stopGate(
  s: SettledStatus,
  pending: readonly string[] = [],
  starting = false,
): Gate {
  if (!isConnected(s)) return m.why.notConnected
  if (starting) return null
  if (pending.includes('run.laser.move')) return null
  if (activeJob(s) !== undefined || s.console === true) return null
  return /^(Jog|Home|Run|Hold|Door)/.test(s.state) ? null : m.why.nothingToStop
}

/**
 * DF1570: "Z is already right" at a tool change whose zero is on another surface than its tool
 * needs, or was set with another tool (DF1628): the button and what it sends; `refused`: only a new
 * Z zero helps. Undefined: no such zero.
 * Doc: docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4
 */
export function zeroWord(job: { zeroOther?: ZeroOther; zeroTool?: ZeroTool } | undefined) {
  const { zeroOther: o, zeroTool: tool } = job ?? {}
  if (o === undefined && tool === undefined) return undefined
  const gate = zeroOtherGate(o)
  const args = { zIsRight: true as const }
  if (gate === 'refused' || (gate === undefined && tool === undefined))
    return { label: m.toolChange.zIsRight, args, refused: gate === 'refused' }
  const zAnyway = anywayWord(o, tool)
  return { label: m.toolChange.zAnyway, args: { ...args, zAnyway }, refused: false }
}

/** The warnings of such a zero: the other surface, the other tool; empty: none. */
export function zeroWarnings(
  job: NonNullable<RunStatus['job']>,
  units: UnitSystem,
): readonly string[] {
  const { zeroOther: o, zeroTool: tool, toolChange: tc } = job
  return [
    ...(o === undefined ? [] : [m.toolChange.zeroOther(o.surface, o.neededSurface)]),
    ...(tool === undefined || tc === undefined
      ? []
      : [m.toolChange.zeroTool(...zeroToolNames(tool, tc, units))]),
  ]
}

/** Two tools by name, with their stickouts where the names are the same. */
export function zeroToolNames(
  set: ZeroTool,
  needed: ZeroTool,
  units: UnitSystem,
): [string, string] {
  const text = (t: ZeroTool) =>
    set.name !== needed.name || t.stickout === undefined
      ? t.name
      : m.toolChange.withStickout(
          t.name,
          `${formatLength(t.stickout, units)} ${m.dro.units[units]}`,
        )
  return [text(set), text(needed)]
}

/** The navigator's text for a refused action; `undefined` = the code's own message. */
export function actionText(e: AppErrorData, units: UnitSystem): string | undefined {
  // v0.5 RV1: the spindle's refusals in words (docs/modes/run-machine.md#spindle-while-jogging-rv1)
  const rule = e.issues[0]?.rule
  // DF173 G8: a jog further into a pressed limit switch (docs/modes/run-machine.md#after-a-hard-limit-df134)
  if (e.code === 'run.state' && rule === 'limitPressedJog') {
    const d = e.frames[0]?.data as { axis?: string; end?: number } | undefined
    if (d?.axis !== undefined && (d.end === 1 || d.end === -1))
      return m.why.jogIntoSwitch(d.axis.toUpperCase(), d.end)
  }
  if (e.code === 'run.state' && rule === 'workOffsetActive') return m.why.workOffset
  if (e.code === 'run.state' && rule === 'workZeroChanged') return m.why.zeroChanged
  if (e.code === 'run.state' && rule === 'zeroLevelUnknown') return m.why.zeroLevelUnknown
  if (e.code === 'run.state' && rule === 'zeroLevelOther') {
    const { on, needed } = e.issues[0]?.params ?? {}
    return m.why.zeroLevelOther(String(on), String(needed))
  }
  if (e.code === 'run.state' && rule === 'testFireTooLong') return m.why.fireTooLong
  if ((e.code === 'run.state' || e.code === 'machine.reset') && rule !== undefined)
    return m.spindle.refused[rule]
  if (e.code !== 'run.travel') return undefined
  // v0.5 RV11: the floor's refusal says where in its own words (run-surface.md#uses)
  if (rule === 'floor') return e.message
  const d = e.frames[0]?.data as
    | {
        axis?: string
        target?: number
        min?: number
        max?: number
        atEdge?: boolean
        workArea?: boolean
      }
    | undefined
  if (d?.axis === undefined || d.target === undefined || d.min === undefined || d.max === undefined)
    return m.travelUnknown
  if (d.atEdge === true) {
    // a continuous jog from the end of the travel (docs/modes/run-machine.md#machine-readiness-m3)
    const atMax = Math.abs(d.target - d.max) <= Math.abs(d.target - d.min)
    return (d.workArea === true ? m.workAreaAtEdge : m.travelAtEdge)(
      d.axis.toUpperCase(),
      atMax ? 'max' : 'min',
      formatLength(atMax ? d.max : d.min, units),
      m.dro.units[units],
    )
  }
  const high = d.target > d.max
  return (d.workArea === true ? m.workAreaJog : m.travel)(
    d.axis.toUpperCase(),
    high ? 'max' : 'min',
    formatLength(high ? d.max : d.min, units),
    formatLength(d.target, units),
    m.dro.units[units],
  )
}

/**
 * The navigator's title for a refused action (DF228 RL10: a label, the sentence of `actionText`
 * behind its (i)); `undefined` = the code's own title.
 */
export function actionTitle(e: AppErrorData): string | undefined {
  const rule = e.issues[0]?.rule
  if (e.code === 'run.state' && rule === 'limitPressedJog') return m.navigator.reason.limit
  if (e.code === 'run.state' && rule === 'workOffsetActive') return m.workOffset.title
  if (e.code === 'run.state' && rule === 'workZeroChanged') return m.why.zeroChangedTitle
  if (e.code === 'run.state' && (rule === 'zeroLevelUnknown' || rule === 'zeroLevelOther'))
    return m.navigator.reason.zeroLevelUnknown
  if (e.code === 'run.state' && rule === 'testFireTooLong') return m.why.fireTooLongTitle
  if ((e.code === 'run.state' || e.code === 'machine.reset') && rule !== undefined)
    return m.spindle.refusedTitle[rule]
  return undefined
}

const MM_PER_INCH = 25.4

/** A length in mm shown in the project's unit system: mm with 3 decimals, inch with 4. */
export function formatLength(mm: number, units: UnitSystem): string {
  const v = units === 'inch' ? mm / MM_PER_INCH : mm
  const s = v.toFixed(units === 'inch' ? 4 : 3)
  // no negative zero ("-0.000")
  return /^-0\.0+$/.test(s) ? s.slice(1) : s
}

/**
 * Hardening DF636 (UX audit 2026-12-12 L3): a shown number's leading hyphen as the minus sign
 * ("−0.100"), as the DRO and the other read-outs write it; field values keep the hyphen.
 */
export function withMinus(text: string): string {
  return text.replace(/^-/, '−')
}

/** A time of day as the Run notes show it ("14:02": the scratch, the tool setter's reference). */
export function hhmm(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** A feed in mm/min shown in the project's unit system. */
export function formatFeed(mmPerMin: number, units: UnitSystem): string {
  return units === 'inch' ? (mmPerMin / MM_PER_INCH).toFixed(1) : mmPerMin.toFixed(0)
}

// ── Jog step and feed (DF88, docs/conventions/ui.md#jog-position-and-probing-df88) ──────────

/** Jog step presets per unit system, in the project unit (the usual inch ladder for inch). */
export const JOG_PRESETS: Readonly<Record<UnitSystem, readonly number[]>> = {
  mm: [0.1, 1, 5, 10, 20, 50, 100],
  inch: [0.001, 0.01, 0.05, 0.1, 0.25, 0.5, 1],
}
/** The step before one is chosen, in the project unit. */
export const DEFAULT_JOG_STEP: Readonly<Record<UnitSystem, number>> = { mm: 10, inch: 0.1 }
/** The largest custom step (mm). */
export const MAX_JOG_STEP_MM = 1000

/** A length in the project unit → mm. */
export const toMm = (v: number, units: UnitSystem): number =>
  units === 'inch' ? v * MM_PER_INCH : v
/** mm → the project unit. */
export const fromMm = (mm: number, units: UnitSystem): number =>
  units === 'inch' ? mm / MM_PER_INCH : mm

/** The step (mm) to jog: the chosen one, else the unit's default. */
export const jogStepMm = (step: number | undefined, units: UnitSystem): number =>
  step ?? toMm(DEFAULT_JOG_STEP[units], units)

/** DF234 LZ4: the largest step the laser is first aimed with (mm). */
const AIM_STEP_MAX_MM = 1
/** The step before Start laser until one is chosen there: the remembered one, at most 1 mm. */
export const aimStepMm = (stepMm: number, units: UnitSystem): number =>
  stepMm <= AIM_STEP_MAX_MM
    ? stepMm
    : Math.max(...JOG_PRESETS[units].map((v) => toMm(v, units)).filter((v) => v <= AIM_STEP_MAX_MM))

/** The wait before Start laser, as a key; undefined outside it. */
export const aimWait = (job: SettledStatus['job']): string | undefined =>
  job?.phase === 'headChange' && job.headChange?.stage === 'laser'
    ? `${job.jobId}:${job.headChange.n}`
    : undefined

/** The preset `stepMm` is in this unit system, if any (else it is a custom step). */
export function jogPresetOf(stepMm: number, units: UnitSystem): number | undefined {
  const v = fromMm(stepMm, units)
  return JOG_PRESETS[units].find((p) => Math.abs(p - v) <= p * 1e-9)
}

/** A step value in the project unit as the step picker shows it ("0.1", "0.001", "2.5"). */
export const formatStep = (v: number): string => String(+v.toPrecision(6))

/** Jog feed default and limit when the machine's is unknown (mm/min). */
export const JOG_FEED_DEFAULT = 2000
/** v0.5 RV1 (Q217): the jog feed while the spindle turns, before one is chosen (mm/min). */
export const CUTTING_JOG_FEED_DEFAULT = 600
export const JOG_FEED_FALLBACK_MAX = 5000

export interface JogFeedRange {
  /** mm/min. */
  readonly min: number
  readonly max: number
  readonly step: number
}

/**
 * The jog feed slider's range (mm/min): 100 mm/min steps (5 in/min in inch projects) from one
 * step up to the machine's limit (the lower X/Y max feed rate), else 5000 mm/min.
 */
export function jogFeedRange(units: UnitSystem, machineMax: number | undefined): JogFeedRange {
  const step = units === 'inch' ? 5 * MM_PER_INCH : 100
  const limit = machineMax ?? JOG_FEED_FALLBACK_MAX
  return { min: step, max: Math.max(step, Math.floor(limit / step + 1e-9) * step), step }
}

/** A feed snapped to the range's steps and inside it. */
export function clampJogFeed(feed: number, r: JogFeedRange): number {
  const snapped = Math.round(feed / r.step) * r.step
  return Math.min(r.max, Math.max(r.min, snapped))
}

type Xyz = readonly [number, number, number]

/** Within this (mm) of the spot in X and Y the machine is there: no move offered. */
const AT_SPOT_MM = 0.01

/**
 * The jogs (machine coordinates, mm) of "Move to touch-off spot" at a tool-change wait (DF69,
 * docs/modes/z-reference.md#dfyom-run): up to the setup's clearance height if lower (never down),
 * then X Y to the spot at that height. The clearance is reckoned from the stock top of the current
 * work zero (`zeroLevel`) and capped at the machine top (hardening DF214: while homed −pull-off,
 * `machineTopZ`, not MPos 0, which is the Z switch). Empty: already at the spot. Pure.
 */
export function touchOffMoves(
  s: Pick<RunStatus, 'mpos' | 'workZero' | 'zeroLevel' | 'zeroLevelUnknown'> &
    Partial<Pick<RunStatus, 'homed' | 'envelope'>>,
  at: readonly [number, number],
  clearance: number,
): Xyz[] {
  const [x, y, z] = s.mpos
  const tx = s.workZero[0] + at[0]
  const ty = s.workZero[1] + at[1]
  if (Math.abs(x - tx) <= AT_SPOT_MM && Math.abs(y - ty) <= AT_SPOT_MM) return []
  const top = s.homed === true ? machineTopZ(s.envelope) : 0
  // DF1558: no stock top known: at the machine top
  const safe =
    s.zeroLevelUnknown === true
      ? top
      : Math.min(s.workZero[2] - (s.zeroLevel ?? 0) + clearance, top)
  const up = Math.max(z, safe)
  return [...(up > z + 1e-6 ? [[x, y, up] as Xyz] : []), [tx, ty, up]]
}

/** DF978: a touch-off spot as a program writes it ("X100 Y20"), in `units`. */
export const spotText = (at: readonly [number, number], units: UnitSystem): string =>
  at
    .map(
      (v, i) =>
        `${'XY'[i]}${Number(units === 'inch' ? (v / MM_PER_INCH).toFixed(4) : v.toFixed(3)) || 0}`,
    )
    .join(' ')

/** DF978: a plan's place on the stock top in words (`TopPlace`). */
export function topPlace(place: TouchOffPlace, units: UnitSystem): TopPlace {
  const { faced, raw } = place
  return {
    uncut: place.uncut === true,
    ...(place.at === undefined ? { find: true as const } : {}),
    ...(place.blocked === true ? { blocked: true as const } : {}),
    ...(faced === undefined
      ? {}
      : {
          faced: {
            label: faced.label,
            ...(faced.lower === undefined ? {} : { lower: lengthSource(faced.lower, units) }),
          },
        }),
    ...(raw === undefined
      ? {}
      : { raw: { off: flatnessLength(raw.off, units), over: raw.over === true } }),
  }
}

/** A tool change's surface without its level ("Facing 1 floor, 0.50 below …" → "Facing 1 floor"). */
export const surfaceName = (surface: string): string =>
  surface.replace(/, [\d.]+ below the (?:stock top|plane)$/, '')
