/**
 * The machine host, environment-neutral: owns the virtual machine, its transport, the sender,
 * the run clock and all run state; talks to main over an `Endpoint`.
 * Doc: docs/modes/run-v0.1.md#machine-host-and-protocol
 *
 * Hosts adapt their channel to an `Endpoint` (utility process: src/main/machine/utility.ts;
 * `worker_threads`: src/main/machine/node-worker.ts; tests: in-process) and call
 * `runMachineHost` once.
 */
import { isJogUnconfirmed, jogUnconfirmed } from '../jog-unconfirmed'
import { createJogLeases } from './jog-leases'
import { TOOL_OUT_PAUSE } from '../../post/export'
import {
  createEntryLogger,
  createLogForwarder,
  noopLogger,
  type Logger,
  type LogForwarder,
} from '../../../shared/logging'
import { AppError } from '../../../shared/errors/app-error'
import { parseWith } from '../../../shared/parse'
import { Err, fail, Ok, toWire, tryAsync, type AppResult } from '../../../shared/result'
import type { Vec3 } from '../../toolpath/model'
import type { Endpoint } from '../../workers/protocol'
import { ScaledClock, type TimerHost, type TimeScale } from '../clock'
import { GrblEmulator } from '../grbl/emulator/emulator'
import {
  GrblSender,
  OVERRIDE,
  preflight,
  REALTIME,
  type RealtimeCommand,
  type HeadWait,
  atSpot,
  type PhaseChange,
  type RunPhase,
  STILL_STATES,
  type SenderEvent,
  type SenderStatus,
  type ToolChangeInfo,
  toolChangeOnLine,
  unreadZeroLevels,
  unreadZeroText,
  zeroLevelAt,
} from '../grbl/sender'
import { zeroMoved } from '../zero-moved'
import { envelopeOf, travelFrame, travelRange, type Envelope } from '../grbl/envelope'
import {
  checkSettingChanges,
  HOME_AGAIN,
  settingLine,
  writeSettings,
  type SettingChange,
} from '../grbl/settings-write'
import { consoleClasses } from '../console-line'
import { leftoverCoolant, modesLine, type ConsoleMachine, type ConsolePlan } from '../console-plan'
import {
  consoleLine,
  leftOf,
  consoleRealTime,
  consoleState,
  isRealTime,
  readConsoleLine,
  type ConsolePort,
} from './console'
import { clearLines, noWorkOffset } from '../work-offset'
import {
  neededZero,
  stockTopKnown,
  zeroAnyway,
  zeroLevelFrom,
  zeroOther,
  type NeededZero,
} from '../zero-level'
import {
  limitBounds,
  limitViolation,
  marksEmpty,
  workAreaBounds,
  type Bounds,
  type LimitViolation,
  type WorkAreaSetting,
} from '../work-area'
import {
  hasBuildOption,
  limitSwitches,
  POSITION_ALARMS,
  UNVERIFIED_ALARMS,
  type BuildOptions,
} from '../grbl/status'
import {
  backOffMove,
  BACK_OFF_QUIET_MS,
  homeFromPressed,
  JOG_ALARM_WINDOW_MS,
  jogDirection,
  jogIntoSwitch,
  pressedEnd,
  runningJog,
  type AxisEnd,
  type QueuedJog,
  type JogDirection,
  type SwitchEnds,
} from '../back-off'
import { REPLY_MARGIN_MS, travelMs, type TravelMove } from '../travel-time'
import {
  runWorkAreaSeek,
  seekErrorFlags,
  settingLines,
  SEEK_SETTINGS,
  virtualLimitSwitches,
  type SeekPort,
  type SeekStep,
} from '../work-area-seek'
import {
  confirmOff,
  headSettingLines,
  headSettings,
  outputOff,
  sameHeadSettings,
  writeHeadSettings,
  type HeadSettings,
  firesByHand,
  type LaserJobKind,
  type RunLaser,
} from '../laser-switch'
import { firedHere, SAME_PLACE_MM } from '../laser-aim'
import {
  focusedLines,
  focusRange,
  laserStretches,
  laserWay,
  TEST_FIRE,
  testFireLines,
  testFireLimitMs,
  testFireSeconds,
  type LaserStretch,
} from '../laser-stretch'
import { isLaserMode, LASER_MODE_REFUSAL } from '../settings-check'
import { headChanges } from '../../post/grbl/head-change'
import { overrideLimits, overrideSteps } from '../override'
import { DEFAULT_SPIN_UP_SECONDS } from '../../post/grbl/post'
import { runProbeCycle, type ProbeFloor, type ProbePort } from '../probe-cycle'
import {
  atSetter,
  setterCheck,
  setterContactPlausible,
  setterHeight,
  setterRezeroZ,
  setterSeekDistance,
  setterStale,
  setterUnusable,
  restoredSetter,
  zeroKeyOf,
  type SetterReference,
} from '../tool-setter'
import { runProbeRoutine } from '../probe-routines'
import {
  hasToolWait,
  refuseMisses,
  surveyTravel,
  zeroMisses,
  type TravelStretch,
  type ZeroMiss,
} from '../program-travel'
import { runTargetProbe } from '../homing-repeatability'
import { probeSurfacePoint, VIRTUAL_TILT } from '../surface-probe'
import { floorFunction, virtualBed, type FloorSetting } from '../bed-map'
import { heightAt, type ProbeTarget } from '../grbl/emulator/probe-scene'
import type { MotionSegment, MotionTap } from '../grbl/emulator/motion-tap'
import { PLANNER_BLOCKS } from '../grbl/emulator/planner'
import { DEFAULT_ARC_TOLERANCE, estimateExecuting, ProgramTracer } from '../executing'
import { StockSimulation } from '../sim/stock-simulation'
import {
  SIM_MESH_MS,
  SIM_TILE_BYTES_PER_S,
  simStockMapOf,
  takeTiles,
  type SimTilesHeader,
} from '../sim/tiles'
import { VirtualGrblTransport } from '../grbl/virtual-transport'
import { sortPorts, type SerialPorts } from '../serial'
import type { ControllerTransport } from '../transport'
import {
  AXES,
  HEAD_STAGES,
  MainMessage,
  PROBE_DEFAULTS,
  PROTOCOL_VERSION,
  type ConnectedInfo,
  type ConsoleOutcome,
  type HostMessage,
  type HostProgram,
  type LaserFire,
  type LaserMove,
  type LaserReading,
  type LaserStep,
  type HostStatus,
  type MachineAction,
  type ConnectTarget,
  type OverrideStep,
  type MainRequest,
  type SerialTarget,
  type TargetKind,
  type VirtualTarget,
  type ZeroAnyway,
  type ZeroOff,
  type ZeroOther,
  type ZeroTool,
  type ZUnset,
} from './protocol'

/**
 * Banner wait on a serial port: opening it resets most Arduino-based boards, whose bootloader
 * needs 1–2 s before GRBL prints its banner (docs/modes/run-machine.md#connect).
 */
export const SERIAL_BANNER_MS = 3000

export interface MachineHostOptions {
  readonly timers: TimerHost
  /** Root logger binding: `utility` in the app, `worker` headless. */
  readonly proc: 'utility' | 'worker'
  /** Min wall interval between `status` and between `progress` messages (default 100 ms). */
  readonly throttleMs?: number
  /** Called after `disconnect` was answered: the process may exit. */
  readonly onDisconnected?: () => void
  /** Serial ports (Node `serialport` in the host entries, a loopback in tests); absent = none. */
  readonly serial?: SerialPorts
}

export interface MachineHost {
  /** The host's logger (uncaught errors of the process). */
  log(): Logger
  /** Headless exit: stops a running job (controlled stop) and disconnects. */
  shutdown(): Promise<void>
  /**
   * Hardening DF227 SM2, the motion tap: `listener` gets every segment the virtual machine executes
   * from now on (this connection and the next ones), synchronously in the emulator's clock order,
   * plus the running part of a long block at each status report. A serial connection has none.
   * With no listener the emulator taps nothing (no cost). Returns the unsubscribe
   * (docs/modes/run-simulation.md#implementation-sm2).
   */
  onMotion(listener: MotionTap): () => void
}

interface Job {
  readonly jobId: string
  phase: RunPhase
  toolChange?: ToolChangeInfo | undefined
  /** DF69: the level (mm, < 0) of the tool run's Z reference surface, from its tool change; 0 = top. */
  level: number
  /**
   * UXR4: the tool change waited at (its number and line), whose zero is still live there, and the
   * zero and stickout of the tool before (DF1217), at a run's first one those it began with
   * (DF1633).
   */
  change?:
    | {
        readonly key: string
        unset?: ZUnset | undefined
        /** DF1570: the surface the wait's tool is zeroed on. */
        readonly needed: NeededZero
        readonly before?:
          { readonly key: number; readonly stickout: number; readonly name: string } | undefined
      }
    | undefined
  /** DF1628: the Z zero at the start was set with this tool, another than the program's first. */
  readonly zeroTool?: ZeroTool | undefined
  /** DF1633: the Z zero at the start is of this stock, set with this tool. */
  readonly zeroFrom?: ZeroTool | undefined
  readonly startedAt: number
  /** The start's checks passed and the sender streams: a stop goes to the sender. */
  streaming: boolean
  /**
   * A stop (`stop`, disconnect) came while the start's checks ran: the start refuses with
   * `op.aborted` instead of streaming (docs/modes/run-v0.1.md#review-of-39).
   */
  stopRequested: boolean
  /** DF1731: main's answer to `jobReady`. */
  go?: boolean
  /** Settles when the start has streamed or refused. */
  readonly checked: Promise<void>
  /** DF234 LZ3: the machine's laser, for a program with head changes. */
  readonly laser?: RunLaser | undefined
  /** The head change waited at, and how far it is. */
  headWait?: HeadWait | undefined
  headStage?: (typeof HEAD_STAGES)[number] | undefined
  /** DF1226: the work zero (G54) the program streamed with up to this head change. */
  headZero?: Vec3 | undefined
  /**
   * The spindle's settings while the controller may have the laser's: from main's record until a
   * read-back confirms them. The run does not end before they were tried.
   */
  spindleSettings?: HeadSettings | undefined
  /** What the change back writes, for the dialog. */
  headLines?: HeadSettings | undefined
  /** The switch under way. */
  switching?: Promise<unknown> | undefined
  /** DF234 LZ4: the program as started and its laser stretches (the steps before Start laser). */
  readonly lines: readonly string[]
  /** DF1552: a plan's tool changes with their Z0 levels; absent: read from the text. */
  readonly toolChanges?: NonNullable<HostProgram['toolChanges']>
  readonly stretches: readonly LaserStretch[]
  /** DF1216: where the program goes between its tool changes; empty when it waits at none. */
  readonly travel: readonly TravelStretch[]
  /** The step running, and how far the focus was moved (mm). */
  laserStep?: LaserStep | undefined
  /** DF234 LZ5: the calibration test or session (DF1230) this run is, where it started, the last test fire's place. */
  laserTest?: LaserJobKind | undefined
  startedAtPosition?: Vec3
  firedAt?: Vec3
  focusShift?: number | undefined
  /** Settles when the run has ended and its settings were tried. */
  over?: Promise<void> | undefined
}

/** DF1731: how long a start waits for a held jog let go just before to end, and between looks (ms). */
const JOG_ENDS_MS = 1000
const JOG_LOOK_MS = 20

/** DF1558: a report's offset (3 decimals, or 4 in inches) is `$#`'s (mm). */
const WCO_SAME_MM = 0.005

/** A work zero read again is the same: below the reports' last digit (mm). */
const ZERO_KEPT_MM = 5e-4

/**
 * DF1217: a Z zero farther than this from the expected one is noted (mm): more than a tool set by
 * eye to the plan's stickout is off, less than a touch on the bed instead of the stock.
 */
const ZERO_OFF_MM = 5

interface Connection {
  readonly target: TargetKind
  readonly port?: { readonly path: string; readonly baud: number } | undefined
  readonly machineKey: string
  readonly clock: ScaledClock
  readonly sender: GrblSender
  homed: boolean
  /** `reset` events with the position lost so far (a homing they overlap does not hold). */
  positionResets?: number
  /** DF173 G3: a work zero set or probed in this connection, unhomed, position not lost since. */
  workZeroSet?: boolean | undefined
  /** DF173 G6: `$HX`/`$HY`/`$HZ` available (`[OPT:]` `H`). */
  singleAxis?: boolean | undefined
  /** DF173 G6: axes homed one at a time while not all are (or while unverified). */
  homedAxes?: readonly ('X' | 'Y' | 'Z')[] | undefined
  workZero: Vec3
  /**
   * DF69: the level (mm, setup frame, ≤ 0) of the surface G54 Z was last set on: the run's
   * reference surface when set during a run, else the stock top (0)
   * (docs/modes/z-reference.md#dfyom-run).
   */
  zeroLevel: number
  /** DF1558: that surface's name (`toolChange.surface`), below the stock top. */
  zeroSurface?: string | undefined
  /** DF1558: G54 Z was set outside DFYOM while it was on a lower surface: `zeroLevel` is no guide. */
  zeroLevelUnknown?: boolean | undefined
  /** DF1558: the app wrote G54 Z itself: the next `$#` that differs is its own. */
  zWritten?: boolean | undefined
  alarm?:
    | {
        readonly code: number
        readonly text: string
        readonly reset?: true
        /** DF143: a hard limit raised by a jog: its direction. */
        readonly jog?: JogDirection
      }
    | undefined
  /** DF143: the last jog sent (direction, wall time): a hard limit right after it is the jog's. */
  lastJog?: { readonly dir: JogDirection; readonly at: number } | undefined
  /**
   * DF214: the jogs queued since the machine last stood (a Go to's Z up, X/Y, Z down): which one
   * ran onto a switch (`runningJog`), not merely the last one sent. Restarted by a jog sent while
   * nothing is queued (`jogEnd` unknown).
   */
  jogQueue?: readonly QueuedJog[] | undefined
  /** DF143: `homed` before the hard limit the jog raised (a back-off keeps it, unverified). */
  homedBeforeLimit?: boolean | undefined
  /** DF173 G4/G8: the end of its axis each pressed limit switch is at, when known. */
  switchEnds?: SwitchEnds | undefined
  /** DF173 G4/G8: the limit switches pressed in the last report (`X`, `Y`, `Z`). */
  pressedBefore?: readonly string[] | undefined
  /** DF143: backed off a limit switch without homing since; a run waits for `$H`. */
  positionUnverified?: boolean
  /** DF143: "Unlock and back off" is running. */
  backingOff?: boolean
  /** DF143: jogs are refused until this wall time (the back-off's quiet time). */
  jogBlockedUntil?: number | undefined
  /** DF1660: a jog was not confirmed: jogs are refused until this wall time. */
  jogLostUntil?: number | undefined
  lastMessage?: string | undefined
  job?: Job | undefined
  /** From the controller's `$$` at connect; undefined when it reports no travel. */
  envelope: Envelope | undefined
  /** DF221: the controller's `$$` by number (kept current by `restoreSettings`). */
  settings: Record<string, number>
  /** DF1230 LS3: Frame or Focus check goes step by step: only the ways to stop it pass. */
  laserWay?: boolean
  /** DF221: Work area calibration is running: its step, and whether Stop calibration was asked. */
  calibrating?: { step: SeekStep; axis?: 'x' | 'y' | 'z' | undefined; stop: boolean } | undefined
  /** DF221: the `$20`/`$21` lines written back at this connection's start (a pending restore). */
  settingsRestored?: string[] | undefined
  /** `$32=1` at connect (DF85), or after a settings write (DF233). */
  laserMode: boolean
  /** DF771: the output confirmed off (`M5`) in laser mode: a jog, homing or probe may move. */
  laserDark?: boolean | undefined
  /** DF771: resets, holds and jog cancels so far: one during the check drops the waiting move. */
  moveStops?: number
  /** DF1731: those of `moveStops` that only ended a held jog: a start does not count them. */
  releases?: number
  /** The confirmation under way: moves asked for meanwhile wait for the same one. */
  darkening?: Promise<AppResult<void>> | undefined
  /** DF234 LZ3: the spindle's settings written back outside a head change (`$32=0`, …). */
  headRestored?: string[] | undefined
  /** `$I`'s `[OPT:]` (DF174): the envelope's frame after a settings write (DF233). */
  build?: BuildOptions | undefined
  /** DF233: settings writes on this connection (`RunStatus.settingsWrites`). */
  settingsWrites?: number | undefined
  /** v0.5 RV7: the work area marks and margin main sent (docs/modes/run.md#work-area-rv7). */
  workArea?: WorkAreaSetting | undefined
  /**
   * End (MPos) of the last jog GRBL accepted; the base of the next relative jog's travel check
   * while jogs queue. Cleared by anything else that moves or questions the position.
   */
  jogEnd?: Vec3 | undefined
  /** DF84: the run's lines acknowledged when the last status report arrived. */
  ackedAtReport?: number | undefined
  /** The virtual machine's emulator (its touch plate is laid before each probe, M4). */
  readonly emulator?: GrblEmulator | undefined
  /** `$13=1`: GRBL reports in inch. */
  inches: boolean
  /** DF129: the virtual machine's cable pulled ("Simulate a lost connection"); virtual only. */
  readonly unplug?: (() => void) | undefined
  /** DF134: a hook applied to the virtual machine's emulator at the current time; virtual only. */
  readonly controllerSide?: ((act: (e: GrblEmulator) => void) => void) | undefined
  /**
   * DF1205: a console line is out: nothing else may send until its answer (and its motion's end)
   * is in (docs/modes/run-console.md#in-the-host).
   */
  console?: ConsoleRun | undefined
  /** DF1205: the last `$G`; undefined: a read failed, or a reset or homing since (DF1228), so the next own move or zero reads it again. */
  modes: readonly string[] | undefined
  /** DF1205: the app's own machine actions under way (the console waits for none, it refuses). */
  acting?: number
  /** gCode that restores the modal state a failed probe left (sent after `$X`/`$H`, M4). */
  restoreModes?: readonly string[] | undefined
  /**
   * RV1: the `S` (rpm) the last spindle action turned the spindle on at; cleared by `M5`, a
   * reset, an alarm and a run start (docs/modes/run-machine.md#spindle-while-jogging-rv1).
   */
  manualSpindle?: { readonly rpm: number } | undefined
  /** RV1: a spindle off is cancelling a jog: new jogs are refused until it is done. */
  spindleStopping?: boolean
  /**
   * Hardening DF243: the spindle stop override of a run's feed hold (`0x9E`): being stopped,
   * stopped, or spinning up again before motion resumes; cleared once the state leaves `Hold`.
   */
  holdSpindle?: 'stopping' | 'stopped' | 'starting' | undefined
  /** DF243: spindle stops and restores run one after the other (`0x9E` toggles). */
  holdSpindleChain?: Promise<unknown> | undefined
  /** v0.5 RV5: the virtual machine's stock (MPos) and whether it closes the probe input now. */
  virtualStock?: { readonly stock?: VirtualStock; readonly touch: boolean } | undefined
  /** v0.5 RV10: the virtual stock's surface a map probes (laid once per G54), MPos. */
  virtualSurface?: { readonly key: string; readonly z: number } | undefined
  /** v0.5 RV11: the floor main sent (docs/modes/run-surface.md#uses); applied while homed. */
  floor?: FloorSetting | undefined
  /** v0.5 RV11: the virtual machine's warped bed (laid at the first bed map point), MPos Z. */
  virtualBed?: number | undefined
  /** DF172 R2: the tool setter reference (docs/modes/run-tool-setter-outline.md#model). */
  setter?: SetterReference | undefined
  /** DF172 R2 (RQ4): the lowest setter contact of this connection (MPos Z): the seek's bound. */
  setterLowest?: number | undefined
  /** DF172 R2: the virtual setter plate (laid once per connection at its first probe), MPos. */
  virtualSetter?: { readonly spot: readonly [number, number]; readonly top: number } | undefined
  /**
   * Hardening DF227 SM3: the simulated stock the motion cuts (a virtual connection with a stock);
   * a new connection (Restart simulation, another plan) starts a new one, raw.
   */
  readonly sim?: StockSimulation | undefined
  /**
   * DF227 SM4: the laid stock's id in the tile messages (a new one per connection and preset),
   * and whether the next tile message is a full snapshot.
   */
  simTiles?: { id: number; full: boolean } | undefined
  /**
   * DF227 SM3: the run job's program traced as far as it was sent, and the last executing block,
   * for the line a finding names (the executing-line estimate, `estimateExecuting`); simulation only.
   */
  simLines?: { readonly jobId: string; readonly tracer: ProgramTracer; floor: number } | undefined
}

type VirtualStock = NonNullable<Extract<MachineAction, { kind: 'virtualStock' }>['stock']>
type ProbeRoutineAction = Extract<MachineAction, { kind: 'probeRoutine' }>

type ProbeZ = Extract<MachineAction, { kind: 'probeZ' }>
type ProbeSetterAction = Extract<MachineAction, { kind: 'probeSetter' }>
type TargetProbeAction = Extract<MachineAction, { kind: 'targetProbe' }>
type SurfacePointAction = Extract<MachineAction, { kind: 'surfacePoint' }>
type SpindleAction = Extract<MachineAction, { kind: 'spindle' }>
type OverrideAction = Extract<MachineAction, { kind: 'override' }>
type OverrideToAction = Extract<MachineAction, { kind: 'overrideTo' }>

/**
 * Between two override bytes (DF85): GRBL keeps one flag per byte kind until its main loop
 * applies it, so two equal bytes in a row could count once; a gap lets each apply on its own.
 * The read-back corrects the rest.
 */
export const OVERRIDE_BYTE_GAP_MS = 25
/** Rounds of steps and read-back for one override target. */
const OVERRIDE_ROUNDS = 3

/** Frame and Focus check (mm/min): slow enough to watch the pointer; GRBL caps it per axis. */
const LASER_AIM_FEED = 1000
const LASER_SAFETY_REFUSAL =
  'the program fires the laser: tick the laser safety list in the Run window first'

/** Feed and spindle steps → their real-time bytes; rapids by percent. */
const OVERRIDE_BYTES: Readonly<
  Record<'feed' | 'spindle', Readonly<Record<OverrideStep, RealtimeCommand>>>
> = {
  feed: {
    reset: OVERRIDE.feedReset,
    '+10': OVERRIDE.feedPlus10,
    '-10': OVERRIDE.feedMinus10,
    '+1': OVERRIDE.feedPlus1,
    '-1': OVERRIDE.feedMinus1,
  },
  spindle: {
    reset: OVERRIDE.spindleReset,
    '+10': OVERRIDE.spindlePlus10,
    '-10': OVERRIDE.spindleMinus10,
    '+1': OVERRIDE.spindlePlus1,
    '-1': OVERRIDE.spindleMinus1,
  },
}
const RAPID_BYTES: Readonly<Record<string, RealtimeCommand>> = {
  '100': OVERRIDE.rapid100,
  '50': OVERRIDE.rapid50,
  '25': OVERRIDE.rapid25,
}

/** Machine time a manual feed hold may take to report `Hold:0` (as the sender's stop, 5 s). */
const FEED_HOLD_MS = 5000

/** DF243: machine time the controller may take to report the spindle stopped or turning again. */
const HOLD_SPINDLE_REPORT_MS = 2000

const fmt = (v: number) => {
  const s = v.toFixed(3).replace(/\.?0+$/, '')
  return s === '-0' ? '0' : s
}

/** DF221: a virtual machine's time scale during Work area calibration, at most. */
const CALIBRATION_TIME_SCALE = 5

/** DF234 LZ3: machine time the controller may take to stand still before a restore. */
const HEAD_RESTORE_WAIT_MS = 5000

/** DF1660: jogs clicked on before the operator can have read that one was not confirmed (ms). */
const JOG_LOST_QUIET_MS = 1000

/** DF1205: a console line under way. */
interface ConsoleRun {
  /** It moves the machine or brings the spindle up: Stop is then a controlled stop of it. */
  motion?: 'jog' | 'feed'
  /** Stopped, or the controller was reset: the line has ended early. */
  ended?: boolean
  stopping?: Promise<AppResult<unknown>>
}

/** DF771: the actions that move the machine with the modal spindle state as it is. */
const MOVES: ReadonlySet<MachineAction['kind']> = new Set([
  'home',
  'jog',
  'laserMove',
  'workAreaCalibrate',
  'probeZ',
  'probeSetter',
  'probeRoutine',
  'targetProbe',
  'surfacePoint',
])

/** A work zero read from two reports is the same one (mm; each value is rounded to 0.001). */
const ZERO_SAME_MM = 0.01
/** A height rounded on its way through a report or a jog line. */
const HEIGHT_EPS = 0.005

/**
 * LS3: whether step `i` from `at` (MPos) leaves what Frame or Focus check may do: X and Y only at the
 * travel height or above and never on the way down; down only in place, to the travel height, the
 * last step of Focus check to the first mark's focus. `z0`: the work zero's machine Z.
 */
function belowFloor(
  { steps, floor }: Extract<MachineAction, { kind: 'laserMove' }>,
  i: number,
  at: Vec3,
  z0: number,
): boolean {
  const { to } = steps[i]!
  const travel = z0 + floor!.travelZ - HEIGHT_EPS
  const across = Math.hypot(to[0] - at[0], to[1] - at[1]) > HEIGHT_EPS
  if (across) return at[2] < travel || to[2] < Math.max(travel, at[2] - HEIGHT_EPS)
  if (to[2] >= at[2]) return false
  const last = i === steps.length - 1 ? floor!.focusZ : undefined
  return to[2] < (last === undefined ? travel : z0 + last - HEIGHT_EPS)
}

/** DF221: the machine actions that pass while Work area calibration runs. */
const DURING_CALIBRATION: ReadonlySet<MachineAction['kind']> = new Set([
  'reset',
  'jogCancel',
  'feedHold',
  'workAreaCalibrateStop',
  'workArea',
  'keptZeroLevel',
  'floor',
  'simStock',
  'simulateInput',
  'simulateLostConnection',
])

/**
 * DF1205: what passes while a console line is out: the ways to stop, hold and override, and what
 * sends nothing to the controller. They do not count as an action the console must wait for.
 */
const BESIDE_CONSOLE: ReadonlySet<MachineAction['kind']> = new Set([
  'reset',
  'jogCancel',
  'feedHold',
  'cycleStart',
  'override',
  'overrideTo',
  'workArea',
  'keptZeroLevel',
  'floor',
  'simStock',
  'virtualStock',
  'simulateInput',
  'simulateLostConnection',
])

export function runMachineHost(endpoint: Endpoint, opts: MachineHostOptions): MachineHost {
  const timers = opts.timers
  const throttleMs = opts.throttleMs ?? 100
  const post = (m: HostMessage) => endpoint.post(m)
  let log: Logger = noopLogger
  let forwarder: LogForwarder | undefined
  let conn: Connection | undefined
  /**
   * DF342: the simulated stock of a virtual connection that was lost, for the reconnect
   * (`VirtualTarget.keepSimulation`); dropped by the next connect.
   */
  let lostSim: StockSimulation | undefined
  /** DF234 LZ3: that machine's `$30`–`$32`, which its EEPROM keeps over the lost connection. */
  let lostHead: { readonly machineKey: string; readonly settings: HeadSettings } | undefined
  let connecting = false
  /** DF1514: the windows' held jogs (docs/modes/run-machine.md#a-hold-is-leased-df1514). */
  const leases = createJogLeases(timers, (lease, expired) => {
    if (expired) log.warn({ lease }, 'held jog cancelled: its window does not answer')
    else log.debug({ lease }, 'held jog ended')
    void machine({ kind: 'jogCancel', release: true })
  })
  /** DF227 SM2: the motion tap's listeners; the emulator taps only while there is one. */
  const motionListeners = new Set<MotionTap>()
  const dispatchMotion: MotionTap = (segment) => {
    const c = conn
    if (c?.sim !== undefined) simulate(c, c.sim, segment)
    for (const l of [...motionListeners]) l(segment)
  }
  /** The tap runs while anyone listens or a simulated stock is cut (DF227 SM3). */
  const tapping = (c: Connection | undefined): boolean =>
    motionListeners.size > 0 || c?.sim !== undefined
  /** Attaches the tap to the virtual machine's emulator while it is needed, else detaches it. */
  function syncMotionTap(): void {
    conn?.emulator?.setMotionTap(tapping(conn) ? dispatchMotion : undefined)
  }
  /** DF227 SM3: one executed segment cuts the simulated stock; findings name the executing line. */
  function simulate(c: Connection, sim: StockSimulation, segment: MotionSegment): void {
    const emu = c.emulator
    if (emu === undefined) return
    const wco = emu.workCoordinateOffset
    const before = sim.map.revision
    sim.segment(segment, wco, () => executingLine(c, emu, segment, wco))
    // DF227 SM4: the changed tiles go to the windows, throttled (wall time); STQ10: a tilted
    // stock's surface, at most every `SIM_MESH_MS`
    if (sim.map.revision !== before) {
      if (sim.tilted) simMeshPush.soon()
      else simTilesPush.soon()
    }
  }
  /**
   * DF227 SM3: the run's line `segment` belongs to, by the executing-line estimate (DF84) on the
   * sender's counts and the emulator's planner at the segment's end; undefined outside a run.
   */
  function executingLine(
    c: Connection,
    emu: GrblEmulator,
    segment: MotionSegment,
    wco: Vec3,
  ): number | undefined {
    const lines = c.simLines
    const sent = c.sender.sent
    const acknowledged = c.sender.acknowledged
    if (lines === undefined || c.job?.jobId !== lines.jobId) return undefined
    if (sent === undefined || acknowledged === undefined) return undefined
    const { tracer } = lines
    const traced = tracer.trace.traced
    if (traced < sent) tracer.step(sent - traced)
    const w = (p: Vec3): Vec3 => [p[0] - wco[0], p[1] - wco[1], p[2] - wco[2]]
    const e = estimateExecuting(tracer.trace, {
      acknowledged,
      sent,
      blocksFree: emu.status().plannerFree,
      capacity: PLANNER_BLOCKS,
      position: w(segment.to),
      previous: w(segment.from),
      floor: lines.floor,
    })
    if (e === undefined) return undefined
    lines.floor = Math.max(lines.floor, e.block)
    return e.line
  }
  /** DF227 SM1: a virtual connection (a simulation) is being made. */
  let connectingVirtual = false
  /**
   * DF227 SM1, the never-serial invariant (docs/modes/run-simulation.md#safety): while a simulation
   * (the virtual machine) is open or being opened, the serial port factory is never reached; a call
   * would be a bug and is refused. Every serial open and port listing goes through here.
   */
  const serial: SerialPorts | undefined = (() => {
    const ports = opts.serial
    if (ports === undefined) return undefined
    const simulating = () => connectingVirtual || conn?.target === 'virtual'
    const refused = (where: string): AppResult<never> =>
      fail('internal.unexpected', 'a simulation never opens or lists a serial port', { where })
    return {
      list: async () => (simulating() ? refused('machineHost.serial.list') : ports.list()),
      open: async (path, baud) =>
        simulating() ? refused('machineHost.serial.open') : ports.open(path, baud),
    }
  })()
  /** DF85: override targets run one after another. */
  let overrideChain: Promise<void> = Promise.resolve()

  // ── throttled pushes (wall time) ──────────────────────────────────────────────────────────

  function throttled(
    send: () => void,
    every = throttleMs,
  ): { now(): void; soon(): void; cancel(): void } {
    let last = Number.NEGATIVE_INFINITY
    let cancel: (() => void) | undefined
    const fire = () => {
      cancel?.()
      cancel = undefined
      last = timers.now()
      send()
    }
    return {
      now: fire,
      soon() {
        if (cancel !== undefined) return
        const wait = last + every - timers.now()
        if (wait <= 0) fire()
        else cancel = timers.setTimeout(fire, wait)
      },
      cancel() {
        cancel?.()
        cancel = undefined
      },
    }
  }

  let lastState = ''
  /** The last `status` posted, serialized: an unchanged report is not posted again (P7, idle cost). */
  let lastPosted: string | undefined
  const status = throttled(() => {
    const s = hostStatus()
    if (s === undefined) return
    // Polled at 5 Hz while connected (run-v0.1.md#behaviour), but an idle machine reports the
    // same thing every time: main and the windows only hear about changes (docs/research/2026-11-23-idle-cost.md).
    const key = JSON.stringify(s)
    if (key === lastPosted) return
    lastPosted = key
    post({ type: 'status', status: s })
  })
  let lastProgress: { jobId: string; done: number; total: number; label: string } | undefined
  const progress = throttled(() => {
    if (lastProgress !== undefined) post({ type: 'progress', ...lastProgress })
  })
  /** DF227 SM4: the laid stocks so far (each gets an id for the tile messages). */
  let simStocks = 0
  /**
   * DF227 SM4: the simulated stock's changed tiles, at most every `throttleMs` (10 Hz) and within
   * the byte budget per message (`SIM_TILE_BYTES_PER_S`); a snapshot sends every tile. Tiles left
   * over go in the next message (docs/modes/run-simulation.md#implementation-sm4).
   */
  const simTilesPush = throttled(() => {
    const c = conn
    const sim = c?.sim
    const tiles = c?.simTiles
    if (sim === undefined || tiles === undefined) return
    const marks = sim.toolMarks()
    // SM8: where the setup's work zero lies on the stock as it really lies
    const workZero = sim.workZero
    const header: SimTilesHeader = {
      id: tiles.id,
      nu: sim.map.nu,
      nv: sim.map.nv,
      cell: sim.cell,
      preset: sim.preset,
      stock: { ...sim.setup.stock },
      pose: sim.pose(),
      fromBelow: sim.fromBelow,
      ...(workZero === undefined ? {} : { workZero: [workZero[0], workZero[1], workZero[2]] }),
      ...(sim.zeroOn === undefined ? {} : { zeroOn: sim.zeroOn }),
      // DF227 SM8: the Simulation tab's practice errors and start state
      ...(sim.practice ? { practice: true as const } : {}),
      ...(sim.asCut ? { asCut: true as const } : {}),
      // DF227 SM7: the Tool colours' legend and the Deviation colours' design
      ...(marks.length === 0 ? {} : { tools: marks }),
      ...(sim.planId === undefined ? {} : { planId: sim.planId }),
    }
    const full = tiles.full
    tiles.full = false
    if (sim.tilted) {
      // STQ10: a tilted stock is drawn as the truth's surface, not as tiles
      postSimMesh(sim, { ...header, tilted: true })
      return
    }
    const m = takeTiles(sim.map, header, full, (SIM_TILE_BYTES_PER_S * throttleMs) / 1000)
    if (m === undefined) return
    post({ type: 'simTiles', tiles: m })
    // tiles still owed: another message after the interval
    if (sim.map.hasDirtyTiles()) simTilesPush.soon()
  })
  /**
   * STQ10: a tilted stock's surface (`StockSimulation.mesh`, the truth at the display cell) in a
   * tile message without tiles; meshing takes tens of ms, so at most every `SIM_MESH_MS`.
   */
  function postSimMesh(sim: StockSimulation, header: SimTilesHeader): void {
    const mesh = sim.mesh()
    if (mesh === undefined) return
    post({
      type: 'simTiles',
      tiles: { header, revision: sim.map.revision, full: true, tiles: [], mesh },
    })
  }
  const simMeshPush = throttled(() => {
    const c = conn
    if (c?.sim === undefined || !c.sim.tilted) return
    c.simTiles = { id: c.simTiles?.id ?? ++simStocks, full: true }
    simTilesPush.now()
  }, SIM_MESH_MS)
  /** DF227 SM4: the next tile message is a full snapshot (laid, reset, re-gridded, asked for). */
  function simSnapshot(c: Connection): void {
    if (c.sim === undefined) return
    c.simTiles = { id: c.simTiles?.id ?? ++simStocks, full: true }
    simTilesPush.soon()
  }

  function hostStatus(): HostStatus | undefined {
    if (conn === undefined) return undefined
    const s = conn.sender.status
    const job = conn.job
    const wait = conn.sender.wait
    const holdBy = conn.sender.holdBy
    const misses = missesAtWait(conn)
    return {
      state: s?.state ?? 'Unknown',
      ...(holdBy === undefined ? {} : { holdBy }),
      homed: conn.homed,
      mpos: s?.mpos ?? [0, 0, 0],
      wpos: s?.wpos ?? [0, 0, 0],
      workZero: conn.workZero,
      feed: s?.feed ?? 0,
      spindle: s?.spindle ?? 0,
      ...(s?.spindleDirection === undefined ? {} : { spindleDirection: s.spindleDirection }),
      ...(conn.manualSpindle === undefined ? {} : { manualSpindle: conn.manualSpindle }),
      ...(conn.holdSpindle === 'stopped' || conn.holdSpindle === 'starting'
        ? { holdSpindle: conn.holdSpindle }
        : {}),
      ...(s?.buffer === undefined ? {} : { buffer: s.buffer }),
      ...(s?.overrides === undefined ? {} : { overrides: s.overrides }),
      ...(conn.alarm === undefined ? {} : { alarm: conn.alarm }),
      ...(conn.positionUnverified === true ? { positionUnverified: true as const } : {}),
      ...(conn.sender.workOffset === undefined ? {} : { workOffset: conn.sender.workOffset }),
      ...(conn.console?.motion === undefined ? {} : { console: true as const }),
      ...(leftOf(conn.modes ?? []).length === 0 ? {} : { leftModes: leftOf(conn.modes ?? []) }),
      ...(conn.workZeroSet === true && !conn.homed ? { workZeroSet: true as const } : {}),
      ...(conn.singleAxis === true ? { singleAxisHoming: true as const } : {}),
      ...(conn.homedAxes === undefined || conn.homedAxes.length === 0
        ? {}
        : { homedAxes: [...conn.homedAxes] }),
      ...(s?.pins === undefined ? {} : { pins: s.pins }),
      ...(conn.switchEnds === undefined ? {} : { switchEnds: conn.switchEnds }),
      ...(conn.laserMode ? { laserMode: true as const } : {}),
      ...(conn.lastMessage === undefined ? {} : { lastMessage: conn.lastMessage }),
      ...(conn.envelope === undefined
        ? {}
        : {
            envelope: {
              travel: conn.envelope.travel,
              homingMask: conn.envelope.homingMask,
              pullOff: conn.envelope.pullOff,
              softLimits: conn.envelope.softLimits,
              ...(conn.envelope.forcedOrigin === true ? { forcedOrigin: true as const } : {}),
              ...(areaOf(conn) === undefined ? {} : { workArea: areaOf(conn)! }),
            },
          }),
      timeScale: conn.clock.scale,
      ...(conn.calibrating === undefined
        ? {}
        : {
            calibration: {
              step: conn.calibrating.step,
              ...(conn.calibrating.axis === undefined ? {} : { axis: conn.calibrating.axis }),
            },
          }),
      ...(conn.settingsRestored === undefined
        ? {}
        : { settingsRestored: [...conn.settingsRestored] }),
      ...(conn.headRestored === undefined ? {} : { headRestored: [...conn.headRestored] }),
      ...(conn.settingsWrites === undefined ? {} : { settingsWrites: conn.settingsWrites }),
      ...levelStatus(conn, s),
      ...(conn.setter === undefined ? {} : { toolSetter: setterStatus(conn, conn.setter) }),
      ...(conn.sim === undefined ? {} : { simulation: conn.sim.summary() }),
      // DF1731: no job while its start is still checked: nothing of it runs yet
      ...(job?.streaming !== true
        ? {}
        : {
            job: {
              jobId: job.jobId,
              phase: job.phase,
              line: conn.sender.line ?? 0,
              ...(conn.sender.sent === undefined ? {} : { sent: conn.sender.sent }),
              ...(conn.ackedAtReport === undefined ? {} : { ackedAtReport: conn.ackedAtReport }),
              ...(s?.line === undefined ? {} : { reportedLine: s.line }),
              ...(job.toolChange === undefined ? {} : { toolChange: job.toolChange }),
              ...headChangeStatus(job),
              ...(job.phase === 'programPause' && wait !== undefined && 'pause' in wait
                ? { pause: wait.pause }
                : {}),
              ...(misses.length === 0 ? {} : { zeroMisses: misses }),
              ...zeroAtWait(conn),
              elapsedSeconds: (conn.clock.now() - job.startedAt) / 1000,
            },
          }),
    }
  }

  /**
   * DF1216: what the program does not reach from the tool change it waits at, at the live zero
   * (docs/modes/run.md#the-travel-after-a-tool-change-df1216).
   */
  function missesAtWait(c: Connection): ZeroMiss[] {
    const mpos = c.sender.status?.mpos
    if (c.job?.phase !== 'toolChange' || c.envelope === undefined || mpos === undefined) return []
    return zeroMisses(c.job.travel, c.sender.line ?? 0, {
      ...travelFrame(c.envelope),
      workZero: c.workZero,
      mpos,
      workArea: areaOf(c),
    })
  }

  /**
   * UXR4: a tool change begins: Z is not set for its tool until it is set again. The same wait seen
   * again (a pause in it) keeps its answer.
   */
  function changeBegins(c: Connection, job: Job, tc: ToolChangeInfo): void {
    const line = c.sender.line ?? 0
    const key = `${tc.n}:${line}`
    const was = job.change
    if (was?.key === key) return
    let last: ToolChangeInfo | undefined
    let at = line
    while (last === undefined && --at > 0) last = toolChangeOnLine(job.lines, at)
    const first = was === undefined && last === undefined
    job.change = {
      key,
      unset: first ? 'start' : 'tool',
      needed: neededZero(job.lines, line, job.level),
      ...(first ? zeroAtStart(c, job) : {}),
      // a zero only said to be right is no measure of the next one
      ...(last?.stickout === undefined || was?.unset !== undefined
        ? {}
        : {
            before: {
              key: zeroKeyOf(c.workZero[2], zeroLevelAt(job, at)),
              stickout: last.stickout,
              name: last.name,
            },
          }),
    }
  }

  /** DF1633: what a zero set at a run's first wait is measured against: the one it began with. */
  function zeroAtStart(c: Connection, job: Job): Pick<NonNullable<Job['change']>, 'before'> {
    const { name, stickout } = job.zeroFrom ?? {}
    if (name === undefined || stickout === undefined) return {}
    if (levelStatus(c, c.sender.status).zeroLevelUnknown === true) return {}
    return { before: { key: zeroKeyOf(c.workZero[2], c.zeroLevel), stickout, name } }
  }

  /**
   * The virtual machine without practice errors: every tool reaches as far as the last one,
   * whatever its stickout, so the last zero holds.
   */
  const exactOperator = (c: Connection): boolean =>
    c.target === 'virtual' && c.sim?.practice !== true

  /** DF1558: DFYOM set G54 Z on the surface at `level` (mm, setup frame, ≤ 0; 0: the stock top). */
  function setLevel(c: Connection, level: number): void {
    putLevel(c, level)
    c.zWritten = true
  }

  /** Z0 is on the surface at `level`, the waiting tool's when it is that one's. */
  function putLevel(c: Connection, level: number): void {
    c.zeroLevel = level
    c.zeroSurface = level === 0 ? undefined : c.job?.toolChange?.surface
    c.zeroLevelUnknown = false
  }

  /**
   * DF1558: the zero's level for the status. Between two `$#` a report's offset tells of a G54 Z
   * set outside DFYOM (without a `G92` or tool length, which it includes too).
   */
  function levelStatus(
    c: Connection,
    s: SenderStatus | undefined,
  ): Pick<HostStatus, 'zeroLevel' | 'zeroSurface' | 'zeroLevelUnknown'> {
    const moved =
      s !== undefined &&
      c.zeroLevel !== 0 &&
      c.zWritten !== true &&
      c.sender.offsetKnown &&
      c.sender.workOffset === undefined &&
      Math.abs(s.wco[2] - c.workZero[2]) > WCO_SAME_MM
    if (c.zeroLevelUnknown === true || moved) return { zeroLevelUnknown: true }
    if (c.zeroLevel === 0) return {}
    const { zeroLevel, zeroSurface } = c
    return { zeroLevel, ...(zeroSurface === undefined ? {} : { zeroSurface }) }
  }

  /** UXR4: Z was set, by DFYOM or outside it: the wait's tool has its own zero. */
  function zeroSet(c: Connection): void {
    if (c.job?.phase === 'toolChange' && c.job.change !== undefined) c.job.change.unset = undefined
  }

  /**
   * UXR4, DF1217: whether Z is still to be set for the tool waited for, else how far the zero lies
   * from the last tool's plus the difference of the two stickouts
   * (docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4).
   */
  function zeroAtWait(c: Connection): {
    zUnset?: ZUnset
    zeroOff?: ZeroOff
    zeroOther?: ZeroOther
    zeroTool?: ZeroTool
  } {
    const { job } = c
    if (job?.phase !== 'toolChange' || job.change === undefined) return {}
    const { unset, before } = job.change
    if (unset !== undefined) {
      const other = otherAtWait(c)
      const tool = otherToolAtWait(c)
      return {
        zUnset: unset,
        ...(other === undefined ? {} : { zeroOther: other }),
        ...(tool === undefined ? {} : { zeroTool: tool }),
      }
    }
    const stickout = job.toolChange?.stickout
    if (before === undefined || stickout === undefined || exactOperator(c)) return {}
    const now = zeroKeyOf(c.workZero[2], c.zeroLevel)
    const by = now - before.key - (stickout - before.stickout)
    return Math.abs(by) > ZERO_OFF_MM ? { zeroOff: { by, than: before.name } } : {}
  }

  /** DF1570: at a wait: the live zero is on another surface than its tool needs. */
  const otherAtWait = (c: Connection): ZeroOther | undefined =>
    c.job?.change === undefined || exactOperator(c)
      ? undefined
      : zeroOther(c.job.change.needed, levelStatus(c, c.sender.status))

  /** DF1628: at a run's first tool, with the zero from before the start: another tool set it. */
  const otherToolAtWait = (c: Connection): ZeroTool | undefined =>
    c.job?.change?.unset !== 'start' || exactOperator(c) ? undefined : c.job.zeroTool

  /** DF234 LZ3: the head change the run waits at, for the dialog. */
  function headChangeStatus(job: Job): Pick<NonNullable<HostStatus['job']>, 'headChange'> {
    const { headWait: w, headStage: stage, laser } = job
    if (job.phase !== 'headChange' || w === undefined || stage === undefined) return {}
    const to = w.to === 'laser' ? laser?.settings : job.headLines
    return {
      headChange: {
        ...w,
        stage,
        powerCheck: laser?.powerCheck !== false,
        settings: to === undefined ? [] : headSettingLines(to),
        ...(stage === 'laser' ? { steps: laserStepsOf(job) } : {}),
      },
    }
  }

  /** DF1226: a head change waits for the operator: no switch and no laser step under way. */
  const headWaits = (job: Job | undefined): boolean =>
    job?.phase === 'headChange' &&
    job.headStage !== undefined &&
    job.headStage !== 'switching' &&
    job.laserStep === undefined

  /**
   * DF1230: at a head change nothing of the run turns the output on but a test fire. A report with
   * `S` while none runs (a pendant, another sender) means a beam nobody asked for, in spindle mode
   * too where the laser shares the spindle's signal: the controlled stop, whose reset turns it off.
   * A shot counts until a report requested after its `M5` (`testFire`), so none of its own trips it.
   * Doc: docs/modes/run-laser.md#the-watch
   */
  function watchOutput(c: Connection, s: number): void {
    const job = c.job
    if (!(s > 0) || job === undefined || job.phase !== 'headChange') return
    if (job.headStage === 'switching' || job.laserStep === 'testFire') return
    log.error({ s, stage: job.headStage }, 'the output is on while the run waits')
    void c.sender.failRun(outputOn(s))
  }

  const outputOn = (s: number): AppError =>
    new AppError('run.state', `the controller reported the output on (S${fmt(s)}) between shots`, {
      where: 'machineHost.watchOutput',
      data: { state: conn === undefined ? 'Unknown' : machineState(conn), spindle: s },
      issues: [{ path: [], rule: 'laserWatch', message: 'something else turned it on' }],
    })

  /** The laser stretch of the head change waited at. */
  const stretchOf = (job: Job): LaserStretch | undefined =>
    job.stretches.find((s) => s.n === job.headWait?.n && s.from === job.headWait.line)

  /** What the stretch says enough for (docs/modes/run-laser.md#laser-steps). */
  function laserStepsOf(job: Job) {
    const s = stretchOf(job)
    return {
      frame: s?.rect !== undefined,
      focus: s?.rect !== undefined && s.focusZ !== undefined,
      testFire: s?.first !== undefined || firesByHand(job.laserTest),
      ...(job.laserTest === undefined ? {} : { test: job.laserTest }),
      ...(s?.planned === undefined ? {} : { planned: s.planned }),
      ...(job.laserStep === undefined ? {} : { running: job.laserStep }),
      ...(job.focusShift === undefined ? {} : { focusShift: job.focusShift }),
    }
  }

  // ── requests ──────────────────────────────────────────────────────────────────────────────

  const reply = (requestId: string, result: AppResult<unknown>) =>
    post({ type: 'reply', requestId, result: toWire(result) })

  function stateError(message: string, state: string): AppResult<never> {
    return fail('run.state', message, { where: 'machineHost', data: { state } })
  }

  function notConnected(): AppResult<never> {
    return fail('run.notConnected', 'no machine connection', { where: 'machineHost' })
  }

  async function connect(target: ConnectTarget): Promise<AppResult<ConnectedInfo>> {
    if (conn !== undefined || connecting)
      return fail('run.busy', 'already connected', { where: 'machineHost.connect' })
    return target.kind === 'serial' ? connectSerial(target) : connectVirtual(target)
  }

  /** A real controller on a serial port (docs/modes/run-machine.md#connect). */
  async function connectSerial(target: SerialTarget): Promise<AppResult<ConnectedInfo>> {
    const where = 'machineHost.connect'
    if (serial === undefined)
      return fail('machine.connection', 'serial ports are not available here', { where })
    connecting = true
    const opened = await serial.open(target.path, target.baud)
    if (opened.isErr()) {
      connecting = false
      return Err(opened.unwrapErr().withContext(where, { path: target.path }))
    }
    const transport = opened.unwrap()
    // a real controller runs in real time (decision 3 is virtual-only)
    const clock = new ScaledClock(timers, { scale: 1 })
    const sender = new GrblSender(transport, clock, {
      timers,
      log,
      bannerTimeoutMs: SERIAL_BANNER_MS,
    })
    clock.setBusy(() => sender.needsStatus)
    const port = { path: target.path, baud: target.baud }
    // never assumed homed: GRBL with $22=1 starts locked, and the position is unknown
    return finishConnect(target, clock, sender, transport, false, port)
  }

  async function connectVirtual(target: VirtualTarget): Promise<AppResult<ConnectedInfo>> {
    connectingVirtual = true
    try {
      return await openVirtual(target)
    } finally {
      connectingVirtual = false
    }
  }

  async function openVirtual(target: VirtualTarget): Promise<AppResult<ConnectedInfo>> {
    // DF134: hard limits on ($21=1) as on a router's controller, so a simulated limit switch alarms
    const settings: Record<number, number> = { 21: 1 }
    for (const [k, v] of Object.entries(target.settings)) settings[Number(k)] = v
    if (lostHead?.machineKey === target.machineKey)
      for (const [k, v] of Object.entries(lostHead.settings)) settings[Number(k)] = v
    lostHead = undefined
    const created = GrblEmulator.create({
      settings,
      homing: target.homing,
      trace: false,
      ...(target.position === undefined ? {} : { position: target.position }),
      ...(target.workZero === undefined ? {} : { workOffset: target.workZero }),
      ...(target.build === undefined ? {} : { build: target.build }),
      ...(target.homingScatter === undefined
        ? {}
        : {
            homingScatter: target.homingScatter,
            ...(target.homingScatter.seed === undefined
              ? {}
              : { homingSeed: target.homingScatter.seed }),
          }),
    })
    if (created.isErr()) return Err(created.unwrapErr().withContext('machineHost.connect'))
    const emu = created.unwrap()
    // DF221: the stop switches (docs/modes/run.md#work-area-calibration-df221)
    const switches = target.limitSwitches
    if (switches === 'travelEnds') {
      const frame = envelopeOf(
        Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, v])),
        target.build,
      )
      if (frame !== undefined) emu.setLimitSwitches(virtualLimitSwitches(frame))
    } else if (switches !== undefined) emu.setLimitSwitches(switches)
    connecting = true
    const clock = new ScaledClock(timers, { scale: target.timeScale })
    const transport = new VirtualGrblTransport(emu, clock)
    const sender = new GrblSender(transport, clock, { timers, log })
    clock.setBusy(() => emu.nextEventAt() !== undefined || sender.needsStatus)
    const c = await finishConnect(
      target,
      clock,
      sender,
      transport,
      !target.homing,
      undefined,
      emu,
      () => transport.unplug('simulated'),
      (act) => transport.controllerSide(act),
    )
    if (c.isErr() || target.prepare === undefined || conn === undefined) return c
    const prepared = await prepare(conn, target.prepare.workZero)
    if (prepared.isErr()) return Err(prepared.unwrapErr())
    status.now()
    return Ok({ ...c.unwrap(), workZero: conn.workZero, homed: conn.homed })
  }

  /** The handshake and the connection's bookkeeping, for every target. */
  async function finishConnect(
    target: ConnectTarget,
    clock: ScaledClock,
    sender: GrblSender,
    transport: ControllerTransport,
    homed: boolean,
    port: { path: string; baud: number } | undefined,
    emulator?: GrblEmulator,
    unplug?: () => void,
    controllerSide?: (act: (e: GrblEmulator) => void) => void,
  ): Promise<AppResult<ConnectedInfo>> {
    const info = await sender.connect()
    connecting = false
    if (info.isErr()) {
      clock.dispose()
      if (target.kind === 'serial') await transport.close()
      return Err(info.unwrapErr())
    }
    const c: Connection = {
      target: target.kind,
      ...(port === undefined ? {} : { port }),
      machineKey: target.machineKey,
      clock,
      sender,
      homed,
      workZero: info.unwrap().workZero,
      zeroLevel: 0,
      modes: info.unwrap().modes,
      envelope: envelopeOf(info.unwrap().settings, info.unwrap().build),
      settings: { ...info.unwrap().settings },
      ...(info.unwrap().build === undefined ? {} : { build: info.unwrap().build }),
      ...(hasBuildOption(info.unwrap().build, 'H') ? { singleAxis: true } : {}),
      laserMode: isLaserMode(info.unwrap().settings),
      emulator,
      inches: info.unwrap().settings['13'] === 1,
      unplug,
      controllerSide,
      ...(target.kind === 'virtual' && target.simulation !== undefined
        ? {
            // DF342: a reconnect after a lost connection finds the stock as the loss left it
            sim:
              target.keepSimulation === true && lostSim !== undefined
                ? lostSim
                : new StockSimulation(target.simulation),
          }
        : {}),
    }
    lostSim = undefined
    conn = c
    lastPosted = undefined
    syncMotionTap()
    syncToolLength(c)
    // DF227 SM4: the laid stock goes to the windows at once, raw
    if (c.sim !== undefined) {
      c.simTiles = { id: ++simStocks, full: true }
      simTilesPush.soon()
    }
    sender.onStatus((s) => {
      // DF227 SM2: the running part of a long block, so the simulated stock follows it live
      if (tapping(c)) c.emulator?.flushMotion()
      // DF84: the report's `Bf` and position belong to the lines acknowledged so far
      c.ackedAtReport = sender.acknowledged
      noteSwitchEnds(c, s)
      watchOutput(c, s.spindle)
      // DF243: out of the hold (resumed, the machine's cycle-start button, a door, a reset, an
      // alarm) GRBL has restored or dropped the spindle stop override
      if (c.holdSpindle !== undefined && !s.state.startsWith('Hold')) c.holdSpindle = undefined
      if (s.state !== lastState) {
        lastState = s.state
        status.now()
      } else status.soon()
    })
    sender.onEvent((e) => onSenderEvent(c, e))
    // DF1205: the app's own lines, for the Console's "Show all" (the console's own are answered)
    sender.onCommand((line, replies) => {
      if (c.console === undefined)
        post({
          type: 'line',
          line: { line, replies: replies.slice(0, 100).map((r) => r.slice(0, 500)) },
        })
    })
    log.info(
      {
        target: target.kind,
        version: info.unwrap().version,
        timeScale: clock.scale,
        ...(port === undefined ? {} : { path: port.path, baud: port.baud }),
      },
      'connected',
    )
    status.now()
    return Ok({
      ...info.unwrap(),
      target: target.kind,
      ...(port === undefined ? {} : { port }),
      workZero: c.workZero,
      homed: c.homed,
    })
  }

  /** Decision 7: home at `max` speed, then G54 at the given MPos. */
  async function prepare(c: Connection, workZero: Vec3): Promise<AppResult<void>> {
    const dark = await laserDark(c)
    if (dark.isErr()) return dark
    if (!c.homed) {
      const scale = c.clock.scale
      c.clock.setScale('max')
      const homed = await home(c)
      c.clock.setScale(scale)
      if (homed.isErr()) return homed
    }
    const set = await c.sender.command(
      `G21 G10 L2 P1 X${fmt(workZero[0])} Y${fmt(workZero[1])} Z${fmt(workZero[2])}`,
    )
    if (set.isErr()) return Err(set.unwrapErr())
    setLevel(c, 0)
    return (await readWorkZero(c)).map(() => undefined)
  }

  async function readWorkZero(c: Connection): Promise<AppResult<Vec3>> {
    const r = await c.sender.readWorkZero()
    if (r.isOk()) {
      if (Math.abs(r.unwrap()[2] - c.workZero[2]) > ZERO_KEPT_MM) {
        zeroSet(c)
        // DF1558: a pendant or another sender set it, on whatever surface
        if (c.zWritten !== true && c.zeroLevel !== 0) {
          c.zeroLevel = 0
          c.zeroLevelUnknown = true
        }
      }
      c.zWritten = false
      if (zeroMoved(r.unwrap(), c.workZero, ['x', 'y']) !== undefined) c.sender.zeroMoved()
      c.workZero = r.unwrap()
      log.debug({ workZero: c.workZero }, 'work zero')
      // the reply should find main's mirror current
      await c.sender.freshStatus()
      status.now()
    }
    return r
  }

  /**
   * DF1205: refuses while a `G92` or tool length offset is active, on a `$#` read now
   * (docs/modes/run-machine.md#leftover-offsets-df1205). `then` runs otherwise.
   */
  async function withoutWorkOffset(
    c: Connection,
    where: string,
    then: () => Promise<AppResult<unknown>>,
  ): Promise<AppResult<unknown>> {
    const wz = await readWorkZero(c)
    if (wz.isErr()) return Err(wz.unwrapErr().withContext(where))
    const none = noWorkOffset(c.sender.workOffset, machineState(c), where)
    return none.isErr() ? none : then()
  }

  /** DF1205: `$G`; a failed read leaves the modes unknown. */
  async function readModes(c: Connection): Promise<AppResult<readonly string[]>> {
    const r = await c.sender.readModes()
    c.modes = r.isOk() && r.unwrap().length > 0 ? r.unwrap() : undefined
    if (r.isErr()) return Err(r.unwrapErr())
    return c.modes === undefined
      ? fail('machine.connection', 'the controller did not say its modes ($G)', {
          where: 'machineHost.readModes',
        })
      : Ok(c.modes)
  }

  /** DF1205: modes a console line left, or not known. */
  const modesLeft = (c: Connection): boolean =>
    c.modes === undefined || modesLine(c.modes) !== undefined

  /**
   * DF1205: the program's modes back (never a motion), then read again. Only in Idle: elsewhere
   * GRBL takes no such line, and what runs there states its own modes. Not once `stopped`.
   */
  async function modesBack(
    c: Connection,
    stopped: () => boolean = () => false,
  ): Promise<AppResult<void>> {
    const where = 'machineHost.modesBack'
    const job = c.job
    if (!modesLeft(c) || machineState(c) !== 'Idle') return Ok(undefined)
    if (c.modes === undefined) {
      const read = await readModes(c)
      if (read.isErr()) return Err(read.unwrapErr().withContext(where))
    }
    const line = modesLine(c.modes ?? [])
    if (line === undefined) return Ok(undefined)
    const began = runBegan(c, job)
    if (began !== undefined) return began
    // DF1731: a start stopped while `$G` was read sends no mode line either
    if (stopped()) return fail('op.aborted', 'stopped before the modes were put back', { where })
    const r = await c.sender.command(line)
    if (r.isErr()) return Err(r.unwrapErr().withContext(where, { line }))
    const now = await readModes(c)
    if (now.isErr()) return Err(now.unwrapErr().withContext(where))
    if (modesLeft(c))
      return fail('run.state', 'the controller kept modes DFYOM does not run in', {
        where,
        data: { state: machineState(c), modes: [...now.unwrap()] },
        issues: [{ path: [], rule: 'modesKept', message: 'reset the controller' }],
      })
    log.info({ line }, 'modes put back')
    // the position display was another work system's
    return (await readWorkZero(c)).map(() => undefined)
  }

  /** DF1228: `modesBack` on a `$G` read now: a pendant may have set others since the last one. */
  function modesNow(c: Connection, stopped?: () => boolean): Promise<AppResult<void>> {
    c.modes = undefined
    return modesBack(c, stopped)
  }

  /**
   * DF1228: after `$H` and a reset: the zero, and the modes GRBL's start-up lines (`$N0`, `$N1`)
   * set just then put back, so the position shown is G54's again. Bookkeeping: what fails here is
   * read again by the next own action. Doc: docs/modes/run-console.md#leftovers
   */
  async function zeroAndModes(c: Connection): Promise<AppResult<unknown>> {
    const read = await readWorkZero(c)
    if (read.isErr() || conn !== c || c.job !== undefined || c.console !== undefined) return read
    const modes = await modesBack(c)
    if (modes.isErr())
      log.warn({ err: modes.unwrapErr().toJSON() }, 'the modes are not read or not put back')
    return read
  }

  /** A probe: its own refusals first (a run, not Idle), then a leftover offset. */
  async function probe(
    c: Connection,
    jobBusy: boolean,
    then: () => Promise<AppResult<unknown>>,
  ): Promise<AppResult<unknown>> {
    if (jobBusy || machineState(c) !== 'Idle') return then()
    if (c.job === undefined) {
      const modes = await modesNow(c)
      if (modes.isErr()) return Err(modes.unwrapErr().withContext('machineHost.probe'))
    }
    return withoutWorkOffset(c, 'machineHost.probe', then)
  }

  /**
   * A run that took the machine since `job` was looked at: its checks read the work zero once, so
   * nothing may change it after that. Asked right before a line goes out, with no await between.
   */
  const runBegan = (c: Connection, job: Job | undefined): AppResult<never> | undefined =>
    c.job === job
      ? undefined
      : fail('run.busy', 'a run has started meanwhile', { where: 'machineHost.machine' })

  /** DF1205: `G92.1` and `G49` for the active ones, then read back. */
  async function clearWorkOffset(c: Connection): Promise<AppResult<unknown>> {
    const where = 'machineHost.clearWorkOffset'
    const job = c.job
    await c.sender.freshStatus()
    const state = machineState(c)
    if (state !== 'Idle') return stateError(`cannot clear an offset in state ${state}`, state)
    // DF1205: Restore puts the modes back too; at a tool change they are the program's
    if (c.job === undefined) {
      const modes = await modesBack(c)
      if (modes.isErr()) return Err(modes.unwrapErr().withContext(where))
      if (leftoverCoolant(c.modes ?? []).length > 0) {
        const off = await c.sender.command('M9')
        if (off.isErr()) return Err(off.unwrapErr().withContext(where, { line: 'M9' }))
        const now = await readModes(c)
        if (now.isErr()) return Err(now.unwrapErr().withContext(where))
      }
    }
    const read = await readWorkZero(c)
    if (read.isErr()) return Err(read.unwrapErr().withContext(where))
    const active = c.sender.workOffset
    if (active === undefined) return Ok(undefined)
    for (const line of clearLines(active)) {
      const began = runBegan(c, job)
      if (began !== undefined) return began
      // the program went on meanwhile: nothing is sent into it
      if (job !== undefined && c.sender.wait === undefined)
        return stateError('cannot clear an offset during a run', machineState(c))
      const r = await c.sender.command(line)
      if (r.isErr()) return Err(r.unwrapErr().withContext(where, { line }))
    }
    log.info({ cleared: active }, 'leftover offsets cleared')
    return withoutWorkOffset(c, where, () => Promise.resolve(Ok(undefined)))
  }

  /**
   * `$H`; homed on its `ok`, posted at once (DF87). Reading G54 afterwards is bookkeeping: a
   * failure there is logged and does not undo the homing, unless the controller restarted or the
   * connection ended meanwhile (then homed is false or the connection gone, and the error says so).
   * A banner right after `$H` (a GRBL fork that prints it at the end of the cycle) drops the
   * bookkeeping command in flight: once the sender has checked the state, it is sent again while
   * still homed (DF87 follow-up, docs/modes/run-machine.md#homing-on-a-real-controller).
   */
  async function home(c: Connection): Promise<AppResult<void>> {
    c.jogEnd = undefined
    const resets = c.positionResets ?? 0
    const r = await c.sender.command('$H')
    if (r.isErr()) {
      log.warn({ err: r.unwrapErr().toJSON() }, 'homing failed')
      return Err(r.unwrapErr())
    }
    // a banner at the end of `$H` already checked and found Alarm: the homing did not hold
    if ((c.positionResets ?? 0) !== resets) return lostAfterHoming()
    c.homed = true
    c.positionUnverified = false
    c.workZeroSet = false
    c.homedAxes = undefined
    c.alarm = undefined
    log.info('homing done')
    status.now()
    const restored = await againAfterBanner(c, () => restoreModes(c))
    if (restored.isErr()) return restored
    // DF1228: GRBL has run its start-up lines
    c.modes = undefined
    const read = await againAfterBanner(c, () => zeroAndModes(c))
    if (read.isErr()) {
      log.warn({ err: read.unwrapErr().toJSON() }, 'work zero not read after homing')
      if (!c.homed || conn !== c) return Err(read.unwrapErr())
    }
    // a banner meanwhile followed by Alarm: the homing did not hold
    await c.sender.bannerChecked()
    if (!c.homed && conn === c) return lostAfterHoming()
    return Ok(undefined)
  }

  /**
   * DF173 G6: `$HX`, `$HY` or `$HZ` (docs/modes/run-machine.md#homing-one-axis-df173-g6): the axis
   * joins `homedAxes`; once all three are (and, after a hard limit, re-homed), the machine counts
   * as homed, as after `$H` (the work zero read again). Not homed until then: runs need all three.
   */
  async function homeAxis(c: Connection, axis: 'X' | 'Y' | 'Z'): Promise<AppResult<void>> {
    c.jogEnd = undefined
    const resets = c.positionResets ?? 0
    const r = await c.sender.command(`$H${axis}`)
    if (r.isErr()) {
      log.warn({ axis, err: r.unwrapErr().toJSON() }, 'homing one axis failed')
      return Err(r.unwrapErr())
    }
    if ((c.positionResets ?? 0) !== resets) return lostAfterHoming()
    c.alarm = undefined
    const axes = new Set(c.homedAxes ?? [])
    axes.add(axis)
    log.info({ axis, axes: [...axes] }, 'homed one axis')
    if (axes.size < 3 || (c.homed && c.positionUnverified !== true)) {
      c.homedAxes = c.homed && c.positionUnverified !== true ? undefined : [...axes].sort()
      // the last report is from the cycle (Home, mid pull-off): the reply and the next action
      // (`$HY` right after `$HX`) see the report asked for after the `ok`, as after `$H`
      // (readWorkZero), not a stale Home that refuses it (flaky DF173 G6 test under load)
      await c.sender.freshStatus()
      status.now()
      return Ok(undefined)
    }
    c.homed = true
    c.positionUnverified = false
    c.workZeroSet = false
    c.homedAxes = undefined
    status.now()
    const restored = await againAfterBanner(c, () => restoreModes(c))
    if (restored.isErr()) return restored
    // DF1228: GRBL has run its start-up lines
    c.modes = undefined
    const read = await againAfterBanner(c, () => zeroAndModes(c))
    if (read.isErr())
      log.warn({ err: read.unwrapErr().toJSON() }, 'work zero not read after homing')
    return Ok(undefined)
  }

  function lostAfterHoming(): AppResult<never> {
    log.warn('the controller restarted after homing: position lost')
    return fail('machine.reset', 'the controller restarted by itself after homing', {
      where: 'machineHost.home',
    })
  }

  /** `f` again once if it failed on a banner we did not cause and the position was kept. */
  async function againAfterBanner<T>(
    c: Connection,
    f: () => Promise<AppResult<T>>,
  ): Promise<AppResult<T>> {
    const r = await f()
    if (r.isOk() || r.unwrapErr().code !== 'machine.reset' || conn !== c) return r
    await c.sender.bannerChecked()
    if (!c.homed || conn !== c) return r
    log.info('command sent again after a banner (position kept)')
    return f()
  }

  const machineState = (c: Connection) => c.sender.status?.state ?? 'Unknown'

  /**
   * DF173 G4/G8: a limit switch seen pressed for the first time gets the end of its axis it is at,
   * from the evidence then (`pressedEnd`: homed near a travel end, else the jog that ran onto it:
   * the hard limit's jog, or a jog sent within `JOG_ALARM_WINDOW_MS` or still running); a released
   * switch forgets it. The machine may have switches at both ends of an axis on one pin.
   */
  function noteSwitchEnds(
    c: Connection,
    s: { pins?: string | undefined; mpos: Vec3; state: string },
  ): void {
    const pressed = limitSwitches(s.pins)
    const before = c.switchEnds ?? {}
    const seen = c.pressedBefore ?? []
    c.pressedBefore = pressed.length === 0 ? undefined : pressed
    if (pressed.length === 0 && c.switchEnds === undefined) return
    const last = c.lastJog
    const moving =
      c.alarm?.jog ??
      (last !== undefined &&
      (s.state.startsWith('Jog') || timers.now() - last.at <= JOG_ALARM_WINDOW_MS)
        ? (runningJog(c.jogQueue ?? [], s.mpos) ?? last.dir)
        : undefined)
    const next: Partial<Record<'X' | 'Y' | 'Z', AxisEnd>> = {}
    for (const a of pressed) {
      // decided once, as it closes: a later jog off it says nothing about its end
      const end = seen.includes(a)
        ? before[a]
        : pressedEnd('XYZ'.indexOf(a) as 0 | 1 | 2, {
            homed: c.homed,
            mpos: s.mpos,
            frame: c.envelope,
            moving,
          })
      if (end !== undefined) next[a] = end
    }
    c.switchEnds = Object.keys(next).length === 0 ? undefined : next
  }

  /** ALARM:1/2 not yet followed by a reset: GRBL answers nothing (docs/modes/run-v0.1.md). */
  const inCriticalAlarm = (c: Connection) =>
    c.alarm !== undefined && (c.alarm.code === 1 || c.alarm.code === 2) && c.alarm.reset !== true

  /** One machine action; a console line and the app's own actions never run side by side (DF1205). */
  async function machine(action: MachineAction): Promise<AppResult<unknown>> {
    const c = conn
    if (c === undefined) return notConnected()
    if (action.kind === 'console') return consoleAction(c, action)
    if (BESIDE_CONSOLE.has(action.kind)) return machineAction(action)
    // Spindle off is never held back: it stops the line, or keeps a waiting one from going out
    if (c.console !== undefined && action.kind === 'spindle' && !action.on) {
      c.moveStops = (c.moveStops ?? 0) + 1
      const motion = c.console.motion
      if (motion !== undefined) {
        const stopped = await consoleStop(c)
        if (motion === 'feed' || stopped.isErr()) return stopped.map(() => ({ spindle: 0 }))
        // the jog cancel leaves the spindle on: M5 as after any jog, by the state read now
        await c.sender.freshStatus()
      }
      return machineAction(action)
    }
    if (c.console !== undefined)
      return fail('run.busy', 'the console is sending a line', {
        where: 'machineHost.machine',
        data: { action: action.kind },
      })
    c.acting = (c.acting ?? 0) + 1
    try {
      return await machineAction(action)
    } finally {
      c.acting--
    }
  }

  /**
   * DF1205: one console line (docs/modes/run-console.md#in-the-host). The connection is taken for
   * it before anything is awaited, so no other action, run or second line comes in between.
   */
  async function consoleAction(
    c: Connection,
    action: Extract<MachineAction, { kind: 'console' }>,
  ): Promise<AppResult<unknown>> {
    const read = readConsoleLine(action.line)
    if (read.isErr()) return read
    const line = read.unwrap()
    const state = machineState(c)
    if (c.job !== undefined)
      return consoleState('consoleRunning', 'not during a run or at a tool change', state)
    const stops = c.moveStops
    const run: ConsoleRun = {}
    const port: ConsolePort = {
      fresh: async () => {
        const s = await c.sender.freshStatus()
        status.now()
        return s
      },
      report: () => c.sender.reportText,
      critical: () => inCriticalAlarm(c),
      stopped: () => conn !== c || c.moveStops !== stops,
      state: () => machineState(c),
      machine: () => consoleMachine(c),
      settings: c.settings,
      command: (l, timeoutMs) => c.sender.command(l, timeoutMs === undefined ? {} : { timeoutMs }),
      spindle: action.spindle,
      spindleOn: (on) =>
        spindleOn(
          c,
          { kind: 'spindle', on: true, rpm: on.rpm, dwellSeconds: DEFAULT_SPIN_UP_SECONDS },
          on.turn === 'cw' ? 'M3' : 'M4',
        ),
      travel: (plan, from) => consoleTravel(c, plan, from),
      dark: () => laserDark(c),
      begin: (kind) => {
        run.motion = kind
        c.jogEnd = undefined
        c.jogQueue = undefined
        status.now()
      },
      rest: (to) => consoleRest(c, run, to),
      zeroSet: (z, atTool) => {
        // the level belongs to the zero DFYOM set; the setter's reference follows the G54 Z itself.
        // DF1558: a typed number says nothing of the surface: read as one set outside DFYOM
        if (z && atTool) setLevel(c, 0)
        if (!c.homed) c.workZeroSet = true
      },
      home: (axis) => machineAction({ kind: 'home', ...(axis === undefined ? {} : { axis }) }),
      unlock: () => machineAction({ kind: 'unlock' }),
      hold: () => machineAction({ kind: 'feedHold' }),
      resume: () => machineAction({ kind: 'cycleStart' }),
    }
    const logged = (r: AppResult<ConsoleOutcome>): AppResult<ConsoleOutcome> => {
      const o = r.isOk() ? r.unwrap() : undefined
      log.info(
        {
          line: line.line,
          classes: consoleClasses(line),
          ...(action.by === undefined ? {} : { by: action.by }),
          ...(o === undefined
            ? { refused: r.unwrapErr().issues[0]?.rule ?? r.unwrapErr().code }
            : { answer: o.replies.at(-1) ?? '' }),
        },
        'console line',
      )
      return r
    }
    if (isRealTime(line)) return logged(await consoleRealTime(port, line))
    if (
      c.console !== undefined ||
      (c.acting ?? 0) > 0 ||
      c.calibrating !== undefined ||
      c.backingOff === true ||
      timers.now() < (c.jogBlockedUntil ?? 0)
    )
      return consoleState('consoleBusy', 'another machine command is under way', state)
    c.console = run
    try {
      return logged(await consoleLine(port, line, action.effects))
    } finally {
      c.console = undefined
      status.now()
    }
  }

  /** DF173 G8: a move further into a pressed limit switch at a known end, refused. */
  function intoSwitch(
    c: Connection,
    dir: JogDirection,
    state: string,
  ): AppResult<never> | undefined {
    const into = jogIntoSwitch(dir, c.sender.status?.pins, c.switchEnds)
    if (into === undefined) return undefined
    return fail(
      'run.state',
      `the ${into.axis} limit switch is pressed at ${into.axis}${into.end > 0 ? '+' : '−'}: jog ${into.axis}${into.end > 0 ? '−' : '+'} to move off it`,
      {
        where: 'machineHost.jog',
        data: { state, axis: into.axis.toLowerCase(), end: into.end },
        issues: [{ path: ['by'], rule: 'limitPressedJog', message: 'jog the other way' }],
      },
    )
  }

  /**
   * DF1205: every point of a console move (an arc's chords too) against the travel and the work area
   * and against a pressed limit switch, as a jog. Homed, the travel counts with soft limits off too:
   * no key is held that would stop it.
   */
  function consoleTravel(c: Connection, plan: ConsolePlan, from: Vec3): AppResult<void> {
    const env = c.homed && c.envelope !== undefined ? c.envelope : undefined
    const kind = plan.effects.some((e) => e.kind === 'move' && e.code === 'jog')
    let at = from
    for (const { target } of plan.moves) {
      const outside =
        env === undefined
          ? jogViolation(c, target, at)
          : limitViolation({ ...env, workArea: areaOf(c) }, target, at)
      if (outside !== undefined) return travelError(outside, kind ? 'jog' : 'move')
      const into = intoSwitch(c, jogDirection(target, at), machineState(c))
      if (into !== undefined) return into
      at = target
    }
    return Ok(undefined)
  }

  /**
   * DF1205: the end of a console move: Idle at its target, or Idle for a while (a report right
   * after the line's `ok` may still say Idle before the motion begins). Hold and an open door keep
   * waiting: `~` goes on.
   */
  async function consoleRest(c: Connection, run: ConsoleRun, to: Vec3): Promise<AppResult<void>> {
    const where = 'machineHost.console'
    let idle = 0
    while (conn === c) {
      // after ALARM:1/2 GRBL answers no `?`: the last report still says Run
      const s = inCriticalAlarm(c) ? c.sender.status : await c.sender.freshStatus()
      status.now()
      if (conn !== c) break
      // a cancel that came before the jog began was ignored by GRBL: once more
      if (run.ended === true && run.motion === 'jog' && s?.state.startsWith('Jog') === true)
        c.sender.realtime(REALTIME.jogCancel)
      if (s?.state === 'Alarm' || inCriticalAlarm(c)) {
        const { code, text } = c.alarm ?? { code: 0, text: 'alarm' }
        return fail('machine.alarm', `ALARM:${code} ${text}`, { where, data: { code, text } })
      }
      if (s?.state === 'Idle') {
        idle++
        const there = s.mpos.every((v, i) => Math.abs(v - to[i]!) <= 0.05)
        if (idle >= 5 || (there && run.ended !== true))
          return run.ended === true
            ? fail('op.aborted', 'stopped', { where, data: { mpos: [...s.mpos] } })
            : Ok(undefined)
      } else idle = 0
      await new Promise<void>((resolve) => c.clock.schedule(c.clock.now() + 50, resolve))
    }
    return notConnected()
  }

  /**
   * DF1205: Stop of a console line, controlled as a run's: feed hold, `Hold:0`, then the reset, so
   * the position survives (a plain reset would end the move in `ALARM:3`). The reset also ends a
   * spin-up and stops the spindle. A `$J=` ends by a jog cancel, as a jog.
   */
  function consoleStop(c: Connection): Promise<AppResult<unknown>> {
    const run = c.console!
    run.ended = true
    if (run.motion === 'jog') return Promise.resolve(c.sender.realtime(REALTIME.jogCancel))
    run.stopping ??= (async (): Promise<AppResult<unknown>> => {
      const held = await feedHold(c)
      if (conn !== c) return notConnected()
      // an alarm has stopped it already, and must stay to be seen
      if (machineState(c) === 'Alarm') return Ok(undefined)
      log.info({ held: held.isOk(), state: machineState(c) }, 'console line stopped')
      return c.sender.realtime(REALTIME.reset)
    })()
    return run.stopping
  }

  /** DF1205: `$G`, `$#` and a report, read now; what the app shows follows them. */
  async function consoleMachine(c: Connection): Promise<AppResult<ConsoleMachine>> {
    const where = 'machineHost.console'
    const modes = await readModes(c)
    if (modes.isErr()) return Err(modes.unwrapErr().withContext(where))
    const wz = await readWorkZero(c)
    if (wz.isErr()) {
      // half a picture is none: the next own action reads again
      c.modes = undefined
      return Err(wz.unwrapErr().withContext(where))
    }
    const s = c.sender.status
    if (s === undefined)
      return fail('machine.connection', 'the controller sent no status report', { where })
    const words = modes.unwrap()
    const on = !c.laserMode && words.some((w) => w === 'M3' || w === 'M4')
    const rpm = Number(words.find((w) => w.startsWith('S'))?.slice(1) ?? 0)
    c.manualSpindle = on && rpm > 0 ? { rpm } : undefined
    status.now()
    return Ok({
      modes: words,
      mpos: s.mpos,
      workZero: wz.unwrap(),
      workSystems: c.sender.workSystems,
      ...(c.sender.workOffset === undefined ? {} : { workOffset: c.sender.workOffset }),
      homed: c.homed,
      laserMode: c.laserMode,
      inches: c.inches,
      ...(c.settings['12'] === undefined ? {} : { arcTolerance: c.settings['12'] }),
    })
  }

  async function machineAction(
    action: Exclude<MachineAction, { kind: 'console' }>,
  ): Promise<AppResult<unknown>> {
    const c = conn
    if (c === undefined) return notConnected()
    let state = machineState(c)
    const phase = c.job?.phase
    // DF234 LZ4: before Start laser the operator jogs over the marks, and only that
    const aiming =
      c.job?.headStage === 'laser' && c.job.laserStep === undefined && action.kind === 'jog'
    const jobBusy = c.job !== undefined && phase !== 'toolChange' && !aiming
    // DF221: while the calibration runs only the ways to stop it and bookkeeping pass
    if (c.calibrating !== undefined && !DURING_CALIBRATION.has(action.kind))
      return fail('run.busy', 'the work area calibration is running', {
        where: 'machineHost.machine',
        data: { state, action: action.kind },
      })
    // LS3: a jog between two steps would leave the way that was checked
    if (c.laserWay === true && !DURING_CALIBRATION.has(action.kind))
      return fail('run.busy', 'the laser part is being shown', {
        where: 'machineHost.machine',
        data: { state, action: action.kind },
      })
    // a reset or jog cancel also ends it (between two jogs the reset alone would stop nothing)
    if (c.calibrating !== undefined && (action.kind === 'reset' || action.kind === 'jogCancel'))
      c.calibrating.stop = true
    // DF771: in laser mode a jog, homing or probe keeps the modal `M3`/`M4` and its `S`, so it
    // could fire the laser: the output is confirmed off before anything moves
    if (action.kind === 'jogCancel' || action.kind === 'reset' || action.kind === 'feedHold')
      c.moveStops = (c.moveStops ?? 0) + 1
    if (action.kind === 'jogCancel' && action.release === true) c.releases = (c.releases ?? 0) + 1
    // DF1205: and a console line's modes go back first
    const back = c.job === undefined && modesLeft(c)
    if ((c.laserMode || back) && !jobBusy && MOVES.has(action.kind)) {
      const stops = c.moveStops
      const dark = await laserDark(c)
      if (dark.isErr()) return Err(dark.unwrapErr().withContext('machineHost.machine'))
      const modes = back ? await modesBack(c) : Ok(undefined)
      if (modes.isErr()) return Err(modes.unwrapErr().withContext('machineHost.machine'))
      if (conn !== c) return notConnected()
      // released or stopped meanwhile: the cancel had nothing to cancel yet
      if (c.moveStops !== stops)
        return fail('op.aborted', 'stopped before the move was sent', {
          where: 'machineHost.machine',
          data: { action: action.kind },
        })
      state = machineState(c)
    }
    switch (action.kind) {
      case 'home':
        if (c.job !== undefined) return stateError('cannot home during a run', state)
        if (state !== 'Idle' && state !== 'Alarm')
          return stateError(`cannot home in state ${state}`, state)
        // RV1: GRBL would home with the spindle turning
        if ((c.sender.status?.spindle ?? 0) > 0)
          return fail('run.state', 'the spindle is on: stop it before homing', {
            where: 'machineHost.machine',
            data: { state, spindle: c.sender.status?.spindle ?? 0 },
            issues: [{ path: ['spindle'], rule: 'spindleOn', message: 'turn the spindle off' }],
          })
        {
          // DF134: homing on a pressed limit switch takes it for home (or, wired in parallel with
          // the axis's other end, the wrong end): release it first, or unlock and jog off it.
          // DF173 G4: allowed when every pressed switch is known to be at its homing end (GRBL
          // ends the approach at once, pulls off and locates); `force`: the advanced user's
          // "Home anyway"
          const pins = c.sender.status?.pins
          const pressed = limitSwitches(pins)
          const homeEnds = homeFromPressed(pins, c.switchEnds, c.envelope?.homingMask ?? 0)
          if (pressed.length > 0 && !homeEnds && action.force !== true) {
            const far = pressed.filter((a) => c.switchEnds?.[a] !== undefined)
            return fail(
              'run.state',
              far.length > 0
                ? `the ${far.join(', ')} limit switch${far.length > 1 ? 'es are' : ' is'} pressed at the far end: homing would pull off into it; jog the axis off it first`
                : `the ${pressed.join(', ')} limit switch${pressed.length > 1 ? 'es are' : ' is'} still pressed: release it first, or unlock and jog the axis off it`,
              {
                where: 'machineHost.machine',
                data: { state, pins: pins ?? '' },
                issues: [{ path: [], rule: 'limitPressed', message: 'release the limit switch' }],
              },
            )
          }
          if (pressed.length > 0)
            log.info(
              { pins, ends: c.switchEnds, force: action.force === true },
              'homing from a pressed switch',
            )
        }
        if (action.axis !== undefined) {
          // DF173 G6: GRBL answers `error:3` without HOMING_SINGLE_AXIS_COMMANDS
          if (c.singleAxis !== true)
            return fail('run.state', 'this controller homes all axes together (no `$HX`)', {
              where: 'machineHost.machine',
              data: { state, axis: action.axis },
              issues: [{ path: ['axis'], rule: 'singleAxisHoming', message: 'home all axes' }],
            })
          return homeAxis(c, action.axis)
        }
        return home(c)
      case 'unlock':
      case 'resetUnlock': {
        // at a tool-change wait only a probe alarm can be pending (run-machine.md#probing-and-re-zero-m4)
        if (jobBusy) return stateError('cannot unlock during a run', state)
        // DF173 G2: "Reset and unlock": the reset a critical alarm needs first, then `$X`
        if (action.kind === 'resetUnlock') {
          const reset = await resetAfterLimit(c)
          if (reset.isErr()) return Err(reset.unwrapErr().withContext('machineHost.resetUnlock'))
        }
        const r = await c.sender.command('$X')
        if (r.isErr()) return Err(r.unwrapErr())
        c.alarm = undefined
        const restored = await restoreModes(c)
        if (restored.isErr()) return restored
        // the next action sees Idle, not the Alarm of the last report
        await c.sender.freshStatus()
        status.now()
        return Ok(undefined)
      }
      case 'jog': {
        if (jobBusy || (state !== 'Idle' && !state.startsWith('Jog')))
          return stateError(`cannot jog in state ${state}${phase ? ` (${phase})` : ''}`, state)
        if (c.spindleStopping === true)
          return fail('run.state', 'the spindle is stopping: jog again once it is off', {
            where: 'machineHost.jog',
            data: { state },
            issues: [{ path: [], rule: 'spindleStopping', message: 'the spindle is stopping' }],
          })
        if ((action.to === undefined) === (action.by === undefined))
          return fail('input.malformed', 'jog needs exactly one of to or by', {
            where: 'machineHost.jog',
            issues: [{ path: ['to'], rule: 'oneOf', message: 'give to or by' }],
          })
        // DF143: no jog while backing off a limit switch, nor in its quiet time
        if (c.backingOff === true || timers.now() < (c.jogBlockedUntil ?? 0))
          return fail('run.state', 'backing off the limit switch: jog again in a moment', {
            where: 'machineHost.jog',
            data: { state },
            issues: [{ path: [], rule: 'backingOff', message: 'backing off the limit switch' }],
          })
        if (timers.now() < (c.jogLostUntil ?? 0)) return Err(jogUnconfirmed('machineHost.jog'))
        // the jog's end in MPos: relative jogs from the end of the queued ones, else the report
        const base = c.jogEnd ?? c.sender.status?.mpos
        // DF1479: an axis left out ends where the machine is by then
        const named = (i: 0 | 1 | 2): boolean =>
          action.to === undefined || action.axes === undefined || action.axes.includes(AXES[i]!)
        if (action.axes !== undefined && (action.to === undefined || base === undefined))
          return fail('input.malformed', 'axes go with to and a known position', {
            where: 'machineHost.jog',
            issues: [{ path: ['axes'], rule: 'axesNeedTo', message: 'axes go with to' }],
          })
        const to: Vec3 | undefined =
          action.to === undefined
            ? undefined
            : ([0, 1, 2].map((i) =>
                named(i as 0 | 1 | 2) ? action.to![i]! : base![i]!,
              ) as unknown as Vec3)
        const dir =
          to !== undefined
            ? jogDirection(to, base ?? [0, 0, 0])
            : jogDirection(action.by ?? [0, 0, 0])
        {
          // DF173 G8: never further into a pressed limit switch at a known end: after `$X` GRBL
          // raises nothing while the motor pushes into the stop
          const into = intoSwitch(c, dir, state)
          if (into !== undefined) return into
        }
        c.lastJog = { dir, at: timers.now() }
        if (action.continuous === true) return jogToEdge(c, action.by ?? [0, 0, 0], action.feed)
        const v = to ?? action.by ?? [0, 0, 0]
        const mode = to !== undefined ? 'G53 G90' : 'G91'
        const words = AXES.flatMap((a, i) =>
          named(i as 0 | 1 | 2) ? [`${a.toUpperCase()}${fmt(v[i]!)}`] : [],
        ).join(' ')
        const line = `$J=G21 ${mode} ${words} F${fmt(action.feed)}`
        const end: Vec3 | undefined =
          to ?? (base === undefined ? undefined : [base[0] + v[0], base[1] + v[1], base[2] + v[2]])
        const outside = end === undefined ? undefined : jogViolation(c, end, base)
        if (outside !== undefined) return travelError(outside)
        // DF214: queued after the jogs still running (a fresh queue when none is)
        const queued = c.jogEnd === undefined ? [] : (c.jogQueue ?? [])
        const r = await c.sender.command(line, { timeoutMs: jogLimit(queued), jog: true })
        if (r.isErr()) {
          const e = r.unwrapErr()
          if (isJogUnconfirmed(e)) return jogLost(c, e)
          // GRBL's own check (error:15) when the estimate lagged: the same refusal in words
          if (e.code === 'machine.error' && e.frames[0]?.data?.['code'] === 15)
            return travelError(
              c.envelope !== undefined && end !== undefined
                ? limitViolation(c.envelope, end)
                : undefined,
            )
          return Err(e)
        }
        c.jogEnd = end
        c.jogQueue =
          base === undefined || end === undefined
            ? []
            : [
                ...queued,
                {
                  from: base,
                  to: end,
                  dir,
                  ms: travelTime(c, { from: base, to: end, feed: action.feed, noOverride: true }),
                },
              ]
        return Ok(undefined)
      }
      case 'workArea':
        // v0.5 RV7: bookkeeping only; the next jog, probe and status follow it
        c.workArea =
          action.area === undefined || marksEmpty(action.area.marks) ? undefined : action.area
        status.now()
        return Ok(undefined)
      case 'keptZeroLevel': {
        // DF1558: bookkeeping only, right after the connect
        if (c.job !== undefined || c.zeroLevel !== 0) return Ok(undefined)
        const kept = zeroLevelFrom(action.records, action.lost, c.workZero[2])
        if (kept === undefined) c.zeroLevelUnknown = true
        else {
          c.zeroLevel = kept.level
          c.zeroSurface = kept.surface
        }
        status.now()
        return Ok(undefined)
      }
      case 'floor':
        // v0.5 RV11: bookkeeping only; the next probe follows it
        c.floor = action.floor
        return Ok(undefined)
      case 'workAreaCalibrate':
        return workAreaCalibrate(c, action.axes, action.libraryTravel)
      case 'workAreaCalibrateStop':
        if (c.calibrating === undefined) return Ok(undefined)
        c.calibrating.stop = true
        return c.sender.realtime(REALTIME.jogCancel)
      case 'restoreSettings':
        return restoreSettings(c, action.settings)
      case 'restoreHead':
        if (c.job !== undefined) return stateError('never during a run', state)
        if (c.backingOff === true)
          return fail('run.busy', 'backing off a limit switch', {
            where: 'machineHost.restoreHead',
          })
        return restoreHead(c, action.settings)
      case 'writeSettings':
        return writeSettingsAction(c, action.changes)
      case 'jogCancel':
        c.jogEnd = undefined
        if (c.console?.motion !== undefined) return consoleStop(c)
        return c.sender.realtime(REALTIME.jogCancel)
      case 'laserMove':
        return laserMove(c, action)
      case 'setWorkZero': {
        if (jobBusy) return stateError(`cannot set the work zero in state ${state}`, state)
        const job = c.job
        // DF424: on a report taken now; the last one may predate a jog just accepted (stale Idle)
        await c.sender.freshStatus()
        const now = machineState(c)
        if (now !== 'Idle') return stateError(`cannot set the work zero in state ${now}`, now)
        if (c.job === undefined) {
          const modes = await modesNow(c)
          if (modes.isErr()) return Err(modes.unwrapErr().withContext('machineHost.setWorkZero'))
        }
        const refused = await withoutWorkOffset(c, 'machineHost.setWorkZero', () =>
          Promise.resolve(Ok(undefined)),
        )
        if (refused.isErr()) return refused
        const words = action.axes.map((a) => {
          const v = action.values?.[AXES.indexOf(a)] ?? 0
          return `${a.toUpperCase()}${fmt(v)}`
        })
        const began = runBegan(c, job)
        if (began !== undefined) return began
        const set = await c.sender.command(`G21 G10 L20 P1 ${words.join(' ')}`)
        if (set.isErr()) return Err(set.unwrapErr())
        if (action.axes.includes('z')) {
          setLevel(c, c.job?.level ?? 0)
          zeroSet(c)
        }
        if (!c.homed) c.workZeroSet = true
        return readWorkZero(c)
      }
      case 'clearWorkOffset':
        // DF1226: a head change waits for it too, between its steps
        if (jobBusy && !headWaits(c.job))
          return stateError('cannot clear an offset during a run', state)
        return clearWorkOffset(c)
      case 'simulateLostConnection':
        if (c.unplug === undefined)
          return fail('run.state', 'only the virtual machine can simulate a lost connection', {
            where: 'machineHost.machine',
            data: { state },
          })
        // the sender reports the closed port: `connectionLost` follows, as for a real cable
        c.unplug()
        return Ok(undefined)
      case 'simulateInput': {
        if (c.controllerSide === undefined)
          return fail('run.state', 'only the virtual machine can simulate an input', {
            where: 'machineHost.machine',
            data: { state },
          })
        const { input, pressed } = action
        c.controllerSide((e) =>
          input === 'door'
            ? e.setDoorPin(pressed)
            : input === 'probe'
              ? e.setProbeShorted(pressed)
              : e.setLimitPin(input, pressed),
        )
        status.now()
        return Ok(undefined)
      }
      case 'forgetHoming':
        if (jobBusy) return stateError('not while a run is going', state)
        c.homed = false
        c.positionUnverified = false
        c.workZeroSet = false
        c.homedAxes = undefined
        return Ok(undefined)
      case 'backOff':
        return backOff(c, action)
      case 'reset':
        c.jogEnd = undefined
        return c.sender.realtime(REALTIME.reset)
      case 'probeZ':
        return probe(c, jobBusy, () => probeZ(c, action))
      case 'probeSetter':
        // restoring or forgetting a reference sends nothing: no check
        if (action.step === 'restore' || action.step === 'clear') return probeSetter(c, action)
        return probe(c, jobBusy, () => probeSetter(c, action))
      case 'probeRoutine':
        return probe(c, jobBusy, () => probeRoutine(c, action))
      case 'targetProbe':
        return probe(c, jobBusy, () => targetProbe(c, action))
      case 'surfacePoint':
        return probe(c, jobBusy, () => surfacePoint(c, action))
      case 'simStock': {
        // DF227 SM4: Reset stock, the quality preset, a window's snapshot
        const sim = c.sim
        if (sim === undefined)
          return fail('run.state', 'no simulated stock: only a simulation with a stock has one', {
            where: 'machineHost.machine',
            data: { state },
          })
        // DF227 SM7: the map for the compare with the design (any time, also mid-run)
        if (action.map === true)
          return Ok(simStockMapOf(sim.map, sim.setup.stock, sim.toolMarks(), sim.planId))
        if (action.practice !== undefined || action.layAtZero === true) {
          // DF227 SM8: practice errors on or off, "Lay stock at work zero": the stock laid again
          if (c.job !== undefined) return stateError('cannot move the stock during a run', state)
          if (action.layAtZero === true) {
            const emu = c.emulator
            if (emu === undefined || !sim.layAtZero(emu.workCoordinateOffset))
              return fail('run.state', "the setup's work zero on the simulated stock is unknown", {
                where: 'machineHost.machine',
                data: { state },
              })
          } else {
            sim.setPractice(action.practice === false ? undefined : action.practice!.seed)
            c.emulator?.setToolLength(sim.toolLength)
          }
          c.simTiles = { id: ++simStocks, full: true }
          simTilesPush.soon()
          status.now()
          return Ok(undefined)
        }
        if (action.start !== undefined) {
          // DF227 SM8: the start state (raw, or as cut so far on this grid), laid at once
          if (c.job !== undefined) return stateError('cannot reset the stock during a run', state)
          if (!sim.setStart(action.start === false ? undefined : action.start))
            return fail('input.malformed', "the start state is not the simulated stock's grid", {
              where: 'machineHost.machine',
              issues: [{ path: ['start'], rule: 'otherGrid', message: 'another grid size' }],
            })
          c.simTiles = { id: ++simStocks, full: true }
          simTilesPush.soon()
          status.now()
          return Ok(undefined)
        }
        if (
          action.lay !== undefined ||
          action.layTilted !== undefined ||
          action.turn !== undefined
        ) {
          // DF227 SM6: the virtual operator turns the stock between setups, never mid-run
          if (c.job !== undefined) return stateError('cannot turn the stock during a run', state)
          // STQ10: a tilted setup's stock on its fixture
          const moved =
            action.layTilted !== undefined
              ? sim.layTilted(action.layTilted)
              : action.lay === undefined
                ? (sim.turnOver(action.turn!), true)
                : sim.lay(action.lay)
          // SM8: an empty spindle took the setup's first tool, with its length
          syncToolLength(c)
          // a new pose: the windows get it whole, under a new id (fit and Zero at stock corner)
          if (moved) {
            c.simTiles = { id: ++simStocks, full: true }
            simTilesPush.soon()
          }
          status.now()
          return Ok(undefined)
        }
        if (action.preset !== undefined && action.preset !== sim.preset) {
          sim.setPreset(action.preset)
          c.simTiles = { id: ++simStocks, full: true }
        } else if (action.reset === true) sim.reset()
        if (action.preset !== undefined || action.reset === true || action.snapshot === true)
          simSnapshot(c)
        status.now()
        return Ok(undefined)
      }
      case 'virtualStock': {
        if (c.emulator === undefined)
          return fail('run.state', 'only the virtual machine has a simulated stock', {
            where: 'machineHost.machine',
            data: { state },
          })
        // without `stock` the stock laid before stays (the touch step switches its readout)
        const stock = action.stock ?? c.virtualStock?.stock
        c.virtualStock = { ...(stock === undefined ? {} : { stock }), touch: action.touch }
        c.emulator.setProbeScene(touchScene(c))
        c.emulator.setProbeTip({
          shape: 'cylinder',
          radius: action.touch ? (action.toolDiameter ?? 0) / 2 : 0,
        })
        status.now()
        return Ok(undefined)
      }
      case 'spindle':
        return action.on ? spindleOn(c, action) : spindleOff(c)
      case 'feedHold':
      case 'cycleStart':
        // a run's own hold goes through jobControl; a probe at a tool change is a manual cycle
        if (jobBusy) return stateError('a run holds and resumes with job.pause/job.resume', state)
        if (action.kind === 'feedHold') return feedHold(c)
        return cycleStart(c)
      case 'holdSpindle':
        return holdSpindle(c, action.stop)
      case 'override':
        // the spindle's may be a laser's power: one change at a time, as the targets
        return action.which === 'spindle'
          ? overrideInTurn(() => override(c, action))
          : override(c, action)
      case 'overrideTo':
        // one target at a time: each steps from the `Ov` the last one read back
        return overrideInTurn(() => overrideTo(c, action))
    }
  }

  /**
   * Feed hold of a manual cycle (Probe Z, hardening DF82): `!`, then Ok once a report taken after
   * it says `Hold:0` (motion has stopped). GRBL ignores a hold while homing: refused. A cycle
   * that ends instead (Idle, Alarm) fails `run.state`. Doc: docs/modes/run.md#1-emergency-stop-stop-and-reset
   */
  async function feedHold(c: Connection): Promise<AppResult<void>> {
    const state = machineState(c)
    if (state.startsWith('Home') || state === 'Alarm')
      return stateError(`cannot hold in state ${state}`, state)
    const sent = c.sender.realtime(REALTIME.hold)
    if (sent.isErr()) return sent
    // machine time, as the sender's controlled stop waits for Hold:0
    const deadline = c.clock.now() + FEED_HOLD_MS
    while (c.clock.now() < deadline) {
      const s = await c.sender.freshStatus()
      status.now()
      if (s !== undefined && STILL_STATES.has(s.state)) return Ok(undefined)
      if (s !== undefined && !/^(Hold|Run|Door)/.test(s.state))
        return stateError(`the controller did not hold (state ${s.state})`, s.state)
      await new Promise<void>((resolve) => c.clock.schedule(c.clock.now() + 50, resolve))
    }
    return stateError('the controller did not report the hold', machineState(c))
  }

  /**
   * Cycle start (`~`) of a held manual cycle (Probe Z), on a report taken now. A safety door must be
   * closed first (GRBL ignores `~` while it is ajar, `Door:1`; DF82). Doc: docs/modes/run.md#external-holds-df82
   */
  async function cycleStart(c: Connection): Promise<AppResult<void>> {
    await c.sender.freshStatus()
    const state = machineState(c)
    const door = doorOpen(state)
    if (door !== undefined) return door
    if (state !== 'Hold:0' && state !== 'Door:0')
      return stateError(`nothing is held (state ${state})`, state)
    return c.sender.realtime(REALTIME.resume)
  }

  /** `run.state` (rule `doorOpen`) while a safety door is open or still stopping. */
  function doorOpen(state: string): AppResult<never> | undefined {
    if (state !== 'Door:1' && state !== 'Door:2') return undefined
    const message = 'the safety door is open: close it, then resume'
    return fail('run.state', message, {
      where: 'machineHost',
      data: { state },
      issues: [{ path: [], rule: 'doorOpen', message }],
    })
  }

  /**
   * After a run's feed hold (`job.pause`, hardening DF82): Ok once a report taken after the `!`
   * says motion has stopped (`Hold:0`; a door's `Door:0`/`Door:1`). `Hold:1` is still decelerating.
   * A hold at a tool change or `M0` wait is Ok at once (nothing moves; kept until resume). A run that
   * stops or ends meanwhile, or no `Hold:0` within `FEED_HOLD_MS` machine time, fails `run.state`
   * (the job stays running). Doc: docs/modes/run.md#1-emergency-stop-stop-and-reset
   */
  async function awaitRunHeld(c: Connection, jobId: string): Promise<AppResult<void>> {
    const deadline = c.clock.now() + FEED_HOLD_MS
    for (;;) {
      const phase = c.sender.phase
      if (phase === 'toolChange' || phase === 'programPause' || phase === 'headChange')
        return Ok(undefined)
      if (conn !== c || c.job?.jobId !== jobId || phase !== 'held')
        return stateError(`the run did not hold (${phase ?? 'ended'})`, machineState(c))
      if (c.clock.now() >= deadline)
        return stateError('the controller did not report the hold', machineState(c))
      const s = await c.sender.freshStatus()
      status.now()
      if (s !== undefined && STILL_STATES.has(s.state) && c.sender.phase === 'held')
        return Ok(undefined)
      await new Promise<void>((resolve) => c.clock.schedule(c.clock.now() + 50, resolve))
    }
  }

  /** After a probe alarm: the modal state the probe changed, once GRBL takes gCode again. */
  async function restoreModes(c: Connection): Promise<AppResult<void>> {
    const lines = c.restoreModes
    for (const l of lines ?? []) {
      const r = await c.sender.command(l)
      if (r.isErr()) return Err(r.unwrapErr())
    }
    // kept until all were sent (modal lines: sending them again is harmless)
    if (c.restoreModes === lines) c.restoreModes = undefined
    return Ok(undefined)
  }

  /** DF1220: a move's time at the controller's own rates and the overrides it has now (ms). */
  const travelTime = (c: Connection, move: TravelMove): number =>
    travelMs(move, c.settings, c.sender.status?.overrides)

  /**
   * DF1220: a jog is acknowledged once planned; with the planner full it waits for the oldest one
   * to end, so its limit counts the longest one queued.
   */
  const jogLimit = (queued: readonly QueuedJog[]): number =>
    Math.max(0, ...queued.map((q) => q.ms)) + REPLY_MARGIN_MS

  /** RV3: the connection as the probe-cycle runner's port (docs/modes/run-probing.md). */
  function probePort(c: Connection): ProbePort {
    return {
      status: async () => {
        const s = (await c.sender.freshStatus()) ?? c.sender.status
        return s === undefined ? stateError('no status report yet', machineState(c)) : Ok(s)
      },
      command: (line, opts) => c.sender.command(line, opts),
      travelMs: (move) => travelTime(c, move),
      onAlarm: (listener) =>
        c.sender.onEvent((e) => {
          if (e.kind === 'alarm') listener(e.code)
        }),
      unlock: async () => {
        const r = await c.sender.command('$X')
        if (r.isErr()) return Err(r.unwrapErr())
        c.alarm = undefined
        return Ok(undefined)
      },
    }
  }

  /**
   * Z touch plate (docs/modes/run-machine.md#probing-and-re-zero-m4): a `G38.2` seek down from
   * here, back off, a slow `G38.2` (DF170: from any height, e.g. the tool-change height, the seek
   * may go down to the bottom of the Z travel while homed; the runner keeps it inside the travel,
   * the work area and 1 mm above the bed), retract, the modal state back, then G54 Z so the
   * contact is at Z = plate thickness. An alarm stays for the operator (the modal state after `$X`).
   * Doc: docs/modes/run-probing.md#probe-z-from-any-height-df170
   */
  async function probeZ(c: Connection, a: ProbeZ): Promise<AppResult<unknown>> {
    const where = 'machineHost.probeZ'
    const state = machineState(c)
    if (c.job !== undefined && c.job.phase !== 'toolChange')
      return stateError('cannot probe during a run', state)
    if (state !== 'Idle') return stateError(`cannot probe in state ${state}`, state)
    const s = a.at === undefined ? c.sender.status : await c.sender.freshStatus()
    if (s === undefined) return stateError('no status report yet', state)
    if (a.at !== undefined && (machineState(c) !== 'Idle' || !atSpot(a.at, s.wpos)))
      return stateError('the tool does not stand at the touch-off spot', machineState(c))
    if (c.emulator !== undefined && c.sim !== undefined) {
      // DF227 SM5: the plate lies on the simulated stock as cut, on the highest material under
      // the tool (a pocket floor reads the floor); SM5b: nothing under it (beside the stock, over
      // a through hole): on the bed the stock lies on (Z zero on the spoilboard); the tool below
      // the plate's top: the plate touches at once (ALARM:4), as GRBL would
      const off = c.emulator.physicalTipOffset
      const tip: Vec3 = [s.mpos[0] + off[0], s.mpos[1] + off[1], s.mpos[2] + off[2]]
      // SM8: the bed is the simulation's one bed (warped with practice errors)
      const rest =
        c.sim.surfaceUnder(tip, c.sim.spindleProfile?.radius ?? 0) ??
        bedHeight(simBed(c, c.sim), tip)
      c.emulator.setProbePlate(rest + a.plateThickness)
    } else if (c.emulator !== undefined) {
      // the virtual plate lies on the surface to zero on (the run's Z reference, DF69; else the
      // stock top) below the work zero's stock top, else just below the tool
      const top = c.workZero[2] - c.zeroLevel + (c.job?.level ?? 0) + a.plateThickness
      c.emulator.setProbePlate(top < s.mpos[2] - 1e-3 ? top : s.mpos[2] - 10)
    }
    c.jogEnd = undefined
    const travel = probeTravel(c)
    const distance = probeZDistance(c, s.mpos[2], a.maxTravel)
    log.info({ distance, feed: a.feed }, 'probing Z')
    const probed = await runProbeCycle(
      probePort(c),
      {
        axis: 'z',
        direction: -1,
        maxDistance: distance,
        fastFeed: a.feed,
        slow: { feed: a.slowFeed ?? PROBE_DEFAULTS.slowFeed, backOff: PROBE_DEFAULTS.backOff },
        retract: a.retract,
        ...(travel === undefined ? {} : { travel }),
        ...floorOf(c),
        inches: c.inches,
        onAlarm: 'stay',
      },
      {
        // GRBL refuses gCode in Alarm: the modal state goes back after the unlock
        restorePending: (lines) => (c.restoreModes = lines),
      },
    )
    // the operator takes the virtual plate away (no `Pn:P` while cutting below it)
    c.emulator?.setProbePlate(undefined)
    if (probed.isErr()) return Err(probed.unwrapErr().withContext(where))
    const contact = probed.unwrap().contact
    const g10 = await c.sender.command(`G21 G10 L2 P1 Z${fmt(contact[2] - a.plateThickness)}`)
    if (g10.isErr()) return Err(g10.unwrapErr().withContext(where))
    setLevel(c, c.job?.level ?? 0)
    zeroSet(c)
    if (!c.homed) c.workZeroSet = true
    const wz = await readWorkZero(c)
    if (wz.isErr()) return Err(wz.unwrapErr())
    log.info({ contact, workZero: wz.unwrap() }, 'probed Z')
    return Ok({ workZero: wz.unwrap(), contact })
  }

  /** DF172 R2: the status's `toolSetter` (the host-side stale reasons). */
  function setterStatus(c: Connection, ref: SetterReference) {
    const stale = setterStale(ref, { workZeroZ: c.workZero[2], zeroLevel: c.zeroLevel })
    return {
      height: ref.height,
      ...(ref.setupId === undefined ? {} : { setupId: ref.setupId }),
      measuredAt: ref.measuredAt,
      ...(stale === undefined ? {} : { stale }),
      ...(c.setterLowest === undefined ? {} : { lowestContact: c.setterLowest }),
    }
  }

  /**
   * DF172 R2: a probe on the tool setter (docs/modes/run-tool-setter-outline.md#flows): homed,
   * over the setter spot, Idle or waiting at a run's tool change (nothing of the program is
   * buffered); the seek is DF170's bound cut to 30 mm below the lowest setter contact (RQ4); a miss
   * is `ALARM:5` with nothing written (the alarm stays for the operator, a run keeps waiting).
   * `measure` keeps `h`; `check` compares (0.05 mm); `rezero` writes `G10 L2 P1 Z<c′ − h + s>`.
   */
  async function probeSetter(c: Connection, a: ProbeSetterAction): Promise<AppResult<unknown>> {
    const where = 'machineHost.probeSetter'
    if (a.step === 'clear') {
      c.setter = undefined
      status.now()
      return Ok({})
    }
    const state = machineState(c)
    if (c.job !== undefined && c.job.phase !== 'toolChange')
      return stateError('cannot probe during a run', state)
    if (a.step === 'restore') return restoreSetter(c, a)
    if (!c.homed || c.positionUnverified === true)
      return fail('run.state', 'home the machine first: the tool setter is a machine position', {
        where,
        data: { state },
        issues: [{ path: [], rule: 'notHomed', message: 'home first' }],
      })
    if (state !== 'Idle') return stateError(`cannot probe in state ${state}`, state)
    if ((c.sender.status?.spindle ?? 0) > 0)
      return fail('run.state', 'the spindle is on: stop it before probing', {
        where,
        data: { state },
        issues: [{ path: ['spindle'], rule: 'spindleOn', message: 'turn the spindle off' }],
      })
    const s = c.sender.status
    if (s === undefined) return stateError('no status report yet', state)
    if (!atSetter(s.mpos, a.spot))
      return fail('run.state', 'move to the tool setter first: the machine is not over it', {
        where,
        data: { state, spot: [...a.spot], at: [s.mpos[0], s.mpos[1]] },
        issues: [{ path: ['spot'], rule: 'notAtSetter', message: 'not over the setter' }],
      })
    const now = { workZeroZ: c.workZero[2], zeroLevel: c.zeroLevel, setupId: a.setupId }
    // DF1558: the height counts from the stock top
    if (a.step === 'measure') {
      const top = stockTopKnown(
        c.zeroLevelUnknown === true ? { zeroLevelUnknown: true } : {},
        where,
      )
      if (top.isErr()) return top
    }
    if (a.step !== 'measure') {
      const unusable = setterUnusable(c.setter, c.setter && setterStale(c.setter, now))
      if (unusable !== undefined) return Err(unusable.unwrapErr().withContext(where))
    }
    const distance = setterSeekDistance({
      z: s.mpos[2],
      bound: probeZDistance(c, s.mpos[2], undefined),
      lowestContact: c.setterLowest,
    })
    if (!(distance > 0))
      return fail('run.travel', 'the setter seek has no room below the tool', {
        where,
        data: { axis: 'z', target: s.mpos[2], distance },
        issues: [{ path: [], rule: 'setterBound', message: 'no room to probe' }],
      })
    const emu = c.emulator
    if (emu !== undefined) {
      // the virtual operator lays the plate on the spoilboard at the spot once per connection: 8 mm
      // below the stock top of the work zero (an 18 mm stock, a 10 mm plate); it stays there
      if (c.virtualSetter === undefined)
        c.virtualSetter = { spot: a.spot, top: zeroKeyOf(c.workZero[2], c.zeroLevel) - 8 }
      const v = c.virtualSetter
      emu.setProbeScene({
        targets: [
          {
            kind: 'box',
            min: [v.spot[0] - 15, v.spot[1] - 15, v.top - 10],
            max: [v.spot[0] + 15, v.spot[1] + 15, v.top],
          },
        ],
      })
    }
    c.jogEnd = undefined
    const travel = probeTravel(c)
    log.info({ step: a.step, distance }, 'probing the tool setter')
    const probed = await runProbeCycle(
      probePort(c),
      {
        axis: 'z',
        direction: -1,
        maxDistance: distance,
        fastFeed: a.feed,
        slow: { feed: a.slowFeed, backOff: PROBE_DEFAULTS.backOff },
        retract: a.retract,
        ...(travel === undefined ? {} : { travel }),
        ...floorOf(c),
        inches: c.inches,
        onAlarm: 'stay',
      },
      { restorePending: (lines) => (c.restoreModes = lines) },
    )
    emu?.setProbeScene(touchScene(c))
    if (probed.isErr()) return Err(probed.unwrapErr().withContext(where, { step: a.step }))
    const contact = probed.unwrap().contact[2]
    if (!setterContactPlausible(contact, c.setterLowest))
      return fail(
        'run.state',
        'implausible setter contact, far above the last ones: is another probe connected?',
        {
          where,
          data: { contact, lowestContact: c.setterLowest },
          issues: [{ path: [], rule: 'implausibleContact', message: 'contact too high' }],
        },
      )
    c.setterLowest = Math.min(c.setterLowest ?? Infinity, contact)
    const height = setterHeight({ contact, ...now })
    const key = zeroKeyOf(c.workZero[2], c.zeroLevel)
    const at = timers.now()
    if (a.step === 'measure') {
      c.setter = {
        height,
        zeroKey: key,
        ...(a.setupId === undefined ? {} : { setupId: a.setupId }),
        measuredAt: at,
      }
      status.now()
      log.info({ contact, height }, 'tool setter reference measured')
      return Ok({ contact, height })
    }
    const ref = c.setter!
    if (a.step === 'check') {
      const { drift, ok } = setterCheck(ref, height)
      c.setter = ok ? { ...ref, height, measuredAt: at } : { ...ref, stale: 'drift' }
      status.now()
      log.info({ contact, height, drift, ok }, 'tool setter checked')
      return Ok({ contact, height, drift, ...(ok ? {} : { stale: 'drift' as const }) })
    }
    // rezero: Z 0 on the tool run's reference surface (level s, DF69) for the new tool
    const level = c.job?.level ?? 0
    const z = setterRezeroZ({ contact, height: ref.height, level })
    const g10 = await c.sender.command(`G21 G10 L2 P1 Z${fmt(z)}`)
    if (g10.isErr()) return Err(g10.unwrapErr().withContext(where))
    setLevel(c, level)
    zeroSet(c)
    const wz = await readWorkZero(c)
    if (wz.isErr()) return Err(wz.unwrapErr().withContext(where))
    // the reference agrees with the zero it wrote (G54 as read back)
    c.setter = { ...ref, zeroKey: zeroKeyOf(wz.unwrap()[2], level) }
    status.now()
    log.info({ contact, workZero: wz.unwrap() }, 'tool setter re-zero')
    return Ok({ contact, height: ref.height, workZero: wz.unwrap() })
  }

  /**
   * DF172 TS3 (RQ5 (a)): the reference main kept from an earlier connection (or the journal), on a
   * connection that has none, when G54 Z is still the one it agreed with; no motion. The lowest
   * contact comes back too, so the seek stays bounded 30 mm below it.
   */
  function restoreSetter(c: Connection, a: ProbeSetterAction): AppResult<unknown> {
    const where = 'machineHost.probeSetter'
    if (a.kept === undefined)
      return fail('input.malformed', 'restore needs the kept setter reference', {
        where,
        issues: [{ path: ['kept'], rule: 'required', message: 'no kept reference' }],
      })
    if (c.setter !== undefined)
      return fail('run.state', 'this connection already has a setter reference', {
        where,
        issues: [{ path: ['kept'], rule: 'hasSetterReference', message: 'clear it first' }],
      })
    // DF1558: its height would be keyed to a stock top nobody knows
    const top = stockTopKnown(c.zeroLevelUnknown === true ? { zeroLevelUnknown: true } : {}, where)
    if (top.isErr()) return top
    const restored = restoredSetter(a.kept, { workZeroZ: c.workZero[2], zeroLevel: c.zeroLevel })
    if (restored.isErr()) return Err(restored.unwrapErr().withContext(where))
    c.setter = restored.unwrap()
    const lowest = a.kept.lowestContact
    if (lowest !== undefined) c.setterLowest = Math.min(c.setterLowest ?? Infinity, lowest)
    status.now()
    log.info(
      { height: a.kept.height, measuredAt: a.kept.measuredAt },
      'tool setter reference restored',
    )
    return Ok({ height: a.kept.height })
  }

  /**
   * DF227 SM5: the simulated stock as cut as a probe target (docs/modes/run-simulation.md#implementation-sm5):
   * touched by the bit in the virtual spindle with its real shape (`bit`), else by the scene's
   * tip (a 3D probe's ball; no tool known).
   */
  function stockTarget(sim: StockSimulation, bit: boolean): ProbeTarget {
    const tool = bit ? sim.spindleProfile : undefined
    return { kind: 'stockMap', map: sim, ...(tool === undefined ? {} : { tool }) }
  }

  /**
   * DF227 SM8: the simulation's one bed (docs/modes/run-simulation.md#implementation-sm8): flat at
   * the laid stock's bottom (SM5b), or with practice errors RV11's warped bed laid there; Probe Z
   * and the touch-off beside the stock and a bed map all read it.
   */
  function simBed(
    c: Connection,
    sim: StockSimulation,
  ): Extract<ProbeTarget, { kind: 'plane' | 'heightField' }> {
    if (!sim.practice) return { kind: 'plane', z: sim.bed }
    const travel = c.envelope?.travel ?? [800, 600, 100]
    return { kind: 'heightField', ...virtualBed(travel, sim.bed) }
  }

  /** DF227 SM8: the bed's height under the physical point `p`. */
  function bedHeight(bed: Extract<ProbeTarget, { kind: 'plane' | 'heightField' }>, p: Vec3) {
    return bed.kind === 'plane' ? bed.z : heightAt(bed, p[0], p[1])
  }

  /**
   * DF227 SM8: with practice errors the tool in the virtual spindle reaches as far as its length
   * says (`setToolLength`); without them the emulator's length is left alone (DF172's test hook).
   */
  function syncToolLength(c: Connection): void {
    if (c.sim?.practice === true) c.emulator?.setToolLength(c.sim.toolLength)
  }

  /** The stock the virtual operator laid (MPos): the simulated one's raw box, else RV5's box. */
  function laidStock(c: Connection): VirtualStock | undefined {
    return c.sim?.box() ?? c.virtualStock?.stock
  }

  /**
   * v0.5 RV5: the virtual scene outside a cycle: the stock while the touch-off is open (DF227
   * SM5: the simulated stock as cut, replacing `run.virtual.stock`'s box; SM5b: and the bed).
   */
  function touchScene(c: Connection): { targets: ProbeTarget[] } {
    const v = c.virtualStock
    if (v?.touch !== true) return { targets: [] }
    // SM5b: the bit lowered beside the stock or through a through hole touches the bed
    if (c.sim !== undefined) return { targets: [stockTarget(c.sim, true), simBed(c, c.sim)] }
    return v.stock !== undefined ? { targets: [{ kind: 'box', ...v.stock }] } : { targets: [] }
  }

  /**
   * v0.5 RV4: the virtual operator's set-up for a routine: the bit (a cylinder) or the 3D probe's
   * ball, and the stock (the bit or a 3D probe touches it) or the corner plate on the probed
   * corner (an edge: beside the tool), which is taken away afterwards
   * (docs/modes/run-probing.md#implementation-rv4).
   */
  function routineScene(c: Connection, a: ProbeRoutineAction, at: Vec3): ProbeTarget[] {
    const stock = laidStock(c)
    if (stock === undefined) return []
    if (a.probe.kind !== 'xyzPlate')
      return [
        c.sim !== undefined
          ? stockTarget(c.sim, a.probe.kind === 'tool')
          : { kind: 'box', ...stock },
      ]
    const size = a.plateSize ?? 50
    const r = a.routine
    const [sx, sy]: readonly [-1 | 1, -1 | 1] =
      r.cycle === 'corner'
        ? r.corner
        : r.cycle === 'edge' && r.axis === 'x'
          ? [r.side, -1]
          : [-1, -1]
    const wall = a.probe.wallOffset ?? [0, 0]
    const edge = (i: 0 | 1, side: -1 | 1) => (side < 0 ? stock.min[i] : stock.max[i])
    // an edge: the plate's other wall half a plate beyond the tool, so only this edge is touched
    const along = (i: 0 | 1, side: -1 | 1) => at[i] + side * (size / 2 - wall[i])
    const corner: Vec3 =
      r.cycle === 'edge'
        ? r.axis === 'x'
          ? [edge(0, sx), along(1, sy), stock.max[2]]
          : [along(0, sx), edge(1, r.side), stock.max[2]]
        : [edge(0, sx), edge(1, sy), stock.max[2]]
    const facing: readonly [-1 | 1, -1 | 1] =
      r.cycle === 'edge' && r.axis === 'y' ? [sx, r.side] : [sx, sy]
    return [
      {
        kind: 'cornerPlate',
        corner,
        thickness: a.probe.plateThickness ?? 0,
        size,
        wallOffset: wall,
        facing,
      },
    ]
  }

  /**
   * v0.5 RV4: an edge, corner or centre routine from here (docs/modes/run-probing.md#xy-probing-rv4)
   * through the probe-cycle runner; writes nothing. Idle without a run only.
   */
  async function probeRoutine(c: Connection, a: ProbeRoutineAction): Promise<AppResult<unknown>> {
    const where = 'machineHost.probeRoutine'
    const state = machineState(c)
    if (c.job !== undefined) return stateError('cannot probe during a run', state)
    if (state !== 'Idle') return stateError(`cannot probe in state ${state}`, state)
    const s = c.sender.status
    if (s === undefined) return stateError('no status report yet', state)
    const emu = c.emulator
    if (emu !== undefined) {
      emu.setProbeScene({ targets: routineScene(c, a, s.mpos) })
      emu.setProbeTip({
        shape: a.probe.kind === '3d' ? 'ball' : 'cylinder',
        radius: a.probe.tipDiameter / 2,
      })
    }
    c.jogEnd = undefined
    const travel = probeTravel(c)
    const { kind: _kind, plateSize: _size, ...spec } = a
    log.info({ routine: a.routine, probe: a.probe.kind }, 'probing')
    const r = await runProbeRoutine(probePort(c), {
      ...spec,
      ...(travel === undefined ? {} : { travel }),
      ...floorOf(c),
      inches: c.inches,
    })
    if (emu !== undefined) {
      // the operator takes the plate away and the clip off
      emu.setProbeScene(touchScene(c))
      emu.setProbeTip({ shape: 'cylinder', radius: 0 })
    }
    // the next action sees the Idle the routine ended in, not a report from its moves
    await c.sender.freshStatus()
    status.now()
    if (r.isErr()) return Err(r.unwrapErr().withContext(where))
    log.info({ result: r.unwrap() }, 'probed')
    return Ok(r.unwrap())
  }

  /** Waits `ms` of machine time. */
  const pause = (c: Connection, ms: number) =>
    new Promise<void>((resolve) => c.clock.schedule(c.clock.now() + ms, resolve))

  /**
   * DF143: after a critical hard limit, `0x18` and the controller's restart (the `reset` event
   * marks the alarm reset), within `ms` of machine time.
   */
  async function resetAfterLimit(c: Connection, ms = 5000): Promise<AppResult<void>> {
    if (!inCriticalAlarm(c)) return Ok(undefined)
    c.jogEnd = undefined
    const sent = c.sender.realtime(REALTIME.reset)
    if (sent.isErr()) return sent
    const deadline = c.clock.now() + ms
    while (inCriticalAlarm(c)) {
      if (conn !== c) return notConnected()
      if (c.clock.now() >= deadline)
        return stateError('the controller did not restart after the reset', machineState(c))
      await pause(c, 50)
    }
    return Ok(undefined)
  }

  /**
   * DF143, "Unlock and back off" (docs/modes/run-machine.md#unlock-and-back-off-df143): after a
   * hard limit a jog raised (never in a run): a reset while the alarm is critical, `$X`, then one
   * slow jog of `distance` off the switch (the pressed switch's axis from `Pn:`, against the last
   * jog's direction). On controllers that raise the hard limit again when the switch releases
   * (GRBL without its state check), that second alarm is reset and unlocked once more and the jog
   * repeated once, if no switch reads pressed any more. Jogs are refused meanwhile and for at least
   * `BACK_OFF_QUIET_MS`. Homed before → homed again, but `positionUnverified` until `$H`.
   */
  async function backOff(
    c: Connection,
    a: Extract<MachineAction, { kind: 'backOff' }>,
  ): Promise<AppResult<unknown>> {
    const where = 'machineHost.backOff'
    const state = machineState(c)
    const dir = c.alarm?.jog
    if (c.job !== undefined) return stateError('never during a run', state)
    if (c.backingOff === true) return fail('run.busy', 'already backing off', { where })
    if (c.alarm?.code !== 1 || dir === undefined)
      return fail('run.state', 'only after a hard limit raised while jogging', {
        where,
        data: { state },
        issues: [{ path: [], rule: 'notJogLimit', message: 'no hard limit from a jog' }],
      })
    const homedBefore = c.homedBeforeLimit === true
    c.backingOff = true
    c.jogBlockedUntil = timers.now() + BACK_OFF_QUIET_MS
    log.info({ jog: dir, distance: a.distance }, 'backing off a limit switch')
    try {
      // one try, and one more when the switch's release raised the alarm again
      for (let attempt = 0; ; attempt++) {
        const reset = await resetAfterLimit(c)
        if (reset.isErr()) return Err(reset.unwrapErr().withContext(where))
        const fresh = await c.sender.freshStatus()
        const move = backOffMove(
          dir,
          fresh?.pins ?? c.sender.status?.pins,
          a.distance,
          where,
          c.switchEnds,
        )
        if (move.isErr()) return move
        if (attempt > 0 && limitSwitches(fresh?.pins).length > 0)
          return fail('run.state', 'the limit switch is still pressed after backing off', {
            where,
            data: { pins: fresh?.pins ?? '' },
            issues: [{ path: [], rule: 'limitPressed', message: 'release the limit switch' }],
          })
        const unlocked = await c.sender.command('$X')
        if (unlocked.isErr()) return Err(unlocked.unwrapErr().withContext(where))
        c.alarm = undefined
        // DF771: the jog off the switch keeps the modal state too
        const dark = await laserDark(c)
        if (dark.isErr()) return Err(dark.unwrapErr().withContext(where))
        status.now()
        const v = move.unwrap()
        const pressed = limitSwitches(fresh?.pins)
        const jog = await c.sender.command(
          `$J=G21 G91 X${fmt(v[0])} Y${fmt(v[1])} Z${fmt(v[2])} F${fmt(a.feed)}`,
        )
        if (jog.isErr()) return Err(jog.unwrapErr().withContext(where))
        // the virtual machine: the axis leaves the switch as it moves off it
        if (c.controllerSide !== undefined && pressed.length > 0) {
          await pause(c, 20)
          c.controllerSide((e) => {
            for (const p of pressed) e.setLimitPin(p.toLowerCase() as 'x' | 'y' | 'z', false)
          })
        }
        const jogMs = travelTime(c, { from: [0, 0, 0], to: v, feed: a.feed, noOverride: true })
        const deadline = c.clock.now() + jogMs * 2 + 5000
        let again = false
        for (;;) {
          if (conn !== c) return notConnected()
          if (c.alarm !== undefined) {
            again = true
            break
          }
          const s = await c.sender.freshStatus()
          status.now()
          if (c.alarm !== undefined) {
            again = true
            break
          }
          if (s?.state === 'Idle') break
          if (c.clock.now() >= deadline)
            return stateError('the back-off did not end in time', s?.state ?? machineState(c))
          await pause(c, 50)
        }
        if (!again) break
        const code = (c.alarm as { code: number } | undefined)?.code
        if (code !== 1 || attempt > 0)
          return fail('machine.alarm', `alarm ${code ?? '?'} while backing off`, {
            where,
            data: { code: code ?? 0 },
          })
        log.info('the switch released with a hard limit: reset and back off once more')
      }
    } finally {
      c.backingOff = false
      c.jogBlockedUntil = Math.max(c.jogBlockedUntil ?? 0, timers.now())
    }
    c.jogEnd = undefined
    c.homedBeforeLimit = undefined
    if (homedBefore) {
      c.homed = true
      c.positionUnverified = true
    }
    log.info({ homed: c.homed }, 'backed off the limit switch')
    status.now()
    return Ok({ positionUnverified: homedBefore })
  }

  /** DF221: the calibration's port onto the connection (a fresh `?` per status). */
  function seekPort(c: Connection): SeekPort {
    const lost = () =>
      fail('machine.connection', 'no status report from the controller', {
        where: 'machineHost.workAreaCalibrate',
      })
    return {
      status: async () => {
        if (conn !== c) return notConnected()
        const s = await c.sender.freshStatus()
        if (s === undefined || conn !== c) return lost()
        return Ok({
          state: s.state,
          mpos: s.mpos,
          ...(s.pins === undefined ? {} : { pins: s.pins }),
        })
      },
      command: (line) =>
        conn !== c
          ? Promise.resolve(notConnected())
          : c.sender.command(line, { jog: line.startsWith('$J=') }),
      jogCancel: () => c.sender.realtime(REALTIME.jogCancel),
      resetCritical: () => resetAfterLimit(c),
      onAlarm: (listener) =>
        c.sender.onEvent((e) => {
          if (e.kind === 'alarm') listener(e.code)
        }),
      pause: (ms) => pause(c, ms),
      now: () => c.clock.now(),
    }
  }

  /**
   * DF221, Work area calibration (docs/modes/run.md#work-area-calibration-df221): homed (verified),
   * Idle, no run, homing on; `runWorkAreaSeek` with the controller's `$$`. Other actions wait
   * meanwhile (`DURING_CALIBRATION`). Lost steps or a missing far switch leave the position
   * unverified (runs wait for `$H`).
   */
  async function workAreaCalibrate(
    c: Connection,
    axes: readonly ('x' | 'y' | 'z')[],
    libraryTravel?: readonly [number, number, number],
  ): Promise<AppResult<unknown>> {
    const where = 'machineHost.workAreaCalibrate'
    const state = machineState(c)
    if (c.job !== undefined) return stateError('never during a run', state)
    if (!c.homed || c.positionUnverified === true)
      return fail(
        'run.state',
        'home the machine first: the calibration starts from the home switches',
        {
          where,
          data: { state },
          issues: [{ path: [], rule: 'notHomed', message: 'home first' }],
        },
      )
    if (state !== 'Idle') return stateError(`cannot calibrate in state ${state}`, state)
    const env = c.envelope
    if (env === undefined || (c.settings['22'] ?? 0) === 0)
      return fail('run.state', 'the controller reports no travel or has homing off ($22)', {
        where,
        data: { state },
        issues: [{ path: [], rule: 'noHoming', message: 'homing must be on' }],
      })
    if (c.backingOff === true) return fail('run.busy', 'backing off a limit switch', { where })
    c.calibrating = { step: 'settings', stop: false }
    c.jogEnd = undefined
    // a virtual machine at `max` (or a high scale) runs whole jogs between two polls: the seek
    // watches the pins every 20 ms of machine time, so it runs at most CALIBRATION_TIME_SCALE×
    const scale = c.clock.scale
    const slowed = scale === 'max' || scale > CALIBRATION_TIME_SCALE
    if (slowed) c.clock.setScale(CALIBRATION_TIME_SCALE)
    status.now()
    log.info(
      { axes, settings: { 20: c.settings['20'], 21: c.settings['21'] } },
      'calibrating the work area',
    )
    const r = await runWorkAreaSeek(seekPort(c), {
      axes,
      envelope: env,
      libraryTravel: libraryTravel === undefined ? undefined : [...libraryTravel],
      settings: c.settings,
      cancelled: () => c.calibrating?.stop === true || conn !== c,
      progress: (p) => {
        if (c.calibrating === undefined) return
        c.calibrating = { ...p, stop: c.calibrating.stop }
        status.now()
      },
    })
    c.calibrating = undefined
    c.jogEnd = undefined
    if (slowed && conn === c) c.clock.setScale(scale)
    const unverified = r.isOk()
      ? r.unwrap().positionUnverified
      : seekErrorFlags(r.unwrapErr()).positionUnverified
    if (unverified && c.homed) c.positionUnverified = true
    // DF1680: off until `restoreSettings` writes them
    if (r.isErr() && !seekErrorFlags(r.unwrapErr()).restored) {
      for (const k of SEEK_SETTINGS) c.settings[k] = 0
      if (c.envelope !== undefined) c.envelope = { ...c.envelope, softLimits: false }
    }
    if (conn === c) await c.sender.freshStatus()
    status.now()
    if (r.isErr()) {
      log.warn({ err: r.unwrapErr().toJSON() }, 'work area calibration stopped')
      return Err(r.unwrapErr().withContext(where))
    }
    log.info({ result: r.unwrap() }, 'work area calibrated')
    return Ok(r.unwrap())
  }

  /**
   * DF221: `$20`/`$21` written back after a calibration the connection lost (main's pending
   * restore); Idle or Alarm, no run. Answers the lines written.
   */
  async function restoreSettings(
    c: Connection,
    settings: Partial<Record<'20' | '21', number>>,
  ): Promise<AppResult<unknown>> {
    const where = 'machineHost.restoreSettings'
    const state = machineState(c)
    if (c.job !== undefined) return stateError('never during a run', state)
    if (state !== 'Idle' && !state.startsWith('Alarm'))
      return stateError(`cannot write settings in state ${state}`, state)
    // DF1680: asked again and again after a calibration: never into a controller that does not
    // answer, whose silence would only end the connection
    if (inCriticalAlarm(c)) return stateError('reset the controller first', state)
    const now = await c.sender.freshStatus()
    if (now === undefined || conn !== c)
      return fail('machine.connection', 'no status report from the controller', { where })
    if (now.state !== 'Idle' && !now.state.startsWith('Alarm'))
      return stateError(`cannot write settings in state ${now.state}`, now.state)
    const lines = settingLines(settings)
    let refused: AppError | undefined
    for (const k of SEEK_SETTINGS) {
      const v = settings[k]
      if (v === undefined) continue
      const w = await c.sender.command(`$${k}=${v}`)
      if (w.isErr()) {
        refused ??= w.unwrapErr().withContext(where)
        // DF1680: one the controller does not take (`$20=1` without homing) leaves the other
        if (w.unwrapErr().code === 'machine.error') continue
        return Err(refused)
      }
      c.settings[k] = v
      if (k === '20' && c.envelope !== undefined)
        c.envelope = { ...c.envelope, softLimits: v !== 0 }
    }
    if (refused !== undefined) return Err(refused)
    c.settingsRestored = lines
    log.info({ lines }, 'settings restored after an interrupted work area calibration')
    status.now()
    return Ok({ lines })
  }

  /**
   * Hardening DF233: settings written one line at a time and `$$` read back
   * (docs/modes/run-grbl-settings.md#the-write): Idle or Alarm (not a critical one before its
   * reset), no job, no back-off. The read-back becomes the connection's settings: the envelope,
   * inch reports and laser mode follow it; a frame or step-scale setting written while homed leaves
   * the position unverified (runs wait for `$H`).
   */
  async function writeSettingsAction(
    c: Connection,
    changes: readonly SettingChange[],
  ): Promise<AppResult<unknown>> {
    const where = 'machineHost.writeSettings'
    const state = machineState(c)
    const refuse = (message: string) =>
      fail('run.state', message, {
        where,
        data: { state },
        issues: [{ path: [], rule: 'notIdle', message: 'Idle or Alarm, nothing running' }],
      })
    if (c.job !== undefined) return refuse('settings are never written during a run')
    if (c.backingOff === true) return fail('run.busy', 'backing off a limit switch', { where })
    if (state !== 'Idle' && !state.startsWith('Alarm'))
      return refuse(`cannot write settings in state ${state}`)
    if (inCriticalAlarm(c)) return refuse('reset the controller first (a hard or soft limit alarm)')
    const checked = checkSettingChanges(changes, c.settings, where)
    if (checked.isErr()) return checked
    log.info({ lines: checked.unwrap().map(settingLine) }, 'writing settings')
    const outcome = await writeSettings(
      {
        command: (line) => (conn !== c ? Promise.resolve(notConnected()) : c.sender.command(line)),
        readSettings: () =>
          conn !== c ? Promise.resolve(notConnected()) : c.sender.readSettings(),
      },
      checked.unwrap(),
      c.settings,
    )
    if (conn !== c) return Ok(outcome)
    if (outcome.settings !== undefined) {
      takeSettings(c, outcome.settings)
      c.envelope = envelopeOf(c.settings, c.build)
      c.inches = c.settings['13'] === 1
    }
    const moved = outcome.results.some(
      (r) => HOME_AGAIN.has(r.n) && (r.status === 'written' || r.status === 'differs'),
    )
    if (moved && c.homed) c.positionUnverified = true
    c.settingsWrites = (c.settingsWrites ?? 0) + 1
    c.jogEnd = undefined
    log.info(
      { results: outcome.results, stopped: outcome.stopped },
      'settings written and read back',
    )
    status.now()
    return Ok(outcome)
  }

  /**
   * v0.5 RV8: one probe of the repeatability target (docs/modes/run-machine.md#homing-repeatability-rv8)
   * through `runTargetProbe`; homed, Idle, no run. The virtual operator lays the target under the
   * start (physical: the homing scatter shows in the contact) and takes it away afterwards.
   */
  async function targetProbe(c: Connection, a: TargetProbeAction): Promise<AppResult<unknown>> {
    const where = 'machineHost.targetProbe'
    const state = machineState(c)
    if (c.job !== undefined) return stateError('cannot probe during a run', state)
    if (state !== 'Idle') return stateError(`cannot probe in state ${state}`, state)
    if (!c.homed)
      return stateError('home the machine first: the target is in machine coordinates', state)
    const emu = c.emulator
    if (emu !== undefined) {
      const below = a.at[2] - Math.min(5, a.zDistance / 2)
      if (a.probe.kind === 'zPlate') emu.setProbePlate(below)
      else {
        const size = a.plateSize ?? 50
        const wall = a.probe.wallOffset ?? [0, 0]
        const t = a.probe.plateThickness ?? 0
        // the corner within the reach of the start, the plate's top `below`
        const inset = Math.min(a.reach / 2, 5)
        emu.setProbeScene({
          targets: [
            {
              kind: 'cornerPlate',
              corner: [a.at[0] + a.corner[0] * inset, a.at[1] + a.corner[1] * inset, below - t],
              thickness: t,
              size,
              wallOffset: wall,
              facing: a.corner,
            },
          ],
        })
      }
      emu.setProbeTip({
        shape: a.probe.kind === '3d' ? 'ball' : 'cylinder',
        radius: a.probe.tipDiameter / 2,
      })
    }
    c.jogEnd = undefined
    const travel = probeTravel(c)
    const { kind: _kind, plateSize: _size, ...spec } = a
    const r = await runTargetProbe(probePort(c), {
      ...spec,
      ...(travel === undefined ? {} : { travel }),
      ...floorOf(c),
      inches: c.inches,
    })
    if (emu !== undefined) {
      emu.setProbePlate(undefined)
      emu.setProbeScene(touchScene(c))
      emu.setProbeTip({ shape: 'cylinder', radius: 0 })
    }
    await c.sender.freshStatus()
    status.now()
    if (r.isErr()) return Err(r.unwrapErr().withContext(where))
    log.info({ reading: r.unwrap() }, 'probed the repeatability target')
    return Ok(r.unwrap())
  }

  /**
   * v0.5 RV10: one surface map point (docs/modes/run-surface.md#probing-a-map) through
   * `probeSurfacePoint`; Idle without a run. The virtual operator's stock top is a height field
   * tilted by `VIRTUAL_TILT` about the G54 X/Y, at the virtual stock's top, else G54 Z once Z was
   * zeroed, else 5 mm under the first point's start; laid for the point and taken away after.
   */
  async function surfacePoint(c: Connection, a: SurfacePointAction): Promise<AppResult<unknown>> {
    const where = 'machineHost.surfacePoint'
    const state = machineState(c)
    if (c.job !== undefined) return stateError('cannot probe during a run', state)
    if (state !== 'Idle') return stateError(`cannot probe in state ${state}`, state)
    const s = c.sender.status
    if (s === undefined) return stateError('no status report yet', state)
    const emu = c.emulator
    if (emu !== undefined && a.bed === true && c.sim !== undefined) {
      // DF227 SM8: a simulation's bed map reads the simulation's one bed
      emu.setProbeScene({ targets: [simBed(c, c.sim)] })
      emu.setProbeTip({ shape: 'cylinder', radius: 0 })
    } else if (emu !== undefined && a.bed === true) {
      // RV11: the virtual bed, laid once per connection under the virtual stock (or the start)
      const travel = c.envelope?.travel ?? [800, 600, 100]
      if (c.virtualBed === undefined) c.virtualBed = laidStock(c)?.min[2] ?? s.mpos[2] - 20
      emu.setProbeScene({
        targets: [{ kind: 'heightField', ...virtualBed(travel, c.virtualBed) }],
      })
      emu.setProbeTip({ shape: 'cylinder', radius: 0 })
    } else if (emu !== undefined && c.sim !== undefined) {
      // DF227 SM5: the map probes the simulated stock as cut, with the bit in the spindle
      emu.setProbeScene({ targets: [stockTarget(c.sim, true)] })
      emu.setProbeTip({ shape: 'cylinder', radius: 0 })
    } else if (emu !== undefined) {
      const wz = c.workZero
      const key = wz.join(',')
      if (c.virtualSurface?.key !== key) {
        const stock = c.virtualStock?.stock
        const z = stock !== undefined ? stock.max[2] : wz[2] < 0 ? wz[2] : s.mpos[2] - 5
        c.virtualSurface = { key, z }
      }
      emu.setProbeScene({
        targets: [
          {
            kind: 'heightField',
            z: c.virtualSurface.z,
            tilt: VIRTUAL_TILT,
            origin: [wz[0], wz[1]],
          },
        ],
      })
      emu.setProbeTip({ shape: 'cylinder', radius: 0 })
    }
    c.jogEnd = undefined
    const travel = probeTravel(c)
    const { kind: _kind, bed, ...spec } = a
    const r = await probeSurfacePoint(probePort(c), {
      ...spec,
      ...(travel === undefined ? {} : { travel }),
      // a bed map being taken: not above the old one
      ...floorOf(c, bed !== true),
      inches: c.inches,
    })
    if (emu !== undefined) emu.setProbeScene(touchScene(c))
    await c.sender.freshStatus()
    status.now()
    if (r.isErr()) return Err(r.unwrapErr().withContext(where))
    return Ok(r.unwrap())
  }

  /** RV1: `run.state` with a rule (docs/modes/run-machine.md#spindle-while-jogging-rv1). */
  function spindleRefused(message: string, state: string, rule: string): AppResult<never> {
    return fail('run.state', message, {
      where: 'machineHost.spindle',
      data: { state },
      issues: [{ path: ['on'], rule, message }],
    })
  }

  /**
   * RV1, spindle on (docs/modes/run-machine.md#spindle-while-jogging-rv1): in Idle without a run
   * the spindle override back to 100 %, `M3 S<rpm>` and from off the spin-up dwell; in a jog with
   * the spindle on from Run a speed change through the spindle override; refused otherwise.
   */
  async function spindleOn(
    c: Connection,
    a: SpindleAction,
    word: 'M3' | 'M4' = 'M3',
  ): Promise<AppResult<unknown>> {
    const state = machineState(c)
    const rpm = a.rpm
    if (rpm === undefined)
      return fail('input.malformed', 'spindle on needs rpm', {
        where: 'machineHost.spindle',
        issues: [{ path: ['rpm'], rule: 'required', message: 'give rpm' }],
      })
    if (c.job !== undefined)
      return spindleRefused('the run controls the spindle', state, 'runSpindle')
    if (c.laserMode)
      return spindleRefused(
        'the controller is in laser mode ($32=1): no spindle control',
        state,
        'laserMode',
      )
    if (c.spindleStopping === true)
      return spindleRefused('the spindle is stopping', state, 'spindleStopping')
    if (state.startsWith('Jog')) {
      const base = c.manualSpindle?.rpm
      if (base === undefined || (c.sender.status?.spindle ?? 0) <= 0)
        return spindleRefused(
          'the spindle turns on only while the machine is idle: stop the jog first',
          state,
          'spindleNotIdle',
        )
      // GRBL takes no S in a jog: the speed changes through the spindle override (DF85 steps)
      const percent = Math.round((rpm / base) * 100)
      const { min, max } = overrideLimits('grbl').spindle
      if (percent < min || percent > max)
        return fail('input.malformed', `${rpm} rpm is ${percent} % of S ${base}`, {
          where: 'machineHost.spindle',
          issues: [
            {
              path: ['rpm'],
              rule: 'overrideRange',
              message: `during a jog the override takes ${min}–${max} % of S ${base} rpm`,
            },
          ],
        })
      const r = await overrideInTurn(() =>
        overrideTo(c, { kind: 'overrideTo', which: 'spindle', percent }),
      )
      if (r.isErr()) return r
      return Ok({ spindle: c.sender.status?.spindle ?? 0 })
    }
    if (state !== 'Idle') return stateError(`cannot turn the spindle on in state ${state}`, state)
    const wasOn = (c.sender.status?.spindle ?? 0) > 0
    // the asked speed is what turns: an override left from a run or a jog goes back to 100 %
    const ov = c.sender.status?.overrides?.spindle
    if (ov !== undefined && ov !== 100) {
      const reset = c.sender.realtime(OVERRIDE.spindleReset)
      if (reset.isErr()) return reset
    }
    const dwell = wasOn ? 0 : (a.dwellSeconds ?? 0)
    log.info({ rpm, dwell }, 'spindle on')
    const on = await c.sender.command(`${word} S${fmt(rpm)}`)
    if (on.isErr()) return Err(on.unwrapErr().withContext('machineHost.spindle'))
    c.manualSpindle = { rpm }
    if (dwell > 0) {
      const d = await c.sender.command(`G4 P${fmt(dwell)}`, { timeoutMs: dwell * 1000 + 10_000 })
      if (d.isErr()) return Err(d.unwrapErr().withContext('machineHost.spindle'))
    }
    const fresh = await c.sender.freshStatus()
    status.now()
    return Ok({ spindle: fresh?.spindle ?? c.sender.status?.spindle ?? 0 })
  }

  /**
   * RV1, spindle off, always (docs/modes/run-machine.md#spindle-while-jogging-rv1): `M5` in Idle
   * (or at a tool-change wait); in a jog the jog cancel first, a report saying Idle, then `M5`
   * (never `M5` in Jog: `error:9`); a jog that does not end in time, or a spindle turning in any
   * other state, is stopped by a reset. Refused while a run streams (Stop stops it).
   */
  async function spindleOff(c: Connection): Promise<AppResult<unknown>> {
    const where = 'machineHost.spindle'
    const turning = () => (c.sender.status?.spindle ?? 0) > 0
    const off = async (): Promise<AppResult<unknown>> => {
      const r = await c.sender.command('M5')
      if (r.isErr()) return Err(r.unwrapErr().withContext(where))
      c.manualSpindle = undefined
      const fresh = await c.sender.freshStatus()
      status.now()
      return Ok({ spindle: fresh?.spindle ?? 0 })
    }
    const resetToStop = (): AppResult<unknown> => {
      log.warn({ state: machineState(c) }, 'spindle off by a reset')
      c.jogEnd = undefined
      const r = c.sender.realtime(REALTIME.reset)
      if (r.isErr()) return r
      c.manualSpindle = undefined
      return fail('machine.reset', 'the controller was reset to stop the spindle: home again', {
        where,
        data: { state: machineState(c) },
        issues: [{ path: ['on'], rule: 'spindleReset', message: 'the spindle stopped by a reset' }],
      })
    }
    if (c.job !== undefined && c.job.phase !== 'toolChange')
      return spindleRefused(
        'the run controls the spindle: Stop stops the run and the spindle',
        machineState(c),
        'runSpindle',
      )
    const state = machineState(c)
    if (state === 'Idle') return off()
    if (state.startsWith('Jog')) {
      c.spindleStopping = true
      try {
        c.jogEnd = undefined
        const cancel = c.sender.realtime(REALTIME.jogCancel)
        if (cancel.isErr()) return resetToStop()
        // machine time, as a feed hold's wait for Hold:0
        const deadline = c.clock.now() + FEED_HOLD_MS
        while (c.clock.now() < deadline) {
          const s = await c.sender.freshStatus()
          status.now()
          if (conn !== c) return notConnected()
          if (s?.state === 'Idle') return await off()
          if (s !== undefined && !s.state.startsWith('Jog')) break
          await new Promise<void>((resolve) => c.clock.schedule(c.clock.now() + 50, resolve))
        }
        return machineState(c) === 'Idle' ? await off() : resetToStop()
      } finally {
        c.spindleStopping = false
      }
    }
    // Alarm and the door stop the spindle themselves; anything else turning: a reset
    if (!turning()) {
      c.manualSpindle = undefined
      return Ok({ spindle: 0 })
    }
    return resetToStop()
  }

  /**
   * Hardening DF243, the spindle in a run's feed hold (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243):
   * `stop` sends GRBL's spindle stop override (`0x9E`) once motion has stopped (`Hold:0`, a run
   * held by the app or the machine's hold button; not at a tool-change or `M0` wait, not while
   * decelerating, not in a door or laser mode) and waits for a report with the spindle off. Not
   * `stop` sends `0x9E` again, waits for the spindle to turn and then the spin-up time
   * (`DEFAULT_SPIN_UP_SECONDS`) before it answers, so `job.resume` moves only with the spindle up
   * to speed. Idempotent: a stop of a stopped spindle (or a start of a turning one) sends nothing.
   * One at a time (`0x9E` toggles).
   */
  function holdSpindle(c: Connection, stop: boolean): Promise<AppResult<unknown>> {
    const next = (c.holdSpindleChain ?? Promise.resolve()).then(() =>
      stop ? holdSpindleStop(c) : holdSpindleStart(c),
    )
    c.holdSpindleChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  function holdSpindleRefused(message: string, state: string, rule: string): AppResult<never> {
    return fail('run.state', message, {
      where: 'machineHost.holdSpindle',
      data: { state },
      issues: [{ path: ['stop'], rule, message }],
    })
  }

  /** Waits (machine time) for a fresh report that `done` accepts while the run stays held. */
  async function awaitHoldReport(
    c: Connection,
    done: (s: SenderStatus) => boolean,
  ): Promise<SenderStatus | undefined> {
    const deadline = c.clock.now() + HOLD_SPINDLE_REPORT_MS
    while (c.clock.now() < deadline) {
      const s = await c.sender.freshStatus()
      status.now()
      if (conn !== c || s === undefined || s.state !== 'Hold:0') return undefined
      if (done(s)) return s
      await new Promise<void>((resolve) => c.clock.schedule(c.clock.now() + 50, resolve))
    }
    return undefined
  }

  async function holdSpindleStop(c: Connection): Promise<AppResult<unknown>> {
    if (conn !== c) return notConnected()
    if (c.holdSpindle === 'stopped') return Ok({ holdSpindle: 'stopped' })
    await c.sender.freshStatus()
    const state = machineState(c)
    if (c.laserMode)
      return holdSpindleRefused('the controller is in laser mode ($32=1)', state, 'laserMode')
    if (c.job === undefined || c.sender.phase !== 'held')
      return holdSpindleRefused(
        'the spindle stops here only while a run is held (feed hold)',
        state,
        'notHeld',
      )
    if (state === 'Hold:1')
      return holdSpindleRefused(
        'the machine is still stopping: wait until it stands still',
        state,
        'holding',
      )
    if (state !== 'Hold:0')
      return holdSpindleRefused(`cannot stop the spindle in state ${state}`, state, 'notHeld')
    if ((c.sender.status?.spindle ?? 0) <= 0)
      return holdSpindleRefused('the spindle is already off', state, 'spindleOff')
    const sent = c.sender.realtime(OVERRIDE.spindleStop)
    if (sent.isErr()) return sent
    c.holdSpindle = 'stopping'
    log.info({ state }, 'spindle stop in the hold')
    const s = await awaitHoldReport(c, (r) => r.spindle <= 0)
    if (s === undefined) {
      if (c.holdSpindle === 'stopping') c.holdSpindle = undefined
      return holdSpindleRefused(
        'the controller did not report the spindle stopped',
        machineState(c),
        'notStopped',
      )
    }
    c.holdSpindle = 'stopped'
    status.now()
    return Ok({ holdSpindle: 'stopped' })
  }

  async function holdSpindleStart(c: Connection): Promise<AppResult<unknown>> {
    if (conn !== c) return notConnected()
    // nothing stopped here (or GRBL restored it already): nothing to start
    if (c.holdSpindle !== 'stopped') return Ok({})
    await c.sender.freshStatus()
    const state = machineState(c)
    if (state !== 'Hold:0') {
      if (!state.startsWith('Hold')) c.holdSpindle = undefined
      return holdSpindleRefused(`cannot start the spindle in state ${state}`, state, 'notHeld')
    }
    const sent = c.sender.realtime(OVERRIDE.spindleStop)
    if (sent.isErr()) return sent
    c.holdSpindle = 'starting'
    status.now()
    log.info({ seconds: DEFAULT_SPIN_UP_SECONDS }, 'spindle restore in the hold')
    const turning = await awaitHoldReport(c, (r) => r.spindle > 0)
    if (turning === undefined) {
      if (c.holdSpindle === 'starting')
        c.holdSpindle = machineState(c) === 'Hold:0' ? 'stopped' : undefined
      status.now()
      return holdSpindleRefused(
        'the controller did not report the spindle turning',
        machineState(c),
        'notStarted',
      )
    }
    // the spin-up time, as the program's own dwell after M3
    await new Promise<void>((resolve) =>
      c.clock.schedule(c.clock.now() + DEFAULT_SPIN_UP_SECONDS * 1000, resolve),
    )
    const after = await awaitHoldReport(c, () => true)
    if (c.holdSpindle === 'starting') c.holdSpindle = undefined
    status.now()
    if (after === undefined)
      return holdSpindleRefused(
        'the hold ended while the spindle spun up',
        machineState(c),
        'notHeld',
      )
    return Ok({ spindle: after.spindle })
  }

  /** DF234 LZ4: in laser mode the spindle override is the laser's power: never over 100 %. */
  function laserPowerCap(c: Connection, where: string): AppResult<never> | undefined {
    if (!c.laserMode) return undefined
    const message = 'the laser power override goes no higher than 100 %'
    return fail('run.state', message, {
      where,
      data: { state: machineState(c) },
      issues: [{ path: ['spindle'], rule: 'laserPower', message }],
    })
  }

  /** After every override change asked before it. */
  function overrideInTurn<T>(change: () => Promise<T>): Promise<T> {
    const next = overrideChain.then(change)
    overrideChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  /** DF1227: the feed override stays while a test fire burns: its time was checked at it. */
  function feedKept(c: Connection, which: OverrideAction['which']): AppResult<never> | undefined {
    if (which !== 'feed' || c.job?.laserStep !== 'testFire') return undefined
    return fail('run.state', 'the feed override stays while a test fire burns', {
      where: 'machineHost.override',
      data: { state: machineState(c), step: 'testFire' },
      issues: [{ path: ['which'], rule: 'laserBusy', message: 'wait for its end' }],
    })
  }

  /** One override byte (docs/modes/run-machine.md#overrides-m6); answers the overrides reported. */
  async function override(c: Connection, a: OverrideAction): Promise<AppResult<unknown>> {
    const where = 'machineHost.override'
    const byte =
      a.which === 'rapid'
        ? RAPID_BYTES[a.action]
        : (OVERRIDE_BYTES[a.which] as Partial<Record<string, RealtimeCommand>>)[a.action]
    if (byte === undefined)
      return fail('input.malformed', `${a.action} is not a ${a.which} override`, {
        where,
        issues: [
          {
            path: ['action'],
            rule: 'overrideStep',
            message: a.which === 'rapid' ? 'give 100, 50 or 25' : 'give reset, +10, -10, +1 or -1',
          },
        ],
      })
    if (inCriticalAlarm(c))
      return stateError('the controller is in a critical alarm: reset it first', machineState(c))
    const up = a.action === '+10' ? 10 : a.action === '+1' ? 1 : 0
    if (a.which === 'spindle' && up > 0 && c.laserMode) {
      // what GRBL has now, not the last `Ov` reported; not known: not raised
      const now = await c.sender.freshOverrides()
      if ((now?.spindle ?? 100) + up > 100) {
        const over = laserPowerCap(c, where)
        if (over !== undefined) return over
      }
    }
    const kept = feedKept(c, a.which)
    if (kept !== undefined) return kept
    const sent = c.sender.realtime(byte)
    if (sent.isErr()) return sent
    // GRBL reports `Ov` on the next status after a change
    const fresh = await c.sender.freshStatus()
    status.now()
    return Ok({ overrides: fresh?.overrides ?? c.sender.status?.overrides })
  }

  /**
   * Feed or spindle override to a target percent (DF85, docs/modes/run-machine.md#overrides-m6):
   * the shortest coarse/fine steps from the last reported `Ov` (a reset first when none is
   * known), a gap between bytes, then a fresh report; a value off target is stepped again from
   * what was reported (another round), at most `OVERRIDE_ROUNDS` times.
   */
  async function overrideTo(c: Connection, a: OverrideToAction): Promise<AppResult<unknown>> {
    const where = 'machineHost.override'
    const limits = overrideLimits('grbl')
    const range = limits[a.which]
    if (a.percent < range.min || a.percent > range.max)
      return fail('input.malformed', `${a.which} override ${a.percent} % is out of range`, {
        where,
        issues: [
          {
            path: [a.which],
            rule: 'overrideRange',
            message: `the controller takes ${range.min}–${range.max} %`,
          },
        ],
      })
    if (inCriticalAlarm(c))
      return stateError('the controller is in a critical alarm: reset it first', machineState(c))
    if (a.which === 'spindle' && a.percent > 100) {
      const over = laserPowerCap(c, where)
      if (over !== undefined) return over
    }
    // a laser's power: from what GRBL has now (the steps reset to 100 % rather than pass it)
    const power = a.which === 'spindle' && c.laserMode
    for (let round = 0; round < OVERRIDE_ROUNDS; round++) {
      const now = power ? await c.sender.freshOverrides() : c.sender.status?.overrides
      const steps = overrideSteps(now?.[a.which], a.percent, range, limits)
      if (steps.length === 0) break
      for (const [i, step] of steps.entries()) {
        if (i > 0) await new Promise<void>((r) => void timers.setTimeout(r, OVERRIDE_BYTE_GAP_MS))
        // the head changed meanwhile: steps for the spindle do not go to the laser
        if (a.which === 'spindle' && c.laserMode && !power) {
          const over = laserPowerCap(c, where)
          if (over !== undefined) return over
        }
        const kept = feedKept(c, a.which)
        if (kept !== undefined) return kept
        const sent = c.sender.realtime(OVERRIDE_BYTES[a.which][step])
        if (sent.isErr()) return sent
      }
      // GRBL reports `Ov` on the next status after a change; without one, no second round
      const fresh = await c.sender.freshStatus()
      if (fresh?.overrides === undefined || fresh.overrides[a.which] === a.percent) break
    }
    status.now()
    return Ok({ overrides: c.sender.status?.overrides })
  }

  /**
   * DF1660: a jog was not confirmed (docs/modes/run-machine.md#a-jog-without-an-answer-df1660): the
   * next one counts from a report again, and not before the operator can have read it. Homed, G54
   * and the alignment stand: a jog changes none of them, and the position is the controller's own.
   */
  function jogLost(c: Connection, e: AppError): AppResult<never> {
    c.jogEnd = undefined
    c.jogQueue = undefined
    c.jogLostUntil = timers.now() + JOG_LOST_QUIET_MS
    status.now()
    return Err(e)
  }

  /**
   * Continuous jog (hold to jog, docs/modes/run-machine.md#machine-readiness-m3): an absolute
   * machine move to the travel edge in the direction of `by` (one axis), ended by a jog cancel.
   * The exact edge (`0` or `−travel`) never trips GRBL's soft-limit check on rounding.
   */
  async function jogToEdge(c: Connection, by: Vec3, feed: number): Promise<AppResult<unknown>> {
    const where = 'machineHost.jog'
    const axes = [0, 1, 2].filter((i) => by[i] !== 0)
    if (axes.length !== 1)
      return fail('input.malformed', 'a continuous jog moves exactly one axis', {
        where,
        issues: [{ path: ['by'], rule: 'oneAxis', message: 'give one non-zero axis' }],
      })
    const i = axes[0]!
    const env = c.envelope
    if (env === undefined) return stateError('the machine travel is not known yet', machineState(c))
    // v0.5 RV7: to the work area's bound (the margin in) when one is marked, else the travel's end
    const area = areaOf(c)
    const b = limitBounds({ ...env, workArea: area })
    const edge = by[i]! > 0 ? b.max[i]! : b.min[i]!
    const base = c.jogEnd ?? c.sender.status?.mpos
    const axis = AXES[i]!
    if (base !== undefined && (by[i]! > 0 ? base[i]! >= edge - 1e-3 : base[i]! <= edge + 1e-3))
      return fail(
        'run.travel',
        `${axis.toUpperCase()} is at the end of its ${area === undefined ? 'travel' : 'work area'}`,
        {
          where,
          data: {
            axis,
            target: base[i]!,
            min: b.min[i]!,
            max: b.max[i]!,
            atEdge: true,
            ...(area === undefined ? {} : { workArea: true }),
          },
        },
      )
    const queued = c.jogEnd === undefined ? [] : (c.jogQueue ?? [])
    const r = await c.sender.command(
      `$J=G21 G53 G90 ${axis.toUpperCase()}${fmt(edge)} F${fmt(feed)}`,
      { timeoutMs: jogLimit(queued), jog: true },
    )
    if (r.isErr()) {
      const e = r.unwrapErr()
      if (isJogUnconfirmed(e)) return jogLost(c, e)
      if (e.code === 'machine.error' && e.frames[0]?.data?.['code'] === 15)
        return travelError(undefined)
      return Err(e)
    }
    const at = (k: number) => (k === i ? edge : (base?.[k] ?? 0))
    c.jogEnd = base === undefined ? undefined : [at(0), at(1), at(2)]
    // DF214: the hold's segment, after the jogs still queued
    const dir: JogDirection = [0, 0, 0].map((_, k) => (k === i ? (by[i]! > 0 ? 1 : -1) : 0)) as [
      -1 | 0 | 1,
      -1 | 0 | 1,
      -1 | 0 | 1,
    ]
    c.jogQueue =
      base === undefined || c.jogEnd === undefined
        ? []
        : [
            ...queued,
            {
              from: base,
              to: c.jogEnd,
              dir,
              ms: travelTime(c, { from: base, to: c.jogEnd, feed, noOverride: true }),
            },
          ]
    return Ok(undefined)
  }

  /**
   * v0.5 RV7: the work area's bound while homed (positions before homing mean nothing), with the
   * margin in; undefined without marks or a travel.
   */
  function areaOf(c: Connection): Bounds | undefined {
    if (!c.homed || c.workArea === undefined || c.envelope === undefined) return undefined
    return workAreaBounds(
      c.envelope.travel,
      c.workArea,
      c.envelope.homingMask,
      c.envelope.forcedOrigin === true,
    )
  }

  /**
   * A jog's end against the travel (with soft limits on, as GRBL) and the work area (RV7, never
   * further out than the jog's start: `limitViolation`).
   */
  function jogViolation(c: Connection, end: Vec3, from: Vec3 | undefined) {
    const env = c.envelope
    if (env === undefined) return undefined
    const area = areaOf(c)
    if (env.softLimits) return limitViolation({ ...env, workArea: area }, end, from)
    if (area === undefined) return undefined
    // soft limits off: the work area only (a huge travel never binds)
    return limitViolation({ travel: [1e9, 1e9, 1e9], workArea: area }, end, from)
  }

  /** v0.5 RV11: the probe runner's floor while homed (`withMap: false`: the plane only). */
  function floorOf(c: Connection, withMap = true): { floor?: ProbeFloor } {
    if (!c.homed) return {}
    const f = floorFunction(c.floor, withMap)
    return f === undefined ? {} : { floor: f }
  }

  /**
   * DF170: how far Probe Z may seek down from MPos Z `z`: homed with a known Z travel, to its
   * bottom (`−$132`, 0.01 mm inside; also cut to `maxTravel` when given); else `maxTravel` or the
   * 25 mm default (the position is unknown). The runner cuts it further to the work area and the bed.
   */
  function probeZDistance(c: Connection, z: number, maxTravel: number | undefined): number {
    const env = c.envelope
    const tz = env?.travel[2]
    if (!c.homed || env === undefined || tz === undefined || !(tz > 0))
      return maxTravel ?? PROBE_DEFAULTS.maxTravel
    // the bottom of the Z travel in the build's frame (DF174)
    const toBottom = Math.max(0, z - travelRange(env, 2)[0] - 0.01)
    return Math.min(maxTravel ?? Infinity, toBottom)
  }

  /** The probe runner's travel: the work area's bound (RV7), else the travel with soft limits. */
  function probeTravel(c: Connection): Bounds | undefined {
    const env = c.envelope
    if (env === undefined) return undefined
    const area = areaOf(c)
    if (area !== undefined) return area
    return env.softLimits ? limitBounds(env) : undefined
  }

  /** `run.travel`: a jog outside `[−travel, 0]` or the work area, in words (docs/modes/run.md DF33). */
  function travelError(
    v: LimitViolation | undefined,
    what: 'jog' | 'move' = 'jog',
  ): AppResult<never> {
    const where = 'machineHost.jog'
    if (v === undefined)
      return fail('run.travel', 'the jog would leave the machine travel (GRBL error 15)', { where })
    const A = v.axis.toUpperCase()
    const limit = v.target > v.max ? `max ${fmt(v.max)} mm` : `min ${fmt(v.min)} mm`
    const bounds = v.workArea === true ? 'work area' : 'travel'
    return fail(
      'run.travel',
      `${A} would leave the ${bounds}: ${limit}, the ${what} would end at ${fmt(v.target)} mm`,
      {
        where,
        data: {
          axis: v.axis,
          target: v.target,
          min: v.min,
          max: v.max,
          ...(v.workArea === true ? { workArea: true } : {}),
        },
      },
    )
  }

  /**
   * Starts streaming after re-checking what main checked the program against: the target, the
   * machine copy and the G54 (read again with `$#`), on a status report taken now. The job is
   * registered first, so no jog or work-zero change slips in between; a stop or disconnect during
   * the checks makes the start refuse with `op.aborted` (the sender never streams).
   */
  async function jobStart(
    jobId: string,
    program: HostProgram,
    expect: { workZero: Vec3; machineKey: string; target: TargetKind },
    laser: RunLaser | undefined,
    laserSafety: boolean,
    laserTest: LaserJobKind | undefined,
    zeroTool: ZeroTool | undefined,
    zeroFrom: ZeroTool | undefined,
  ): Promise<AppResult<void>> {
    const where = 'machineHost.jobStart'
    const c = conn
    if (c === undefined) return notConnected()
    if (c.job !== undefined) return fail('run.busy', `job ${c.job.jobId} is running`, { where })
    if (c.calibrating !== undefined)
      return fail('run.busy', 'the work area calibration is running', { where })
    if (c.laserWay === true) return fail('run.busy', 'the laser part is being shown', { where })
    if (c.console !== undefined) return fail('run.busy', 'the console is sending a line', { where })
    const pf = preflight(program.lines, where)
    if (pf.isErr()) return pf
    // DF1552: whatever built the program: a Z0 on a surface of unknown depth is no Z0 on the top
    const unread = unreadZeroLevels(program)
    if (unread.length > 0)
      return fail('run.program', `line ${unread[0]!.line}: ${unreadZeroText(unread[0]!)}`, {
        where,
        issues: unread.map((u) => ({
          path: ['lines', u.line - 1],
          rule: 'zeroLevel',
          message: `line ${u.line}: ${unreadZeroText(u)}`,
          params: { line: u.line },
        })),
      })
    const heads = headStart(c, program.lines, laser, laserSafety)
    if (heads.isErr()) return Err(heads.unwrapErr())
    let checked: () => void = () => {}
    const job: Job = {
      jobId,
      phase: 'streaming',
      level: 0,
      startedAt: c.clock.now(),
      streaming: false,
      stopRequested: false,
      checked: new Promise<void>((r) => (checked = r)),
      laser,
      lines: program.lines,
      ...(program.toolChanges === undefined ? {} : { toolChanges: program.toolChanges }),
      stretches: heads.unwrap(),
      travel: hasToolWait(program.lines) ? surveyTravel(program.lines) : [],
      laserTest,
      zeroTool,
      zeroFrom,
    }
    c.job = job
    c.laserDark = undefined
    c.headRestored = undefined
    c.jogEnd = undefined
    // RV1: the program sends its own M3
    c.manualSpindle = undefined
    try {
      return await checkAndStream(c, job, program, expect)
    } finally {
      checked()
    }
  }

  async function checkAndStream(
    c: Connection,
    job: Job,
    program: HostProgram,
    expect: { workZero: Vec3; machineKey: string; target: TargetKind },
  ): Promise<AppResult<void>> {
    const where = 'machineHost.jobStart'
    const jobId = job.jobId
    // DF1731: a Reset, jog cancel or feed hold during the checks stops the start as Stop does
    const asked = () => (c.moveStops ?? 0) - (c.releases ?? 0)
    const stops = asked()
    const stopped = () => job.stopRequested || asked() !== stops
    const refuse = (r: AppResult<never>): AppResult<void> => {
      if (c.job === job) c.job = undefined
      status.now()
      // stopped while checking: the stop wins over whatever the checks ran into (a closed sender)
      return stopped() ? fail('op.aborted', 'the run was stopped before it started', { where }) : r
    }
    const mismatch = (rule: string, message: string, data: Record<string, unknown>) =>
      fail('run.state', message, {
        where,
        data: { state: machineState(c), ...data },
        issues: [{ path: ['expect'], rule, message }],
      })
    if (expect.target !== c.target)
      return refuse(mismatch('targetMismatch', 'the job was checked for another target', {}))
    if (expect.machineKey !== c.machineKey)
      return refuse(
        mismatch('machineMismatch', 'the job was exported for another machine copy', {}),
      )
    // a held jog let go just before is still slowing down: waited for, never started into
    const standing = async () => {
      const until = timers.now() + JOG_ENDS_MS
      let s = await c.sender.freshStatus()
      while (s?.state === 'Jog' && timers.now() < until && !stopped()) {
        await new Promise<void>((resolve) => void timers.setTimeout(resolve, JOG_LOOK_MS))
        s = await c.sender.freshStatus()
      }
      return s
    }
    const check = async (): Promise<AppResult<SenderStatus>> => {
      const fresh = await standing()
      if (fresh === undefined)
        return fail('machine.connection', 'no status report before the start', { where })
      if (fresh.state !== 'Idle')
        return stateError(`the machine is ${fresh.state}, not Idle`, fresh.state)
      if (!c.homed) return stateError('the machine is not homed', fresh.state)
      // DF143: backed off a limit switch: steps may be lost, home again before cutting
      if (c.positionUnverified === true)
        return fail(
          'run.state',
          'the position is unverified after a hard limit: home the machine first',
          {
            where,
            data: { state: fresh.state },
            issues: [{ path: [], rule: 'positionUnverified', message: 'home the machine first' }],
          },
        )
      // DF1205: before the zero is read: a program starts from its own modes
      const modes = await modesNow(c, stopped)
      if (modes.isErr()) return Err(modes.unwrapErr().withContext(where))
      const wz = await readWorkZero(c)
      if (wz.isErr()) return Err(wz.unwrapErr())
      // DF1205: the program knows G54 only: G92 or a tool length would shift the whole cut
      const offset = noWorkOffset(c.sender.workOffset, fresh.state, where)
      if (offset.isErr()) return Err(offset.unwrapErr())
      if (
        wz.unwrap().some((v, i) => Math.abs(v - (expect.workZero[i] ?? Number.NaN)) > ZERO_KEPT_MM)
      )
        return mismatch('workZeroChanged', 'the work zero changed after the program was checked', {
          expected: [...expect.workZero],
          actual: [...wz.unwrap()],
        })
      // DF1731: a jog GRBL had not taken at the first report has begun by now: `$#` came after it
      const still = await standing()
      if (still === undefined)
        return fail('machine.connection', 'no status report before the start', { where })
      if (still.state !== 'Idle')
        return stateError(`the machine is ${still.state}, not Idle`, still.state)
      return Ok(still)
    }
    const first = await check()
    if (first.isErr()) return refuse(first)
    // DF1731: taking the program kept main busy, so a stop pressed meanwhile may still be on its way:
    // main hears what was pressed and says go, behind every stop in this channel
    post({ type: 'jobReady', jobId })
    while (job.go === undefined && !stopped() && c.job === job && conn === c)
      await new Promise<void>((resolve) => void timers.setTimeout(resolve, JOG_LOOK_MS))
    if (job.go === false) return refuse(fail('op.aborted', 'stopped while starting', { where }))
    // that took a while: what was checked must still hold
    const last = stopped() ? first : await check()
    if (last.isErr()) return refuse(last)
    const still = last.unwrap()
    if (c.job !== job || conn !== c)
      return refuse(fail('run.busy', 'the start was overtaken', { where }))
    if (stopped()) return refuse(fail('op.aborted', 'stopped while starting', { where }))
    // DF227 SM3: the program's blocks, traced as they are sent, for the line of a finding
    c.simLines =
      c.sim === undefined
        ? undefined
        : {
            jobId,
            tracer: new ProgramTracer(program.lines, {
              arcTolerance: c.settings['12'] ?? DEFAULT_ARC_TOLERANCE,
              start: still.wpos,
            }),
            floor: -1,
          }
    // LZ5: the tool tip stands on the mark: what `measure` counts from
    job.startedAtPosition = still.mpos
    job.streaming = true
    log.info({ jobId, lines: program.lines.length }, 'job started')
    const ended = c.sender
      .run(program, {
        progress: (p) => {
          lastProgress = { jobId, ...p }
          progress.soon()
        },
        phase: (p: PhaseChange) => {
          // DF138 F10: the throttled progress goes out first (it names the wait)
          if (lastProgress?.jobId === jobId) progress.now()
          job.phase = p.phase
          job.toolChange = p.toolChange
          job.headWait = p.headChange
          job.headStage = p.headChange === undefined ? undefined : 'confirm'
          job.headZero = p.headChange === undefined ? undefined : c.workZero
          job.focusShift = undefined
          if (p.headChange?.to === 'spindle') {
            job.headStage = 'switching'
            job.headLines = job.spindleSettings
            job.switching = switchBack(c, job)
          }
          // DF69: the tool run from this tool change on is in its surface's Z
          if (p.phase === 'toolChange') job.level = p.toolChange?.level ?? 0
          if (p.phase === 'toolChange' && p.toolChange !== undefined)
            changeBegins(c, job, p.toolChange)
          if (p.phase === 'toolChange') log.debug({ tool: p.toolChange?.n }, 'tool change')
          // DF227 SM8: the operator puts the tool in as the wait begins, so a touch-off during
          // the wait measures it (its practice length)
          if (p.phase === 'toolChange' && p.toolChange !== undefined && c.sim !== undefined) {
            c.sim.install(p.toolChange.n)
            syncToolLength(c)
          }
          // DF234 LZ4: the stop that asks for the tool out before the laser
          if (p.phase === 'programPause' && p.message?.includes(TOOL_OUT_PAUSE) === true) {
            c.sim?.takeOut()
            syncToolLength(c)
          }
          post({
            type: 'phase',
            jobId,
            phase: p.phase,
            ...(p.heldBy === undefined ? {} : { heldBy: p.heldBy }),
            ...(p.toolChange === undefined ? {} : { toolChange: p.toolChange }),
            ...(p.headChange === undefined ? {} : { headChange: p.headChange }),
            ...(p.message === undefined ? {} : { message: p.message }),
          })
          status.now()
        },
      })
      .then(async (result) => {
        // DF234 LZ3: the spindle's settings go back before the run is over; until then the job
        // keeps every other machine action out
        if (job.switching !== undefined) await job.switching
        if (job.spindleSettings !== undefined && conn === c) {
          const back = await restoreHead(c, job.spindleSettings)
          if (back.isErr())
            log.warn({ err: back.unwrapErr().toJSON() }, 'spindle settings not restored')
        }
        if (lastProgress?.jobId === jobId) progress.now()
        progress.cancel()
        lastProgress = undefined
        c.job = undefined
        if (c.simLines?.jobId === jobId) c.simLines = undefined
        log.info(
          {
            jobId,
            ...(result.isOk()
              ? { lines: result.unwrap().lines, s: result.unwrap().seconds }
              : { code: result.unwrapErr().code }),
          },
          'job ended',
        )
        post({ type: 'jobEnd', jobId, result: toWire(result) })
        status.now()
      })
    job.over = ended
    return Ok(undefined)
  }

  // ── Head changes, DF234 LZ3 (docs/modes/run-laser.md) ────────────────────────────────────

  /** A start's checks: never in laser mode (DF770); a program with head changes needs a laser. */
  function headStart(
    c: Connection,
    lines: readonly string[],
    laser: RunLaser | undefined,
    laserSafety: boolean,
  ): AppResult<readonly LaserStretch[]> {
    const where = 'machineHost.jobStart'
    const refuse = (message: string, rule: string) =>
      fail('run.state', message, {
        where,
        data: { state: machineState(c) },
        issues: [{ path: [], rule, message }],
      })
    if (c.laserMode) return refuse(LASER_MODE_REFUSAL, 'laserMode')
    const heads = headChanges(lines, where)
    if (heads.isErr()) return Err(heads.unwrapErr())
    if (heads.unwrap().length === 0) return Ok([])
    if (laser === undefined) return refuse('the machine has no laser head', 'noLaser')
    if (headSettings(c.settings) === undefined)
      return refuse('the controller has no laser mode ($32, $30, $31)', 'noLaserMode')
    // `$I`'s `V`: without a variable spindle GRBL refuses `$32=1` (error:17)
    if (c.build !== undefined && !hasBuildOption(c.build, 'V'))
      return refuse('the controller has no variable spindle output', 'noVariableSpindle')
    // LZ4: a real beam: never without the list ticked for this run
    if (c.target === 'serial' && !laserSafety) return refuse(LASER_SAFETY_REFUSAL, 'laserSafety')
    return laserStretches(lines, where)
  }

  /** The controller's `$$` as read back: what the connection goes by. */
  function takeSettings(c: Connection, settings: Readonly<Record<string, number>>): void {
    c.settings = { ...settings }
    c.laserMode = isLaserMode(c.settings)
    c.laserDark = undefined
  }

  const settingsPort = (c: Connection) => ({
    command: (line: string) =>
      conn !== c ? Promise.resolve(notConnected()) : c.sender.command(line),
    readSettings: () => (conn !== c ? Promise.resolve(notConnected()) : c.sender.readSettings()),
  })

  /** `to` written and read back; main hears the read-back. */
  async function writeHead(c: Connection, to: HeadSettings): Promise<AppError | undefined> {
    log.info({ lines: headSettingLines(to) }, 'writing the head settings')
    const w = await writeHeadSettings(settingsPort(c), to, c.settings)
    if (w.settings !== undefined && conn === c) {
      takeSettings(c, w.settings)
      c.settingsWrites = (c.settingsWrites ?? 0) + 1
      post({ type: 'headSettings', settings: w.settings })
    }
    if (w.failure !== undefined)
      log.warn({ err: w.failure.toJSON() }, 'the head settings are not confirmed')
    return w.failure
  }

  /**
   * The operator starts the laser at its head change: the record main just made must be the
   * controller's own settings, then the output off (`M5`, confirmed), the laser's settings
   * written and read back, and the program goes on. A switch that is not confirmed ends the run.
   */
  async function switchToLaser(
    c: Connection,
    job: Job,
    laser: RunLaser,
    recorded: HeadSettings | undefined,
  ): Promise<AppResult<void>> {
    const where = 'machineHost.headChange'
    if (job.spindleSettings === undefined) {
      if (
        recorded === undefined ||
        isLaserMode(recorded) ||
        !sameHeadSettings(recorded, c.settings)
      )
        return fail('run.state', "the spindle's settings are not recorded: nothing was written", {
          where,
          data: { state: machineState(c) },
          issues: [{ path: ['recorded'], rule: 'headNotRecorded', message: 'nothing was written' }],
        })
      job.spindleSettings = recorded
    }
    job.headStage = 'switching'
    status.now()
    const back = (r: AppResult<never>): AppResult<never> => {
      if (job.phase === 'headChange') job.headStage = 'confirm'
      status.now()
      return r
    }
    const fresh = await c.sender.freshStatus()
    if (fresh?.state !== 'Idle')
      return back(stateError('the machine is not Idle', fresh?.state ?? 'Unknown'))
    const off = await outputOff(c.sender)
    if (off.isErr()) return back(Err(off.unwrapErr().withContext(where)))
    // a stop meanwhile: the laser's settings are not written any more
    if (c.sender.phase !== 'headChange')
      return back(stateError('the run was stopped', machineState(c)))
    const failure = await writeHead(c, laser.settings)
    if (failure !== undefined) {
      // not awaited: the run's end waits for this switch
      void c.sender.failRun(failure)
      return Err(failure)
    }
    powerReset(c)
    await c.sender.freshStatus()
    // LZ4: laser mode on, the output off: the operator frames, focuses and tests, then starts it
    if (job.phase === 'headChange') job.headStage = 'laser'
    status.now()
    return Ok(undefined)
  }

  /**
   * DF1226: before a head change goes on: no leftover offset, and the zero the program has streamed
   * with (nothing may set one here, so another came from elsewhere). `$#` is read now; nothing
   * was written yet. A program that ends here moves nothing more.
   * Doc: docs/modes/run-laser.md#the-switch
   */
  async function headZeroKept(c: Connection, job: Job): Promise<AppResult<void>> {
    const where = 'machineHost.headChange'
    const { headZero, headWait } = job
    if (headZero === undefined || headWait?.end === true) return Ok(undefined)
    const fresh = await c.sender.freshStatus()
    if (fresh?.state !== 'Idle')
      return stateError('the machine is not Idle', fresh?.state ?? 'Unknown')
    const wz = await readWorkZero(c)
    if (wz.isErr()) return Err(wz.unwrapErr().withContext(where))
    const offset = noWorkOffset(c.sender.workOffset, machineState(c), where)
    if (offset.isErr()) return offset
    const now = wz.unwrap()
    if (now.some((v, i) => Math.abs(v - headZero[i]!) > ZERO_KEPT_MM))
      return fail('run.state', 'the work zero changed during the run', {
        where,
        data: { state: machineState(c), expected: [...headZero], actual: [...now] },
        issues: [
          {
            path: [],
            rule: 'workZeroChanged',
            message: 'put the zero back, or stop the run and start again from here',
          },
        ],
      })
    return Ok(undefined)
  }

  /** At a head change: the spindle override is the other head's, so it starts at 100 % again. */
  function powerReset(c: Connection): void {
    c.sender.realtime(OVERRIDE_BYTES.spindle.reset)
  }

  /** Start laser: the output confirmed off and the power not raised, then the stretch streams. */
  async function startLaser(c: Connection, job: Job): Promise<AppResult<void>> {
    const where = 'machineHost.startLaser'
    const kept = await headZeroKept(c, job)
    if (kept.isErr()) return kept
    const off = await confirmOff(c.sender)
    if (off.isErr()) return Err(off.unwrapErr().withContext(where))
    const fresh = await c.sender.freshStatus()
    if (fresh?.state !== 'Idle')
      return stateError('the machine is not Idle', fresh?.state ?? 'Unknown')
    if (((await c.sender.freshOverrides())?.spindle ?? 100) > 100) {
      const over = laserPowerCap(c, where)
      if (over !== undefined) return over
    }
    if (!c.laserMode || job.headStage !== 'laser')
      return stateError('the controller is not in laser mode', machineState(c))
    return c.sender.continueProgram()
  }

  /** A step before Start laser (docs/modes/run-laser.md#laser-steps). */
  async function laserStep(
    jobId: string,
    n: number,
    step: LaserStep,
    fire: LaserFire | undefined,
  ): Promise<AppResult<LaserReading | undefined>> {
    const where = 'machineHost.laserStep'
    const c = conn
    if (c === undefined) return notConnected()
    const job = c.job
    const refuse = (message: string, rule: string): AppResult<never> =>
      fail('run.state', message, {
        where,
        data: { state: machineState(c), step },
        issues: [{ path: ['step'], rule, message }],
      })
    if (job?.jobId !== jobId || job.headStage !== 'laser' || job.headWait?.n !== n)
      return refuse('the run does not wait before the laser starts', 'notWaiting')
    if (job.laserStep !== undefined) return refuse('another step is running', 'laserBusy')
    if (c.sender.pausedAtWait) return refuse('the run is paused: resume it first', 'paused')
    const stretch = stretchOf(job)
    const can = laserStepsOf(job)
    // LZ5: a calibration test measures the heights: shifting them would spoil the reading; and only
    // the Offset test and a session, which have no marks of their own, take a power from the window
    if (step === 'focusHere' && job.laserTest !== undefined)
      return refuse('the focus is what this test measures', 'laserCalibration')
    if ((fire !== undefined) !== (step === 'testFire' && firesByHand(job.laserTest)))
      return refuse(
        fire === undefined
          ? 'enter the power and the speed of the test fire'
          : "a test fire has the program's own power",
        'laserCalibration',
      )
    if (step === 'measure') return measure(c, job, refuse)
    if (stretch === undefined || !(step === 'focusHere' ? can.focus : can[step]))
      return refuse('the program does not say enough for this step', 'laserSteps')
    job.laserStep = step
    // DF820: the step moves the machine itself: the next jog counts from a report again
    c.jogEnd = undefined
    status.now()
    const over = () => {
      job.laserStep = undefined
      status.now()
    }
    const done = await (step === 'testFire'
      ? testFire(c, job, stretch, fire, refuse)
      : step === 'focusHere'
        ? focusHere(c, job, stretch, refuse)
        : aim(c, job, stretch, step, over))
    // Frame and Focus check are over when they stand still again (`aim`)
    if (done.isErr() || step === 'testFire' || step === 'focusHere') over()
    return done.mapErr((e) => e.withContext(where)).map(() => undefined)
  }

  /**
   * LZ5: the Offset test's reading: where the run started (the tool tip on the mark) and where the
   * machine stands now (docs/modes/run-laser-calibration.md#the-reference).
   */
  async function measure(
    c: Connection,
    job: Job,
    refuse: (message: string, rule: string) => AppResult<never>,
  ): Promise<AppResult<LaserReading>> {
    const tip = job.startedAtPosition
    if (job.laserTest !== 'offset' || tip === undefined)
      return refuse('only the Offset test measures', 'laserCalibration')
    const fresh = await c.sender.freshStatus()
    if (fresh?.state !== 'Idle')
      return stateError('the machine is not Idle', fresh?.state ?? 'Unknown')
    const [x, y, z] = fresh.mpos
    const fired = firedHere(job.firedAt, fresh.mpos)
    return Ok({ tip: [tip[0], tip[1], tip[2]], beam: [x, y, z], fired })
  }

  /**
   * Frame and Focus check: jogs with the output confirmed off. Ok once they are sent; `ended` when
   * the machine stands again, also after a jog cancel or the run's stop.
   */
  async function aim(
    c: Connection,
    job: Job,
    stretch: LaserStretch,
    step: 'frame' | 'focus',
    ended: () => void,
  ): Promise<AppResult<void>> {
    const stops = c.moveStops
    const stopped = () => c.moveStops !== stops || c.sender.phase !== 'headChange'
    const fresh = await c.sender.freshStatus()
    if (fresh?.state !== 'Idle')
      return stateError('the machine is not Idle', fresh?.state ?? 'Unknown')
    const wco = fresh.mpos.map((v, i) => v - fresh.wpos[i]!) as unknown as Vec3
    const here = fresh.mpos
    const moves = laserWay(
      step,
      { ...stretch, first: stretch.first?.at },
      here,
      wco,
      job.focusShift,
    )
    if (moves === undefined) return stateError('the program does not say enough', fresh.state)
    for (const [i, to] of moves.entries()) {
      const outside = jogViolation(c, to, i === 0 ? here : moves[i - 1])
      if (outside !== undefined) return travelError(outside)
    }
    const dark = await laserDark(c)
    if (dark.isErr()) return dark
    for (const to of moves) {
      if (stopped()) break
      const sent = await c.sender.command(
        `$J=G21 G53 G90 X${fmt(to[0])} Y${fmt(to[1])} Z${fmt(to[2])} F${LASER_AIM_FEED}`,
      )
      if (sent.isErr()) return Err(sent.unwrapErr())
    }
    const standing = async (): Promise<void> => {
      for (;;) {
        // a jog sent after the cancel would run on: cancelled again
        if (stopped() && c.sender.phase === 'headChange') c.sender.realtime(REALTIME.jogCancel)
        const s = await c.sender.freshStatus()
        if (conn !== c || s === undefined || !s.state.startsWith('Jog')) return ended()
        await pause(c, 50)
      }
    }
    void standing()
    return Ok(undefined)
  }

  /**
   * DF1230 LS2: the beam over the spindle's place, or back (docs/modes/run-laser.md#over-the-point):
   * jogs in spindle mode, never down. LS3, with `floor`: Frame or Focus check
   * (#frame-and-focus-check-before-a-run), whose steps may come down to the heights it names
   * (`belowFloor`), each sent only once the machine stands at the end of the one before. Everything
   * is checked and the output proven off before the first one is sent; a refusal has moved nothing.
   * Answers once the machine stands, also after a stop, with the position it rests at. A failure
   * after the first jog has `data.moved`.
   */
  async function laserMove(
    c: Connection,
    action: Extract<MachineAction, { kind: 'laserMove' }>,
  ): Promise<AppResult<LaserMove>> {
    const where = 'machineHost.laserMove'
    const stops = c.moveStops
    const refuse = (message: string, rule: string) =>
      fail('run.state', message, {
        where,
        data: { state: machineState(c) },
        issues: [{ path: [], rule, message }],
      })
    const refusal = (): AppResult<never> | undefined => {
      if (conn !== c) return notConnected()
      if (c.moveStops !== stops)
        return fail('op.aborted', 'stopped before the move was sent', { where })
      const state = machineState(c)
      if (c.job !== undefined) return stateError('cannot move the beam during a run', state)
      if (!c.homed || c.positionUnverified === true)
        return refuse('the position is not known: home the machine first', 'notHomed')
      if (c.laserMode) return refuse('the controller is in laser mode', 'laserMode')
      if ((c.sender.status?.spindle ?? 0) > 0 || c.manualSpindle !== undefined)
        return refuse('the spindle is on: turn it off first', 'spindleOn')
      if (c.spindleStopping === true)
        return refuse('the spindle is stopping: try again once it is off', 'spindleStopping')
      if (c.backingOff === true || timers.now() < (c.jogBlockedUntil ?? 0))
        return refuse('backing off the limit switch: try again in a moment', 'backingOff')
      if (state !== 'Idle') return stateError(`cannot move in state ${state}`, state)
      return undefined
    }
    const fresh = await c.sender.freshStatus()
    if (fresh === undefined) return stateError('no status report', machineState(c))
    const refused = refusal()
    if (refused !== undefined) return refused
    const from = fresh.mpos
    if (from.some((v, i) => Math.abs(v - action.from[i]!) > SAME_PLACE_MM))
      return refuse('the machine has moved since: try again', 'positionChanged')
    const env = c.envelope
    const { floor } = action
    // the heights count from the work zero they were read with
    const wco = fresh.mpos.map((v, i) => v - fresh.wpos[i]!)
    if (floor?.workZero.some((v, i) => Math.abs(v - wco[i]!) > ZERO_SAME_MM) === true)
      return refuse('the work zero has changed since: try again', 'positionChanged')
    let at: Vec3 = from
    for (const [i, { to }] of action.steps.entries()) {
      if (floor === undefined ? to[2] < at[2] - SAME_PLACE_MM : belowFloor(action, i, at, wco[2]!))
        return fail(
          'input.malformed',
          floor === undefined
            ? 'the move to the beam never goes down'
            : `step ${i + 1} is lower than the laser part allows, or goes down before X and Y are reached`,
          { where },
        )
      const into = intoSwitch(c, jogDirection(to, at), 'Idle')
      if (into !== undefined) return into
      // homed: the travel holds whether or not GRBL's own soft limits are on
      const outside =
        env === undefined ? undefined : limitViolation({ ...env, workArea: areaOf(c) }, to, at)
      if (outside !== undefined) return travelError(outside, 'move')
      at = to
    }
    // on a shared signal an `M3 S` lights a powered laser in spindle mode too, at a standstill
    const off = await outputOff(c.sender)
    if (off.isErr()) return Err(off.unwrapErr().withContext(where))
    const now = refusal()
    if (now !== undefined) return now

    c.jogEnd = undefined
    let failure: AppError | undefined
    let sent = 0
    let arrived = 0
    at = from
    if (floor !== undefined) c.laserWay = true
    const queue: QueuedJog[] = []
    const standing = async () => {
      for (;;) {
        // a jog sent after the cancel would run on: cancelled again; a refused one ends the rest
        if (failure !== undefined || c.moveStops !== stops) c.sender.realtime(REALTIME.jogCancel)
        const s = await c.sender.freshStatus()
        if (conn !== c || s === undefined || !s.state.startsWith('Jog')) return s
        await pause(c, 50)
      }
    }
    for (const { to, feed } of action.steps) {
      if (conn !== c || c.moveStops !== stops) break
      const dir = jogDirection(to, at)
      c.lastJog = { dir, at: timers.now() }
      const line = `$J=G21 G53 G90 X${fmt(to[0])} Y${fmt(to[1])} Z${fmt(to[2])} F${fmt(feed)}`
      const r = await c.sender.command(line, { timeoutMs: jogLimit(queue) })
      if (r.isErr()) {
        failure = r.unwrapErr()
        break
      }
      sent++
      queue.push({ from: at, to, dir, ms: travelTime(c, { from: at, to, feed, noOverride: true }) })
      at = to
      c.jogEnd = to
      c.jogQueue = [...queue]
      if (floor === undefined) continue
      // the next one, maybe down, only from where this one ends
      const s = await standing()
      queue.length = 0
      if (s?.state !== 'Idle' || s.mpos.some((v, i) => Math.abs(v - to[i]!) > SAME_PLACE_MM)) break
      arrived++
    }
    if (failure !== undefined && sent === 0) {
      c.laserWay = false
      return Err(failure.withContext(where))
    }
    const rest = await standing()
    c.laserWay = false
    status.now()
    if (conn !== c) return notConnected()
    if (failure !== undefined)
      return fail(failure.code, failure.message, {
        where,
        data: { moved: true },
        issues: failure.issues,
        cause: failure,
      })
    if (rest?.state !== 'Idle') return Ok({})
    // Frame ends where it began, so the place alone would not prove that it went around
    const whole = arrived === action.steps.length && c.moveStops === stops
    return Ok({
      at: [rest.mpos[0], rest.mpos[1], rest.mpos[2]],
      ...(whole ? { arrived: true as const } : {}),
    })
  }

  /** Focus here: the height now is the first mark's focus; the stretch not yet sent moves with it. */
  async function focusHere(
    c: Connection,
    job: Job,
    stretch: LaserStretch,
    refuse: (message: string, rule: string) => AppResult<never>,
  ): Promise<AppResult<void>> {
    const fresh = await c.sender.freshStatus()
    if (fresh?.state !== 'Idle')
      return stateError('the machine is not Idle', fresh?.state ?? 'Unknown')
    const range = focusRange(stretch)!
    const shift = Number((fresh.wpos[2] - stretch.focusZ!).toFixed(3))
    if (shift < range.min - 1e-6 || shift > range.max + 1e-6)
      return refuse(
        `the focus is ${fmt(shift)} mm from the planned height; ${fmt(range.min)} to ${fmt(range.max)} mm is possible: check the stickout and the laser's focus`,
        'focusRange',
      )
    const [x, y, mz] = fresh.mpos
    const low: Vec3 = [x, y, stretch.lowZ! + shift + mz - fresh.wpos[2]]
    const outside = jogViolation(c, low, undefined)
    if (outside !== undefined) return travelError(outside)
    const moved = focusedLines(job.lines, stretch, shift)
    if (moved.isErr()) return Err(moved.unwrapErr())
    const lines = moved.unwrap()
    const set = c.sender.replaceLines(stretch.from, lines)
    if (set.isErr()) return set
    c.simLines?.tracer.replace(stretch.from, lines)
    job.focusShift = shift
    log.info({ shift }, 'laser focus moved')
    return Ok(undefined)
  }

  /**
   * Test fire: the cross at the spot the machine stands at. Every line goes out at once and the
   * last motion is followed by `M5`, so nothing that fails here leaves the beam on; a cross whose
   * `M5` is not confirmed ends the run by the controlled stop.
   */
  async function testFire(
    c: Connection,
    job: Job,
    own: LaserStretch,
    fire: LaserFire | undefined,
    refuse: (message: string, rule: string) => AppResult<never>,
  ): Promise<AppResult<void>> {
    let stretch = own
    if (fire !== undefined) {
      // a program without marks: the window's power, inside the laser's own range
      const range = job.laser!.settings
      const s = Math.round(fire.power * range['30'])
      if (s < Math.max(1, range['31']) || s > range['30'])
        return refuse(
          `S${s} is outside the laser's S${range['31']} to S${range['30']}`,
          'laserRange',
        )
      stretch = { ...own, first: { at: [0, 0], s, feed: fire.feed } }
    }
    const dark = await laserDark(c)
    if (dark.isErr()) return dark
    const fresh = await c.sender.freshStatus()
    if (fresh?.state !== 'Idle')
      return stateError('the machine is not Idle', fresh?.state ?? 'Unknown')
    if (!c.laserMode) return stateError('the controller is not in laser mode', fresh.state)
    const now = await c.sender.freshOverrides()
    if ((now?.spindle ?? 100) > 100) {
      const over = laserPowerCap(c, 'machineHost.testFire')
      if (over !== undefined) return over
    }
    // DF1227: the strokes run at the feed override; from here on DFYOM leaves it (`feedKept`)
    const { feed } = stretch.first!
    const percent = now?.feed ?? c.sender.status?.overrides?.feed ?? 100
    const seconds = testFireSeconds(feed, percent)
    if (!(seconds <= TEST_FIRE.maxSeconds))
      return refuse(
        `the test fire would burn ${fmt(seconds)} s${percent < 100 ? ` at a feed override of ${percent} %` : ''}; ${TEST_FIRE.maxSeconds} s is the most`,
        'testFireTooLong',
      )
    const h = TEST_FIRE.size / 2
    const [x, y, z] = fresh.mpos
    for (const to of [
      [x - h, y - h, z],
      [x + h, y + h, z],
    ] as const) {
      const outside = jogViolation(c, to, undefined)
      if (outside !== undefined) return travelError(outside)
    }
    // a stop that came while this was checked: nothing fires any more
    if (c.sender.phase !== 'headChange')
      return fail('op.aborted', 'stopped', { where: 'machineHost.testFire' })
    c.sender.feeding(true)
    // DF1220: `M5` is answered after the last stroke
    const timeoutMs = testFireLimitMs(feed, percent)
    const answers = await Promise.all(
      testFireLines(stretch).map((l) => c.sender.command(l, { timeoutMs })),
    )
    const failed = answers.find((r) => r.isErr())
    let off = failed === undefined ? await confirmOff(c.sender) : failed.map(() => undefined)
    if (off.isOk()) {
      // DF1230: the watch takes over from a report requested after the `M5`; the shot's own are past
      const after = await c.sender.freshStatus()
      if (after === undefined)
        off = fail('machine.connection', 'no status report after the test fire', {
          where: 'machineHost.testFire',
        })
      else if (after.spindle > 0) off = Err(outputOn(after.spindle))
    }
    if (off.isErr()) {
      // a stop by the operator ends as one; anything else is the run's failure
      void c.sender.failRun(off.unwrapErr())
      return Err(off.unwrapErr())
    }
    c.sender.feeding(false)
    job.firedAt = fresh.mpos
    return Ok(undefined)
  }

  /**
   * At the change back to the spindle (its marker, or the end of a program in the laser head):
   * the output off and the spindle's settings back at once, without asking; then the laser's
   * supply is ticked off by the operator, unless its signal is confirmed separate.
   */
  async function switchBack(c: Connection, job: Job): Promise<void> {
    const to = job.spindleSettings
    // a program is in the laser head only through `switchToLaser`, which keeps them
    if (to === undefined) {
      void c.sender.failRun(
        new AppError('run.settings', "the spindle's settings are not known", {
          where: 'machineHost.headChange',
        }),
      )
      return
    }
    const off = await outputOff(c.sender)
    const failure = off.isErr() ? off.unwrapErr() : await writeHead(c, to)
    if (failure !== undefined) {
      void c.sender.failRun(failure)
      return
    }
    job.spindleSettings = undefined
    powerReset(c)
    if (job.laser?.powerCheck === false) {
      await c.sender.freshStatus()
      const kept = await headZeroKept(c, job)
      if (kept.isErr()) log.warn({ err: kept.unwrapErr().toJSON() }, 'the head change waits')
      else if (c.sender.continueProgram().isOk()) return
    }
    if (job.phase === 'headChange') job.headStage = 'power'
    status.now()
  }

  /**
   * The spindle's settings written back outside a head change (a run that ended in the laser head,
   * a connect after one): Idle or Alarm only, a critical alarm reset first; `$$` is read before and
   * after. Doc: docs/modes/run-laser.md#the-restore
   */
  async function restoreHead(c: Connection, to: HeadSettings): Promise<AppResult<unknown>> {
    const where = 'machineHost.restoreHead'
    await c.sender.bannerChecked()
    const reset = await resetAfterLimit(c)
    if (reset.isErr()) return Err(reset.unwrapErr().withContext(where))
    const deadline = c.clock.now() + HEAD_RESTORE_WAIT_MS
    for (;;) {
      const s = await c.sender.freshStatus()
      if (conn !== c) return notConnected()
      if (s !== undefined && (s.state === 'Idle' || s.state.startsWith('Alarm'))) break
      if (s === undefined || c.clock.now() >= deadline)
        return stateError(
          `cannot write settings in state ${machineState(c)}`,
          s?.state ?? machineState(c),
        )
      await pause(c, 50)
    }
    // a controller that kept running over a lost connection may still have the output on
    if (machineState(c) === 'Idle') {
      const off = await outputOff(c.sender)
      if (off.isErr()) return Err(off.unwrapErr().withContext(where))
    }
    const now = await c.sender.readSettings()
    if (now.isErr()) return Err(now.unwrapErr().withContext(where))
    c.settings = { ...now.unwrap() }
    const differs = !sameHeadSettings(to, c.settings)
    const failure = await writeHead(c, to)
    if (failure !== undefined) return Err(failure.withContext(where))
    const lines = headSettingLines(to)
    // the values were there already: nothing to tell
    if (!differs) return Ok({ lines: [] })
    c.headRestored = lines
    log.info({ lines }, `Restored spindle mode: ${lines.join(', ')}`)
    status.now()
    return Ok({ lines })
  }

  /**
   * DF771: in laser mode, the output off before anything moves: `M5` where GRBL takes it (Idle),
   * and `$G` must say `M5` in any state; else refused (`laserOn`). Asked again before every move
   * from standstill (an offline pendant may have sent `M3` since); a jog queued on a running one
   * goes by the answer before it.
   */
  function laserDark(c: Connection): Promise<AppResult<void>> {
    if (!c.laserMode || (c.laserDark === true && machineState(c).startsWith('Jog')))
      return Promise.resolve(Ok(undefined))
    c.darkening ??= (async () => {
      const state = (await c.sender.freshStatus())?.state ?? machineState(c)
      const off = state === 'Idle' ? await outputOff(c.sender) : await confirmOff(c.sender)
      if (off.isOk()) c.laserDark = true
      c.darkening = undefined
      return off
    })()
    return c.darkening
  }

  async function jobControl(
    jobId: string,
    action: 'hold' | 'resume' | 'continue' | 'stop',
    expect:
      | {
          toolChange?: number
          pause?: number
          headChange?: number
          powerOff?: boolean
          start?: boolean
          line?: number
          zIsRight?: boolean
          zAnyway?: ZeroAnyway
          sameTool?: true
          keptTool?: true
        }
      | undefined,
    recorded?: HeadSettings,
  ): Promise<AppResult<void>> {
    const c = conn
    if (c === undefined) return notConnected()
    if (c.job?.jobId !== jobId)
      return fail('run.state', `job ${jobId} is not running`, {
        where: 'machineHost.jobControl',
        data: { state: machineState(c) },
      })
    switch (action) {
      case 'hold': {
        // DF234 LZ4: a pause during a step stops what moves: a test fire ends the run
        if (c.job.laserStep === 'testFire') {
          void c.sender.stop()
          return Ok(undefined)
        }
        if (c.job.laserStep !== undefined) {
          c.moveStops = (c.moveStops ?? 0) + 1
          c.sender.realtime(REALTIME.jogCancel)
        }
        // already held (a hold we did not send, or an earlier one not yet confirmed): wait on it
        if (c.sender.phase !== 'held') {
          const sent = c.sender.hold()
          if (sent.isErr()) return sent
        }
        return awaitRunHeld(c, jobId)
      }
      case 'resume': {
        // a safety door must be closed first (Door:0); GRBL ignores `~` while it is open (DF82)
        if (c.sender.phase === 'held') {
          await c.sender.freshStatus()
          const door = doorOpen(machineState(c))
          if (door !== undefined) return door
          // the controller's cycle-start button was quicker: nothing left to resume
          if ((c.sender.phase as RunPhase | undefined) === 'streaming') return Ok(undefined)
          // DF243: a spindle stopped in the hold turns and spins up before motion resumes (GRBL's
          // own restore on `~` resumes at once, without a spin-up delay)
          // a prompt took the hold's place (DF683): nothing moves, so no spindle start either
          if ((c.sender.phase as RunPhase | undefined) === 'held' && c.holdSpindle !== undefined) {
            const spun = await holdSpindle(c, false)
            if (spun.isErr()) return Err(spun.unwrapErr())
            if ((c.sender.phase as RunPhase | undefined) !== 'held') return Ok(undefined)
          }
        }
        return c.sender.resume()
      }
      case 'continue': {
        const wait = c.sender.wait
        // a named line must be this wait's: the same tool comes back later (T2, T3, T2; DF149)
        const line = c.sender.line ?? 0
        const named =
          wait === undefined
            ? undefined
            : ('toolChange' in wait
                ? expect?.toolChange === wait.toolChange
                : 'headChange' in wait
                  ? expect?.headChange === wait.headChange
                  : expect?.pause === wait.pause) &&
              (expect?.line === undefined || expect.line === line)
        if (named !== true)
          return fail(
            'run.state',
            wait === undefined
              ? 'the run does not wait at a tool change or pause'
              : `the run waits at ${'toolChange' in wait ? `tool change ${wait.toolChange}` : 'headChange' in wait ? `head change ${wait.headChange}` : `pause ${wait.pause}`} (line ${line}), not the one given`,
            {
              where: 'machineHost.continue',
              data: { state: machineState(c), ...(c.job.phase ? { phase: c.job.phase } : {}) },
            },
          )
        // DF820: the program moves on from here: the next jog counts from a report again
        c.jogEnd = undefined
        if (wait !== undefined && 'headChange' in wait)
          return continueHead(c, c.job, expect?.powerOff === true, expect?.start === true, recorded)
        // decide on a report taken now: a jog or G10 just acknowledged may still be moving
        await c.sender.freshStatus()
        // DF1216: Z was set again here: the program up to the next tool change must fit the travel at
        // the zero the controller has now (any other state than Idle refuses below)
        if (wait !== undefined && 'toolChange' in wait && machineState(c) === 'Idle') {
          const wz = await readWorkZero(c)
          if (wz.isErr()) return Err(wz.unwrapErr())
          // DF1205: set at the wait (a pendant, another sender)
          const offset = noWorkOffset(c.sender.workOffset, machineState(c), 'machineHost.continue')
          if (offset.isErr()) return offset
          const zero = zeroKnown(c, expect)
          if (zero.isErr()) return zero
          // DF1558: set at this wait, here or outside DFYOM, or said to be right for this tool: Z0 is
          // on this tool run's surface (a tool kept in an air pass has the last one's zero, and
          // without practice errors the virtual one's never moves)
          const change = c.job.change
          if (
            change !== undefined &&
            expect?.keptTool !== true &&
            (change.unset === undefined || (expect?.zIsRight === true && !exactOperator(c)))
          ) {
            putLevel(c, c.job.level)
          }
          const misses = missesAtWait(c)
          if (misses.length > 0)
            return refuseMisses(misses, 'machineHost.continue', {
              ...wait,
              line,
              workZero: [...c.workZero],
            })
        }
        // DF683: the machine's cycle start may have passed that wait meanwhile, up to the next one
        const now = c.sender.wait
        if (JSON.stringify(now) !== JSON.stringify(wait) || (c.sender.line ?? 0) !== line)
          return stateError('the wait to continue has ended', machineState(c))
        // GRBL ignores `~` while the door is open: the answer would be lost
        if (now !== undefined && 'pause' in now) {
          const door = doorOpen(machineState(c))
          if (door !== undefined) return door
        }
        // DF227 SM3: the virtual operator put the asked tool in (docs/modes/run-simulation.md#tool-changes)
        if (wait !== undefined && 'toolChange' in wait) c.sim?.install(wait.toolChange)
        syncToolLength(c)
        return c.sender.continueProgram()
      }
      case 'stop':
        // during the start's checks the sender has no run yet: the start refuses instead
        if (!c.job.streaming) c.job.stopRequested = true
        else void c.sender.stop()
        return Ok(undefined)
    }
  }

  /**
   * UXR4: a tool change goes on only with Z set for its tool, or the word that it is already right
   * (docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4). DF1570: a zero on a lower surface than
   * the tool needs, or on one not known, is right only by a word that names it; DF1628: so is one
   * set with another tool.
   */
  function zeroKnown(
    c: Connection,
    said:
      { zIsRight?: boolean; zAnyway?: ZeroAnyway; sameTool?: true; keptTool?: true } | undefined,
  ): AppResult<void> {
    const tc = c.job?.toolChange
    if (c.job?.change?.unset === undefined || exactOperator(c)) return Ok(undefined)
    // an air pass with its last tool: its zero is accounted for
    if (said?.keptTool === true) return Ok(undefined)
    if (said?.zIsRight === true) {
      const other = otherAtWait(c)
      const same = said.sameTool === true ? { sameTool: true as const } : {}
      const o = other === undefined ? undefined : { ...other, ...same }
      const tool = otherToolAtWait(c)
      return zeroAnyway(o, said.zAnyway, 'machineHost.continue', tool, tc?.name)
    }
    const message = `Z is not set for ${tc?.name ?? 'this tool'}: touch off and set Z zero, or pass zIsRight true if it is already right`
    return fail('run.state', message, {
      where: 'machineHost.continue',
      data: { state: machineState(c), phase: 'toolChange' },
      issues: [{ path: ['zIsRight'], rule: 'zUnset', message }],
    })
  }

  /** The operator's answer at a head change (docs/modes/run-laser.md#the-dialog). */
  async function continueHead(
    c: Connection,
    job: Job,
    powerOff: boolean,
    start: boolean,
    recorded: HeadSettings | undefined,
  ): Promise<AppResult<void>> {
    const { headWait: w, headStage: stage, laser } = job
    const refuse = (message: string, rule: string) =>
      fail('run.state', message, {
        where: 'machineHost.headChange',
        data: { state: machineState(c), phase: job.phase },
        issues: [{ path: ['powerOff'], rule, message }],
      })
    if (w === undefined || laser === undefined || stage === undefined)
      return refuse('the run waits at no head change', 'notWaiting')
    if (stage === 'switching') return refuse('the head is being switched', 'headSwitching')
    if (stage === 'laser') {
      if (!start) return refuse('the laser is started with Start laser', 'laserStart')
      if (job.laserStep !== undefined) return refuse('a laser step is running', 'laserBusy')
      if (c.sender.pausedAtWait) return refuse('the run is paused: resume it first', 'paused')
      return startLaser(c, job)
    }
    // a real laser is started by a second, deliberate click; the virtual machine may do both
    if (start && c.target === 'serial')
      return refuse('the laser is started after the switch', 'laserStart')
    if (laser.powerCheck && !powerOff)
      return refuse(
        `switch the ${w.to === 'laser' ? 'spindle' : 'laser'}'s supply off and tick it first`,
        'powerOff',
      )
    if (c.sender.pausedAtWait) return refuse('the run is paused: resume it first', 'paused')
    if (w.to === 'laser') {
      const kept = await headZeroKept(c, job)
      if (kept.isErr()) return kept
      // another click or a Stop meanwhile
      if (job.headStage !== 'confirm') return refuse('the head is being switched', 'headSwitching')
      const going = switchToLaser(c, job, laser, recorded)
      job.switching = going
      const switched = await going
      return start && switched.isOk() ? startLaser(c, job) : switched
    }
    await c.sender.freshStatus()
    const kept = await headZeroKept(c, job)
    return kept.isErr() ? kept : c.sender.continueProgram()
  }

  async function disconnect(): Promise<AppResult<void>> {
    const c = conn
    if (c === undefined) return Ok(undefined)
    const job = c.job
    if (job?.streaming === true) {
      await c.sender.stop()
      // DF234 LZ3: the spindle's settings go back before the connection does
      if (job.spindleSettings !== undefined) await job.over
    } else if (job !== undefined) {
      // a start still checking: let it refuse (op.aborted) before the sender closes under it
      job.stopRequested = true
      await job.checked
    }
    conn = undefined
    status.cancel()
    progress.cancel()
    // disconnect = reset on a real machine: no queued jog or line runs on after we let go
    // (docs/modes/run.md#6-lost-connection-disconnect-and-reconnect)
    const closed = await c.sender.close({ reset: c.target === 'serial' })
    c.clock.dispose()
    log.info('disconnected')
    return closed
  }

  function onSenderEvent(c: Connection, e: SenderEvent): void {
    // DF1731: a run whose start is still checked does not follow an alarm or a restart
    const halted = e.kind === 'alarm' || (e.kind === 'reset' && !e.expected)
    if (halted && c.job?.streaming === false) c.job.stopRequested = true
    switch (e.kind) {
      case 'alarm': {
        c.jogEnd = undefined
        c.laserDark = undefined
        // GRBL's alarm stops the spindle (mc_reset)
        c.manualSpindle = undefined
        // DF143: a hard limit raised by a jog outside a run (in Jog, or right after a jog was
        // sent): its direction, for "Unlock and back off"; never during a run or a back-off
        const last = c.lastJog
        const byJog =
          e.code === 1 &&
          c.job === undefined &&
          c.backingOff !== true &&
          last !== undefined &&
          ((c.sender.status?.state ?? '').startsWith('Jog') ||
            timers.now() - last.at <= JOG_ALARM_WINDOW_MS)
        // DF214: the jog that was running (a Go to queues several), not merely the last one sent
        const ran = byJog
          ? (runningJog(c.jogQueue ?? [], c.sender.status?.mpos) ?? last.dir)
          : undefined
        c.jogQueue = undefined
        c.alarm = { code: e.code, text: e.text, ...(ran === undefined ? {} : { jog: ran }) }
        if (c.backingOff !== true) c.homedBeforeLimit = byJog ? c.homed : undefined
        // DF173 G3: a work zero set before homing does not survive a lost position
        if (POSITION_ALARMS.has(e.code) || (UNVERIFIED_ALARMS.has(e.code) && !c.homed))
          c.workZeroSet = false
        // DF173 G6: axes homed one at a time count again only after homing them again
        if (POSITION_ALARMS.has(e.code) || UNVERIFIED_ALARMS.has(e.code)) c.homedAxes = undefined
        if (POSITION_ALARMS.has(e.code)) {
          c.homed = false
          c.positionUnverified = false
        } else if (UNVERIFIED_ALARMS.has(e.code) && c.homed) {
          // DF173 G2: a hard limit keeps the position, but steps may be lost: usable (jog, Go to),
          // runs wait for `$H` (docs/modes/run-machine.md#after-a-hard-limit-df134)
          c.positionUnverified = true
        }
        post({ type: 'event', kind: 'alarm', data: { code: e.code, text: e.text } })
        break
      }
      case 'error':
        post({
          type: 'event',
          kind: 'error',
          data: { code: e.code, text: e.text, ...(e.line === undefined ? {} : { line: e.line }) },
        })
        break
      case 'message':
        c.lastMessage = e.text
        post({ type: 'event', kind: 'message', data: { text: e.text } })
        break
      case 'reset':
        c.jogEnd = undefined
        c.laserDark = undefined
        // a reset stops the spindle, and GRBL starts again with its own modes
        c.manualSpindle = undefined
        // DF1228: GRBL's own defaults, unless its start-up lines (`$N0`, `$N1`) set others
        c.modes = undefined
        if (c.console !== undefined) c.console.ended = true
        // DF134: a reset ends a critical alarm (GRBL then waits locked for `$H` or `$X`); the
        // alarm stays shown until one of them, with the reset noted
        if (c.alarm !== undefined && c.alarm.reset !== true) c.alarm = { ...c.alarm, reset: true }
        // a controller that restarted on its own into Alarm (power glitch, USB reset) lost its
        // position: home again before a run; a banner followed by Idle kept it (DF87 follow-up,
        // docs/modes/run-machine.md#real-machine-run-rules)
        if (e.positionLost) {
          c.homed = false
          c.positionUnverified = false
          c.workZeroSet = false
          c.homedAxes = undefined
          c.positionResets = (c.positionResets ?? 0) + 1
        }
        post({
          type: 'event',
          kind: 'reset',
          data: { expected: e.expected, positionLost: e.positionLost },
        })
        // GRBL keeps G54 over a reset; read it again anyway (docs/modes/run-v0.1.md#work-zero-and-the-soft-limit-check)
        if (c.job === undefined || c.job.phase === 'stopping')
          void timers.setTimeout(() => {
            if (conn === c && c.job === undefined) void zeroAndModes(c)
          }, 0)
        break
      case 'connectionLost': {
        log.warn({ reason: e.reason }, 'connection lost')
        // DF129: the lines written since the last (throttled) status, before the connection goes:
        // the run record's upper bound (docs/modes/run-recovery.md#implementation-rc1)
        const last = conn === c ? hostStatus() : undefined
        if (last !== undefined) post({ type: 'status', status: last })
        // DF237: main ends this process on the event: the log lines before it (the sender's
        // "status reply missing", a banner) go out first, or the log never says why
        forwarder?.flush()
        post({ type: 'event', kind: 'connectionLost', data: { reason: e.reason } })
        // the connection is gone: main closes it and starts a fresh host on the next open; the
        // virtual machine's host stays and keeps its simulated stock for the reconnect (DF342)
        if (conn === c) {
          if (c.target === 'virtual') {
            lostSim = c.sim
            const head = headSettings(
              Object.fromEntries(
                [30, 31, 32].flatMap((n) => {
                  const v = c.emulator?.setting(n)
                  return v === undefined ? [] : [[n, v]]
                }),
              ),
            )
            if (head !== undefined) lostHead = { machineKey: c.machineKey, settings: head }
          }
          conn = undefined
          status.cancel()
          c.clock.dispose()
          void c.sender.close()
        }
        return
      }
    }
    status.now()
  }

  /**
   * DF1514: a held jog, sent only while its lease lives. One that ended while GRBL took the line
   * is cancelled again: the first `0x85` may have overtaken the `$J`.
   */
  async function leasedJog(action: MachineAction, lease: string): Promise<AppResult<unknown>> {
    if (!leases.take(lease))
      return fail('op.aborted', 'the hold ended before the jog was sent', {
        where: 'machineHost.jog',
      })
    const r = await machine(action)
    if (r.isOk() && !leases.live(lease)) await machine({ kind: 'jogCancel', release: true })
    return r
  }

  async function handle(m: MainRequest): Promise<AppResult<unknown>> {
    switch (m.type) {
      case 'connect':
        return connect(m.target)
      case 'disconnect': {
        const r = await disconnect()
        return r
      }
      case 'machine':
        return m.action.kind === 'jog' && m.action.lease !== undefined
          ? leasedJog(m.action, m.action.lease)
          : machine(m.action)
      case 'jogLease':
        return Ok(leases.step(m.lease, m.step))
      case 'jobStart':
        return jobStart(
          m.jobId,
          m.program,
          m.expect,
          m.laser,
          m.laserSafety === true,
          m.laserTest,
          m.zeroTool,
          m.zeroFrom,
        )
      case 'jobGo':
        if (conn?.job?.jobId === m.jobId) conn.job.go = m.go
        return Ok(undefined)
      case 'laserStep':
        return laserStep(m.jobId, m.n, m.step, m.fire)
      case 'jobControl':
        return jobControl(m.jobId, m.action, m.expect, m.recorded)
      case 'listPorts': {
        if (serial === undefined)
          return fail('machine.connection', 'serial ports are not available here', {
            where: 'machineHost.listPorts',
          })
        return (await serial.list()).map(sortPorts)
      }
      case 'timeScale': {
        const c = conn
        if (c === undefined) return notConnected()
        if (c.target !== 'virtual')
          return fail('run.state', 'the time scale is for the virtual machine only', {
            where: 'machineHost.timeScale',
            data: { state: machineState(c) },
            issues: [
              { path: ['scale'], rule: 'virtualOnly', message: 'a real machine runs at 1×' },
            ],
          })
        c.clock.setScale(m.scale as TimeScale)
        log.debug({ timeScale: m.scale }, 'time scale')
        status.now()
        return Ok(undefined)
      }
    }
  }

  endpoint.onMessage((raw) => {
    const parsed = parseWith(MainMessage, raw, 'machineHost.message')
    if (parsed.isErr()) {
      const id = (raw as { requestId?: unknown } | null)?.requestId
      log.warn({ err: parsed.unwrapErr().toJSON() }, 'malformed message from main')
      if (typeof id === 'string' && id.length > 0 && id.length <= 200)
        reply(id, Err(parsed.unwrapErr()))
      return
    }
    const m = parsed.unwrap()
    if (m.type === 'init') {
      forwarder = createLogForwarder({ send: (batch) => post({ type: 'log', batch: [...batch] }) })
      const fw = forwarder
      log = createEntryLogger({
        level: m.logLevel,
        bindings: { proc: opts.proc, scope: 'run.host' },
        write: (r) => fw.push(r),
      })
      log.info({ protocol: PROTOCOL_VERSION }, 'machine host started')
      post({ type: 'ready', protocol: PROTOCOL_VERSION })
      fw.flush()
      return
    }
    void tryAsync(() => handle(m), 'internal.unexpected', `machine host: ${m.type} threw`).then(
      (r) => {
        const result = r.isOk() ? r.unwrap() : Err(r.unwrapErr())
        reply(m.requestId, result)
        if (m.type === 'disconnect') opts.onDisconnected?.()
      },
    )
  })

  return {
    log: () => log,
    onMotion(listener) {
      motionListeners.add(listener)
      syncMotionTap()
      return () => {
        motionListeners.delete(listener)
        syncMotionTap()
      }
    },
    async shutdown() {
      await disconnect()
      forwarder?.flush()
    },
  }
}
