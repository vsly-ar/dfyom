// Run-mode state of one window: main's machine status (pushed, `window.dfyom.run.onStatus`), the
// run job's progress and outcome, and the window's run choices (plan, setup, time scale, jog step,
// open dialogs). One run job per setup: a run that ends with a next setup opens the setup-change
// prompt (task E2). Every action is a command over the bridge; nothing here talks to the machine.
// One store per bridge, started while a component uses it.
// Doc: docs/modes/run-v0.1.md#status, docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/plan-v0.2.md#setup-change-in-run
import { isOvercut, type PlanWarning } from '../../../../core/plan/checks'
import { useContext, useEffect, useMemo } from 'react'
import { useStore } from 'zustand'
import { createStore, type StoreApi } from 'zustand/vanilla'
import type { TimeScale } from '../../../../core/run/clock'
import { JOG_RENEW_MS } from '../../../../core/run/host/jog-leases'
import { matchPort, sameKind } from '../../../../core/run/host/reconnect'
import type { LaunchInfo } from '../../../../core/run/interruption'
import {
  stopResumePoint,
  type ResumeFinding,
  type ResumePoint,
} from '../../../../core/run/recovery'
import type { PlacedPoint } from './start-at'
import type { PartialUnit } from '../../../../core/run/cut-marks'
import type { RecordEntry } from '../../../../core/run/operation-record'
import { closedStatus, type RunProgram, type RunStatus } from '../../../../core/run/service'
import { DEFAULT_BAUD, type SerialPortInfo } from '../../../../core/run/serial'
import type { SettingsCheck } from '../../../../core/run/settings-check'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { RememberedPort } from '../../../../shared/remembered-views'
import type { CallReply, PreloadApi, RunRecoveryAction } from '../../../../shared/preload-api'
import { useSettings, useShell } from '../../shell/ShellContext'
import { pacedView, type PacedView } from '../../state/paced-view'
import { DockTabShown } from '../../shell/dock-tab-shown'
import { NO_ZERO_OWNERS, ownZero, zeroOwnership, type ZeroFor, type ZeroOwners } from './zero-owner'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import { activeJob, isConnected, isHeld } from './machine-state'
import type { SettledStatus } from './settled-status'
import { stopAndStartNextFlag, type SkipTarget } from './run-skip'
import { runMessages } from '../../messages/run'
import type { Piece } from '../../../../core/run/piece'
import type { NeededZero } from '../../../../core/run/zero-level'
import type { ZeroMoved } from '../../../../core/run/zero-moved'
import type {
  LaserFire,
  LaserMove,
  LaserReading,
  LaserStep,
  ZeroAnyway,
} from '../../../../core/run/host/protocol'
import {
  aimAfter,
  aimMove,
  beamZeroValues,
  firedHere,
  SAME_PLACE_MM,
  SPINDLE_AIM,
  type AimMove,
  type LaserAim,
  type LaserPart,
  type LaserSide,
} from '../../../../core/run/laser-aim'
import type { AppResult } from '../../../../shared/result'
import type { LaserTestKind } from '../../../../core/run/laser-switch'
import type { FocusLine, LaserCell } from '../../../../core/run/laser-tests'
import {
  guardedJog,
  plainJogArgs,
  plainJogEnd,
  type JogArgs,
  type JogRequest,
} from '../../../../core/run/guarded-jog'
import type { Vec3 } from '../../../../core/toolpath/model'
import { entryTo, pointerMoves } from '../../../../core/run/alignment'
import { TOOL_OUT_TEXT } from '../../../../core/post/grbl/head-change'
import { machineTopZ, type GoToStep } from '../../../../core/run/goto'
import type { SettingChange } from '../../../../core/run/grbl/settings-write'
import {
  arrived,
  contactItem,
  guardActive,
  JOG_END_STALE_MS,
  jogStart,
  moveGuard,
  PAST_ONCE_MS,
  wcoOf,
  type GuardNotice,
  type JogGuardSetup,
} from './run-guard'
import type { ToolStep } from './JogStepPicker'
import { fileNameOf } from '../../../../core/run/gcode-file'
import type { GcodeFileAnalysis } from '../../../../core/run/gcode-file-analysis'
import { defaultFilePreparer, type FilePreparer } from './file-preparer'
import {
  NO_PROBE_CHECK,
  probeCheckForKind,
  probeCheckOnStatus,
  type ProbeCheck,
} from './probe-check'

/** DF1514: this page's part of its leases' ids: a page loaded again never names an old one. */
const LEASE_PAGE = Math.random().toString(36).slice(2, 12)

/** Progress poll of the run job (`job.get`) while it runs: progress ticks are not pushed. */
export const RUN_PROGRESS_POLL_MS = 250

export interface RunProgress {
  readonly done: number
  readonly total?: number | undefined
  readonly label?: string | undefined
}

export interface RunSummaryView {
  readonly lines: number
  readonly seconds: number
  readonly elapsedSeconds: number
  readonly toolChanges: number
  readonly pauses: number
  /** DF563: the plan's estimate of the program streamed (s), when known. */
  readonly estimatedSeconds?: number
  /** The plan and setup the run machined, and the setup after it (task E2). */
  readonly planId?: string
  readonly setupId?: string
  /** The gCode file run. */
  readonly file?: string
  readonly next?: { readonly setupId: string; readonly name: string }
  /** An air pass: nothing was cut (docs/modes/run-air-pass.md). */
  readonly airPass?: true
}

/**
 * DF135 C2: what Run did with the design's already-cut marks after run `jobId`
 * (docs/modes/cut-state.md#marking): `marked` (automatic, with Undo; `undone` after it),
 * `offer` (the finished operations of a stopped or interrupted run), `waiting` (a resume is
 * pending: decided again once it is not), `changed` (the plan changed since the export), `none`
 * (nothing to say) and `closed` (the offer answered).
 */
export type CutMarksState =
  | {
      readonly jobId: string
      readonly kind: 'marked'
      readonly partId: string
      /** DF930: the run's plan (a plan of several parts marks, and Undo unmarks, each part). */
      readonly planId?: string
      readonly units: readonly string[]
      /** DF135 C4: the listed (recut) units among `units` the run marked anew; Undo keeps them. */
      readonly recut?: readonly string[]
      /** Onion skin: the profiles whose skin the run cut; Undo leaves them standing again. */
      readonly skins?: readonly string[]
      readonly undone?: boolean
    }
  | {
      readonly jobId: string
      readonly kind: 'offer'
      readonly partId: string
      readonly planId: string
      readonly units: readonly string[]
      /** DF226 RO6 (OQ8): completed (stopped) units, offered not ticked with their percentage. */
      readonly partial?: readonly PartialUnit[]
      readonly skins?: readonly string[]
      /** DF248: a run to the end whose project does not mark by itself ("Mark cut"). */
      readonly done?: true
    }
  | { readonly jobId: string; readonly kind: 'waiting' | 'changed' | 'none' | 'closed' }

/** How the window's last run job ended. */
export type RunEnd =
  | (EndedJob & { readonly kind: 'done'; readonly summary: RunSummaryView })
  | (EndedJob & { readonly kind: 'stopped' })
  | (EndedJob & { readonly kind: 'failed'; readonly error: AppErrorData })

interface EndedJob {
  readonly jobId: string
  /** An air pass: nothing was cut and nothing of it can be resumed. */
  readonly airPass?: true
  /** DF1230: the Laser tab's session; shown only when it failed. */
  readonly laserSession?: true
  /** DF1232: a cut without a plan or a file: nothing of it can be resumed. */
  readonly smallCut?: SmallCut
}

/** DF1232: which cut without a plan or a file. */
export type SmallCut = 'quickCut' | 'calibration'

const SMALL_CUTS: Readonly<Record<string, SmallCut>> = {
  'run.quickCut.start': 'quickCut',
  'run.calibration.start': 'calibration',
}

/** What the pre-flight starts: a cut, or the lifted program (docs/modes/run-air-pass.md#ui). */
export type RunKind = 'cut' | 'airPass'

/** `run.job.start { airPass }` (mm); absent `lift`: the default one. */
export interface AirPassStart {
  readonly lift?: number | undefined
  /** A file's stock top above the work zero (mm); absent: at it. */
  readonly stockTop?: number | undefined
  /** The lift is below the default one, confirmed. */
  readonly lowLift?: boolean | undefined
}

/** `run.job.check { airPass }`'s answer (mm). */
export interface AirPassView {
  readonly lift: number
  readonly defaultLift: number
  /** The lowest point over the stock top (negative: into the stock). */
  readonly gap: number
  readonly low: boolean
  /** Retracts lowered to the Z top. */
  readonly lowered: number
  /** A file: the stock's highest point above Z0 it was raised for (DF1557). */
  readonly stockTop?: number
  /** The soft-limit findings the cut itself has at this work zero. */
  readonly cut: readonly SoftLimitFinding[]
}

export type Axis = 'x' | 'y' | 'z'

const axisIndex = (a: Axis): 0 | 1 | 2 => (a === 'x' ? 0 : a === 'y' ? 1 : 2)

/** DF133 RW3: a jog's command, its machine end when known and a guarded stop's notice. */
interface PlannedJog {
  readonly args: JogArgs
  readonly end: Vec3 | undefined
  readonly notice?: GuardNotice
}

/** DF172 OT1: `run.job.check`'s `outline` (work coordinates, mm, counter-clockwise). */
export interface OutlineView {
  readonly hull: readonly (readonly [number, number])[]
  readonly rect: readonly (readonly [number, number])[]
}

/** DF172 OT2: why "Trace outline…" from the navigator did not open the dialog. */
export type TraceRefusal =
  { readonly refused: 'noCuts' } | { readonly refused: 'check'; readonly message: string }

/**
 * DF172 OT2: the outline the 3D view draws while the pre-flight or the trace dialog is open: its
 * corners (work XY, mm) and the trace height above the stock top (mm).
 */
/** SO5: the scratch dialog's groove edges and first plunge (work X/Y, mm). */
export interface ScratchPreview {
  readonly edges: readonly (readonly (readonly [number, number])[])[]
  readonly start: readonly [number, number]
}

export interface OutlinePreview {
  readonly points: readonly (readonly [number, number])[]
  readonly height: number
}

/**
 * DF172 OT1: what the trace dialog opens on (docs/modes/run-tool-setter-outline.md#ui-sketch): the
 * outline, the setup's clearance (the default height), the largest tool's diameter (named in the
 * dialog) and whether it came from the pre-flight ("Back to Start run?").
 */
export interface OutlineTraceRequest {
  readonly outline: OutlineView
  readonly clearance?: number | undefined
  readonly toolDiameter?: number | undefined
  readonly fromPreflight: boolean
}

/** DF1230 LS3: the laser part Frame or Focus check shows, as `run.job.check` answered it. */
export interface LaserPartRequest {
  readonly step: 'frame' | 'focus'
  readonly planId: string
  readonly setupId: string
  readonly part: LaserPart
}

/** DF128: what the Go to dialog opens on (docs/modes/run-goto.md#what-the-user-does). */
export interface GoToRequest {
  readonly frame: 'work' | 'machine'
  readonly axis: Axis
  /**
   * GT2: where focus returns on close when it is not the focused element at opening (the jog
   * section's menu button: the menu item is gone by then).
   */
  readonly opener?: HTMLElement | null | undefined
  /**
   * Hardening DF140: the DRO's "→0": the fields filled with the work zero of `axis`
   * (`goToZeroTarget`, work frame) and the move started at once when nothing stops it
   * (docs/modes/run-goto.md#go-to-work-zero-per-axis-df140). DF167: `'xy'`, the navigator's "Go
   * to work zero": X and Y together (docs/modes/run.md#work-zero-across-sessions-df167).
   */
  readonly zero?: true | 'xy'
  /**
   * Hardening DF217: a quick position slot: the fields filled with this machine X and Y (mm, shown
   * in the work frame, exact until a field is edited) and the move started at once when nothing
   * stops it, as `zero`. DF242: X and Y only; Z as the "→0" of X or Y (`goToXYTarget`: never
   * lowered, up to the safe height when below it) (docs/modes/run-goto.md#quick-slots-df217).
   */
  readonly xy?: readonly [number, number]
}

/**
 * DF128 GT2: the move the open Go to dialog shows, for the run scene's dashed path (machine
 * coordinates, mm): the start and each step's end, the last one the target.
 */
/** Hardening DF172 TS2: what `run.machine.probeSetter` answers (mm, MPos). */
export interface SetterResult {
  readonly contact?: number
  readonly height?: number
  readonly drift?: number
  readonly stale?: 'drift'
  readonly workZero?: readonly [number, number, number]
}

export interface GoToPreview {
  readonly from: readonly [number, number, number]
  readonly points: readonly (readonly [number, number, number])[]
  /**
   * DF133 RW4: the workholding guard's first contact: on step `step` (0-based) at `at`; the path
   * turns red from there on (docs/modes/run-workholding.md#go-to-and-the-touch-off-spot).
   */
  readonly hit?: { readonly step: number; readonly at: readonly [number, number, number] }
  /** DF172 OT2: the end marker's chip ("Trace start"); default Go to's "Go to target". */
  readonly label?: string
}

/** What "Connect" opens: the GRBL emulator or a real controller (docs/modes/run-machine.md#ui). */
export type ConnectTo = 'virtual' | 'serial'

/** DF228 RL1: the next request to show the gCode tab. */
function nextReveal(last: DockReveal | undefined): DockReveal {
  return { tab: 'gcode', seq: (last?.seq ?? 0) + 1 }
}

/**
 * DF1480: why the selected port may not be the machine's, shown under the port select: the same kind
 * of adapter under another path, or several of that kind without serial numbers to tell them apart.
 */
export type PortNote = 'otherPath' | 'severalAlike'

export interface PortChoice {
  readonly portPath: string | undefined
  readonly baud: number
  /** The port chosen in the window, while it is there: a scan without it drops the choice. */
  readonly chosenPort: string | undefined
  readonly portNote: PortNote | undefined
}

/**
 * DF363, DF1480: the port (and baud) to show: the window's own choice while its port is there, else
 * the machine's last port. Without a serial number it is known by its path and kind (VID:PID); under
 * another path only as the one adapter of that kind, with a note. A machine whose last port is not
 * there gets no port (never another device in its place). A machine without memory: the port shown
 * before if still there, else the first USB port, else none (a PC's built-in ports are never it).
 * Without a scan yet nothing changes. Selecting never connects.
 */
export function portChoice(s: {
  readonly ports: readonly SerialPortInfo[] | undefined
  readonly portPath: string | undefined
  readonly baud: number
  readonly rememberedPort: RememberedPort | undefined
  readonly chosenPort: string | undefined
  readonly baudChosen: boolean
}): PortChoice {
  const { ports, rememberedPort: last } = s
  if (ports === undefined)
    return {
      portPath: s.portPath,
      baud: s.baud,
      chosenPort: s.chosenPort,
      portNote: undefined,
    }
  const there = (path: string | undefined): boolean => ports.some((p) => p.path === path)
  if (s.chosenPort !== undefined && there(s.chosenPort))
    return {
      portPath: s.chosenPort,
      baud: s.baud,
      chosenPort: s.chosenPort,
      portNote: undefined,
    }
  const none = { chosenPort: undefined, portNote: undefined }
  if (last === undefined)
    return {
      ...none,
      portPath: there(s.portPath) ? s.portPath : ports.find((p) => p.usb)?.path,
      baud: s.baud,
    }
  const baud = s.baudChosen ? s.baud : last.baud
  // the ports that could be it, when nothing but the kind tells
  const alike =
    last.serialNumber !== undefined || last.vendorId === undefined || last.productId === undefined
      ? []
      : ports.filter((p) => p.usb && p.vendorId !== undefined && sameKind(p, last))
  const own = matchPort(ports, last)
  if (own !== undefined)
    return {
      ...none,
      portPath: own,
      baud,
      portNote: alike.length > 1 ? 'severalAlike' : undefined,
    }
  return alike.length === 1
    ? { ...none, portPath: alike[0]!.path, baud, portNote: 'otherPath' }
    : { ...none, portPath: undefined, baud }
}

/** What a connection emulates or is checked against: the chosen plan, else the library machine. */
function connectWhat(
  planId: string | undefined,
  machineId: string | undefined,
): { planId: string } | { machineId: string } | undefined {
  return planId !== undefined && planId !== NO_PLAN
    ? { planId }
    : machineId !== undefined
      ? { machineId }
      : undefined
}
/** A `softLimit` finding of `run.job.check` (a plan warning; `params` in mm). */
export interface SoftLimitFinding {
  readonly rule: string
  readonly params: Readonly<Record<string, number | string>>
}

/** DF234 LZ4: the jog step of one wait before Start laser. */
export interface AimStep {
  readonly wait: string
  /** mm. */
  readonly step: number
  readonly custom?: number | undefined
}

/** DF234 LZ4: `run.job.check`'s laser: what the safety list names. */
export interface LaserFactsView {
  readonly name: string
  /** nm. */
  readonly wavelength: number
  /** The machine has an air assist output. */
  readonly air: boolean
}

/**
 * The pre-flight dialog's soft-limit check (`run.job.check`, DF46): `key` names what was checked
 * (plan, setup, work zero), so a changed work zero checks again.
 */
export type PreflightCheck =
  | { readonly state: 'idle' }
  | { readonly state: 'checking'; readonly key: string }
  | {
      readonly state: 'done'
      readonly key: string
      readonly findings: readonly SoftLimitFinding[]
      /** DF129 RC3: with a start line, `run.job.check`'s lead-in preview. */
      readonly resume?: ResumePreviewView | undefined
      /** v0.5 RV10: following the surface map: the largest |dz|, the range, the split moves. */
      readonly surface?: SurfaceView | undefined
      /** DF178: serial, the plan's machine copy differs from the connected one in these fields. */
      readonly machineDiffers?: readonly string[] | undefined
      /** DF172 OT1: the checked program's XY outline (work mm); empty: no cutting moves. */
      readonly outline?: OutlineView | undefined
      readonly airPass?: AirPassView | undefined
      /** DF712: the first tool, when the run waits at it: not known to be in the spindle. */
      readonly waitsForTool?: { readonly n: number; readonly name: string } | undefined
      /** DF1572: the surface Z0 has to be on, when the run cuts with it as it is. */
      readonly zeroNeeded?: NeededZero | undefined
      /** Alpha SF8: how far the cuts go below the stock's bottom (mm). */
      readonly belowStock?: number | undefined
      /** DF1234: the X/Y work zero moved since the last run cut this piece. */
      readonly zeroMoved?: ZeroMoved | undefined
      /** DF1121: operations before the start that an earlier version of the app cut by another path. */
      readonly cutChanged?: readonly string[] | undefined
      /** DF695: earlier operations not known to be finished, which the start counts on. */
      readonly unfinished?: readonly string[] | undefined
      /** SF6: cuts before the start line that nothing shows are made; Start waits for the word. */
      readonly uncut?: UncutView | undefined
      /** What the program cuts into the designed part (`plan.overcut` errors). */
      readonly overcuts?: readonly PlanWarning[] | undefined
      /** DF234 LZ3: a file that looks like a laser job, in spindle mode. */
      readonly laserFile?: true | undefined
      /** DF234 LZ4: the laser the program fires, for the safety list. */
      readonly laser?: LaserFactsView | undefined
    }
  | { readonly state: 'failed'; readonly key: string; readonly error: AppErrorData }

/** SF6: `run.job.check`'s cuts not known to be made (docs/modes/run-operations.md#a-start-in-uncut-stock-sf6). */
export interface UncutView {
  readonly operation: string
  readonly from: number
  readonly to: number
  /** The level the start goes to, work Z mm. */
  readonly z?: number
}

/** DF234 LZ5: a laser test this window started (docs/modes/run-laser-calibration.md). */
export interface LaserTestRun {
  readonly jobId: string
  readonly test: LaserTestKind
  /** The library machine it measures. */
  readonly machineId: string
  readonly cells?: readonly LaserCell[] | undefined
  readonly focusLines?: readonly FocusLine[] | undefined
  /** The grid's, for the preset. */
  readonly passes?: number | undefined
  readonly interval?: number | undefined
  /** The Offset test's readings. */
  readonly mark?: LaserReading | undefined
  readonly focus?: LaserReading | undefined
}

/** DF1230: how long the window waits for its session's head change (ms). */
const SESSION_WAIT_MS = 15_000

export interface LaserFireTexts {
  readonly key: string
  readonly power: string
  readonly speed: string
}

/**
 * DF694: what the start takes from the last run's record, as `run.job.check` refuses it without
 * `piece` (docs/modes/run-operations.md#the-same-piece-or-a-new-one-hardening-df694).
 */
export interface PieceAsk {
  /** The operations it counts on, by label ("Facing 1, Pocket 1"; empty: none). */
  readonly finished: string
  readonly stopped: string
  /** When the last run ended (epoch ms). */
  readonly at?: number | undefined
}

/** The `PieceAsk` of a refusal by rule `pieceUnknown`; undefined: another error. */
function pieceAskOf(error: AppErrorData): PieceAsk | undefined {
  const p = error.issues.find((i) => i.rule === 'pieceUnknown')?.params
  if (p === undefined) return undefined
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  const at = Date.parse(text(p['at']))
  return {
    finished: text(p['finished']),
    stopped: text(p['stopped']),
    ...(Number.isNaN(at) ? {} : { at }),
  }
}

/**
 * DF1202: the tool's number counts in its setup's program, so another setup (or plan) starts from
 * its own first tool.
 */
const FIRST_TOOL = { spindleTool: undefined, toolOut: false } as const

/**
 * DF694: not known yet whether this start counts on the last run: another start point, another
 * check. "New piece" chosen in the open dialog stays chosen (`newPiece`, DF1223).
 */
const ASK_PIECE = { piece: undefined, pieceAsk: undefined } as const
/** A dialog that opens or closes: the next one has the default again. */
const NO_PIECE = { ...ASK_PIECE, newPiece: false, markedCut: undefined } as const

/** No choice of an air pass: the start is a cut. */
const NO_AIR_PASS = {
  runKind: undefined,
  airLift: undefined,
  airLowLift: false,
} as const

/** `run.job.start`/`check { airPass }`'s argument. */
const airPassArg = ({ lift, stockTop, lowLift }: AirPassStart) => ({
  ...(lift === undefined ? {} : { lift }),
  ...(stockTop === undefined ? {} : { stockTop }),
  ...(lowLift === true ? { lowLift: true } : {}),
})

/**
 * APQ7 (the user's choice since DF1223): the pre-flight of a whole run preselects Cut, whether the
 * plan ran on this machine or not; undefined without a plan or file to run.
 */
function preselectedKind(s: Pick<RunState, 'file' | 'planId'>): RunKind | undefined {
  return s.file === undefined && (s.planId === undefined || s.planId === NO_PLAN)
    ? undefined
    : 'cut'
}

/** What `checkRun` checks beside the setup. */
export interface CheckStart {
  /** The start line's preview (DF129 RC3). */
  readonly fromLine?: number | undefined
  /** Resume from this operation or pass (M5). */
  readonly from?: string | undefined
  /** DF226 RO5 "Stop after". */
  readonly untilOperationEnd?: boolean | undefined
  /** Read the program for "Start at" (default true). */
  readonly program?: boolean | undefined
  /** DF1238: the plan's pass marks: the program read with them is read again without. */
  readonly marks?: number | undefined
  /** The check of an air pass with this lift (mm; absent: the default one). */
  readonly airPass?:
    { readonly lift?: number | undefined; readonly stockTop?: number | undefined } | undefined
}

/** v0.5 RV10: `run.job.check`'s `surface` (docs/modes/run-surface.md#following-the-map). */
export interface SurfaceView {
  readonly maxDz: number
  readonly range: number
  readonly split: number
}

/** `run.job.check { fromLine }`'s `resume` (docs/modes/run-recovery.md#start-from-a-line). */
export interface ResumePreviewView {
  /** The line the run starts at (a tool-change marker passed over). */
  readonly fromLine: number
  readonly programHash: string
  readonly leadIn: readonly string[]
  readonly findings: readonly ResumeFinding[]
  readonly before?: number | undefined
  readonly after?: number | undefined
}

/**
 * Hardening DF226 RO4: "Stop and start next" (docs/modes/run-operations.md#stop-this-operation-and-start-the-next):
 * the confirmation with `run.job.check` of the next operation, then the sequence (`confirmSkip`):
 * `stopping` (the skip marked, `job.abort`: hold, standstill, reset), `starting` (the next
 * operation's `run.job.start`); `failed` says why nothing started.
 */
export interface SkipState {
  readonly target: SkipTarget
  readonly phase: 'confirm' | 'stopping' | 'starting' | 'failed'
  /** OQ2: "Wait at the tool first" (same tool only; another tool always waits). */
  readonly waitTool: boolean
  readonly check:
    | { readonly state: 'checking' }
    | {
        readonly state: 'done'
        readonly findings: readonly SoftLimitFinding[]
        readonly resume?: ResumePreviewView | undefined
      }
    | { readonly state: 'failed'; readonly error: AppErrorData }
  /** `failed`: why nothing started. */
  readonly failure?: string | undefined
}

/** How long the skip waits for the stopped job to end (the hold's 5 s, the reset, the banner). */
export const SKIP_STOP_MS = 15_000
/** How long it waits after that for the controller's state (Idle, or the alarm). */
export const SKIP_SETTLE_MS = 5_000

/**
 * DF129 RC3: the pre-flight's "Start at" (docs/modes/run-recovery.md#implementation-rc3): the
 * beginning, a resume point, or a line chosen behind "Choose a line…" (`line` undefined until
 * typed); `snappedFrom`: the line "Start from here…" asked for, snapped back to this point.
 */
export type StartAt =
  | { readonly kind: 'beginning' }
  | { readonly kind: 'point'; readonly line: number; readonly snappedFrom?: number | undefined }
  | { readonly kind: 'line'; readonly line: number | undefined }

/**
 * DF226 RO5: the stopped operation "Resume from where it stopped…" opened the pre-flight for: its
 * record entry's stop line and origin lines; `placed` once the start line was set from the
 * program's resume points (`stopResumePoint`), which a plan's pre-flight reads with its first check.
 */
export interface StopResume {
  readonly index: number
  readonly id?: string | undefined
  readonly label: string
  readonly stopLine: number
  readonly first?: number | undefined
  readonly last?: number | undefined
  readonly placed: boolean
}

/** The line a `StartAt` asks for; undefined = the beginning (or no line typed yet). */
export function startLineOf(at: StartAt): number | undefined {
  return at.kind === 'beginning' ? undefined : at.line
}

/** DF129 RC3: a plan's program as `run.job.check { program: true }` returned it. */
export interface CheckedProgramView {
  /** `planId|setupId` it was exported for. */
  readonly key: string
  readonly lines: readonly string[]
  readonly sections: readonly { readonly fromLine: number; readonly label: string }[]
  /** DF248: with their places (pass row, Clones copy). */
  readonly points: readonly PlacedPoint[]
  /** DF1222: near the last run's stop, inside its pass. */
  readonly near?: NearPoint | undefined
}

/** DF1222: a start near a stop: its line, the start of that pass, and the program they number. */
export interface NearPoint {
  readonly line: number
  readonly pass: number
  readonly programHash: string
}

/**
 * DF129 RC5: what the user did in the recovery panel (per window): "The machine is stopped", the
 * checklist's ticks and "Checked", "The work zero is right", and the step they opened.
 */
export interface RecoveryUi {
  readonly jobId: string
  readonly safe: boolean
  readonly ticks: readonly string[]
  readonly checked: boolean
  readonly zeroOk: boolean
  /** The step the user opened (else the current one is open). */
  readonly open?: string | undefined
}

/**
 * The gCode tab's window state (DF84): whether it follows the run. Since hardening DF228 RL1 the
 * tab lives in the dock, which keeps its own state and height (`dockLayouts`).
 */
export interface GcodePanelState {
  readonly follow: boolean
}

/**
 * DF1481: the library machine's values on their way to the controller settings editor, which shows
 * its usual confirmation. Nothing is written from here (docs/modes/run-machine.md#library-machine-differs-df264).
 */
export interface SettingsProposal {
  readonly machineId: string
  readonly changes: readonly SettingChange[]
}

/** DF228 RL1: a user-initiated request to show a dock tab; `seq` makes each one new. */
export interface DockReveal {
  /**
   * RL2: also the Simulation tab, the first time a simulation shows in a window; DF1481: also
   * Machine settings, where the library's values are written; DF1477: also Probing, for the keys of
   * Set X/Y zero and Check alignment.
   */
  readonly tab: 'gcode' | 'simulation' | 'machineSettings' | 'probing'
  readonly seq: number
}

/**
 * A run job's program as the renderer holds it (DF84): fetched from main once per job, and once
 * more when its operations are made (hardening DF226 RO2, `RunProgram.runOperations`).
 */
export type ProgramLoad =
  | { readonly state: 'none' | 'loading' | 'gone'; readonly value?: undefined }
  | { readonly state: 'ready'; readonly value: RunProgram }

/** DF226 RO2: the operation row chosen in the Run inspector's list. */
/**
 * Hardening DF228 RL3: the `FocusedOperation.jobId` of a plan's row before a run (no job yet): the
 * run scene shows that plan operation's toolpath alone whichever job it last showed.
 */
export const PREVIEW_JOB = ''

export interface FocusedOperation {
  /** The job whose program the row is in; `PREVIEW_JOB` before a run. */
  readonly jobId: string
  readonly index: number
  /** The plan operation (absent for files). */
  readonly id?: string | undefined
}

/** Open height of the gCode panel in a new window (rem). */

/**
 * DF93: the external gCode file this window shows in Run mode
 * (docs/modes/run.md#run-an-external-g-code-file-df93): read by main, prepared in the window's
 * file worker (`file-preparer.ts`), run by `run.job.start { file }`, which reads and checks it again.
 */
export type RunFileView =
  | { readonly state: 'loading'; readonly path: string; readonly name: string }
  | ({
      readonly state: 'ready'
      readonly path: string
      readonly name: string
    } & GcodeFileAnalysis)
  | {
      readonly state: 'failed'
      readonly path: string
      readonly name: string
      readonly error: AppErrorData
    }

/** `planId` of "No plan (manual control)": connect with a library machine (DF31). */
export const NO_PLAN = '__noPlan__'

/** DF1199: the commands after which a move's steps still to send are dropped. */
const ENDS_MOVE: ReadonlySet<string> = new Set([
  'run.machine.jogCancel',
  'run.machine.reset',
  'job.abort',
  'run.job.continue',
])

/** DF1230: the commands after which the machine stands somewhere else: the aim is the spindle's. */
const ENDS_AIM: ReadonlySet<string> = new Set([
  'run.machine.home',
  'run.align.goto',
  'run.machine.probe',
  'run.machine.probeSetter',
  'run.machine.repeatability',
  'run.machine.surfacePoint',
  'run.workArea.calibrate',
])

/** DF1230 LS2: G54 X/Y (MPos, mm) as set at the beam, and the offset it was set with. */
export interface BeamZero {
  readonly g54: XY
  readonly offset: XY
}

/**
 * The beam stands over the point, so **Zero at beam** may take its place: moved there by the side
 * Beam, or jogged there and proven by a test fire, whatever the side says.
 */
export const beamOverPoint = (s: Pick<RunState, 'status' | 'laserAim' | 'laserFiredAt'>): boolean =>
  s.laserAim.at === 'beam' || firedHere(s.laserFiredAt, s.status.mpos)

/** The zero at the beam while the controller still has it; also after an undo or a reconnect. */
export const beamZeroNow = (s: Pick<RunState, 'status' | 'beamZero'>): BeamZero | undefined =>
  s.beamZero !== undefined &&
  isConnected(s.status) &&
  s.beamZero.g54.every((v, i) => Math.abs(v - s.status.workZero[i]!) < 2e-3)
    ? s.beamZero
    : undefined

export interface LaserMoveHow {
  readonly offset: XY
  /** The setup's clearance (mm); undefined: the default. */
  readonly clearance: number | undefined
  /** mm/min. */
  readonly feed: { readonly xy: number; readonly z: number }
}

/** The steps of **Over the point** from where the machine stands (docs/modes/run-laser.md#over-the-point). */
export const planLaserMove = (
  s: Pick<RunState, 'status' | 'laserAim' | 'zUnset' | 'setupChange' | 'zeroSinceChange'>,
  to: LaserSide,
  how: Pick<LaserMoveHow, 'offset' | 'clearance'>,
): AppResult<AimMove | undefined> =>
  aimMove({
    aim: s.laserAim,
    to,
    offset: how.offset,
    clearance: how.clearance,
    from: s.status.mpos,
    wco: wcoOf(s.status),
    zeroLevel: s.status.zeroLevel,
    envelope: s.status.envelope,
    workZUnset: workZStale(s),
  })

/**
 * DF1199: the work zero's Z is the last tool's or setup's: a tool change waits and Z was not set
 * since, or a setup change is pending and Z was not; or the surface it is on is not known (DF1558).
 * Go to then never comes down to a work Z.
 * Doc: docs/modes/run-goto.md#at-a-tool-or-setup-change-df1199
 */
export const workZStale = (
  s: Pick<RunState, 'status' | 'zUnset' | 'setupChange' | 'zeroSinceChange'>,
): boolean =>
  s.status.zeroLevelUnknown === true ||
  (s.zUnset && activeJob(s.status)?.phase === 'toolChange') ||
  (s.setupChange !== undefined && !s.zeroSinceChange.includes('z'))

/** Hardening DF228 RL5: what an active (i)'s `show` view highlights in the run scene. */
export type InfoShow = 'homing' | 'setter' | 'workZero'

/** SO5: the work zero's axes, in G54's order. */
const AXES = ['x', 'y', 'z'] as const

export interface RunState {
  readonly status: RunStatus
  /** Plan chosen in the navigator (per window); `NO_PLAN` = manual control without a plan. */
  readonly planId: string | undefined
  /** Library machine to emulate without a plan (DF31, docs/modes/run.md#connect-without-a-plan-df31). */
  readonly machineId: string | undefined
  /** Setup of the plan whose program runs; `undefined` = the first (one program per setup). */
  readonly setupId: string | undefined
  /**
   * The setup to re-fixture for: set when a run ends with a next setup, cleared when a run
   * starts or the plan or setup is chosen by hand. The setup-change prompt shows it.
   */
  readonly setupChange: string | undefined
  readonly setupChangeOpen: boolean
  /**
   * DF133 RW6: the work zero (G54) when the setup change began, until it changes: the new
   * setup's items are outlined and the guard off meanwhile (they would stand at the old setup's
   * zero; docs/modes/run-workholding.md#implementation-rw6).
   */
  readonly setupChangeZero: Vec3 | undefined
  /**
   * DF78 (Q107, assumed): bumped when the setup-change prompt hands over to the docked alignment
   * panel, which then takes the focus.
   */
  readonly alignFocus: number
  /** Alpha UXR6: the alarm badge asked for the Homing section; the navigator clears it. */
  readonly homingFocus: boolean
  /** Time scale chosen before connecting; while connected the status has the live one. */
  readonly timeScale: TimeScale
  /**
   * The connect choice (per window, not remembered across launches): a serial port by default
   * (DF101: the real machine is what Run is for), the virtual machine one click away.
   */
  readonly connectTo: ConnectTo
  /** Serial port path chosen in the picker; `undefined` = none yet. */
  readonly portPath: string | undefined
  readonly baud: number
  /**
   * DF363: the library machine the connection is for (the chosen machine, or the one the plan's
   * machine copy came from), whose last serial port and baud are preselected when present.
   */
  readonly portMachine: string | undefined
  /** DF363: `portMachine`'s last serial port (app state), once read. */
  readonly rememberedPort: RememberedPort | undefined
  /** DF363: the port chosen in this window for `portMachine`: it wins over memory while it is there. */
  readonly chosenPort: string | undefined
  /** DF363: the baud was chosen in this window for `portMachine`: it wins over memory. */
  readonly baudChosen: boolean
  /** DF1480: the selected port may not be the machine's: say so under the select. */
  readonly portNote: PortNote | undefined
  /** Last `run.ports.scan`; `undefined` = not scanned yet. */
  readonly ports: readonly SerialPortInfo[] | undefined
  /** The serial connection's settings check (`run.connection.open`), until it closes. */
  readonly settingsCheck: SettingsCheck | undefined
  /**
   * Jog step (mm), per window; `undefined` = the unit's default (DF88,
   * docs/conventions/ui.md#jog-position-and-probing-df88).
   */
  readonly jogStep: number | undefined
  /** The step picker's custom value (mm), kept while a preset is chosen. */
  readonly jogCustom: number | undefined
  /** DF1518: the tool step (1/2 D or 1 D) used last, for its hotkey. */
  readonly jogToolStep: ToolStep
  /**
   * DF234 LZ4: the step while a run waits before Start laser, small at first and forgotten after
   * it; `wait` names the wait (docs/modes/run-laser.md#laser-steps).
   */
  readonly aimStep: AimStep | undefined
  /** Jog feed (mm/min) of this window, used without a known library machine (DF88). */
  readonly jogFeed: number | undefined
  /** The run job this window follows (started here, or seen in the status). */
  readonly jobId: string | undefined
  readonly progress: RunProgress | undefined
  readonly ended: RunEnd | undefined
  /** The failure dialog shows `ended` while true. */
  readonly failureOpen: boolean
  /** DF135 C2: the already-cut marks of the last run (decided once per run). */
  readonly cutMarks: CutMarksState | undefined
  /** Last refused action (inline banner in the panel that started it). */
  readonly actionError: AppErrorData | undefined
  /** Key of the tool change / pause wait the user put off with "Later". */
  readonly dismissedWait: string | undefined
  readonly preflightOpen: boolean
  /** The pre-flight's Cut | Air pass; undefined: not offered (a resume). */
  readonly runKind: RunKind | undefined
  /** The air pass's lift as entered (mm); undefined: the default one. */
  readonly airLift: number | undefined
  /** The file's stock top as entered (mm over the work zero), kept while the file is open; undefined: at it. */
  readonly airStockTop: number | undefined
  /** A lift below the default one is confirmed. */
  readonly airLowLift: boolean
  /** The last run job followed that is an air pass. */
  readonly airPassJob: string | undefined
  /** DF226 RO4: "Stop and start next" while its dialog is open. */
  readonly skip: SkipState | undefined
  /**
   * DF226 RO4: the job a skip started and the operation it starts: if that start fails, "Resume
   * from…" preselects the operation (not the one the last run stopped in).
   */
  readonly skipStart: { readonly jobId: string; readonly from: string } | undefined
  /**
   * DF226 RO5: the pre-flight opened by a stopped row's "Resume from where it stopped…", while open
   * (docs/modes/run-operations.md#resume-a-stopped-operation).
   */
  readonly stopResume: StopResume | undefined
  /**
   * DF226 RO5: the pre-flight's "Then": stop after the operation the start line is in
   * (`untilOperationEnd`) instead of continuing with the program; with a start line only.
   */
  readonly stopAfter: boolean
  /**
   * The pre-flight is in resume mode (M5) at this plan operation while defined ('' = the first);
   * docs/modes/run-machine.md#section-resume-m5.
   */
  readonly resumeFrom: string | undefined
  /**
   * DF1222: resume mode starts near the stop once the program says where that is (`near`), and
   * what it said, for the "Resume at" options while the dialog is open.
   */
  readonly resumeNear: boolean
  readonly near: NearPoint | undefined
  /** The run job this window started (M7: a followed run it did not start was started elsewhere). */
  readonly startedHere: string | undefined
  /**
   * DF129 RC3: the run this window started at a line, and its lead-in's line count: the tool
   * wait within it says it is the start's (docs/modes/run-recovery.md#implementation-rc3).
   */
  readonly startedLeadIn: { readonly jobId: string; readonly lines: number } | undefined
  readonly preflightCheck: PreflightCheck
  /** DF129 RC3: the pre-flight's "Start at" (reset when it opens or closes). */
  readonly startAt: StartAt
  /**
   * DF694: the piece this start runs on and what it counts on of the last run, both for this start
   * only. Set when `run.job.check` refuses the start without it: "Same as the last run" (DF1223),
   * or "New piece" while that is the choice in the open dialog (`newPiece`).
   */
  readonly pieceAsk: PieceAsk | undefined
  readonly piece: Piece | undefined
  readonly newPiece: boolean
  /** UXR2: the marked operations (their names) said to be cut in this piece, for this start only. */
  readonly markedCut: string | undefined
  /** DF129 RC3: the plan program the pre-flight read for "Start at" (cleared when it closes). */
  readonly startProgram: CheckedProgramView | undefined
  /** Actions in flight, by name (their buttons show busy). */
  readonly pending: readonly string[]
  /**
   * The Probe Z job this window started, while it runs: the toolbar's Resume resumes it once it
   * is held (DF82, docs/modes/run.md#1-emergency-stop-stop-and-reset).
   */
  readonly probeJobId: string | undefined
  /** DF84: the gCode tab of the dock, per window (docs/modes/run.md#gcode-panel-df84). */
  readonly gcode: GcodePanelState
  /**
   * DF228 RL1: the dock shows the gCode tab (selects it, expands a collapsed dock) on a user's
   * action only: an operation row's click, Start at, a loaded file, a stop's resume, the recovery
   * start (docs/modes/run-layout.md#38-auto-reveal-and-run-time-behaviour).
   */
  readonly dockReveal: DockReveal | undefined
  /** DF1481: taken by the Machine settings tab at once; dropped when the connection closes. */
  readonly settingsProposal: SettingsProposal | undefined
  /** DF228 RL2: whether this window's dock showed the Simulation tab once (`revealSimulationTab`). */
  readonly simulationTabShown: boolean
  /**
   * DF341: counts the banner chip's "show the findings" asks; the Simulation tab scrolls its
   * Findings list into view and focuses it on each (`showSimFindings`).
   */
  readonly simFindingsReveal: number
  /**
   * DF84: the current or last run job's program (`useRunProgram`); one fetch shared by the gCode
   * panel and the operations list (hardening DF226 RO2).
   */
  readonly program: { readonly jobId: string; readonly load: ProgramLoad } | undefined
  /**
   * DF226 RO2: a line the gCode panel scrolls to once (an operation row's click); `seq` makes the
   * same line again a new request (docs/modes/run-operations.md#implementation-ro2).
   */
  readonly gcodeReveal: { readonly line: number; readonly seq: number } | undefined
  /**
   * DF226 RO2: the operation row chosen in the list (`RunOperation.index`, and its plan operation
   * whose toolpath the 3D view shows alone).
   */
  readonly focusedOperation: FocusedOperation | undefined
  /** DF93: the external gCode file shown, while one is. */
  readonly file: RunFileView | undefined
  /** DF93: the recently run gCode files (main's list), newest first. */
  readonly recentFiles: readonly string[]
  /**
   * DF128: the Go to dialog, while open: the frame and axis of the clicked DRO value. The jog
   * hotkeys are off while it is set (docs/modes/run-goto.md#keyboard).
   */
  readonly goTo: GoToRequest | undefined
  /** DF128: "Lift to the top first", per window (off by default). */
  readonly goToLiftTop: boolean
  /** DF128 GT2: the open dialog's planned steps, drawn in the run scene; absent: none. */
  readonly goToPreview: GoToPreview | undefined
  /**
   * Hardening DF218: the target a hovered quick slot or "→0" would go to (machine mm), drawn in the
   * run scene with axial guides and an arrow from the tool; absent: none
   * (docs/modes/run-goto.md#hover-preview-df218).
   */
  readonly hoverTarget: readonly [number, number, number] | undefined
  /**
   * Hardening DF228 RL5: the highlight an active (i)'s `show` view has on in the run scene (one at
   * a time per window): the homing corner, the tool setter's spot or the path to the work zero;
   * absent: none (docs/conventions/info-tips.md#view-kinds, docs/modes/run-layout.md#implementation-rl5).
   */
  readonly infoShow: InfoShow | undefined
  /**
   * DF129 RC5: the program hash a start line opened from the recovery panel refers to (the
   * interrupted run's program); the pre-flight refuses a preview of another program.
   */
  readonly startHash: string | undefined
  /** DF129 RC5: the recovery panel's steps in this window, for the interruption of `jobId`. */
  readonly recoveryUi: RecoveryUi | undefined
  /**
   * DF133 RW3: what the jog guard checks against (`useJogGuardSync`); absent without a plan setup
   * with items and a tool (docs/modes/run-workholding.md#implementation-rw3).
   */
  readonly guardSetup: JogGuardSetup | undefined
  /** DF133 RW3 (Q186): the Jog menu's switch is off, until reconnect or a setup change. */
  readonly guardOff: boolean
  /** DF133 RW3: the jog notice of the guard, in the jog pads. */
  readonly guardNotice: GuardNotice | undefined
  /** DF133 RW3 (Q186): "Jog past once" until this time (epoch ms): the next jog goes unguarded. */
  readonly pastOnceUntil: number | undefined
  /** DF133 (Q189): the tool of the last tool-change wait seen in this connection. */
  readonly spindleTool: number | undefined
  /**
   * DF785: a run asked for the tool out for the laser, and no tool change or setup change put one
   * in since.
   */
  readonly toolOut: boolean
  /** DF133 (Q190), UXR4: in a tool-change wait: its Z was not set since (`job.zUnset`). */
  readonly zUnset: boolean
  /** v0.5 RV5: the Set X/Y zero dialog is open (docs/modes/run-probing.md#set-xy-zero-rv5). */
  readonly xyZeroOpen: boolean
  /** v0.5 RV6: the Check alignment dialog is open (docs/modes/alignment.md#check-alignment-rv6). */
  readonly checkAlignOpen: boolean
  /** SO4: the Scratch outline dialog is open (docs/plans/proposal-scratch-outline.md). */
  readonly scratchOpen: boolean
  /** SO5: the scratch dialog came from the setup-change prompt: its footer goes back there. */
  readonly scratchBack: boolean
  /**
   * SO5: the work zero axes set since the setup change began (any G54 change of the axis, or a
   * `run.workZero.set` of it): the prompt's "Check the zero" card needs X, Y and Z
   * (docs/plans/proposal-scratch-outline.md#setup-change-dialog).
   */
  readonly zeroSinceChange: readonly ('x' | 'y' | 'z')[]
  /** UXR3: the user said the axes not in `zeroSinceChange` are right for this setup too. */
  readonly zeroKept: boolean
  /** DF1484: the setup each axis of the present work zero was set, or said to be right, for. */
  readonly zeroOwners: ZeroOwners
  /** DF1484: the plan and setup Run shows (the default one resolved), whose zero is set now. */
  readonly shownSetup: ZeroFor
  /** SO5: a scratch done during the setup change to this setup (the start card's note). */
  readonly scratched: { readonly setupId: string; readonly at: number } | undefined
  /**
   * DF649: the last scratch done this session (either entry) and the G54 it was cut at: Run ›
   * Probing shows "Scratched hh:mm" while the work zero is still that one.
   */
  readonly lastScratch: { readonly at: number; readonly workZero: Vec3 } | undefined
  /** DF172 OT1: the trace dialog, while open (docs/modes/run-tool-setter-outline.md#ui-sketch). */
  readonly outlineTrace: OutlineTraceRequest | undefined
  /** DF172 OT2: the outline drawn in the 3D view (pre-flight, trace dialog), else undefined. */
  readonly outlinePreview: OutlinePreview | undefined
  /** v0.5 RV7: the Work area dialog is open (docs/modes/run.md#work-area-rv7). */
  readonly workAreaOpen: boolean
  /** v0.5 RV8: the homing repeatability dialog is open (run-machine.md#homing-repeatability-rv8). */
  readonly repeatOpen: boolean
  /** v0.5 RV9: the calibration cut dialog is open (run-calibration.md). */
  readonly calibrationOpen: boolean
  /** DF234 LZ5: the laser test dialog is open (run-laser-calibration.md). */
  readonly laserTestOpen: boolean
  /** DF234 LZ5: the last laser test of this window: what its result is picked from. */
  readonly laserTest: LaserTestRun | undefined
  /** DF1230: the Laser tab's **Test fire…** dialog is open (docs/modes/run-laser.md#the-laser-tab). */
  readonly laserFireOpen: boolean
  /** DF1230 LS3: the Frame or Focus check dialog, while open. */
  readonly laserPart: LaserPartRequest | undefined
  /**
   * DF1230: the running session this window started; `switching`: its first head change is answered
   * with the tick of that dialog, which stays until the laser waits.
   */
  readonly laserSession: { readonly jobId: string; readonly switching: boolean } | undefined
  /** DF1230: the test fire's power (%) and speed as typed, of one laser and unit (`key`). */
  readonly laserFire: LaserFireTexts
  /** v0.5 RV10: the Map stock surface dialog is open (run-surface.md). */
  readonly surfaceMapOpen: boolean
  /** v0.5 RV11: the Map bed dialog (the same dialog in bed mode) is open (run-surface.md). */
  readonly bedMapOpen: boolean
  /**
   * v0.5 RV10: the pre-flight's "Follow the surface map": the map `run.job.check`/`start` get as
   * `surfaceMap`; off (undefined) whenever the pre-flight opens (docs/modes/run-surface.md).
   */
  readonly followSurface: object | undefined
  /** v0.5 RV9: the checked calibration program the viewport previews instead of the plan's. */
  readonly calibrationPreview: readonly string[] | undefined
  /** DF219: the checked quick cut the viewport previews instead of the plan's (run-quick-cuts.md). */
  readonly quickCutPreview: readonly string[] | undefined
  /** SO5: the scratch's groove edges and start drawn on the stock top beside its program. */
  readonly scratchPreview: ScratchPreview | undefined
  /**
   * v0.5 RV5: the last X/Y zero this window set, for "Undo zero change": G54 X/Y before and
   * after (MPos mm); dropped when the connection closes.
   */
  readonly zeroUndo:
    | {
        readonly before: XY
        readonly after: XY
        readonly beam?: BeamZero | undefined
        /** DF1484: whose the zero before was. */
        readonly owners: ZeroOwners
      }
    | undefined
  /**
   * DF1230 LS2: which head stands over the point the operator aims at. Only a move that has ended
   * changes the side; a connect, homing, Go to, probing and a run set it to the spindle.
   * Doc: docs/modes/run-laser.md#over-the-point
   */
  readonly laserAim: LaserAim
  /** DF1230 LS2: the machine position of the last test fire, while the machine stays homed. */
  readonly laserFiredAt: Vec3 | undefined
  /** DF1230 LS2: the last zero at the beam, until X or Y is zeroed again (`beamZeroNow`). */
  readonly beamZero: BeamZero | undefined
  /**
   * Hardening DF620: the last X and/or Y zero this window set, by any path (the Zero buttons, Set
   * X/Y zero and its probing, the alignment step, the setup change, a quick slot, a restore):
   * the zeroed axes, the new G54 X/Y (MPos mm) and the plan setup it was set for (undefined: the
   * run's first setup). `useStockFollowsZero` moves that setup's stock placement.
   * Doc: docs/modes/stock-placement.md#the-stock-follows-the-zero-df620
   */
  readonly zeroed: ZeroedXY | undefined
  /** DF620: the placement the last zero moved: the chip "Placement moved" and its Undo (DF638: gone once the placement changes otherwise, ⌘Z included). */
  readonly stockMoved: StockMoved | undefined
  setStockMoved(moved: StockMoved | undefined): void
  /** v0.5 RV5: the plan setup the virtual machine's stock was laid for, in this connection. */
  readonly virtualStockKey: string | undefined
  /** DF143: the probe check of this connection (docs/modes/run-probing.md#probe-check-df143). */
  readonly probeCheck: ProbeCheck
  /** DF143: the probe kind in use; another kind starts the probe check again. */
  setProbeKind(kind: string): void

  /** DF93: reads and prepares a gCode file (main chose it and this window). */
  loadFile(path: string): Promise<void>
  /** DF93: "Run gCode file…": main's dialog (or `path`), then the window that shows it. */
  openFile(path?: string): Promise<void>
  closeFile(): void
  refreshRecentFiles(): Promise<void>
  setPlan(planId: string | undefined): void
  /**
   * Hardening DF611: the settings check of the open serial connection again (`run.settings.check`),
   * after the plan's machine copy changed (`plan.libraryItem.update`, a draft plan following the
   * library on Apply); no-op without a check (docs/modes/run-machine.md#settings-check).
   */
  recheckSettings(): void
  /** DF128: opens the Go to dialog on a frame, with that axis' field focused. */
  openGoTo(request: GoToRequest): void
  closeGoTo(): void
  setGoToLiftTop(on: boolean): void
  setGoToPreview(preview: GoToPreview | undefined): void
  /** DF218: the hovered target (machine mm), or undefined to clear it. */
  setHoverTarget(target: readonly [number, number, number] | undefined): void
  /** RL5: turns a `show` highlight on (another one off), or off when it is on already. */
  toggleInfoShow(show: InfoShow): void
  clearInfoShow(): void
  setGcode(patch: Partial<GcodePanelState>): void
  /**
   * DF84 / DF226 RO2: fetches job `jobId`'s program unless held or asked; `timed` (the status has
   * `job.secondsLeft`) asks once more when the held one has no operations yet.
   */
  loadProgram(jobId: string, timed: boolean): void
  /** DF226 RO2: opens the gCode panel at `line` (follow off) once. */
  revealLine(line: number): void
  /** DF226 RO2: chooses an operation row of a job (`undefined`: none). */
  focusOperation(focus: FocusedOperation | undefined): void
  setMachine(machineId: string | undefined): void
  setSetup(setupId: string | undefined): void
  setSetupChangeOpen(open: boolean): void
  /**
   * DF209: the setup change to `setupId` of `planId`, as after its previous setup's run (the run
   * the last session finished, read at launch); on an open connection only.
   */
  openSetupChange(planId: string, setupId: string): void
  /** Closes the setup-change prompt and focuses the alignment panel (Q107). */
  showAlignPanel(): void
  setTimeScale(scale: TimeScale): void
  setConnectTo(to: ConnectTo): void
  setPort(path: string | undefined): void
  setBaud(baud: number): void
  /**
   * `run.ports.scan`; keeps the port chosen in this window if still there, else the machine's last
   * port when present (DF363, found again by its USB serial number if renamed), else the port
   * shown before if still there, else the first USB one.
   */
  scanPorts(): Promise<void>
  /** DF363: the library machine the connection is for; reads its last port and preselects it. */
  followPortMachine(machineId: string | undefined): Promise<void>
  setJogStep(stepMm: number): void
  /** Sets the custom step and chooses it. */
  setJogCustom(stepMm: number): void
  setJogToolStep(which: ToolStep): void
  setAimStep(step: AimStep): void
  setJogFeed(feed: number): void
  /** DF133 RW3: the guard's setup (a new `key` turns the switch back on). */
  setGuardSetup(setup: JogGuardSetup | undefined): void
  /** DF133 RW3: the Jog menu's "Workholding guard" switch. */
  setGuardOff(off: boolean): void
  /** DF133 RW3: "Jog past once": the next jog or Go to within 30 s goes unguarded. */
  jogPastOnce(): void
  setPreflightOpen(open: boolean): void
  /**
   * Opens the pre-flight in resume mode at the operation the last run stopped in (M5), or at
   * `from` (DF226 RO4: the operation a skip did not start).
   */
  openResume(from?: string): void
  /** DF226 RO4: opens "Stop and start next"'s confirmation and runs its check. */
  openSkip(target: SkipTarget): Promise<void>
  /** DF226 RO4: closes the confirmation (not while the sequence runs). */
  closeSkip(): void
  setSkipWaitTool(wait: boolean): void
  /**
   * DF226 RO4: the sequence: mark the skip, `job.abort` (hold, standstill ≤ 5 s, reset), wait for
   * an Idle, homed machine, then the next operation's `run.job.start` (every gate again). Nothing
   * starts when the machine did not come to a standstill, alarmed, or the user pressed Stop.
   */
  confirmSkip(): Promise<void>
  setResumeFrom(planOperationId: string): void
  /** DF1222: resume mode at a line of the stopped run's program (`near`). */
  setResumeLine(line: number): void
  /**
   * DF226 RO5: "Resume from where it stopped…" of a stopped or completed (stopped) row of the run's
   * operation record: the pre-flight at the resume point at or before its stop line (placed once the
   * program's points are known), the record's program hash to compare, "Then" preset (Stop after
   * when every later operation is done). Without a stop line (an M5 re-entry before any full run)
   * the plan's operation resume (M5) on it instead.
   */
  openStopResume(entry: RecordEntry): void
  /** DF226 RO5: sets the stop resume's start line from the program's resume points (once). */
  placeStopResume(points: readonly ResumePoint[], near?: NearPoint): void
  setStopAfter(stopAfter: boolean): void
  /** DF129 RC3: the pre-flight's start line. */
  setStartAt(at: StartAt): void
  /**
   * DF129 RC3: "Start from here…" in the gCode panel: the pre-flight at that line, snapped to the
   * resume point at or before it (`points` of the program shown).
   */
  startFromHere(line: number, points: readonly ResumePoint[]): void
  dismissWait(key: string | undefined): void
  /** DF234 LZ3: the head-change dialog's answer (`powerOff`: its power check is ticked). */
  changeHead(powerOff: boolean): Promise<void>
  /** DF234 LZ4: a step before Start laser, or the start itself (`run.job.laser`). */
  laserStep(step: LaserStep | 'start', fire?: LaserFire): Promise<void>
  setLaserTestOpen(open: boolean): void
  /** DF234 LZ5: starts a test with the ticked safety list; false: refused (`actionError`). */
  startLaserTest(args: object, run: Omit<LaserTestRun, 'jobId'>): Promise<boolean>
  setLaserFireOpen(open: boolean): void
  setLaserFire(fire: LaserFireTexts): void
  /**
   * DF1230: starts a session with the ticked safety list and switches to the laser with the power
   * tick just given (nothing moves in between). A refused switch leaves its own dialog.
   */
  startLaserSession(powerOff: boolean): Promise<void>
  /** DF234 LZ5: the Offset test's reading: the beam on the mark (X/Y), or in focus (Z). */
  measureLaser(part: 'mark' | 'focus'): Promise<void>
  /** DF234 LZ4: the whole safety list is ticked; only `LaserSafetyList` sets it. */
  laserSafety: boolean
  /** Continue anyway at the start's overcuts (`OvercutCheck`); for one start. */
  acceptOvercut: boolean
  setAcceptOvercut(on: boolean): void
  setLaserSafety(ticked: boolean): void
  closeFailure(): void
  /** DF135 C2: records what Run did with the last run's already-cut marks. */
  setCutMarks(state: CutMarksState): void
  clearActionError(): void

  connect(): Promise<void>
  disconnect(): Promise<void>
  /**
   * DF227 SM1: "Simulate" (docs/modes/run-simulation.md#enter-simulation): the virtual machine with
   * the chosen plan's machine copy (or the library machine) at the last time scale. It never lists
   * or opens a serial port, whatever "Connect to" says.
   */
  simulate(): Promise<void>
  /**
   * DF227 SM1: "Restart simulation", and a plan chosen while simulating (after its confirmation):
   * closes the simulation, then simulates again with the chosen plan. Only while simulating.
   */
  restartSimulation(): Promise<void>
  /**
   * DF129 RC4: "Stop trying" (`cancel`) auto-reconnect, or "Simulate a lost connection"
   * (`simulate`, the virtual machine during a run); a refusal shows as the action error.
   */
  reconnect(action: 'cancel' | 'simulate'): Promise<void>
  /** DF129 RC5: the recovery panel's main-side actions; a refusal shows as the action error. */
  recovery(action: RunRecoveryAction): Promise<void>
  /**
   * DF129 RC6: "Connect to …" after a crash: the journal's connection (the virtual machine, or the
   * serial port by path or USB serial number), the run's plan when this window has it. False when
   * the port is not listed (nothing opened). Doc: docs/modes/run-recovery.md#implementation-rc6
   */
  connectRecovery(machine: LaunchInfo['machine'], planId: string | undefined): Promise<boolean>
  /** DF129 RC5: the panel's own state for the interruption of `jobId`. */
  setRecoveryUi(jobId: string, patch: Partial<Omit<RecoveryUi, 'jobId'>>): void
  /**
   * DF129 RC5: the pre-flight opened from the recovery panel at `at` (the interrupted run's plan
   * and setup chosen), bound to `programHash` (the interrupted run's program).
   */
  openRecoveryStart(at: StartAt, programHash: string | undefined): void
  /** `force`: DF173 G4's "Home anyway" with a pressed switch of unknown end (advanced user). */
  home(opts?: { readonly force?: boolean; readonly axis?: 'X' | 'Y' | 'Z' }): Promise<void>
  unlock(): Promise<void>
  /** Alpha UXR6: brings the navigator's Homing section into view, with the focus on its button. */
  showHoming(on: boolean): void
  /** DF173 G2: "Reset and unlock" (`run.machine.resetUnlock`). */
  resetUnlock(): Promise<void>
  /** DF1205: clears a leftover `G92` or tool length offset (`run.workOffset.clear`). */
  clearWorkOffset(): Promise<void>
  /** DF143: "Unlock and back off" `distance` mm (`run.machine.backOff`, a job). */
  backOff(distance: number): Promise<void>
  jog(axis: Axis, mm: number, feed: number): Promise<void>
  jogCancel(): Promise<void>
  /**
   * Hold to jog (docs/modes/run-machine.md#machine-readiness-m3): a continuous jog to the travel
   * edge; `jogHoldEnd` cancels it, and again once the start is accepted if it was still on its way.
   */
  jogHoldStart(axis: Axis, sign: 1 | -1, feed: number): Promise<void>
  jogHoldEnd(): void
  setWorkZero(axes: readonly Axis[]): Promise<void>
  /**
   * DF1476: the work position of the given axes where the spindle stands (mm): the "=0" with a
   * value; nothing moves. False when it was refused (the banner has why).
   */
  setWorkPosition(at: Readonly<Partial<Record<Axis, number>>>): Promise<boolean>
  /** Z touch plate (`run.machine.probeZ`, M4): a job; a miss shows in the alarm panel. */
  probeZ(plateThickness: number): Promise<void>
  /**
   * v0.5 RV1: the spindle on at `rpm` (Idle; in a jog a speed change) or off (`run.machine.spindle`,
   * docs/modes/run-machine.md#spindle-while-jogging-rv1); a refusal goes to the banner.
   */
  spindle(on: boolean, rpm?: number): Promise<void>
  /**
   * DF69: jog to the touch-off spot (`touchOffMoves`), one jog after the other; DF128: the Go to
   * steps. False when a jog was refused (the banner has why). DF133 RW4: through the workholding
   * guard while it is on: a step that would come within the margin of an item sends nothing (the
   * jog notice says which) unless `anyway` (the dialog's "Go anyway" ticked) or "Jog past once" is
   * armed (used up here).
   */
  moveTo(
    moves: readonly {
      readonly to: readonly [number, number, number]
      /** DF1479: command only these axes; the others stay where they are. */
      readonly axes?: readonly Axis[]
      readonly feed: number
    }[],
    opts?: { readonly anyway?: boolean },
  ): Promise<boolean>
  /** DF78 alignment step: `run.align.goto` (the pointer to `zero`, a point, `next`, `previous`). */
  alignGoto(setupId: string, to: string): Promise<void>
  /** `run.align.tick`: tick or untick an entry, or confirm (`skipUnticked` after the prompt). */
  alignTick(change: {
    entry?: string
    ticked?: boolean
    confirm?: true
    skipUnticked?: true
  }): Promise<void>
  /** DF129 RC5: G54 back to `g54` (machine, mm), the interrupted run's work zero. */
  restoreWorkZero(g54: readonly [number, number, number]): Promise<void>
  /** "Zero on this point": G54 X/Y so the current position gets these work coordinates. */
  setWorkZeroAt(x: number, y: number): Promise<void>
  setXyZeroOpen(open: boolean): void
  /** DF1481: shows the Machine settings tab with these changes and its confirmation. */
  proposeSettings(proposal: SettingsProposal): void
  /** DF1481: the editor took the proposal. */
  settingsProposalTaken(): void
  /**
   * DF228 RL2: the first simulation with a stock in this window shows the dock's Simulation tab
   * (selects it, expands a collapsed dock); later ones leave the user's tab as it is.
   */
  revealSimulationTab(): void
  /** DF1477: shows the dock's Probing tab. */
  showProbing(): void
  /**
   * DF341: the simulation banner's findings chip: the dock shows the Simulation tab (selects it,
   * expands a collapsed dock) and its Findings list (docs/modes/run-simulation.md#findings-on-screen-df341).
   */
  showSimFindings(): void
  setCheckAlignOpen(open: boolean): void
  setScratchOpen(open: boolean): void
  /** SO5: the setup-change prompt hands over to the scratch dialog (the change stays pending). */
  scratchFromSetupChange(): void
  /** SO5: the scratch dialog's "Back to setup change". */
  backToSetupChange(): void
  /** SO5: work zero axes set (counted while a setup change is pending, `zeroSinceChange`). */
  markZeroed(axes: readonly string[]): void
  setShownSetup(shownSetup: ZeroFor): void
  /** UXR3: "Already right for this setup", for this setup change only. */
  setZeroKept(on: boolean): void
  /**
   * SO5: a scratch ended done (noted on the start card while its setup change to `setupId` is
   * pending); DF649: always kept as `lastScratch` (plan-less too).
   */
  noteScratched(setupId: string | undefined): void
  /**
   * DF172 OT1: opens the trace dialog; from the pre-flight it closes the pre-flight but keeps its
   * choices (start line, surface map, resume point) for "Back to Start run?".
   */
  openOutlineTrace(request: OutlineTraceRequest): void
  closeOutlineTrace(): void
  setOutlinePreview(preview: OutlinePreview | undefined): void
  /**
   * DF172 OT2: "Trace outline…" from the navigator's Probing tab (RQ9): checks the run's program
   * (`run.job.check`, the plan's setup or the loaded file) and opens the trace dialog on its
   * outline; why not when the check fails (its error's message) or the program has no cuts.
   */
  traceOutline(opts: {
    readonly clearance?: number | undefined
    readonly toolDiameter?: number | undefined
  }): Promise<TraceRefusal | undefined>
  /** DF172 OT1: closes the trace dialog and reopens the pre-flight, whose checks run again. */
  backToPreflight(): void
  setWorkAreaOpen(open: boolean): void
  setRepeatOpen(open: boolean): void
  setCalibrationOpen(open: boolean): void
  setSurfaceMapOpen(open: boolean): void
  setBedMapOpen(open: boolean): void
  /** RV10: tick (the map) or untick (undefined) "Follow the surface map". */
  setFollowSurface(map: object | undefined): void
  setCalibrationPreview(lines: readonly string[] | undefined): void
  setQuickCutPreview(lines: readonly string[] | undefined): void
  setScratchPreview(preview: ScratchPreview | undefined): void
  /**
   * v0.5 RV4: a probing routine (`run.machine.probe`, a job): its result, or undefined when it
   * failed or was stopped (the banner or the alarm panel says why).
   */
  probeRoutine(args: object): Promise<ProbeRoutineResult | undefined>
  /**
   * Hardening DF172 TS2: a probe on the tool setter here (`run.machine.probeSetter`, a job; `clear`
   * forgets the reference; TS3 `restore` uses the kept one): its result, or undefined when it was
   * refused, failed or was stopped (the banner or the alarm panel says why). The moves to and from
   * the setter are `moveTo`'s.
   */
  probeSetter(
    step: 'measure' | 'check' | 'rezero' | 'clear' | 'restore',
    machine: { readonly planId: string } | { readonly machineId: string },
  ): Promise<SetterResult | undefined>
  /**
   * v0.5 RV5: G54 X and/or Y to these machine positions (`G10 L20` through `run.workZero.set`);
   * true once set, remembered for `undoXyZero`.
   */
  setXyZero(g54: { readonly x?: number; readonly y?: number }): Promise<boolean>
  /** DF1230 LS2: brings the beam or the spindle over the point (`run.laser.move`), through the guard. */
  moveLaser(to: LaserSide, how: LaserMoveHow, opts?: { readonly anyway?: boolean }): Promise<void>
  /** DF1230 LS3: checks the setup's program and opens Frame or Focus check; else why not. */
  openLaserPart(step: LaserPartRequest['step'], setupId: string): Promise<string | undefined>
  closeLaserPart(): void
  /**
   * DF1230 LS3: goes the steps of `request` from `from` (`run.laser.move` with `part`), through the
   * guard; true once every step has arrived.
   */
  showLaserPart(
    request: LaserPartRequest,
    from: Vec3,
    steps: readonly GoToStep[],
    how: {
      readonly feed: LaserMoveHow['feed']
      readonly anyway: boolean
      readonly noTool: boolean
    },
  ): Promise<boolean>
  /** DF1230 LS2: the beam's place becomes X0 Y0, with the side Beam; Z stays. */
  zeroAtBeam(offset: XY): Promise<void>
  /** v0.5 RV5: G54 X/Y back to before the last `setXyZero`. */
  undoXyZero(): Promise<void>
  /** v0.5 RV5 (virtual machine): lays the stock once per connection and setup (`key`). */
  layVirtualStock(key: string, stock: VirtualStock): Promise<void>
  /** v0.5 RV5 (virtual machine): the stock closes the probe input while touched (touch step). */
  setVirtualTouch(on: boolean, toolDiameter?: number): Promise<void>
  /** `run.override.set` (M6). */
  override(change: OverrideChange): Promise<void>
  reset(): Promise<void>
  /**
   * `setupId`: the setup to run (default: the chosen one; the server needs it for several);
   * `from`: resume at that plan operation (M5).
   */
  startRun(
    setupId?: string,
    from?: string,
    at?: {
      readonly fromLine: number
      readonly programHash: string
      readonly leadIn: number
      /** DF226 RO5 "Stop after": end at the end of the line's operation (lead-out). */
      readonly untilOperationEnd?: boolean
    },
    /**
     * DF208: another tool is in the spindle: the run waits at its first tool's change.
     * DF226 RO4 `keepTool`: with `from`, the stopped operation's tool is still in the spindle.
     */
    opts?: {
      readonly toolChangeFirst?: boolean
      readonly keepTool?: boolean
      /** DF694: the piece it runs on (default: the answer given to the check's question). */
      readonly piece?: Piece
      /** UXR2: the marked operations are cut in this piece (default: the dialog's answer). */
      readonly markedCut?: true
      /** An air pass of the whole program instead of a cut. */
      readonly airPass?: AirPassStart
    },
  ): Promise<string | undefined>
  /**
   * Runs `run.job.check` for the pre-flight (or the setup-change prompt) unless `key` is checked
   * or being checked, with the answer about the piece (DF694). A plan's first check of an open
   * pre-flight also reads the program (`program: true`) for "Start at".
   */
  checkRun(setupId: string | undefined, key: string, start?: CheckStart): Promise<void>
  /** DF694: the piece the start runs on; the check runs again with it. */
  setPiece(piece: Piece | undefined): void
  setMarkedCut(names: string | undefined): void
  /** Cut | Air pass; an air pass is of the whole program. */
  setRunKind(kind: RunKind): void
  setAirLift(mm: number | undefined): void
  setAirStockTop(mm: number | undefined): void
  setAirLowLift(confirmed: boolean): void
  /** "Start the cut" after an air pass: the pre-flight with Cut chosen, everything checked again. */
  openCut(planId: string | undefined, setupId: string | undefined): void
  hold(): Promise<void>
  /** `job.resume` of the held run job, else of this window's held Probe Z job (DF82). */
  resume(): Promise<void>
  /**
   * Hardening DF243: the spindle off (`stop`) or on again in a run's feed hold
   * (`run.machine.holdSpindle`, docs/modes/run.md#spindle-stop-during-a-feed-hold-df243); a
   * refusal goes to the banner, except for the automatic stop (`auto`: "Stop spindle on feed
   * hold"), which stays quiet.
   */
  holdSpindle(stop: boolean, opts?: { readonly auto?: boolean }): Promise<void>
  stop(): Promise<void>
  /** `keepTool`: an air pass goes on with the tool and Z zero in the spindle. */
  /**
   * `zIsRight`: the live Z zero is right for the tool at this tool change (UXR4); `zAnyway`: though
   * it is on another surface than the tool needs, as shown (DF1570).
   */
  continueWait(opts?: {
    readonly keepTool?: boolean
    readonly zIsRight?: true
    readonly zAnyway?: ZeroAnyway
  }): Promise<void>
}

/** One override change (docs/modes/run-machine.md#overrides-m6): a step or a target % (DF85). */
export interface OverrideChange {
  readonly feed?: 'reset' | '+10' | '-10' | number
  readonly spindle?: 'reset' | '+10' | '-10' | number
  readonly rapid?: 100 | 50 | 25
}

export type RunStore = StoreApi<RunState> & {
  /** Follows main (status push, progress poll); returns the stop function. */
  start(): () => void
  /**
   * DF690: whether the change being made comes from the machine (a status push, a progress
   * poll), which React may render late (`useRun`'s paced view), not from the user.
   */
  fromMachine(): boolean
}

/** Key of the wait the job is at, if any (`toolChange:2`, `pause:1`). */
export function waitKey(status: SettledStatus): string | undefined {
  const job = activeJob(status)
  if (job?.phase === 'toolChange' && job.toolChange) return `${job.jobId}:tc:${job.toolChange.n}`
  if (job?.phase === 'headChange' && job.headChange) return `${job.jobId}:hc:${job.headChange.n}`
  if (job?.phase === 'programPause') return `${job.jobId}:pause:${job.pause ?? 0}`
  return undefined
}

type XY = readonly [number, number]

/** DF620: an X/Y zero set for a plan setup (`RunState.zeroed`). */
export interface ZeroedXY {
  readonly seq: number
  readonly planId: string
  readonly setupId: string | undefined
  readonly axes: readonly ('x' | 'y')[]
  /** G54 X, Y after it (MPos mm). */
  readonly workZero: XY
}

/** DF620: a placement the zero moved (`RunState.stockMoved`). */
export interface StockMoved {
  readonly planId: string
  readonly setupId: string
  readonly axes: readonly ('x' | 'y')[]
  /** The placement before (undefined: not placed). */
  readonly before: { readonly x?: number; readonly y?: number } | undefined
  /** The placement the move left (hardening DF627: a next zero's move joins this chip from it). */
  readonly after: { readonly x?: number; readonly y?: number }
}

/** v0.5 RV4: `run.machine.probe`'s result (docs/modes/run-probing.md#xy-probing-rv4). */
export interface ProbeRoutineResult {
  readonly cycle: 'edge' | 'corner' | 'centre'
  readonly top?: ProbedValue
  readonly x?: ProbedValue
  readonly y?: ProbedValue
  readonly centre?: {
    readonly x: ProbedValue
    readonly y: ProbedValue
    readonly diameter: ProbedValue
  }
  readonly start: readonly [number, number, number]
}
export interface ProbedValue {
  readonly value: number
  readonly uncertainty: number
}
/** v0.5 RV5: the virtual machine's stock (MPos box). */
export interface VirtualStock {
  readonly min: readonly [number, number, number]
  readonly max: readonly [number, number, number]
}

interface JobInfo {
  readonly name: string
  readonly state: 'running' | 'paused' | 'finished'
  readonly progress?: RunProgress
  readonly outcome?:
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly error: AppErrorData }
}

/** DF1484: the setup a work zero set now is for: a file's none, a running job's, else the shown. */
function zeroSetFor(
  s: Pick<RunState, 'file' | 'status' | 'setupChange' | 'planId' | 'shownSetup'>,
): ZeroFor {
  const job = activeJob(s.status)
  if (job?.plan !== undefined) return { planId: job.plan.planId, setupId: job.plan.setupId }
  if (s.file !== undefined || job?.file !== undefined)
    return { planId: undefined, setupId: undefined }
  if (s.setupChange !== undefined) return { planId: s.planId, setupId: s.setupChange }
  return s.shownSetup
}

export function createRunStore(
  bridge: PreloadApi,
  /** DF93: prepares a loaded gCode file off the main thread (tests pass their own). */
  preparer: FilePreparer = defaultFilePreparer(),
): RunStore {
  let poll: ReturnType<typeof setTimeout> | undefined
  // DF690: inside a machine-driven change (`machine`), for the paced view
  let machineDepth = 0
  /** DF1484: the X/Y zero an Undo puts back: it is whose it was, not the shown setup's. */
  let undoneTo: readonly [number, number] | undefined
  const machine = (fn: () => void): void => {
    machineDepth++
    try {
      fn()
    } finally {
      machineDepth--
    }
  }
  let polling: string | undefined
  let live = false
  /** The continuous jog of this window: still being accepted, and whether released meanwhile. */
  let held: { released: boolean; endLease: () => void } | undefined
  let holds = 0
  /**
   * DF133 RW3: where the jogs this window queued end (MPos), the start of the next guarded jog;
   * forgotten at the end, a cancel, a reset or a state other than Idle and Jog.
   */
  let queued: { end: Vec3; sentAt: number } | undefined
  /** When this window last cancelled a jog or reset (the machine may still decelerate). */
  let cancelAt: number | undefined
  /** A guarded stop's notice, shown when the machine is there (a hold released before: never). */
  let stopNotice: { end: Vec3; notice: GuardNotice } | undefined
  /** DF1199: moves on with every cancel, reset, stop and continue: a move's later steps end there. */
  let moveEpoch = 0
  let pastOnceTimer: ReturnType<typeof setTimeout> | undefined
  /** DF133 RW3: the guard's part of a status push (set up with the store's actions). */
  let onJogStatus: (status: RunStatus) => void = () => {}
  /** The plan or library machine the open serial connection was checked against (DF87). */
  let checkedAgainst: { planId: string } | { machineId: string } | undefined
  /** DF84 / DF226 RO2: the program fetches asked (`jobId:first` and `jobId:timed`), once each. */
  const programAsked = new Set<string>()
  /** DF93: the file load in progress; a close or another load moves it on (stale reads drop). */
  let fileLoad = 0

  /** DF1230: the job of this window's last Test fire session; `starting` until its id is known. */
  let ownSession: string | undefined
  const store = createStore<RunState>()((set, get) => {
    /** One command; a refusal goes to the action banner (`op.aborted` is never a failure). */
    const call = async (
      name: string,
      args: object = {},
      opts: { keepError?: boolean; jogLease?: string } = {},
    ): Promise<CallReply> => {
      if (name === 'run.workZero.set') undoneTo = undefined
      if (ENDS_MOVE.has(name)) moveEpoch++
      if (name === 'run.machine.jogCancel' || name === 'run.machine.reset') {
        // at rest already (Idle where the queued jogs end): no deceleration to wait for
        const st = get().status
        const atRest = st.state === 'Idle' && (queued === undefined || arrived(st, queued.end))
        if (!atRest) cancelAt = Date.now()
        queued = undefined
        stopNotice = undefined
      }
      // sent before the store changes (DF908): its listeners and React's selectors run in
      // `set`, so a Stop or Feed hold reaches main without waiting for them
      const reply =
        opts.jogLease === undefined
          ? bridge.call(name, args)
          : bridge.call(name, args, { jogLease: opts.jogLease })
      set((s) =>
        opts.keepError === true
          ? { pending: [...s.pending, name] }
          : { pending: [...s.pending, name], actionError: undefined },
      )
      // DF1514: with the next jog the notice of a hold's end is old
      if (name === 'run.machine.jog' && get().guardNotice?.kind === 'leaseEnded')
        set({ guardNotice: undefined })
      const r = await reply
      // SO5: a zero set again on the same G54 counts for the setup change too
      if (r.ok && name === 'run.workZero.set') {
        const { axes = [] } = args as { axes?: readonly string[] }
        get().markZeroed(axes)
        // DF1230: X or Y zeroed again; `zeroAtBeam` says it anew
        if (get().beamZero !== undefined && axes.some((a) => a === 'x' || a === 'y'))
          set({ beamZero: undefined })
      }
      // DF1230: the machine goes somewhere else by itself
      if (r.ok && ENDS_AIM.has(name)) set({ laserAim: SPINDLE_AIM })
      set((s) => {
        const i = s.pending.indexOf(name)
        const pending = i < 0 ? s.pending : [...s.pending.slice(0, i), ...s.pending.slice(i + 1)]
        return !r.ok && r.error.code !== 'op.aborted'
          ? { pending, actionError: r.error }
          : { pending }
      })
      return r
    }
    /** A job command: waits for its outcome; a failure goes to the banner. */
    const job = async (
      name: string,
      args: object = {},
      track?: (jobId: string | undefined) => Partial<RunState>,
    ): Promise<void> => {
      const r = await call(name, args)
      if (!r.ok) return
      const { jobId } = r.value as { jobId: string }
      if (track !== undefined) set(track(jobId))
      try {
        await waitJob(jobId)
      } finally {
        if (track !== undefined) set(track(undefined))
      }
    }
    /**
     * DF620: after a `run.workZero.set` of this window, its X/Y part for the stock placement
     * (`zeroed`): for the setup change's setup while that prompt is open, else the run job's
     * setup of the chosen plan, else the chosen setup. Not for a gCode file or manual control.
     */
    const zeroSet = (r: CallReply, axes: readonly string[]): void => {
      if (!r.ok) return
      const xy = (['x', 'y'] as const).filter((a) => axes.includes(a))
      const g54 = (r.value as { workZero?: readonly number[] } | undefined)?.workZero
      const s = get()
      const planId = s.planId
      if (xy.length === 0 || g54 === undefined || s.file !== undefined) return
      if (planId === undefined || planId === NO_PLAN) return
      const job = activeJob(s.status)
      const setupId =
        s.setupChangeOpen && s.setupChange !== undefined
          ? s.setupChange
          : job?.plan !== undefined && job.plan.planId === planId
            ? job.plan.setupId
            : s.setupId
      set({
        zeroed: {
          seq: (s.zeroed?.seq ?? 0) + 1,
          planId,
          setupId,
          axes: xy,
          workZero: [g54[0]!, g54[1]!],
        },
      })
    }
    const waitJob = async (jobId: string): Promise<JobInfo | undefined> => {
      // job.wait caps one wait at MAX_WAIT_SECONDS (300); a run job can last hours, so wait again
      // while it is still running (the previous 600 s argument failed validation silently)
      let w = await bridge.call('job.wait', { jobId, timeoutSeconds: 300 })
      while (w.ok && (w.value as { timedOut?: boolean }).timedOut === true)
        w = await bridge.call('job.wait', { jobId, timeoutSeconds: 300 })
      const info = w.ok ? (w.value as JobInfo) : undefined
      if (info?.outcome && !info.outcome.ok && info.outcome.error.code !== 'op.aborted')
        set({ actionError: info.outcome.error })
      return info
    }
    const jobControl = (name: string) => async () => {
      const id = activeJob(get().status)?.jobId ?? get().jobId
      if (id !== undefined) await call(name, { jobId: id })
    }

    /** DF133 RW3: ends "Jog past once" (used, expired, the switch or a new connection). */
    const disarmPastOnce = (): void => {
      clearTimeout(pastOnceTimer)
      pastOnceTimer = undefined
      if (get().pastOnceUntil === undefined) return
      set((s) => ({
        pastOnceUntil: undefined,
        ...(s.guardNotice?.kind === 'pastOnce' ? { guardNotice: undefined } : {}),
      }))
    }
    /**
     * DF133 RW3: the command of a jog: today's when the guard is not on (Q184) or "Jog past once"
     * is armed (used up here), else through `guardedJog`; undefined when nothing is sent (the
     * notice says why). docs/modes/run-workholding.md#jogs
     */
    const planJog = (request: JogRequest): PlannedJog | undefined => {
      const s = get()
      const status = s.status
      const travel = status.envelope?.travel
      const workArea = status.envelope?.workArea
      // DF174: where the travel lies (a forced-origin build spans [0, travel] homing to −)
      const frame = status.envelope && {
        homingMask: status.envelope.homingMask,
        forcedOrigin: status.envelope.forcedOrigin === true,
      }
      const now = Date.now()
      const guarded = guardActive(status, s.guardSetup, s.guardOff)
      if (!guarded || (s.pastOnceUntil !== undefined && now <= s.pastOnceUntil)) {
        if (guarded) disarmPastOnce()
        const base = queued?.end ?? status.mpos
        return {
          args: plainJogArgs(request),
          end: plainJogEnd(request, base, travel, workArea, frame),
        }
      }
      const g = s.guardSetup!
      const from = jogStart(status, queued?.end, cancelAt, now)
      if (from === undefined) {
        set({ guardNotice: { kind: 'moving' } })
        return undefined
      }
      const r = guardedJog({
        request,
        from,
        wco: wcoOf(status),
        offset: [g.zero[0], g.zero[1], status.zeroLevel ?? 0],
        ...(travel === undefined ? {} : { travel }),
        ...(workArea === undefined ? {} : { workArea }),
        frame,
        setup: g.setup,
      })
      if (r.kind === 'blocked') {
        set({
          guardNotice: { kind: 'blocked', item: contactItem(g, r.contact), contact: r.contact },
        })
        return undefined
      }
      if (get().guardNotice !== undefined) set({ guardNotice: undefined })
      const item = r.contact === undefined ? undefined : contactItem(g, r.contact)
      return {
        args: r.args,
        end: r.end,
        ...(r.contact === undefined || item === undefined
          ? {}
          : { notice: { kind: 'stopped', item, contact: r.contact } }),
      }
    }
    /** Sends a planned jog; remembers its end (the next guarded jog's start) and stop notice. */
    const sendJog = async (plan: PlannedJog, jogLease?: string): Promise<CallReply> => {
      const r = await call('run.machine.jog', plan.args, jogLease === undefined ? {} : { jogLease })
      if (r.ok) {
        queued = plan.end === undefined ? undefined : { end: plan.end, sentAt: Date.now() }
        stopNotice =
          plan.notice === undefined || plan.end === undefined
            ? undefined
            : { end: plan.end, notice: plan.notice }
        if (stopNotice !== undefined && arrived(get().status, stopNotice.end)) showStopNotice()
      }
      return r
    }
    /**
     * DF133 RW4 (Q186, Q187): the steps (MPos) of a move through the guard, unless "Go anyway" or
     * "Jog past once" (used up); false: the notice says why nothing is sent.
     */
    const guardAllows = (to: readonly Vec3[], anyway: boolean): boolean => {
      const s = get()
      const now = Date.now()
      const past = s.pastOnceUntil !== undefined && now <= s.pastOnceUntil
      if (s.pastOnceUntil !== undefined) disarmPastOnce()
      if (!guardActive(s.status, s.guardSetup, s.guardOff) || past || anyway) return true
      const from = jogStart(s.status, queued?.end, cancelAt, now)
      if (from === undefined) {
        set({ guardNotice: { kind: 'moving' } })
        return false
      }
      const hit = moveGuard(s.status, s.guardSetup!, from, to)
      if (hit !== undefined) {
        set({ guardNotice: { kind: 'blocked', item: hit.item, contact: hit.hit.contact } })
        return false
      }
      if (s.guardNotice !== undefined) set({ guardNotice: undefined })
      return true
    }
    const showStopNotice = (): void => {
      const n = stopNotice
      stopNotice = undefined
      if (n !== undefined) set({ guardNotice: n.notice })
    }
    onJogStatus = (status: RunStatus): void => {
      const now = Date.now()
      if (!isConnected(status)) {
        queued = undefined
        stopNotice = undefined
        disarmPastOnce()
        const st = get()
        if (
          st.guardOff ||
          st.guardNotice !== undefined ||
          st.spindleTool !== undefined ||
          st.toolOut ||
          st.zUnset
        )
          set({
            guardOff: false,
            guardNotice: undefined,
            spindleTool: undefined,
            toolOut: false,
            zUnset: false,
          })
        return
      }
      // the queued jogs' end: reached, or stale (an Idle report long after the send), or ended
      if (queued !== undefined) {
        const idle = status.state === 'Idle'
        if (
          (idle && (arrived(status, queued.end) || now - queued.sentAt >= JOG_END_STALE_MS)) ||
          (!idle && !status.state.startsWith('Jog'))
        )
          queued = undefined
      }
      if (stopNotice !== undefined) {
        if (arrived(status, stopNotice.end)) showStopNotice()
        else if (status.state !== 'Idle' && !status.state.startsWith('Jog')) stopNotice = undefined
      }
      // Q189 / Q190: the tool of the wait; whether its Z is set, as the host knows it (UXR4)
      const job = activeJob(status)
      const tc = job?.phase === 'toolChange' ? job.toolChange : undefined
      const patch: { spindleTool?: number; toolOut?: boolean; zUnset?: boolean } = {}
      if (tc !== undefined && get().toolOut) patch.toolOut = false
      if (job !== undefined && tc !== undefined) {
        if (get().spindleTool !== tc.n) patch.spindleTool = tc.n
      }
      const zUnset = tc !== undefined && job?.zUnset !== undefined
      if (get().zUnset !== zUnset) patch.zUnset = zUnset
      if (Object.keys(patch).length > 0) set(patch)
    }

    return {
      status: closedStatus(),
      planId: undefined,
      machineId: undefined,
      setupId: undefined,
      setupChange: undefined,
      setupChangeOpen: false,
      setupChangeZero: undefined,
      ...NO_AIR_PASS,
      airPassJob: undefined,
      alignFocus: 0,
      homingFocus: false,
      timeScale: 1,
      connectTo: 'serial',
      portPath: undefined,
      baud: DEFAULT_BAUD,
      portMachine: undefined,
      rememberedPort: undefined,
      chosenPort: undefined,
      baudChosen: false,
      portNote: undefined,
      ports: undefined,
      settingsCheck: undefined,
      jogStep: undefined,
      jogCustom: undefined,
      jogToolStep: 'half',
      aimStep: undefined,
      jogFeed: undefined,
      jobId: undefined,
      progress: undefined,
      ended: undefined,
      failureOpen: false,
      cutMarks: undefined,
      actionError: undefined,
      dismissedWait: undefined,
      preflightOpen: false,
      skip: undefined,
      skipStart: undefined,
      stopResume: undefined,
      stopAfter: false,
      resumeFrom: undefined,
      resumeNear: false,
      near: undefined,
      startedHere: undefined,
      startedLeadIn: undefined,
      ...NO_PIECE,
      preflightCheck: { state: 'idle' },
      startAt: { kind: 'beginning' },
      startHash: undefined,
      recoveryUi: undefined,
      guardSetup: undefined,
      guardOff: false,
      guardNotice: undefined,
      pastOnceUntil: undefined,
      spindleTool: undefined,
      toolOut: false,
      zUnset: false,
      xyZeroOpen: false,
      checkAlignOpen: false,
      scratchOpen: false,
      scratchBack: false,
      zeroSinceChange: [],
      zeroKept: false,
      zeroOwners: NO_ZERO_OWNERS,
      shownSetup: { planId: undefined, setupId: undefined },
      scratched: undefined,
      lastScratch: undefined,
      outlineTrace: undefined,
      outlinePreview: undefined,
      workAreaOpen: false,
      repeatOpen: false,
      calibrationOpen: false,
      laserTestOpen: false,
      laserTest: undefined,
      laserFireOpen: false,
      laserPart: undefined,
      laserSession: undefined,
      laserFire: { key: '', power: '', speed: '' },
      calibrationPreview: undefined,
      quickCutPreview: undefined,
      scratchPreview: undefined,
      surfaceMapOpen: false,
      bedMapOpen: false,
      followSurface: undefined,
      zeroUndo: undefined,
      zeroed: undefined,
      stockMoved: undefined,
      setStockMoved: (stockMoved) => set({ stockMoved }),
      virtualStockKey: undefined,
      probeCheck: NO_PROBE_CHECK,
      setProbeKind: (kind) => {
        const next = probeCheckForKind(get().probeCheck, kind)
        if (next !== get().probeCheck) set({ probeCheck: next })
      },
      startProgram: undefined,
      pending: [],
      probeJobId: undefined,
      gcode: { follow: true },
      dockReveal: undefined,
      settingsProposal: undefined,
      simulationTabShown: false,
      simFindingsReveal: 0,
      program: undefined,
      gcodeReveal: undefined,
      focusedOperation: undefined,
      file: undefined,
      airStockTop: undefined,
      recentFiles: [],
      goTo: undefined,
      goToLiftTop: false,
      openGoTo: (goTo) => set({ goTo, hoverTarget: undefined }),
      goToPreview: undefined,
      closeGoTo: () => set({ goTo: undefined, goToPreview: undefined }),
      setGoToPreview: (goToPreview) => set({ goToPreview }),
      hoverTarget: undefined,
      setHoverTarget: (hoverTarget) => set({ hoverTarget }),
      infoShow: undefined,
      toggleInfoShow: (show) => set((s) => ({ infoShow: s.infoShow === show ? undefined : show })),
      clearInfoShow: () => set({ infoShow: undefined }),
      setGoToLiftTop: (goToLiftTop) => set({ goToLiftTop }),
      async loadFile(path) {
        const name = fileNameOf(path)
        const load = ++fileLoad
        preparer.cancel()
        set({
          file: { state: 'loading', path, name },
          airStockTop: undefined,
          preflightCheck: { state: 'idle' },
        })
        const r = await bridge.run.readFile(path)
        if (load !== fileLoad) return // closed, or another file meanwhile
        if (!r.ok) {
          set({ file: { state: 'failed', path, name, error: r.error } })
          void get().refreshRecentFiles()
          return
        }
        // the preparation runs in the file worker; the window stays responsive meanwhile
        const prepared = await preparer.prepare(r.text)
        if (load !== fileLoad) return
        set(
          prepared.isOk()
            ? {
                file: { state: 'ready', path, name, ...prepared.unwrap() },
                // the gCode tab shows the file's lines before a run (DF84)
                dockReveal: nextReveal(get().dockReveal),
              }
            : { file: { state: 'failed', path, name, error: prepared.unwrapErr().toWireData() } },
        )
        void get().refreshRecentFiles()
      },
      async openFile(path) {
        await bridge.run.openFile(path)
      },
      closeFile: () => {
        fileLoad++
        preparer.cancel()
        set({ file: undefined, preflightCheck: { state: 'idle' } })
      },
      async refreshRecentFiles() {
        const recentFiles = await bridge.run.recentFiles()
        set({ recentFiles })
      },

      setGcode: (patch) => set((s) => ({ gcode: { ...s.gcode, ...patch } })),
      loadProgram(jobId, timed) {
        const held = get().program
        const ready = held?.jobId === jobId && held.load.state === 'ready'
        if (ready && (!timed || held.load.value?.runOperations !== undefined)) return
        const key = `${jobId}:${ready ? 'timed' : 'first'}`
        if (programAsked.has(key)) return
        programAsked.add(key)
        if (held?.jobId !== jobId) set({ program: { jobId, load: { state: 'loading' } } })
        let tries = 0
        const attempt = (): void => {
          void bridge.run.program(jobId).then(
            (p) => {
              if (get().program?.jobId !== jobId) return // another job meanwhile
              if (p !== null) set({ program: { jobId, load: { state: 'ready', value: p } } })
              else if (ready)
                return // keeps the program held
              else if (++tries < 5) setTimeout(attempt, 400)
              else set({ program: { jobId, load: { state: 'gone' } } })
            },
            () => {
              if (get().program?.jobId === jobId && !ready)
                set({ program: { jobId, load: { state: 'gone' } } })
            },
          )
        }
        attempt()
      },
      revealLine: (line) =>
        set((s) => ({
          gcode: { ...s.gcode, follow: false },
          dockReveal: nextReveal(s.dockReveal),
          gcodeReveal: { line, seq: (s.gcodeReveal?.seq ?? 0) + 1 },
        })),
      focusOperation: (focusedOperation) => set({ focusedOperation }),
      setPlan: (planId) => {
        if (get().planId === planId) return
        set({
          planId,
          setupId: undefined,
          setupChange: undefined,
          setupChangeOpen: false,
          ...FIRST_TOOL,
        })
        // DF178: a plan chosen on an open serial connection: its own copy is checked against the
        // controller's `$$` (docs/modes/run.md#a-plan-on-the-open-serial-connection-df178)
        const st = get().status
        if (
          planId !== undefined &&
          planId !== NO_PLAN &&
          st.connection.state === 'open' &&
          st.connection.target === 'serial'
        ) {
          checkedAgainst = { planId }
          void recheckSettings()
        }
      },
      recheckSettings: () => void recheckSettings(),
      setMachine: (machineId) => set({ machineId }),
      setSetup: (setupId) =>
        set((s) =>
          s.setupId === setupId
            ? {}
            : { setupId, setupChange: undefined, setupChangeOpen: false, ...FIRST_TOOL },
        ),
      setSetupChangeOpen: (setupChangeOpen) =>
        set({ setupChangeOpen, preflightCheck: { state: 'idle' }, ...NO_PIECE }),
      openSetupChange: (planId, setupId) => {
        get().setPlan(planId)
        set((s) => ({
          setupId,
          setupChange: setupId,
          setupChangeOpen: true,
          preflightCheck: { state: 'idle' },
          ...NO_PIECE,
          setupChangeZero: [...s.status.workZero] as Vec3,
          ...(s.setupChange === setupId
            ? {}
            : {
                // DF1484: an axis set for this setup before the prompt opened counts
                zeroSinceChange: zeroOwnership(s.zeroOwners, s.status, { planId, setupId }).flatMap(
                  (o, i) => (o === 'own' ? [AXES[i]!] : []),
                ),
                zeroKept: false,
                scratched: undefined,
                ...FIRST_TOOL,
              }),
        }))
      },
      showHoming: (homingFocus) => set({ homingFocus }),
      showAlignPanel: () => set((s) => ({ setupChangeOpen: false, alignFocus: s.alignFocus + 1 })),
      setTimeScale: (timeScale) => {
        set({ timeScale })
        if (get().status.connection.state === 'open')
          void call('run.timeScale.set', { scale: timeScale })
      },
      setConnectTo: (connectTo) => {
        set({ connectTo })
        // choosing the serial port lists the ports again (one plugged in meanwhile shows)
        if (connectTo === 'serial') void get().scanPorts()
      },
      setPort: (portPath) => set({ portPath, chosenPort: portPath, portNote: undefined }),
      setBaud: (baud) => set({ baud, baudChosen: true }),
      async scanPorts() {
        const r = await call('run.ports.scan')
        if (!r.ok) return
        const ports = (r.value as { ports: SerialPortInfo[] }).ports
        set((s) => ({ ports, ...portChoice({ ...s, ports }) }))
      },
      async followPortMachine(machineId) {
        if (machineId === get().portMachine) return
        set({
          portMachine: machineId,
          rememberedPort: undefined,
          chosenPort: undefined,
          baudChosen: false,
          portNote: undefined,
        })
        if (machineId === undefined) return
        const remembered = (await bridge.run.lastPort(machineId)) ?? undefined
        if (get().portMachine !== machineId) return
        set((s) => ({
          rememberedPort: remembered,
          ...portChoice({ ...s, rememberedPort: remembered }),
        }))
      },
      setAimStep: (aimStep) => set({ aimStep }),
      setJogStep: (jogStep) => set({ jogStep }),
      setJogToolStep: (jogToolStep) => set({ jogToolStep }),
      setJogCustom: (jogCustom) => set({ jogCustom, jogStep: jogCustom }),
      setJogFeed: (jogFeed) => set({ jogFeed }),
      setGuardSetup: (guardSetup) =>
        set((s) =>
          guardSetup?.key === s.guardSetup?.key
            ? { guardSetup }
            : { guardSetup, guardOff: false, guardNotice: undefined },
        ),
      setGuardOff: (guardOff) => {
        disarmPastOnce()
        set({ guardOff, guardNotice: undefined })
      },
      jogPastOnce() {
        disarmPastOnce()
        set({ pastOnceUntil: Date.now() + PAST_ONCE_MS, guardNotice: { kind: 'pastOnce' } })
        pastOnceTimer = setTimeout(disarmPastOnce, PAST_ONCE_MS)
      },
      setPreflightOpen: (preflightOpen) =>
        set(
          preflightOpen
            ? {
                preflightOpen,
                zeroKept: false,
                ...NO_PIECE,
                ...NO_AIR_PASS,
                runKind: preselectedKind(get()),
                resumeFrom: undefined,
                startAt: { kind: 'beginning' },
                startHash: undefined,
                followSurface: undefined,
                stopResume: undefined,
                stopAfter: false,
              }
            : {
                preflightOpen,
                ...NO_PIECE,
                ...NO_AIR_PASS,
                followSurface: undefined,
                preflightCheck: { state: 'idle' },
                startAt: { kind: 'beginning' },
                startHash: undefined,
                startProgram: undefined,
                stopResume: undefined,
                stopAfter: false,
              },
        ),
      // the gCode tab shows the start line (behind the dialog, as a loaded file's does)
      setStartAt: (startAt) =>
        set((s) =>
          startLineOf(startAt) === undefined
            ? { startAt, ...ASK_PIECE }
            : { startAt, ...ASK_PIECE, dockReveal: nextReveal(s.dockReveal) },
        ),
      startFromHere(line, points) {
        const point = points.filter((p) => p.line <= line).at(-1)
        set({
          ...NO_PIECE,
          ...NO_AIR_PASS,
          runKind: 'cut',
          preflightOpen: true,
          resumeFrom: undefined,
          startAt:
            point === undefined
              ? { kind: 'line', line }
              : point.line === line
                ? { kind: 'point', line }
                : { kind: 'point', line: point.line, snappedFrom: line },
        })
      },
      openResume: (from) => {
        // DF226 RO4: after a skip whose start failed, the operation it was to start
        const hint = get().skipStart
        const ended = get().ended
        const skipped = hint !== undefined && ended?.jobId === hint.jobId && ended.kind === 'failed'
        set({
          ...NO_PIECE,
          ...NO_AIR_PASS,
          preflightOpen: true,
          startAt: { kind: 'beginning' },
          startHash: undefined,
          stopResume: undefined,
          stopAfter: false,
          // DF248: a fresh check reads the program now (the plan may have changed since the
          // stop), so "Starts at" names the line the resume starts at in it
          preflightCheck: { state: 'idle' },
          startProgram: undefined,
          // PW7: an operation cut in sections resumes at the section's first pass
          // DF1222: near the stop, unless another start is meant
          resumeNear: from === undefined && !skipped,
          near: undefined,
          resumeFrom:
            from ??
            (skipped
              ? hint.from
              : (get().status.lastRun?.passId ?? get().status.lastRun?.planOperationId ?? '')),
        })
      },
      openStopResume(entry) {
        const record = get().status.operationRecord
        if (record === undefined) return
        const plan = /^plan:([^:]+):([^:]+):/.exec(record.key)
        // M5's gap (RO3): a re-entry before any full run keeps no stop line: the operation's start
        if (entry.stopLine === undefined) {
          if (plan !== null && entry.id !== undefined) {
            set({ planId: plan[1]!, setupId: plan[2]! })
            get().openResume(entry.id)
          }
          return
        }
        // OQ9: Stop after by default when every later operation is done (not to cut them again)
        const later = record.operations.filter((e) => e.index > entry.index)
        set((s) => ({
          ...(plan === null ? {} : { planId: plan[1]!, setupId: plan[2]! }),
          ...NO_PIECE,
          ...NO_AIR_PASS,
          preflightOpen: true,
          resumeFrom: undefined,
          setupChange: undefined,
          followSurface: undefined,
          // a fresh check that reads the program (the last pre-flight's may still be kept)
          preflightCheck: { state: 'idle' },
          startProgram: undefined,
          // placed at the stop line's resume point once the program's points are in (a plan's
          // first check reads them; a line the program cannot start at would fail that check)
          startAt: { kind: 'beginning' },
          startHash: record.programHash,
          stopResume: {
            index: entry.index,
            ...(entry.id === undefined ? {} : { id: entry.id }),
            label: entry.label,
            stopLine: entry.stopLine!,
            ...(entry.first === undefined ? {} : { first: entry.first }),
            ...(entry.last === undefined ? {} : { last: entry.last }),
            placed: false,
          },
          stopAfter: later.length > 0 && later.every((e) => e.status === 'done'),
          dockReveal: nextReveal(s.dockReveal),
        }))
      },
      placeStopResume(points, near) {
        const r = get().stopResume
        if (r === undefined || r.placed) return
        // DF1222: inside the pass, when the last run's stop is this one
        if (near !== undefined && near.line >= (r.first ?? 1) && near.line <= r.stopLine) {
          set({
            ...ASK_PIECE,
            stopResume: { ...r, placed: true },
            startAt: { kind: 'point', line: near.line },
          })
          return
        }
        const point = stopResumePoint(points, r)
        set({
          ...ASK_PIECE,
          stopResume: { ...r, placed: true },
          startAt:
            point === undefined
              ? { kind: 'line', line: r.stopLine }
              : point.line === r.stopLine
                ? { kind: 'point', line: point.line }
                : { kind: 'point', line: point.line, snappedFrom: r.stopLine },
        })
      },
      setStopAfter: (stopAfter) => set({ stopAfter }),
      async openSkip(target) {
        // DF693: off, whatever asks for it
        if (!stopAndStartNextFlag.on) return
        if (get().skip !== undefined && get().skip?.phase !== 'confirm') return
        set({ skip: { target, phase: 'confirm', waitTool: false, check: { state: 'checking' } } })
        // the next operation's program at the live G54, while the run still streams
        const r = await bridge.call(
          'run.job.check',
          target.run.kind === 'plan'
            ? // DF694: the piece the run still cuts
              {
                planId: target.run.planId,
                setupId: target.run.setupId,
                from: target.next.id,
                piece: 'same',
              }
            : { file: target.run.path, fromLine: target.next.fromLine },
        )
        const now = get().skip
        if (now?.target !== target || now.phase !== 'confirm') return // closed or superseded
        const check: SkipState['check'] = r.ok
          ? {
              state: 'done',
              findings: (r.value as { findings: SoftLimitFinding[] }).findings,
              resume: (r.value as { resume?: ResumePreviewView }).resume,
            }
          : { state: 'failed', error: r.error }
        set({ skip: { ...now, check } })
      },
      closeSkip: () => {
        const s = get().skip
        if (s === undefined || s.phase === 'confirm' || s.phase === 'failed')
          set({ skip: undefined })
      },
      setSkipWaitTool: (waitTool) => {
        const s = get().skip
        if (s?.phase === 'confirm') set({ skip: { ...s, waitTool } })
      },
      async confirmSkip() {
        const s = get().skip
        if (s?.phase !== 'confirm' || s.check.state !== 'done' || s.check.findings.length > 0)
          return
        const { target } = s
        const ms = runMessages.skip
        const ours = (phase: SkipState['phase']) => {
          const now = get().skip
          return now?.target === target && now.phase === phase ? now : undefined
        }
        const failed = (failure: string): void => {
          const now = get().skip
          if (now?.target === target) set({ skip: { ...now, phase: 'failed', failure } })
        }
        set({ skip: { ...s, phase: 'stopping' } })
        // 1. the stop is a skip (the record says so), 2. the controlled stop: hold, Hold:0, reset
        const marked = await bridge.call('run.job.skip', { jobId: target.jobId })
        if (!marked.ok) return failed(ms.refused(marked.error.message))
        const aborted = await bridge.call('job.abort', { jobId: target.jobId })
        if (!aborted.ok) return failed(ms.refused(aborted.error.message))
        // 3. the job ended and the controller reports again: Idle and homed after a standstill
        const ended = await waitForState(
          () => get().status.job?.jobId !== target.jobId,
          SKIP_STOP_MS,
        )
        const settled =
          ended &&
          (await waitForState(() => {
            const st = get().status
            return st.state === 'Idle' || st.state === 'Alarm'
          }, SKIP_SETTLE_MS))
        // Stop meanwhile cancelled the skip: nothing starts
        if (ours('stopping') === undefined) return
        const st = get().status
        if (!settled || st.state !== 'Idle' || !st.homed || st.positionUnverified === true)
          return failed(
            st.state === 'Alarm' && st.homed
              ? ms.alarm(target.next.label)
              : ms.noStandstill(target.next.label),
          )
        // 4. the next operation: a new run job, every gate of the start again
        const now = ours('stopping')
        if (now === undefined) return
        set({ skip: { ...now, phase: 'starting' } })
        let jobId: string | undefined
        if (target.run.kind === 'plan') {
          if (get().planId !== target.run.planId) return failed(ms.startFailed(target.next.label))
          jobId = await get().startRun(target.run.setupId, target.next.id, undefined, {
            piece: 'same',
            // UXR2: the piece the stopped run cuts, answered at its start
            markedCut: true,
            // DF712: a tool main does not know is waited for, never taken as in
            ...(target.sameTool &&
            !now.waitTool &&
            (st.toolInSpindle === undefined || st.toolInSpindle.tool !== undefined)
              ? { keepTool: true }
              : {}),
          })
        } else {
          const resume = now.check.state === 'done' ? now.check.resume : undefined
          const file = get().file
          if (resume === undefined || file?.state !== 'ready' || file.path !== target.run.path)
            return failed(ms.startFailed(target.next.label))
          jobId = await get().startRun(undefined, undefined, {
            fromLine: resume.fromLine,
            programHash: resume.programHash,
            leadIn: resume.leadIn.length,
          })
        }
        if (jobId === undefined) return failed(ms.startFailed(target.next.label))
        set({
          skip: undefined,
          ...(target.next.id === undefined ? {} : { skipStart: { jobId, from: target.next.id } }),
        })
      },
      setResumeFrom: (resumeFrom) =>
        set({
          resumeFrom,
          ...ASK_PIECE,
          resumeNear: false,
          startAt: { kind: 'beginning' },
          startHash: undefined,
        }),
      setResumeLine: (line) =>
        set((s) => ({
          ...ASK_PIECE,
          resumeNear: false,
          startAt: { kind: 'point', line },
          startHash: s.near?.programHash,
        })),
      setPiece: (piece) =>
        set({
          piece,
          newPiece: piece === 'new',
          // UXR2: what was said of the last piece says nothing of a new one
          ...(piece === 'new' ? { markedCut: undefined } : {}),
        }),
      setMarkedCut: (markedCut) => set({ markedCut }),
      setRunKind: (runKind) =>
        set((s) => ({
          ...ASK_PIECE,
          ...NO_AIR_PASS,
          runKind,
          // a raised file keeps its line numbers, a plan's air pass is another program
          ...(s.file === undefined ? { startAt: { kind: 'beginning' } as const } : {}),
          startProgram: undefined,
          startHash: undefined,
          stopAfter: false,
        })),
      setAirLift: (airLift) =>
        set((s) => ({
          airLift,
          airLowLift: false,
          ...(s.file === undefined ? { startAt: { kind: 'beginning' } as const } : {}),
        })),
      setAirStockTop: (airStockTop) => set({ airStockTop, airLowLift: false }),
      setAirLowLift: (airLowLift) => set({ airLowLift }),
      openCut(planId, setupId) {
        set({
          ...(planId === undefined ? {} : { planId }),
          ...(setupId === undefined ? {} : { setupId }),
        })
        get().setPreflightOpen(true)
        set({ runKind: 'cut' })
      },
      dismissWait: (dismissedWait) => set({ dismissedWait }),
      closeFailure: () => set({ failureOpen: false }),
      setCutMarks: (cutMarks) => set({ cutMarks }),
      clearActionError: () => set({ actionError: undefined }),
      proposeSettings: (settingsProposal) =>
        set((s) => ({
          settingsProposal,
          dockReveal: { tab: 'machineSettings', seq: (s.dockReveal?.seq ?? 0) + 1 },
        })),
      settingsProposalTaken: () => set({ settingsProposal: undefined }),

      async connect() {
        const { planId, machineId, connectTo, portPath, baud } = get()
        if (connectTo === 'virtual') return get().simulate()
        const what = connectWhat(planId, machineId)
        if (what === undefined) return
        if (portPath === undefined) return
        set({ settingsCheck: undefined })
        checkedAgainst = what
        const r = await call('run.connection.open', {
          target: 'serial',
          path: portPath,
          baud,
          ...what,
        })
        if (!r.ok) return
        set({ settingsCheck: (r.value as { settingsCheck?: SettingsCheck }).settingsCheck })
        // DF363: the machine's port and baud for the next launch
        const machine = get().portMachine
        if (machine === undefined) return
        const info = get().ports?.find((p) => p.path === portPath)
        const port: RememberedPort = {
          path: portPath,
          baud,
          ...(info?.serialNumber === undefined ? {} : { serialNumber: info.serialNumber }),
          ...(info?.vendorId === undefined ? {} : { vendorId: info.vendorId }),
          ...(info?.productId === undefined ? {} : { productId: info.productId }),
        }
        // DF1480: connected, the memory takes over from the choice (it knows the device's kind too)
        set({ rememberedPort: port, chosenPort: undefined, portNote: undefined })
        void bridge.run.rememberPort(machine, port)
      },
      disconnect: async () => void (await call('run.connection.close')),
      async simulate() {
        const { planId, machineId, timeScale } = get()
        const what = connectWhat(planId, machineId)
        if (what === undefined) return
        await call('run.connection.open', { target: 'virtual', ...what, timeScale })
      },
      async restartSimulation() {
        if (get().status.connection.target !== 'virtual') return
        const closed = await call('run.connection.close')
        if (!closed.ok) return
        await get().simulate()
      },
      async reconnect(action) {
        const error = await bridge.run.reconnect(action)
        set({ actionError: error ?? undefined })
      },
      async recovery(action) {
        const error = await bridge.run.recovery(action)
        set({ actionError: error ?? undefined })
      },
      async connectRecovery(machine, planId) {
        const plan = planId === undefined ? {} : { planId }
        const port = machine.port
        if (machine.target === 'virtual' || port === undefined) {
          set({ connectTo: 'virtual', ...plan })
          await get().connect()
          return true
        }
        await get().scanPorts()
        const path = matchPort(get().ports ?? [], { path: port.path, ...machine.usb })
        if (path === undefined) return false
        set({ connectTo: 'serial', portPath: path, baud: port.baud, ...plan })
        await get().connect()
        return true
      },
      setRecoveryUi: (jobId, patch) =>
        set((s) => {
          const base: RecoveryUi =
            s.recoveryUi?.jobId === jobId
              ? s.recoveryUi
              : { jobId, safe: false, ticks: [], checked: false, zeroOk: false }
          return { recoveryUi: { ...base, ...patch } }
        }),
      openRecoveryStart(at, programHash) {
        const last = get().status.lastRun
        set((s) => ({
          ...(last?.planId === undefined ? {} : { planId: last.planId }),
          ...(last?.setupId === undefined ? {} : { setupId: last.setupId }),
          ...NO_PIECE,
          ...NO_AIR_PASS,
          preflightOpen: true,
          resumeFrom: undefined,
          setupChange: undefined,
          startAt: at,
          startHash: programHash,
          ...(startLineOf(at) === undefined ? {} : { dockReveal: nextReveal(s.dockReveal) }),
        }))
      },
      home: (opts = {}) =>
        job('run.machine.home', {
          ...(opts.force === true ? { force: true } : {}),
          ...(opts.axis === undefined ? {} : { axis: opts.axis }),
        }),
      unlock: async () => void (await call('run.machine.unlock')),
      resetUnlock: async () => void (await call('run.machine.resetUnlock')),
      clearWorkOffset: async () => void (await call('run.workOffset.clear')),
      backOff: (distance) => job('run.machine.backOff', { distance }),
      async jog(axis, mm, feed) {
        const request: JogRequest = { kind: 'step', axis: axisIndex(axis), mm, feed }
        const plan = planJog(request)
        if (plan !== undefined) await sendJog(plan)
      },
      jogCancel: async () => void (await call('run.machine.jogCancel')),
      async jogHoldStart(axis, sign, feed) {
        if (held !== undefined) return
        // DF133 RW3: through the guard (a contact: a jog to the stop point; release still cancels)
        const plan = planJog({ kind: 'hold', axis: axisIndex(axis), sign, feed })
        if (plan === undefined) return
        // DF1514: the machine host ends the jog when this window stops renewing its lease
        const lease = `${LEASE_PAGE}-${++holds}`
        const h = { released: false, endLease: () => {} }
        /** The host ended it: told, and the next press jogs as ever. */
        const ended = (): void => {
          if (held !== h) return
          held = undefined
          h.endLease()
          queued = undefined
          stopNotice = undefined
          cancelAt = Date.now()
          set({ guardNotice: { kind: 'leaseEnded' } })
        }
        const renew = async (): Promise<void> => {
          if ((await bridge.run.jogLease(lease, 'renew')) === false) ended()
        }
        const timer = setInterval(() => void renew(), JOG_RENEW_MS)
        h.endLease = () => {
          clearInterval(timer)
          void bridge.run.jogLease(lease, 'end')
        }
        held = h
        void bridge.run.jogLease(lease, 'start')
        const r = await sendJog(plan, lease)
        if (held === h) {
          // never sent: a stop meanwhile, or the lease was over (then the host says so)
          if (!r.ok && r.error.code === 'op.aborted') await renew()
          if (!r.ok && held === h) {
            held = undefined
            h.endLease()
          }
          return
        }
        // released before GRBL accepted the jog: the first 0x85 may have overtaken the $J line
        if (h.released && r.ok) await call('run.machine.jogCancel', {}, { keepError: true })
      },
      jogHoldEnd() {
        const h = held
        if (h === undefined) return
        h.released = true
        held = undefined
        // released before the stop point: no "Stopped" notice
        stopNotice = undefined
        // keep a refusal of the start (e.g. at the travel edge) visible
        void call('run.machine.jogCancel', {}, { keepError: true })
        h.endLease()
      },
      async setWorkZero(axes) {
        zeroSet(await call('run.workZero.set', { axes: [...axes] }), axes)
      },
      async setWorkPosition(at) {
        const axes = AXES.filter((a) => at[a] !== undefined)
        if (axes.length === 0) return false
        // an axis not named is not sent: its value here says nothing
        const values = AXES.map((a) => at[a] ?? 0)
        const r = await call('run.workZero.set', { axes, values })
        zeroSet(r, axes)
        return r.ok
      },
      spindle: async (on, rpm) =>
        void (await call('run.machine.spindle', on ? { on, rpm } : { on: false })),
      probeZ: (plateThickness) =>
        job('run.machine.probeZ', { plateThickness }, (probeJobId) => ({ probeJobId })),
      async moveTo(moves, opts = {}) {
        if (
          !guardAllows(
            moves.map((m) => m.to),
            opts.anyway === true,
          )
        )
          return false
        const epoch = moveEpoch
        for (const { to, axes, feed } of moves) {
          // stopped, or the run went on, between two steps: the rest is never sent
          if (moveEpoch !== epoch) return false
          const r = await call('run.machine.jog', {
            to: [...to],
            ...(axes === undefined ? {} : { axes: [...axes] }),
            feed,
          })
          if (!r.ok) return false
          queued = { end: [to[0], to[1], to[2]], sentAt: Date.now() }
          // DF1230: a new place, a new point
          if (get().laserAim.at !== 'spindle') set({ laserAim: SPINDLE_AIM })
        }
        return true
      },
      laserAim: SPINDLE_AIM,
      laserFiredAt: undefined,
      beamZero: undefined,
      async moveLaser(to, how, opts = {}) {
        const s = get()
        if (s.pending.includes('run.laser.move')) return
        const planned = planLaserMove(s, to, how)
        if (planned.isErr()) {
          set({ actionError: planned.unwrapErr().toJSON() })
          return
        }
        const move = planned.unwrap()
        if (move === undefined) return
        const { mpos } = s.status
        const from: Vec3 = [mpos[0], mpos[1], mpos[2]]
        const steps = move.steps.map((x) => x.to)
        const last = steps.at(-1)
        if (last === undefined) {
          set({ laserAim: aimAfter(s.laserAim, move, from, from) })
          return
        }
        if (!guardAllows(steps, opts.anyway === true)) return
        // until the machine stands again neither side is claimed
        const moving: LaserAim = { at: 'between', point: move.point }
        set({ laserAim: moving })
        queued = { end: [last[0], last[1], last[2]], sentAt: Date.now() }
        const r = await call('run.laser.move', {
          from,
          steps: move.steps.map((x) => ({
            to: [...x.to],
            feed: x.axis === 'z' ? how.feed.z : how.feed.xy,
          })),
        })
        queued = undefined
        // a disconnect, homing or a run has set the side meanwhile
        if (get().laserAim !== moving) return
        const at = r.ok ? (r.value as LaserMove).at : undefined
        const moved = r.ok || r.error.frames.some((f) => f.data?.['moved'] === true)
        set({ laserAim: moved ? aimAfter(s.laserAim, move, from, at) : s.laserAim })
      },
      async openLaserPart(step, setupId) {
        const { planId } = get()
        if (planId === undefined || planId === NO_PLAN) return undefined
        // not through `call`: a refusal shows beside the button; as Trace outline, only read
        const r = await bridge.call('run.job.check', { planId, setupId, piece: 'same' })
        if (!r.ok) return r.error.message
        const part = (r.value as { laserPart?: LaserPart }).laserPart
        if (part?.rect === undefined || part.first === undefined)
          return runMessages.laserPart.why.noPartHint
        // another program was chosen while it was checked
        if (get().planId === planId) set({ laserPart: { step, planId, setupId, part } })
        return undefined
      },
      closeLaserPart: () => set({ laserPart: undefined, goToPreview: undefined }),
      async showLaserPart(request, from, steps, { feed, anyway, noTool }) {
        const { step, planId, setupId } = request
        const s = get()
        const last = steps.at(-1)?.to
        if (last === undefined || s.pending.includes('run.laser.move')) return false
        if (
          !guardAllows(
            steps.map((x) => x.to),
            anyway,
          )
        )
          return false
        // how many stops main has seen: one that comes from now on ends the move, wherever it is.
        // Pending as the move itself, so Stop is there from the click on
        const epoch = moveEpoch
        const NAME = 'run.laser.move'
        set((x) => ({ pending: [...x.pending, NAME], actionError: undefined }))
        const checked = await bridge.call('run.job.check', { planId, setupId, piece: 'same' })
        set((x) => {
          const i = x.pending.indexOf(NAME)
          return {
            pending: x.pending.filter((_, k) => k !== i),
            ...(checked.ok ? {} : { actionError: checked.error }),
          }
        })
        const stops = checked.ok
          ? (checked.value as { laserPart?: LaserPart }).laserPart?.stops
          : undefined
        if (stops === undefined || moveEpoch !== epoch) return false
        // a new place, a new point, as Go to
        const moving: LaserAim = { at: 'spindle' }
        set({ laserAim: moving })
        queued = { end: [last[0], last[1], last[2]], sentAt: Date.now() }
        const r = await call('run.laser.move', {
          from: [...from],
          steps: steps.map((x) => ({ to: [...x.to], feed: x.axis === 'z' ? feed.z : feed.xy })),
          part: { planId, setupId, step, noTool, stops },
        })
        queued = undefined
        const { at, arrived = false } = r.ok ? (r.value as LaserMove) : {}
        const moved = r.ok || r.error.frames.some((f) => f.data?.['moved'] === true)
        const same =
          at !== undefined && Math.hypot(at[0] - from[0], at[1] - from[1]) <= SAME_PLACE_MM
        // refused, or stopped before X or Y moved: the side it had, unless something has set it since
        if ((!moved || same) && get().laserAim === moving && isConnected(get().status))
          set({ laserAim: s.laserAim })
        return arrived
      },
      async zeroAtBeam(offset) {
        const s = get()
        if (!beamOverPoint(s)) return
        const before: XY = [s.status.workZero[0], s.status.workZero[1]]
        const values = [...beamZeroValues(offset), 0]
        const r = await call('run.workZero.set', { axes: ['x', 'y'], values })
        if (!r.ok) return
        const [x, y] = (r.value as { workZero: Vec3 }).workZero
        set({
          zeroUndo: { before, after: [x, y], beam: s.beamZero, owners: s.zeroOwners },
          beamZero: { g54: [x, y], offset },
        })
        zeroSet(r, ['x', 'y'])
      },
      async alignGoto(setupId, to) {
        const planId = get().planId
        if (planId === undefined || planId === NO_PLAN) return
        // DF133 RW6: the pointer's jogs (main plans them, `pointerMoves`) through the guard as
        // `moveTo`'s are, for the guard's own setup; "Jog past once" covers and is used up by them
        const s = get()
        const now = Date.now()
        const past = s.pastOnceUntil !== undefined && now <= s.pastOnceUntil
        if (s.pastOnceUntil !== undefined) disarmPastOnce()
        const g = s.guardSetup
        if (
          guardActive(s.status, g, s.guardOff) &&
          !past &&
          g.key === `${planId}:${setupId}` &&
          g.clearance !== undefined
        ) {
          const step = s.status.alignment
          const target =
            step !== undefined && step.planId === planId && step.setupId === setupId
              ? entryTo(step, to)?.target
              : to === 'zero'
                ? ([0, 0] as const)
                : undefined
          if (target !== undefined) {
            const from = jogStart(s.status, queued?.end, cancelAt, now)
            if (from === undefined) {
              set({ guardNotice: { kind: 'moving' } })
              return
            }
            const moves = pointerMoves(
              { mpos: from, workZero: s.status.workZero, zeroLevel: s.status.zeroLevel },
              target,
              g.clearance,
              machineTopZ(s.status.envelope),
            )
            const hit = moveGuard(
              s.status,
              g,
              from,
              moves.map((m) => m.to),
            )
            if (hit !== undefined) {
              set({ guardNotice: { kind: 'blocked', item: hit.item, contact: hit.hit.contact } })
              return
            }
            if (s.guardNotice !== undefined) set({ guardNotice: undefined })
          }
        }
        await call('run.align.goto', { planId, setupId, to })
      },
      alignTick: async (change) => void (await call('run.align.tick', change)),
      async restoreWorkZero(g54) {
        const p = get().status.mpos
        const values = [p[0] - g54[0], p[1] - g54[1], p[2] - g54[2]]
        zeroSet(await call('run.workZero.set', { axes: ['x', 'y', 'z'], values }), ['x', 'y'])
      },
      setXyZeroOpen: (xyZeroOpen) => set({ xyZeroOpen }),
      showProbing: () =>
        set((s) => ({ dockReveal: { tab: 'probing', seq: (s.dockReveal?.seq ?? 0) + 1 } })),
      revealSimulationTab: () =>
        set((s) =>
          s.simulationTabShown
            ? s
            : {
                simulationTabShown: true,
                dockReveal: { tab: 'simulation', seq: (s.dockReveal?.seq ?? 0) + 1 },
              },
        ),
      showSimFindings: () =>
        set((s) => ({
          simulationTabShown: true,
          dockReveal: { tab: 'simulation', seq: (s.dockReveal?.seq ?? 0) + 1 },
          simFindingsReveal: s.simFindingsReveal + 1,
        })),
      setCheckAlignOpen: (checkAlignOpen) => set({ checkAlignOpen }),
      setScratchOpen: (scratchOpen) => set({ scratchOpen, scratchBack: false }),
      scratchFromSetupChange: () =>
        set({ setupChangeOpen: false, scratchOpen: true, scratchBack: true }),
      backToSetupChange: () =>
        set((s) => ({
          scratchOpen: false,
          scratchBack: false,
          setupChangeOpen: s.setupChange !== undefined,
        })),
      markZeroed: (axes) =>
        set((s) => {
          const zeroOwners = ownZero(s.zeroOwners, s.status, axes, zeroSetFor(s))
          if (s.setupChange === undefined) return { zeroOwners }
          const add = AXES.filter((a) => axes.includes(a) && !s.zeroSinceChange.includes(a))
          return add.length === 0
            ? { zeroOwners }
            : { zeroOwners, zeroSinceChange: [...s.zeroSinceChange, ...add] }
        }),
      setShownSetup: (shownSetup) => set({ shownSetup }),
      setZeroKept: (zeroKept) => set({ zeroKept }),
      noteScratched: (setupId) =>
        set((s) => {
          const at = Date.now()
          const lastScratch = { at, workZero: [...s.status.workZero] as Vec3 }
          return setupId !== undefined && s.setupChange === setupId
            ? { lastScratch, scratched: { setupId, at } }
            : { lastScratch }
        }),
      openOutlineTrace: (outlineTrace) =>
        set(
          outlineTrace.fromPreflight
            ? { outlineTrace, preflightOpen: false, preflightCheck: { state: 'idle' } }
            : { outlineTrace },
        ),
      closeOutlineTrace: () => set({ outlineTrace: undefined, goToPreview: undefined }),
      setOutlinePreview: (outlinePreview) => set({ outlinePreview }),
      async traceOutline({ clearance, toolDiameter }) {
        const { planId, setupId, file } = get()
        const ofFile = file?.state === 'ready'
        if (!ofFile && (planId === undefined || planId === NO_PLAN)) return undefined
        // not through `call`: a refusal shows beside the button, not in the action banner
        const r = await bridge.call(
          'run.job.check',
          ofFile
            ? { file: file.path }
            : // DF694: the outline is only read, nothing starts: the piece is not asked
              { planId, ...(setupId === undefined ? {} : { setupId }), piece: 'same' },
        )
        if (!r.ok) return { refused: 'check', message: r.error.message }
        const outline = (r.value as { outline?: OutlineView }).outline
        if (outline === undefined || outline.hull.length === 0) return { refused: 'noCuts' }
        set({ outlineTrace: { outline, clearance, toolDiameter, fromPreflight: false } })
        return undefined
      },
      // the check runs again on open (the work zero may have changed meanwhile)
      backToPreflight: () =>
        set({
          outlineTrace: undefined,
          goToPreview: undefined,
          preflightOpen: true,
          preflightCheck: { state: 'idle' },
        }),
      setWorkAreaOpen: (workAreaOpen) => set({ workAreaOpen }),
      setRepeatOpen: (repeatOpen) => set({ repeatOpen }),
      setSurfaceMapOpen: (surfaceMapOpen) => set({ surfaceMapOpen }),
      setBedMapOpen: (bedMapOpen) => set({ bedMapOpen }),
      setFollowSurface: (followSurface) => set({ followSurface, startProgram: undefined }),
      setCalibrationOpen: (calibrationOpen) =>
        set(
          calibrationOpen
            ? { calibrationOpen }
            : { calibrationOpen, calibrationPreview: undefined },
        ),
      setCalibrationPreview: (calibrationPreview) => set({ calibrationPreview }),
      setQuickCutPreview: (quickCutPreview) => set({ quickCutPreview }),
      setScratchPreview: (scratchPreview) => set({ scratchPreview }),
      async probeRoutine(args) {
        const r = await call('run.machine.probe', args)
        if (!r.ok) return undefined
        const { jobId } = r.value as { jobId: string }
        set({ probeJobId: jobId })
        try {
          const info = await waitJob(jobId)
          return info?.outcome?.ok === true ? (info.outcome.value as ProbeRoutineResult) : undefined
        } finally {
          set({ probeJobId: undefined })
        }
      },
      async probeSetter(step, machine) {
        const r = await call('run.machine.probeSetter', { step, ...machine })
        if (!r.ok) return undefined
        const { jobId } = r.value as { jobId: string }
        // `clear` and `restore` do not move: no probe job for the toolbar's Resume or the touch reset
        const probing = step !== 'clear' && step !== 'restore'
        if (probing) set({ probeJobId: jobId })
        try {
          const info = await waitJob(jobId)
          return info?.outcome?.ok === true ? (info.outcome.value as SetterResult) : undefined
        } finally {
          if (probing) set({ probeJobId: undefined })
        }
      },
      async setXyZero(g54) {
        // G10 L20 at the current position (Idle: it does not move), as restoreWorkZero does
        const s = get().status
        const beam = get().beamZero
        const owners = get().zeroOwners
        const before: XY = [s.workZero[0], s.workZero[1]]
        const after: XY = [g54.x ?? before[0], g54.y ?? before[1]]
        const axes = [...(g54.x === undefined ? [] : ['x']), ...(g54.y === undefined ? [] : ['y'])]
        if (axes.length === 0) return false
        const values = [s.mpos[0] - after[0], s.mpos[1] - after[1], s.wpos[2]]
        const r = await call('run.workZero.set', { axes, values })
        if (!r.ok) return false
        set({ zeroUndo: { before, after, beam, owners } })
        zeroSet(r, axes)
        return true
      },
      async undoXyZero() {
        const u = get().zeroUndo
        if (u === undefined) return
        const s = get().status
        const values = [s.mpos[0] - u.before[0], s.mpos[1] - u.before[1], s.wpos[2]]
        const reply = call('run.workZero.set', { axes: ['x', 'y'], values })
        undoneTo = u.before
        const r = await reply
        if (r.ok)
          set((x) => ({
            zeroUndo: undefined,
            beamZero: u.beam,
            zeroOwners: [u.owners[0], u.owners[1], x.zeroOwners[2]],
          }))
        zeroSet(r, ['x', 'y'])
      },
      async layVirtualStock(key, stock) {
        if (get().virtualStockKey === key) return
        const r = await call('run.virtual.stock', { stock, touch: false })
        if (r.ok) set({ virtualStockKey: key })
      },
      setVirtualTouch: async (touch, toolDiameter) =>
        void (await call(
          'run.virtual.stock',
          { touch, ...(toolDiameter === undefined ? {} : { toolDiameter }) },
          { keepError: true },
        )),
      async setWorkZeroAt(x, y) {
        const z = get().status.wpos[2]
        zeroSet(await call('run.workZero.set', { axes: ['x', 'y'], values: [x, y, z] }), ['x', 'y'])
      },
      override: async (change) => void (await call('run.override.set', change)),
      reset: async () => void (await call('run.machine.reset')),
      async startRun(chosen, from, at, opts) {
        const file = get().file
        const airPass = opts?.airPass
        const piece = airPass === undefined ? (opts?.piece ?? get().piece) : undefined
        const markedCut =
          airPass === undefined && (opts?.markedCut ?? get().markedCut) !== undefined
            ? { markedCut: true }
            : {}
        const safety = get().laserSafety ? { laserSafety: true } : {}
        const accept = get().acceptOvercut ? { acceptOvercut: true } : {}
        const startAt =
          at === undefined
            ? {}
            : {
                fromLine: at.fromLine,
                programHash: at.programHash,
                ...(at.untilOperationEnd === true ? { untilOperationEnd: true } : {}),
              }
        const closed = {
          preflightOpen: false,
          setupChangeOpen: false,
          resumeFrom: undefined,
          startAt: { kind: 'beginning' } as const,
          startHash: undefined,
          startProgram: undefined,
          // the next pre-flight checks (and reads the program for "Start at") again
          preflightCheck: { state: 'idle' } as const,
          stopResume: undefined,
          stopAfter: false,
          laserSafety: false,
          acceptOvercut: false,
          ...NO_PIECE,
          ...NO_AIR_PASS,
        }
        if (file?.state === 'ready') {
          set(closed)
          const r = await call('run.job.start', {
            file: file.path,
            ...startAt,
            ...(piece === 'cut' ? { piece } : {}),
            ...safety,
            ...(airPass === undefined ? {} : { airPass: airPassArg(airPass) }),
          })
          if (!r.ok) return undefined
          const { jobId } = r.value as { jobId: string }
          set({
            jobId,
            startedHere: jobId,
            startedLeadIn: at === undefined ? undefined : { jobId, lines: at.leadIn },
            progress: undefined,
            ended: undefined,
            failureOpen: false,
            ...(airPass === undefined ? {} : { airPassJob: jobId }),
          })
          follow(jobId)
          return jobId
        }
        const planId = get().planId
        const setupId = chosen ?? get().setupId
        const surfaceMap = get().followSurface
        set({ ...closed, followSurface: undefined })
        if (planId === undefined || planId === NO_PLAN) return undefined
        const r = await call('run.job.start', {
          planId,
          ...(setupId === undefined ? {} : { setupId }),
          ...(from === undefined || from === '' ? {} : { from }),
          ...startAt,
          ...safety,
          ...accept,
          ...(surfaceMap === undefined ? {} : { surfaceMap }),
          ...(opts?.toolChangeFirst === true ? { toolChangeFirst: true } : {}),
          ...(opts?.keepTool === true ? { keepTool: true } : {}),
          ...(piece === undefined ? {} : { piece }),
          ...markedCut,
          ...(airPass === undefined ? {} : { airPass: airPassArg(airPass) }),
        })
        if (!r.ok) return undefined
        const { jobId } = r.value as { jobId: string }
        set({
          jobId,
          startedHere: jobId,
          startedLeadIn: at === undefined ? undefined : { jobId, lines: at.leadIn },
          progress: undefined,
          ended: undefined,
          failureOpen: false,
          // an air pass turns nothing: a setup change that waits still waits
          ...(airPass === undefined ? { setupChange: undefined } : { airPassJob: jobId }),
        })
        follow(jobId)
        return jobId
      },
      async checkRun(
        setupId,
        key,
        { fromLine, from, untilOperationEnd, program, marks = 0, airPass } = {},
      ) {
        const planId = get().planId
        const now = get().preflightCheck
        const file = get().file
        const ofFile = file?.state === 'ready'
        if (!ofFile && (planId === undefined || planId === NO_PLAN)) return
        if (now.state !== 'idle' && now.key === key) return
        set({ preflightCheck: { state: 'checking', key } })
        // DF129 RC3: a plan's program for "Start at", once per open pre-flight and setup
        const surfaceMap = ofFile ? undefined : get().followSurface
        // RV11: a bed map has no setup (run-surface.md#uses)
        const followed = surfaceMap === undefined ? '' : 'setupId' in surfaceMap ? 'map' : 'bed'
        // DF694: on a new piece the program is made without what the last run's record proves
        const { piece } = get()
        // an air pass's is the raised one, a file's too (its own lines are known)
        const air =
          airPass === undefined
            ? ''
            : `|air ${airPass.lift ?? ''} ${airPass.stockTop ?? ''}${ofFile ? ` ${file.path}` : ''}`
        const programKey = `${planId ?? ''}|${setupId ?? ''}|${followed}|${piece === 'new' || piece === 'cut' ? piece : ''}|${marks}${air}`
        const readProgram =
          (!ofFile || airPass !== undefined) &&
          program !== false &&
          get().startProgram?.key !== programKey
        const at =
          fromLine === undefined
            ? {}
            : { fromLine, ...(untilOperationEnd === true ? { untilOperationEnd: true } : {}) }
        // DF227 SM6: in a simulation the operator lays the stock for this setup before the check,
        // so its soft-limit check and "Zero at stock corner" see the stock the run will cut, not
        // the setup laid before (run.job.start would lay it only after the user zeroed). Best
        // effort: a side setup or a refusal leaves the stock as it lies.
        const st = get().status
        if (
          !ofFile &&
          setupId !== undefined &&
          st.connection.target === 'virtual' &&
          st.simulation !== undefined
        )
          await bridge.call('run.simulation.stock', { lay: { planId, setupId } })
        const closed = () => {
          const cur = get().preflightCheck
          return cur.state !== 'checking' || cur.key !== key // closed or superseded
        }
        const planArgs = {
          planId,
          ...(setupId === undefined ? {} : { setupId }),
          ...(surfaceMap === undefined ? {} : { surfaceMap }),
        }
        /** The setup's whole program, for "Start at" and "Starts at" only: no start of its own. */
        const readWhole = async (): Promise<void> => {
          const whole = await bridge.call('run.job.check', {
            ...planArgs,
            program: true,
            piece: piece ?? 'same',
          })
          const read = whole.ok
            ? (whole.value as { program?: Omit<CheckedProgramView, 'key'> }).program
            : undefined
          if (read === undefined || closed()) return
          set({ startProgram: { key: programKey, ...read } })
          // DF1222: the options of the open resume dialog; its start is checked again there
          const { resumeFrom, near, resumeNear } = get()
          if (resumeFrom === undefined || near !== undefined || read.near === undefined) return
          set({ near: read.near })
          if (!resumeNear) return
          set({ preflightCheck: { state: 'idle' } })
          get().setResumeLine(read.near.line)
        }
        // DF694: a resume is checked as it will start; its lines are the whole program's
        if (from !== undefined && readProgram) {
          await readWhole()
          if (closed()) return
        }
        // not through `call`: a failed check shows in the dialog, not in the action banner
        const r = await bridge.call(
          'run.job.check',
          ofFile
            ? {
                file: file.path,
                ...at,
                // SF6: only the operator's word; the record's piece says nothing of a file
                ...(piece === 'cut' && airPass === undefined ? { piece } : {}),
                ...(airPass === undefined ? {} : { airPass: airPassArg(airPass) }),
                ...(readProgram ? { program: true } : {}),
              }
            : {
                ...planArgs,
                ...at,
                ...(from === undefined ? (readProgram ? { program: true } : {}) : { from }),
                ...(piece === undefined || airPass !== undefined ? {} : { piece }),
                ...(airPass === undefined ? {} : { airPass: airPassArg(airPass) }),
              },
        )
        if (closed()) return
        if (!r.ok) {
          const pieceAsk = pieceAskOf(r.error)
          if (pieceAsk === undefined) {
            set({ preflightCheck: { state: 'failed', key, error: r.error } })
            return
          }
          // "Start at" can be changed before the answer
          if (from === undefined && readProgram) await readWhole()
          // DF1223: not asked: the piece chosen here, else the last run's; `piece` is in the key, so
          // the start is checked again with it
          if (!closed())
            set({
              preflightCheck: { state: 'idle' },
              pieceAsk,
              piece: get().newPiece ? 'new' : 'same',
            })
          return
        }
        const value = r.value as {
          findings: SoftLimitFinding[]
          resume?: ResumePreviewView
          program?: Omit<CheckedProgramView, 'key'>
          surface?: SurfaceView
          machineDiffers?: string[]
          outline?: OutlineView
          airPass?: AirPassView
          waitsForTool?: { n: number; name: string }
          zeroNeeded?: NeededZero
          belowStock?: number
          zeroMoved?: ZeroMoved
          warnings?: PlanWarning[]
          uncut?: UncutView
          laserFile?: true
          laser?: LaserFactsView
        }
        set({
          preflightCheck: {
            state: 'done',
            key,
            findings: value.findings,
            resume: value.resume,
            surface: value.surface,
            machineDiffers: value.machineDiffers,
            outline: value.outline,
            airPass: value.airPass,
            waitsForTool: value.waitsForTool,
            zeroNeeded: value.zeroNeeded,
            belowStock: value.belowStock,
            zeroMoved: value.zeroMoved,
            cutChanged: value.warnings?.flatMap((w) =>
              w.rule === 'cutChanged' ? [String(w.params?.['label'] ?? '')] : [],
            ),
            unfinished: [
              ...new Set(
                value.warnings?.flatMap((w) =>
                  w.rule === 'earlierUnfinished' ? [String(w.params?.['after'] ?? '')] : [],
                ),
              ),
            ],
            uncut: value.uncut,
            overcuts: value.warnings?.filter(isOvercut),
            laserFile: value.laserFile,
            laser: value.laser,
          },
          ...(value.program === undefined
            ? {}
            : { startProgram: { key: programKey, ...value.program } }),
        })
      },
      hold: jobControl('job.pause'),
      async resume() {
        const s = get().status
        const run = activeJob(s)
        const probe = get().probeJobId
        // a Probe Z held without a held run (DF82): its job, which the toolbar's Resume shows for
        const id =
          run?.phase !== 'held' && probe !== undefined && isHeld(s)
            ? probe
            : (run?.jobId ?? get().jobId)
        if (id !== undefined) await call('job.resume', { jobId: id })
      },
      async holdSpindle(stop, opts = {}) {
        if (opts.auto === true) void (await bridge.call('run.machine.holdSpindle', { stop }))
        else void (await call('run.machine.holdSpindle', { stop }))
      },
      /**
       * Stop is never confirmed (ui.md decision 11). With a run job: `job.abort` (controlled stop:
       * hold, then reset). Without one: a jog is cancelled; a console line's
       * move gets the same controlled stop from the host (DF1205); a homing cycle (which GRBL stops only
       * by a reset), a Run, Hold or Door state is reset; otherwise nothing is sent (Stop is then
       * disabled, `stopGate`, DF35).
       */
      async stop() {
        const s = get().status
        const id = activeJob(s)?.jobId ?? (polling === get().jobId ? get().jobId : undefined)
        // the command first (DF908: before any store change), then the store
        const sent =
          id !== undefined
            ? call('job.abort', { jobId: id })
            : s.console === true ||
                s.state.startsWith('Jog') ||
                // DF1230: checked now, or between two of its steps
                (s.state === 'Idle' && get().pending.includes('run.laser.move'))
              ? call('run.machine.jogCancel')
              : /^(Home|Run|Hold|Door)/.test(s.state)
                ? call('run.machine.reset')
                : undefined
        // DF226 RO4: Stop during "Stop and start next" cancels it: nothing starts after the stop
        if (get().skip !== undefined) set({ skip: undefined })
        await sent
      },
      async continueWait(opts = {}) {
        const job = activeJob(get().status)
        if (job === undefined) return
        set({ dismissedWait: undefined })
        if (job.phase === 'toolChange' && job.toolChange)
          await call('run.job.continue', {
            jobId: job.jobId,
            toolChange: job.toolChange.n,
            line: job.line,
            ...(opts.keepTool === true ? { keepTool: true } : {}),
            ...(opts.zIsRight === true ? { zIsRight: true } : {}),
            ...(opts.zAnyway === undefined ? {} : { zAnyway: opts.zAnyway }),
          })
        else if (job.phase === 'programPause')
          await call('run.job.continue', {
            jobId: job.jobId,
            pause: job.pause ?? 0,
            line: job.line,
          })
      },
      async changeHead(powerOff) {
        const job = activeJob(get().status)
        if (job?.phase !== 'headChange' || job.headChange === undefined) return
        await call('run.job.headChange', {
          jobId: job.jobId,
          n: job.headChange.n,
          line: job.line,
          powerOff,
        })
      },
      async laserStep(step, fire) {
        const job = activeJob(get().status)
        if (job?.phase !== 'headChange' || job.headChange === undefined) return
        await call('run.job.laser', {
          jobId: job.jobId,
          n: job.headChange.n,
          step,
          ...(fire === undefined ? {} : { fire }),
        }).then(async (r) => {
          if (!r.ok || step !== 'testFire') return
          // main's mirror, newer than the last push: the cross ends where it began
          const now = await bridge.call('run.status.get', {})
          if (now.ok) set({ laserFiredAt: (now.value as RunStatus).mpos })
        })
      },
      setLaserTestOpen: (laserTestOpen) => set({ laserTestOpen }),
      async startLaserTest(args, run) {
        const safety = get().laserSafety ? { laserSafety: true } : {}
        const r = await call('run.laserTest.start', { ...args, ...safety })
        if (!r.ok) return false
        const { jobId } = r.value as { jobId: string }
        set({
          laserTest: { ...run, jobId },
          jobId,
          startedHere: jobId,
          progress: undefined,
          ended: undefined,
          failureOpen: false,
        })
        follow(jobId)
        return true
      },
      setLaserFireOpen: (laserFireOpen) => set({ laserFireOpen }),
      setLaserFire: (laserFire) => set({ laserFire }),
      async startLaserSession(powerOff) {
        // a second click while the first one starts
        if (get().laserSession?.switching === true || get().pending.includes('run.laserTest.start'))
          return
        const safety = get().laserSafety ? { laserSafety: true } : {}
        // its status may come before the reply
        ownSession = 'starting'
        const r = await call('run.laserTest.start', { spec: { test: 'fire' }, ...safety })
        ownSession = r.ok ? (r.value as { jobId: string }).jobId : undefined
        if (!r.ok) return
        const { jobId } = r.value as { jobId: string }
        set({
          laserSession: { jobId, switching: true },
          jobId,
          startedHere: jobId,
          progress: undefined,
          ended: undefined,
          failureOpen: false,
        })
        follow(jobId)
        const over = () => get().laserSession?.jobId !== jobId
        const stage = () => {
          const job = activeJob(get().status)
          return job?.jobId === jobId ? job.headChange?.stage : undefined
        }
        const asked = () => stage() === 'confirm'
        await waitForState(() => over() || asked(), SESSION_WAIT_MS)
        if (!over() && asked()) {
          await get().changeHead(powerOff)
          // refused: the run's own dialog asks again
          if (get().actionError === undefined)
            await waitForState(() => over() || stage() === 'laser', SESSION_WAIT_MS)
        }
        set({
          laserFireOpen: false,
          ...(over() ? {} : { laserSession: { jobId, switching: false } }),
        })
      },
      async measureLaser(part) {
        const job = activeJob(get().status)
        if (job?.phase !== 'headChange' || job.headChange === undefined) return
        const r = await call('run.job.laser', {
          jobId: job.jobId,
          n: job.headChange.n,
          step: 'measure',
        })
        const reading = r.ok ? (r.value as { reading?: LaserReading }).reading : undefined
        if (reading === undefined) return
        set((s) =>
          s.laserTest?.jobId === job.jobId
            ? { laserTest: { ...s.laserTest, [part]: reading } }
            : {},
        )
      },
      laserSafety: false,
      setLaserSafety: (laserSafety) => set({ laserSafety }),
      acceptOvercut: false,
      setAcceptOvercut: (acceptOvercut) => set({ acceptOvercut }),
    }
  })

  /** Polls the run job's progress until it finished, then records how it ended. */
  /** Resolves true once `cond` holds on a store change (or now), false after `ms`. */
  const waitForState = (cond: () => boolean, ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (cond()) {
        resolve(true)
        return
      }
      const timer = setTimeout(() => {
        off()
        resolve(cond())
      }, ms)
      const off = store.subscribe(() => {
        if (!cond()) return
        clearTimeout(timer)
        off()
        resolve(true)
      })
    })

  const follow = (jobId: string): void => {
    if (polling === jobId) return
    polling = jobId
    clearTimeout(poll)
    const read = (): void => {
      if (!live || polling !== jobId) return
      void bridge.call('job.get', { jobId }).then((r) => {
        if (!live || polling !== jobId) return
        if (!r.ok) {
          polling = undefined // a job of another project's dispatcher: status only
          return
        }
        const info = r.value as JobInfo
        // DF785: the label of a pause is its message
        const { progress } = info
        const toolOut =
          progress?.label?.includes(TOOL_OUT_TEXT) === true &&
          store.getState().status.job?.phase === 'programPause'
        if (progress) machine(() => store.setState({ progress, ...(toolOut ? { toolOut } : {}) }))
        if (info.state !== 'finished' || info.outcome === undefined) {
          poll = setTimeout(read, RUN_PROGRESS_POLL_MS)
          return
        }
        polling = undefined
        const o = info.outcome
        const s = store.getState()
        const air = s.airPassJob === jobId || (o.ok && (o.value as RunSummaryView).airPass === true)
        const session = s.laserSession?.jobId === jobId
        const smallCut = SMALL_CUTS[info.name]
        const of = {
          jobId,
          ...(air ? { airPass: true as const } : {}),
          ...(session ? { laserSession: true as const } : {}),
          ...(smallCut === undefined ? {} : { smallCut }),
        }
        const ended: RunEnd = o.ok
          ? { ...of, kind: 'done', summary: o.value as RunSummaryView }
          : o.error.code === 'op.aborted'
            ? { ...of, kind: 'stopped' }
            : { ...of, kind: 'failed', error: o.error }
        store.setState({
          // DF1230: a session cut nothing: it is over without a word
          ended: session && ended.kind !== 'failed' ? undefined : ended,
          failureOpen: ended.kind === 'failed',
          dismissedWait: undefined,
          ...(session ? { laserSession: undefined } : {}),
        })
        // one program per setup: the next setup is chosen and its setup change prompted (E2)
        const next = ended.kind === 'done' ? ended.summary.next : undefined
        // the run's plan (M7: it may have been started elsewhere, for another plan than chosen here)
        const runPlan = ended.kind === 'done' ? ended.summary.planId : undefined
        if (next !== undefined)
          store.setState({
            ...(runPlan === undefined ? {} : { planId: runPlan }),
            setupId: next.setupId,
            setupChange: next.setupId,
            setupChangeOpen: true,
            ...FIRST_TOOL,
            preflightCheck: { state: 'idle' },
            ...NO_PIECE,
            setupChangeZero: [...store.getState().status.workZero] as Vec3,
            // SO5: the new setup's zero is still to set; no scratch yet
            zeroSinceChange: [],
            zeroKept: false,
            scratched: undefined,
          })
      })
    }
    read()
  }

  /**
   * DF87: the settings check again (`run.settings.check`) after a library change, so a machine
   * fixed in the Library clears the warning without reconnecting (docs/modes/run-machine.md#settings-check).
   */
  let recheckSeq = 0
  const recheckSettings = async (): Promise<void> => {
    const against = checkedAgainst
    if (against === undefined || store.getState().settingsCheck === undefined) return
    // DF611: a library change and the plan copy's update re-ask back to back; the last one wins
    const seq = ++recheckSeq
    const r = await bridge.call('run.settings.check', against)
    if (!r.ok || checkedAgainst !== against || seq !== recheckSeq) return
    const check = (r.value as { settingsCheck?: SettingsCheck }).settingsCheck
    if (check !== undefined) store.setState({ settingsCheck: check })
  }

  /**
   * DF1230 LS2: the side and the test fire's place go with the position; a run, a test or a console
   * line takes the machine elsewhere. The session of the Laser tab moves nothing by itself.
   */
  const laserAimOnStatus = (status: RunStatus): void => {
    const s = store.getState()
    const known =
      isConnected(status) &&
      status.homed &&
      status.positionUnverified !== true &&
      !status.state.startsWith('Home')
    if (!known && s.laserFiredAt !== undefined) store.setState({ laserFiredAt: undefined })
    const job = status.job
    const other = job !== undefined && ownSession !== 'starting' && ownSession !== job.jobId
    if (s.laserAim.at !== 'spindle' && (!known || other || status.console === true))
      store.setState({ laserAim: SPINDLE_AIM })
  }

  /** DF1484: whose the work zero is, from its changes and from the jobs that start. */
  const zeroOwnerOnStatus = (before: RunState, status: RunStatus): void => {
    const was = before.status
    let owners = before.zeroOwners
    // a change while homed on the open connection was set; the G54 a connect reads was not
    if (isConnected(was) && was.homed && isConnected(status)) {
      const set = AXES.filter(
        (_, i) =>
          status.workZero[i] !== was.workZero[i] &&
          !(undoneTo !== undefined && i < 2 && status.workZero[i] === undoneTo[i]),
      )
      if (set.length > 0) owners = ownZero(owners, status, set, zeroSetFor(before))
    }
    // a start answered for the whole zero; a job without a plan or a file leaves it alone (DF1232)
    const job = status.job
    if (
      job !== undefined &&
      job.jobId !== was.job?.jobId &&
      (job.plan !== undefined || job.file !== undefined)
    )
      owners = ownZero(owners, status, AXES, {
        planId: job.plan?.planId,
        setupId: job.plan?.setupId,
      })
    if (owners !== before.zeroOwners) store.setState({ zeroOwners: owners })
  }

  const onStatus = (status: RunStatus): void => {
    zeroOwnerOnStatus(store.getState(), status)
    // SO5: the axes whose work zero changed while a setup change is pending
    const before = store.getState()
    if (before.setupChange !== undefined && status.connection.state === 'open') {
      const moved = AXES.filter(
        (a, i) =>
          !before.zeroSinceChange.includes(a) && status.workZero[i] !== before.status.workZero[i],
      )
      if (moved.length > 0)
        store.setState({ zeroSinceChange: [...before.zeroSinceChange, ...moved] })
    }
    const probeCheck = probeCheckOnStatus(store.getState().probeCheck, status)
    // DF233: a settings write changed the controller's $$: check it against the machine again
    const rewritten = status.settingsWrites !== store.getState().status.settingsWrites
    store.setState({ status, probeCheck })
    if (rewritten && status.settingsWrites !== undefined) void recheckSettings()
    onJogStatus(status)
    laserAimOnStatus(status)
    if (status.connection.state !== 'open' && store.getState().settingsProposal !== undefined)
      store.setState({ settingsProposal: undefined })
    // a closed connection ends the setup sequence (the stock is no longer on a known machine)
    if (status.connection.state === 'closed' && store.getState().settingsCheck !== undefined)
      store.setState({ settingsCheck: undefined })
    if (status.connection.state === 'closed' && store.getState().setupChange !== undefined)
      store.setState({ setupChange: undefined, setupChangeOpen: false })
    // v0.5 RV5: the undo and the virtual stock belong to the connection
    if (
      status.connection.state === 'closed' &&
      (store.getState().zeroUndo !== undefined || store.getState().virtualStockKey !== undefined)
    )
      store.setState({ zeroUndo: undefined, virtualStockKey: undefined })
    // alpha UXR5: "The machine is stopped" was said of the last loss, not of the next one
    const recovery = store.getState().recoveryUi
    if (recovery?.safe === true && status.connection.state === 'open')
      store.setState({ recoveryUi: { ...recovery, safe: false } })
    // DF133 RW6: the new setup's zero is set (any G54 change), or the setup change is over
    const was = store.getState().setupChangeZero
    if (
      was !== undefined &&
      (store.getState().setupChange === undefined || status.workZero.some((v, i) => v !== was[i]))
    )
      store.setState({ setupChangeZero: undefined })
    const job = status.job
    const air = job?.airPass !== undefined
    if (air && store.getState().airPassJob !== job.jobId) store.setState({ airPassJob: job.jobId })
    // DF1232: a job beside the interrupted run may have moved the zero, the tool or the stock: its
    // recovery steps are to be checked again
    const steps = store.getState().recoveryUi
    if (job !== undefined && steps !== undefined && steps.jobId !== job.jobId)
      store.setState({ recoveryUi: undefined })
    if (job !== undefined && store.getState().jobId !== job.jobId) {
      // a run started elsewhere (another window, an agent): follow it too. SO5: a program job
      // (a quick cut, the scratch, a calibration cut: no plan or file) leaves a pending setup
      // change as it is (proposal-scratch-outline.md § Risks)
      const program = job.plan === undefined && job.file === undefined
      store.setState({
        jobId: job.jobId,
        progress: undefined,
        ended: undefined,
        ...(program || air ? {} : { setupChange: undefined, setupChangeOpen: false }),
      })
      follow(job.jobId)
    }
  }

  return Object.assign(store, {
    fromMachine: () => machineDepth > 0,
    start(): () => void {
      live = true
      let pushed = false
      const off = bridge.run.onStatus((s) => {
        pushed = true
        machine(() => onStatus(s))
      })
      const offLibrary = bridge.library.onChanged(() => void recheckSettings())
      // the mirror as it is now (a push that arrived meanwhile is newer)
      void bridge.call('run.status.get', {}).then((r) => {
        if (live && !pushed && r.ok) machine(() => onStatus(r.value as RunStatus))
      })
      const id = store.getState().jobId
      if (id !== undefined && store.getState().ended === undefined) {
        polling = undefined
        follow(id)
      }
      return () => {
        live = false
        polling = undefined
        clearTimeout(poll)
        off()
        offLibrary()
      }
    },
  })
}

const stores = new WeakMap<PreloadApi, { store: RunStore; users: number; stop?: () => void }>()

function storeEntry(bridge: PreloadApi): { store: RunStore; users: number; stop?: () => void } {
  let entry = stores.get(bridge)
  if (entry === undefined) {
    entry = { store: createRunStore(bridge), users: 0 }
    stores.set(bridge, entry)
  }
  return entry
}

/** The window's run store outside a component (DF93: main hands the window a gCode file). */
export function runStoreOf(bridge: PreloadApi): RunStore {
  return storeEntry(bridge).store
}

/** The window's run store (one per bridge); follows main while any component uses it. */
export function useRunStore(): RunStore {
  const { bridge } = useShell()
  const e = storeEntry(bridge)
  useEffect(() => {
    e.users += 1
    if (e.users === 1) e.stop = e.store.start()
    return () => {
      e.users -= 1
      if (e.users === 0) {
        e.stop?.()
        delete e.stop
      }
    }
  }, [e])
  return e.store
}

/**
 * Hardening DF690: what React renders of the store, at the pace the window can afford: the
 * machine's changes (status pushes, progress polls) coalesced while the last render's cost has
 * not passed (`paced-view.ts`); the user's own render at once, with any held push. Component
 * tests render every change at once, inside `act`.
 */
const views = new WeakMap<RunStore, PacedView<RunState>>()
function viewOf(store: RunStore): PacedView<RunState> {
  let view = views.get(store)
  if (view === undefined) {
    view = pacedView(store, {
      enabled: import.meta.env.MODE !== 'test',
      deferrable: store.fromMachine,
    })
    views.set(store, view)
  }
  return view
}

/**
 * A slice of the run state for a component, re-rendered at the window's pace (DF690); actions
 * and event handlers read the live store (`useRunStore().getState()`), never a rendered copy.
 * Inside a dock tab no pane shows, the slice holds still at the state the tab was hidden with
 * (`DockTabShown`) and catches up when the tab shows.
 */
export function useRun<T>(selector: (s: RunState) => T): T {
  const view = viewOf(useRunStore())
  const shown = useContext(DockTabShown)
  const held = useMemo(
    () =>
      shown
        ? view
        : (() => {
            const state = view.getState()
            return {
              getState: () => state,
              getInitialState: () => state,
              subscribe: () => () => {},
            }
          })(),
    [shown, view],
  )
  return useStore(held as unknown as StoreApi<RunState>, selector)
}

/**
 * DF84: the program of the current run job, else of the last run (`window.dfyom.run.program`);
 * once the status has `job.secondsLeft` it is fetched again for its operations (hardening DF226
 * RO2). Shared through the store, so the gCode panel and the operations list fetch it once.
 */
export function useRunProgram(): ProgramLoad {
  const store = useRunStore()
  const jobId = useRun((s) => s.status.job?.jobId ?? s.status.lastRun?.jobId)
  const timed = useRun((s) => s.status.job?.secondsLeft !== undefined)
  const held = useRun((s) => s.program)
  // again once a first fetch lands without operations after the status was timed
  const ready = held?.jobId === jobId && held?.load.state === 'ready'
  useEffect(() => {
    if (jobId !== undefined) store.getState().loadProgram(jobId, timed)
  }, [store, jobId, timed, ready])
  if (jobId === undefined) return { state: 'none' }
  return held?.jobId === jobId ? held.load : { state: 'loading' }
}

/**
 * The unit system Run shows lengths in: the project's, or without a project (DF80) the one the
 * Library window uses without a project (`libraryUnits`, docs/modes/run.md#run-without-a-project-df80).
 */
export function useRunUnits(doc: ProjectDoc | undefined): UnitSystem {
  const fallback = useSettings((s) => s.settings.libraryUnits)
  return doc?.unitSystem ?? fallback
}
