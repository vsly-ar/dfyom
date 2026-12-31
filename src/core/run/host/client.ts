/**
 * Main's side of the machine host: spawns it on connect, sends requests and matches replies by
 * `requestId`, mirrors the latest status, forwards job progress and phases, and fails what is
 * pending when the host exits. Implements the `MachineService` port.
 * Doc: docs/modes/run-v0.1.md#machine-host-and-protocol
 */
import { AppError } from '../../../shared/errors/app-error'
import { noopLogger, type Logger, type LogLevel } from '../../../shared/logging'
import { parseWith } from '../../../shared/parse'
import {
  Err,
  fail,
  fromWire,
  Ok,
  type AppResult,
  type AsyncAppResult,
} from '../../../shared/result'
import { systemTimerHost, type TimerHost, type TimeScale } from '../clock'
import type { Vec3 } from '../../toolpath/model'
import { firstCutLine } from '../first-cut'
import { zeroMoved } from '../zero-moved'
import { zeroLevels } from '../air-pass-file'
import {
  atSpot,
  withoutSpot,
  withoutSpots,
  type RunSummary,
  type SenderProgram,
  type ToolChangeInfo,
} from '../grbl/sender'
import {
  closedStatus,
  type AirPassAbout,
  type FileJobAbout,
  type JobAbout,
  type JobListener,
  type LastRun,
  type MachineService,
  type RunningJob,
  type RunProgram,
  type RunStatus,
} from '../service'
import type { ConnectProfile } from '../live-machine'
import {
  confirmZ,
  keptByAction,
  keptByJob,
  zStands,
  type ZConfirmAsk,
  type ZRecord,
} from '../z-confirmed'
import { seekErrorFlags, seekRan, type SettingsRestorePort } from '../work-area-seek'
import type { MachineValuesDTO } from '../../library/machine.dto'
import { SettingsWriteOutcomeSchema, type SettingsWriteOutcome } from '../grbl/settings-write'
import {
  runLaser,
  type HeadMachine,
  type HeadRestorePort,
  type HeadSettings,
  type LaserJobKind,
  type RunLaser,
} from '../laser-switch'
import { classifyConsoleLine, consoleClasses } from '../console-line'
import { HeadKeeper } from './head-keeper'
import { LimitsKeeper, type LimitsBefore, type LimitsMachine } from './limits-keeper'
import type { SerialPortInfo } from '../serial'
import { programmedRates, type ProgrammedRates } from '../override'
import {
  DEFAULT_ARC_TOLERANCE,
  estimateExecuting,
  ProgramTracer,
  type Executing,
} from '../executing'
import { PLANNER_BLOCKS } from '../grbl/emulator/planner'
import type { BuildInfo, BuildOptions } from '../grbl/status'
import { reconcileStep, type AlignmentStep } from '../alignment'
import {
  leftToResume,
  RunRecorder,
  type RunJournal,
  type RunJournalPort,
  type UsbIdentity,
} from '../journal'
import { keepSetter, keptOffered, type KeptSetter } from '../tool-setter'
import {
  holdsTool,
  SPINDLE_RECORD_FORMAT,
  spindleMachine,
  toolOn,
  type SpindleMachine,
  type SpindleRecord,
  type SpindleTool,
  type SpindleToolPort,
  type ToolInSpindle,
} from '../spindle-tool'
import {
  followZeroLevel,
  followZeroTool,
  keptFor,
  knownZeros,
  startZero,
  zeroRightFor,
  type KeptZeroLevel,
  type ZeroSetWith,
  type ZeroLevelPort,
} from '../zero-level'
import { firstToolOf, namedTool, otherZeroTool } from '../zero-tool'
import { fileNameOf } from '../gcode-file'
import {
  cutBy,
  newPieceLedger,
  NO_CUTS,
  pieceUnknown,
  recordOfPlan,
  UNCUT,
  withJournal,
  withRecord,
  type CutLedger,
  type CutLedgerPort,
} from '../cut-ledger'
import { interruptionOf, type InterruptionReason } from '../interruption'
import type { LaunchRecord } from '../launch'
import { carriedFinished, finishedOperations, ofSameProgram } from '../cut-marks'
import type { OperationCutEdges } from '../../plan/cut-edges'
import type { LastCutEdges } from '../service'
import {
  currentOperation,
  programOperations,
  ProgramTimer,
  runPace,
  timingOf,
  wholeProgram,
  type RunOperation,
} from '../operations'
import { programCopies, runLevels, type ProgramCopy } from '../places'
import {
  endRecord,
  inOriginFile,
  liveRecord,
  powerLostRecord,
  recordKey,
  standingRecord,
  unmarkedIds,
  unmarkedRecord,
  startRecord,
  sameWork,
  type OperationRecord,
  type RecordFrame,
  type RecordEnd,
} from '../operation-record'
import { machineTopZ } from '../goto'
import { TOOL_OUT_PAUSE } from '../../post/export'
import { isJogUnconfirmed } from '../jog-unconfirmed'
import type { JogLeaseStep } from './jog-leases'
import { Reconnector, type ReconnectProgress } from './reconnect'
import type { SimTiles } from '../sim/tiles'
import { simulationCell, type SimPreset } from '../sim/column-map'
import {
  ControllerInfoSchema,
  HostMessage,
  PortListSchema,
  PROTOCOL_VERSION,
  RunSummarySchema,
  type AppLine,
  type ConnectedInfo,
  type ConnectTarget,
  type HostProgram,
  type HostStatus,
  LaserReadingSchema,
  type LaserFire,
  type LaserReading,
  type LaserStep,
  type JobControlAction,
  type MachineAction,
  type SimulatedInput,
  type MainMessage,
  type TargetKind,
  type ZeroAnyway,
} from './protocol'

/** A running host process or thread, as main sees it. */
export interface MachineHostHandle {
  post(message: unknown): void
  /** Ends the host; `exit` follows. */
  terminate(): void
}

export interface MachineHostEvents {
  message(message: unknown): void
  /** The host is gone (crash, kill or after `disconnect`); `code` as the platform reports it. */
  exit(code: number | null): void
}

/** Spawns a host: Electron utility process, `worker_threads` worker or in-process (tests). */
export type MachineHostFactory = (events: MachineHostEvents) => MachineHostHandle

export interface MachineClientOptions {
  readonly factory: MachineHostFactory
  readonly logLevel: LogLevel
  readonly log?: Logger
  /** Receives the host's log batches (`createForwardReceiver`, origin `utility`). */
  readonly onLog?: (batch: readonly unknown[]) => void
  /** Epoch ms for `job.startedAt` (default `Date.now`). */
  readonly now?: () => number
  /**
   * DF129: writes the run journal of jobs on a real connection (atomic, latest wins); absent =
   * none (headless tests, the virtual machine keeps only the in-memory record).
   * Doc: docs/modes/run-recovery.md#what-dfyom-keeps
   */
  readonly journal?: RunJournalPort
  /** DF129: SHA-256 (hex) of a program's text for the journal; absent = not hashed. */
  readonly hashProgram?: (text: string) => string
  /**
   * DF129: keeps the computer awake while a job is active on a real connection (`true` at the
   * start, `false` only at its end: every wait in between, a tool change or a pause, keeps it,
   * DF203; Electron `powerSaveBlocker` in the app, on Linux a logind lock too, DF1668).
   */
  readonly keepAwake?: (on: boolean) => void
  /**
   * DF129 RC4: auto-reconnect after a connection lost during a run
   * (docs/modes/run-recovery.md#implementation-rc4). `enabled`: the app's setting "Reconnect
   * automatically after a lost connection" (default: on); `timers`: the backoff's (default: the
   * system's).
   */
  readonly reconnect?: {
    readonly enabled?: () => boolean
    readonly timers?: TimerHost
  }
  /**
   * DF135 C2 test seam: a virtual machine's run counts as real for Run's already-cut marks
   * (`lastRun.real`), so tests can mark from the virtual machine. The app sets it only with
   * `DFYOM_TEST_VIRTUAL_CUT_MARKS=1` (docs/modes/cut-state.md#implementation-c2).
   */
  readonly virtualCutMarks?: boolean
  /**
   * v0.5 RV8 test seam: the virtual machine's homing scatter (mm, full width per axis), so e2e
   * tests see a spread; the app sets it only with `DFYOM_TEST_HOMING_SCATTER=<mm>`
   * (docs/modes/run-machine.md#homing-repeatability-rv8).
   */
  readonly virtualHomingScatter?: number
  /**
   * DF174 test seam: the virtual machine's build (`$I`'s `[OPT:]`), so e2e tests see a
   * forced-origin controller; the app sets it only with `DFYOM_TEST_VIRTUAL_BUILD=<letters,blocks,rx>`
   * (docs/architecture/grbl.md#build-options-df174).
   */
  readonly virtualBuild?: BuildOptions
  /**
   * DF221: keeps the original `$20`/`$21` while Work area calibration has them off, so the next
   * connect for the machine writes them back after a lost connection or a crash; absent (tests):
   * nothing kept (docs/modes/run.md#work-area-calibration-df221).
   */
  readonly settingsRestore?: SettingsRestorePort
  /**
   * DF234 LZ3: keeps the spindle's `$32`/`$30`/`$31` while a run has the laser's in the controller;
   * absent (headless, tests): in memory for a virtual machine, no laser run on a real one
   * (docs/modes/run-laser.md#the-restore).
   */
  readonly headRestore?: HeadRestorePort
  /**
   * DF712: keeps which tool a real machine's spindle holds across restarts; absent (headless,
   * tests): in memory only, not known at first
   * (docs/modes/run.md#the-tool-in-the-spindle-hardening-df712).
   */
  readonly spindleTool?: SpindleToolPort
  /**
   * DF1558: keeps on which surface a real machine's Z zero is across restarts; absent (headless,
   * tests): in memory only (docs/modes/z-reference.md#the-zero-level-over-connections-df1558).
   */
  readonly zeroLevel?: ZeroLevelPort
  /**
   * DF1692: keeps what a real machine cut across restarts; absent (headless, tests): in memory only
   * (docs/modes/run-operations.md#what-else-ran-df1692).
   */
  readonly cutLedger?: CutLedgerPort
  /**
   * DF227 SM4b: the simulated stock's quality preset a new simulation lays (the app setting
   * `simQuality`, docs/modes/run-simulation.md#implementation-sm4b); absent: Balanced.
   */
  readonly simPreset?: () => SimPreset
  /**
   * DF227 SM8: the setting "Practice errors" (`simPractice`): a new simulation lays its stock
   * with seeded errors (docs/modes/run-simulation.md#implementation-sm8); absent: off.
   */
  readonly simPractice?: () => boolean
}

/** The connection to open again after a loss (DF129 RC4): as last opened, with its profile. */
interface Reopen {
  readonly target: ConnectTarget
  readonly profile: ConnectProfile | undefined
  /** Serial: the port's USB identity at connect, when the OS reported one. */
  readonly usb?: UsbIdentity | undefined
}

/**
 * DF129, Q173: the simulated cable of the virtual machine stays out this long, so the practice run
 * shows a failed attempt or two before it reconnects (docs/modes/run-recovery.md#implementation-rc4).
 */
export const SIMULATED_UNPLUG_MS = 2500

interface Host {
  readonly handle: MachineHostHandle
  readonly ready: Promise<AppResult<void>>
  readonly resolveReady: (r: AppResult<void>) => void
  /** Exit expected (after `disconnect` or `close`): not logged as a crash. */
  expectExit: boolean
}

/** DF1675: a reset DFYOM sent itself, with the position kept. */
const cleanReset = (d: Readonly<Record<string, unknown>>): boolean =>
  d['expected'] === true && d['positionLost'] === false

/**
 * A tool change as every reader of the job gets it, and the one way its coordinates get out
 * (DF1692): in a run whose start said "New piece" (`JobAbout.spots`), or on a floor that this run
 * has cut (`floor`: the program streamed has it only where that is so), while the X/Y zero is where
 * the run's first cut had it. No record is asked. Unless the tool (`here`, work X/Y) stands at the
 * spot it names, it says that it does not (`away`); there, in a run that did not start on a new
 * piece, that nobody knows what was cut before (`unsure`). So Probe Z goes down unasked only on a
 * piece that is said to be new.
 * Doc: docs/modes/run-operations.md#where-a-wait-names-a-spot
 */
const waitNow = (job: Job, tc: ToolChangeInfo, here: Vec3 | undefined): ToolChangeInfo => {
  const named = !job.zeroMoved && (newPieceRun(job.about) || tc.floor === true)
  const said = named ? tc : withoutSpot(tc)
  if (!atSpot(said.at, here)) return { ...said, away: true }
  const fresh = job.about !== undefined && 'newPiece' in job.about && job.about.newPiece === true
  return fresh ? said : { ...said, unsure: true }
}

const newPieceRun = (about: JobAbout | FileJobAbout | undefined): boolean =>
  about !== undefined && 'spots' in about && about.spots === true

/**
 * What the host streams of `program`: outside such a run the lines that name no spot and go to none
 * (`withoutSpots`; line for line, so everything else counts in the exported ones). A file from its
 * beginning streams as it is: it says "if uncut", for it cannot know its piece.
 */
const programOf = (
  about: JobAbout | FileJobAbout | undefined,
  program: SenderProgram,
): SenderProgram =>
  newPieceRun(about) ||
  (about !== undefined && 'file' in about && about.origin?.resumed === undefined)
    ? program
    : {
        ...withoutSpots(program, about !== undefined && 'floors' in about && about.floors === true),
        ...(about !== undefined && 'zeroKept' in about ? { zeroKept: true as const } : {}),
      }

const movedFrom = (then: Vec3 | undefined, now: Vec3): boolean =>
  then !== undefined && zeroMoved(now, then, ['x', 'y']) !== undefined

/** The job's record with what it knows of its zero; before it cuts nothing is settled. */
const zeroNoted = (job: Job, record: OperationRecord): OperationRecord =>
  job.zeroMoved && job.cuts === true && record.zeroMoved !== true
    ? { ...record, zeroMoved: true }
    : record

interface Job {
  readonly jobId: string
  readonly listener: JobListener
  readonly startedAt: string
  /** DF1692: the work zero of the run: the one it starts at, or set before its first cut. */
  zero: Vec3
  /**
   * DF1692: the X/Y zero moved after a cut, in this job or in the piece before it: the record says
   * so for the next start's warning, and no wait names coordinates (`waitNow`). For good once the
   * job cuts, moved back or not.
   */
  zeroMoved: boolean
  readonly end: (r: AppResult<RunSummary>) => void
  readonly about: JobAbout | FileJobAbout | undefined
  /** Plan workbench PW7: the setup's pass at a 1-based line of the program (none for files). */
  readonly passAt: (line: number) => string | undefined
  /**
   * Hardening DF248: the program's line map's operations and its clone position comments, for
   * the run card's levels (none for files).
   */
  readonly lineOps: Int32Array | undefined
  readonly copies: readonly ProgramCopy[]
  /** Lines acknowledged (last progress). */
  done: number
  /** Waiting at a tool change (last phase). */
  atToolChange: boolean
  /** The line after the last wait for a tool or head change: Idle there, all before it is done. */
  idleAt?: number
  /** DF234 LZ3: the head the change waited at goes to. */
  headTo?: 'spindle' | 'laser' | undefined
  /** DF712: the program's tool changes with their tools' identities. */
  readonly tools: NonNullable<SenderProgram['toolChanges']>
  /** DF712: waiting at a tool change: the tool it asks for; `{}` = it has no identity. */
  asked?: { readonly tool?: SpindleTool }
  /**
   * An air pass: the Z reference level (mm, ≤ 0) the last tool was to touch; undefined: not known
   * (`keepRaises`).
   */
  zeroLevel?: number | undefined
  /** DF1557: a tool of the program has its Z0 on a surface below the stock top. */
  readonly levelled: boolean
  /** An air pass waiting at a tool change: its level, and the tool known before the wait. */
  waiting?: { readonly level: number | undefined; readonly before?: SpindleTool | undefined }
  /** A tool change has waited in this job. */
  waited?: true
  /** DF1633: it went on after its first wait. */
  went?: true
  /** The user keeps the tool at the wait being continued: how much higher it then runs (mm). */
  keeps?: number | undefined
  /** The stretch running is this much higher than the lifted program: the tool was kept (mm). */
  raised?: number
  /** The program's modal F (mm/min) and S (rpm, 0 = off) after each line (DF85). */
  readonly rates: ReturnType<typeof programmedRates>
  /** DF84: the program's planner blocks, traced in slices after the start. */
  readonly tracer: ProgramTracer
  /** DF84: the last executing-line estimate (its block is the next one's floor). */
  executing?: Executing
  /** DF84: the work position of the last status, for the direction of motion. */
  position?: Vec3
  /** DF135 C2: a real run (or the test seam's virtual one), whose finished operations mark. */
  readonly real: boolean
  /** DF691: on a serial connection (the virtual machine's record proves nothing on a real one). */
  readonly serial: boolean
  /** A laser test or session: it cuts nothing (DF1231). */
  readonly laserTest: boolean
  /** DF1232: a quick or calibration cut beside a stopped cut: no record of its own. */
  readonly small: boolean
  /** DF135 C2: the finished operations of the run this one resumes (`carriedFinished`). */
  readonly carried: readonly string[]
  /**
   * Hardening DF226 RO1: the program's timeline, traced in slices with `tracer`; undefined without
   * the controller's rates (docs/modes/run-operations.md#progress-and-time-left).
   */
  readonly timer: ProgramTimer | undefined
  /** DF226 RO1: the program's operations, once `timer` has finished. */
  ops?: readonly RunOperation[]
  /** DF226 RO1: makes `ops` once the timeline is done (the program and its line map). */
  readonly makeOps: (timeline: Float64Array) => readonly RunOperation[]
  /** DF226 RO1: controller seconds spent streaming (waits and holds excluded), for the pace. */
  streamingSeconds: number
  /** DF226 RO1: the last host status's `phase` and `elapsedSeconds` of this job. */
  clock?: { readonly phase: string; readonly elapsed: number }
  /**
   * Hardening DF226 RO3: the operation record's key (none: a job without a plan or a file), how
   * the program maps to the origin program, and the record this job started from once its
   * operations are made (docs/modes/run-operations.md#the-run-record-across-jobs).
   */
  readonly recordKey: string | undefined
  /** DF1644: the first line that may cut (none: undefined), and that the controller has it. */
  readonly firstCut: number | undefined
  cuts?: true
  /** DF1644: what the last run left, which stands until this job cuts; none for a new piece. */
  before: LastCut | undefined
  readonly frame: RecordFrame
  record?: OperationRecord
  /** DF226 RO3: the timeline `ops` were made with (zeros when made at the end without rates). */
  timeline?: Float64Array
  /** The program's line count. */
  readonly lineCount: number
}

/** DF1644: the last run as the client keeps it, to put back after a run that cut nothing. */
interface LastCut {
  readonly lastRun: LastRun | undefined
  readonly lastAbout: JobAbout | FileJobAbout | undefined
  readonly lastProgram: RunProgram | undefined
  readonly record: { recorder: RunRecorder; jobId: string; journaled: boolean } | undefined
  readonly opRecord: OperationRecord | undefined
  readonly onDisk: KeptJournal | undefined
}

/** The run journal on disk and the original program beside it, when known. */
interface KeptJournal {
  readonly journal: RunJournal
  readonly lines?: readonly string[] | undefined
}

/** DF1688: `last` without the operations whose mark was taken back (`record`, its own). */
function withoutUnmarked(
  last: LastRun | undefined,
  record: OperationRecord | undefined,
): LastRun | undefined {
  if (last?.finished === undefined) return last
  const back = unmarkedIds(record)
  const { finished: _f, ...rest } = last
  const finished = last.finished.filter((id) => !back.has(id))
  return { ...rest, ...(finished.length === 0 ? {} : { finished }) }
}

/** DF1688: the journal on disk with those marks taken back in its record; itself when none is. */
function unmarkedOnDisk(
  disk: KeptJournal | undefined,
  ids: ReadonlySet<string>,
): KeptJournal | undefined {
  const record = disk?.journal.operations
  if (disk === undefined || record === undefined) return disk
  const operations = unmarkedRecord(record, ids)
  return operations === record ? disk : { ...disk, journal: { ...disk.journal, operations } }
}

/** What `carriedFinished` compares a plan's job by. */
const nextOf = (about: JobAbout) => ({
  planId: about.plan.planId,
  setupId: about.plan.setupId,
  ...(about.planHash === undefined ? {} : { planHash: about.planHash }),
})

/** Lines traced per slice (DF84): ~25 ms of main's time each. */
const TRACE_SLICE = 5000

/** DF1692: what a job without a plan or a file is called beside the plan's operations. */
const SMALL_CUT = 'a quick or calibration cut'

/** DF1692: what cut, in the records of the other plans. */
const jobName = (about: JobAbout | FileJobAbout | undefined): string =>
  about === undefined
    ? SMALL_CUT
    : 'plan' in about
      ? about.plan.planName
      : fileNameOf(about.file.path)

/** What makes a job an air pass (docs/modes/run-air-pass.md#no-trace); undefined for a cut. */
function airPassOf(about: JobAbout | FileJobAbout | undefined): AirPassAbout | undefined {
  return about?.airPass
}

/**
 * The level the live Z zero was set at when an air pass starts: its first tool's when the program
 * runs with it in the spindle, else not known.
 */
function zeroLevelAtStart(
  program: SenderProgram,
  about: JobAbout | FileJobAbout | undefined,
): number | undefined {
  if (airPassOf(about) === undefined) return undefined
  return startZero(program)?.level
}

/** Phases that say where a run is (the end phases keep the last of these). */
const WAIT_OR_STREAM: readonly string[] = [
  'streaming',
  'held',
  'programPause',
  'toolChange',
  'headChange',
]

/**
 * Motion lines GRBL may hold besides the one moving: its planner plans up to 15 blocks ahead
 * (docs/modes/run.md#6-lost-connection-disconnect-and-reconnect); one more for margin.
 */
export const PLANNER_LINES = 16

/**
 * Hardening DF226 RO3: how a job's program maps to its origin program: a start at a line, an
 * operation re-entry (M5) or the program itself.
 */
function frameOf(about: JobAbout | FileJobAbout | undefined): RecordFrame {
  const resumed = about?.origin?.resumed
  if (resumed !== undefined)
    return {
      kind: 'lines',
      fromLine: resumed.fromLine,
      leadIn: resumed.leadIn,
      ...(resumed.until === undefined ? {} : { until: resumed.until }),
    }
  return about !== undefined && 'reentry' in about && about.reentry === true
    ? {
        kind: 'reentry',
        ...('apart' in about && about.apart !== undefined ? { apart: about.apart } : {}),
      }
    : { kind: 'full' }
}

/** The plan operation holding 1-based `line`; the first one for a line before it. */
export function operationAt(about: JobAbout, line: number): string | undefined {
  let id = about.operations[0]?.planOperationId
  for (const o of about.operations) {
    if (o.fromLine > line) break
    id = o.planOperationId
  }
  return id
}

/**
 * Where a run that ended stopped (docs/modes/run-machine.md#section-resume-m5): the operation of
 * the tool change it waited at, else the earliest one GRBL may still have been executing.
 */
export function stoppedOperation(
  about: JobAbout,
  done: number,
  atToolChange: boolean,
  idleAt = 1,
): string | undefined {
  return stoppedSection(about, done, atToolChange, idleAt)?.planOperationId
}

/**
 * Plan workbench PW7: the section (`JobAbout.operations` entry) a run that ended stopped in, as
 * `stoppedOperation` finds it: an operation cut in sections starts more than once. `idleAt`: the
 * line the run last waited at with nothing in the planner (`Job.idleAt`): all before it is
 * finished, also while the lines after the wait are not acknowledged yet (DF1302).
 */
export function stoppedSection(
  about: JobAbout,
  done: number,
  atToolChange: boolean,
  idleAt = 1,
): JobAbout['operations'][number] | undefined {
  const line = atToolChange ? done + 1 : Math.max(idleAt, done - PLANNER_LINES)
  let at = about.operations[0]
  for (const o of about.operations) {
    if (o.fromLine > line) break
    at = o
  }
  return at
}

/** DF978: a tool change as the host gets it: no tool identity, its place as the run starts. */
function hostToolChange(
  c: NonNullable<SenderProgram['toolChanges']>[number],
): NonNullable<HostProgram['toolChanges']>[number] {
  return {
    line: c.line,
    n: c.n,
    name: c.name,
    pauses: c.pauses,
    ...(c.place === undefined ? {} : { place: c.place }),
    ...(c.level === undefined ? {} : { level: c.level }),
    ...(c.floorLine === undefined ? {} : { floorLine: c.floorLine }),
  }
}

/**
 * The programmed F and S of the last acknowledged line (DF85): what the override scales next.
 * Absent before the first line.
 */
function programmedAt(job: Job, line: number): { programmed?: ProgrammedRates } {
  const i = Math.min(line - 1, job.rates.feed.length) - 1
  if (i < 0) return {}
  return { programmed: { feed: job.rates.feed[i] ?? 0, spindle: job.rates.spindle[i] ?? 0 } }
}

/** The host's job status without the estimate's inputs (`ackedAtReport` DF84, `reportedLine` DF129). */
function statusJob(
  j: NonNullable<HostStatus['job']>,
): Omit<typeof j, 'ackedAtReport' | 'reportedLine'> {
  const { ackedAtReport: _input, reportedLine: _ln, ...rest } = j
  return rest
}

const WHERE = 'MachineClient'

/** DF1680: how often limits the controller did not take back are written again. */
const LIMITS_RETRY_MS = 1000

type ActionKind = MachineAction['kind']

/**
 * DF1680: whether an action may move the machine, which waits until GRBL's limits are back. Every
 * kind is listed, so a new one does not compile until this is decided.
 */
const MOVES: {
  readonly [K in ActionKind]: boolean | ((a: Extract<MachineAction, { kind: K }>) => boolean)
} = {
  home: true,
  jog: true,
  laserMove: true,
  backOff: true,
  probeZ: true,
  probeRoutine: true,
  targetProbe: true,
  surfacePoint: true,
  workAreaCalibrate: true,
  probeSetter: (a) => a.step !== 'clear' && a.step !== 'restore',
  console: (a) => {
    // a line that cannot be read is the host's to refuse
    const read = classifyConsoleLine(a.line)
    if (read.isErr()) return false
    const line = read.unwrap()
    return line.kind === 'home' || consoleClasses(line).includes('motion')
  },
  // Not blocked: it goes on with a held motion, but none is left with the limits off. A
  // calibration moves by jogs alone, which GRBL cancels on a hold or an open door instead of
  // holding them; a connect resets the controller, and every other motion is refused here. After
  // the door it is the way from Door to Idle, where the limits can be written.
  cycleStart: false,
  // Not blocked: it turns the spindle and moves no axis, and off must always work.
  spindle: false,
  holdSpindle: false,
  // what stops or unlocks
  reset: false,
  unlock: false,
  resetUnlock: false,
  jogCancel: false,
  feedHold: false,
  workAreaCalibrateStop: false,
  // settings, offsets and what DFYOM knows
  restoreSettings: false,
  restoreHead: false,
  writeSettings: false,
  setWorkZero: false,
  clearWorkOffset: false,
  forgetHoming: false,
  workArea: false,
  keptZeroLevel: false,
  floor: false,
  override: false,
  overrideTo: false,
  // the virtual machine's
  simulateLostConnection: false,
  simulateInput: false,
  virtualStock: false,
  simStock: false,
}

function moves(a: MachineAction): boolean {
  const m = MOVES[a.kind] as boolean | ((a: MachineAction) => boolean)
  return typeof m === 'function' ? m(a) : m
}

/** The controller will not take the setting: not only for now (`error:8` not Idle, `error:9` locked). */
const refusedForGood = (e: AppError): boolean => {
  const n = e.frames.find((f) => f.data?.['code'] !== undefined)?.data?.['code']
  return e.code === 'machine.error' && n !== 8 && n !== 9
}

const hostExited = (code: number | null): AppError =>
  new AppError('machine.connection', 'the machine host exited', {
    where: WHERE,
    data: { exitCode: code },
  })

/** DF342: the run's end when the virtual machine's connection was lost (its host stays). */
const connectionLost = (): AppError =>
  new AppError('machine.connection', 'the machine connection was lost', { where: WHERE })

export class MachineClient implements MachineService {
  private host: Host | undefined
  private readonly pending = new Map<string, (r: AppResult<unknown>) => void>()
  private seq = 0
  private conn:
    | {
        state: 'connecting' | 'open'
        machineKey: string
        spindleMinSpeed?: number | undefined
        machine?: MachineValuesDTO | undefined
        libraryMachineId?: string | undefined
        target?: TargetKind | undefined
        port?: { path: string; baud: number } | undefined
        usb?: UsbIdentity | undefined
        settings?: Readonly<Record<string, number>> | undefined
        /** DF174: `$I`'s version, user string and `[OPT:]`. */
        controller?: BuildInfo | undefined
      }
    | undefined
  /** DF129 RC4: the last connection opened, to open again after a loss during a run. */
  private reopen: Reopen | undefined
  /** DF129 RC4: the current reconnecting episode and where it is (kept after it ends, see status). */
  private reconnecting:
    | { readonly r: Reconnector; progress: ReconnectProgress; nextAt?: number | undefined }
    | undefined
  /** DF129 RC4: the last position and G54 seen before a loss (the virtual machine's power-up). */
  private lastSeen: { mpos: Vec3; workZero: Vec3 } | undefined
  /**
   * Hardening DF167: the virtual machine's G54 per machine key when its connection ended, as GRBL's
   * EEPROM keeps it over a power cycle: the next plain virtual connect of that machine powers up
   * with it (docs/modes/run.md#work-zero-across-sessions-df167).
   */
  private readonly virtualG54 = new Map<string, Vec3>()
  /** DF129, Q173: the simulated cable is back at this time (`reconnectTimers`' clock). */
  private simulatedUntil: number | undefined
  /**
   * The last open connection ended without DFYOM closing it (host reported it lost, or the host
   * exited): shown until the next connect (docs/modes/run-machine.md#lost-connection-m2).
   */
  private lost: { target: TargetKind; port?: { path: string; baud: number } } | undefined
  /** Job that checks and exports before it streams: machine actions wait (run.busy). */
  private reserved: string | undefined
  private hostStatus: HostStatus | undefined
  private job: Job | undefined
  /** The run that ended last (M5): kept until the next run starts, across connections. */
  private lastRun: LastRun | undefined
  /** DF1167: the chamfer edges cut by run `jobId` and the run it resumed. */
  private cutEdges:
    { readonly jobId: string; readonly edges: readonly OperationCutEdges[] } | undefined
  /**
   * DF129: the record of the current or last job (docs/modes/run-recovery.md#what-dfyom-keeps);
   * `journaled`: written to the run journal (a real connection).
   */
  private record: { recorder: RunRecorder; jobId: string; journaled: boolean } | undefined
  /** DF129 RC5: what the last job was started with (its plan or file and the original program). */
  private lastAbout: JobAbout | FileJobAbout | undefined
  /** DF84: the last run's program, kept until the next run starts (renderer only). */
  private lastProgram: RunProgram | undefined
  /**
   * Hardening DF226 RO3: the operation record of the current or last run, until a run of another
   * setup program or file starts (docs/modes/run-operations.md#the-run-record-across-jobs).
   */
  private opRecord: OperationRecord | undefined
  /**
   * DF1692: what cut on each kind of connection, by plan: a run on the other kind, of another plan,
   * a file or a quick cut replaces no record (docs/modes/run-operations.md#what-else-ran-df1692).
   */
  private readonly ledgers: { [K in TargetKind]: CutLedger }
  /** DF1692: the zero in the real machine's last status, kept over a disconnect (`followIdleXY`). */
  private xySeen: Vec3 | undefined
  /**
   * Hardening DF712: the tool in the spindle of the real machine (kept on disk) and of the virtual
   * one (this session's), apart (docs/modes/run.md#the-tool-in-the-spindle-hardening-df712).
   */
  private readonly spindles: { [K in TargetKind]: SpindleRecord | undefined }
  /**
   * An air pass, a laser test or a small cut without a record ran after the last recorded run (its
   * power loss is not that run's).
   */
  private untracedSince = false
  /** DF1644: the run journal as last written or found at launch. */
  private onDisk: KeptJournal | undefined
  /** DF1232: the journal on disk is of a cut that can be resumed (`leftToResume`). */
  private journalKept = false
  /** DF84: planner blocks when empty: the largest `Bf` free count seen on this connection. */
  private plannerCapacity: number = PLANNER_BLOCKS
  /** DF1668: a real run without the lock on sleep keys and menus. */
  private canSleep = false
  /** DF78: the alignment step (docs/modes/alignment.md#state); dropped with the connection. */
  private step: AlignmentStep | undefined
  /**
   * Hardening DF172 TS3 (RQ5 (a)): the tool setter reference kept beyond its connection, with the
   * machine it belongs to; offered while a connection to that machine has none and G54 Z is the
   * one it agreed with (docs/modes/run-tool-setter-outline.md#implementation-notes-ts3).
   */
  private keptSetter: { kept: KeptSetter; machineKey: string } | undefined
  /** DF221, DF1680: the limits a calibration left off; nothing moves while they are pending. */
  private readonly limits: LimitsKeeper
  /** Why nothing moves for a moment: a calibration under way, or a connect not done with them. */
  private limitsBusy: 'calibrating' | 'connecting' | undefined
  private cancelLimits: (() => void) | undefined
  /** Counts the connections begun and ended: what waited for the limits of an older one is dropped. */
  private limitsEpoch = 0
  /** DF1682: what says the open connection's limits were on before. */
  private limitsBefore: LimitsBefore = {}
  /**
   * DF1229: edits of library machines the connection has not taken yet, by machine
   * (`takeEdits`).
   */
  private readonly edits = new Map<string, ConnectProfile>()
  /** DF1229: connects and machine actions under way: no edit is taken meanwhile. */
  private acting = 0
  /** DF234 LZ3: the open connection's laser head, read once (the status is pushed often). */
  private laser: RunLaser | undefined
  /** DF234 LZ3: the spindle's settings while the laser's are in the controller. */
  private readonly heads: HeadKeeper
  /** DF172 TS3: the open connection's host reported a setter reference (gone after it: Clear). */
  private setterSeen = false
  /** DF1558: the surface of each machine's Z zero; the virtual ones in memory only. */
  private readonly zeroLevels: { [K in TargetKind]: readonly KeptZeroLevel[] }
  /** DF1628: the tool each machine's Z zero was set with; in memory only. */
  private readonly zeroTools: { [K in TargetKind]?: ZeroSetWith } = {}
  /** DF1558: the host has the kept level (or there is none): its status is followed from now on. */
  private zeroLevelSent = false
  /** DF1628: a status of this connection was followed. */
  private zeroToolSeen = false
  /**
   * DF1675: the operator confirmed Z0; in memory only, and dropped in doubt
   * (docs/modes/run.md#z0-confirmed-df1675).
   */
  private zConfirmed: ZRecord | undefined
  /** DF1571: the newest record of its Z zero in any copy of the app, when it was connected. */
  private zeroSeen: string | undefined
  private timeScale: TimeScale = 1
  private readonly listeners = new Set<(s: RunStatus) => void>()
  /** DF227 SM4: the simulated stock's tile messages' listeners (the windows' push). */
  private readonly lineListeners = new Set<(l: AppLine) => void>()
  private readonly simTileListeners = new Set<(t: SimTiles) => void>()
  private readonly log: Logger
  private readonly now: () => number

  private readonly reconnectTimers: TimerHost

  constructor(private readonly opts: MachineClientOptions) {
    this.log = (opts.log ?? noopLogger).child({ scope: 'run.client' })
    this.now = opts.now ?? (() => Date.now())
    this.spindles = { serial: undefined, virtual: undefined }
    this.zeroLevels = { serial: [], virtual: [] }
    this.ledgers = { serial: opts.cutLedger?.found ?? NO_CUTS, virtual: UNCUT }
    this.reconnectTimers = opts.reconnect?.timers ?? systemTimerHost
    this.limits = new LimitsKeeper({
      store: opts.settingsRestore,
      log: this.log,
      now: this.now,
    })
    this.heads = new HeadKeeper({ store: opts.headRestore, log: this.log, now: this.now })
  }

  /** As the host reported it on connect; undefined while connecting or closed. */
  get target(): TargetKind | undefined {
    return this.conn?.state === 'open' ? this.conn.target : undefined
  }

  get controllerSettings(): Readonly<Record<string, number>> | undefined {
    return this.conn?.state === 'open' ? this.conn.settings : undefined
  }

  get controllerBuild(): BuildInfo | undefined {
    return this.conn?.state === 'open' ? this.conn.controller : undefined
  }

  get machineKey(): string | undefined {
    return this.conn?.machineKey
  }

  get spindleMinSpeed(): number | undefined {
    return this.conn?.state === 'open' ? this.conn.spindleMinSpeed : undefined
  }

  get connectedMachine(): MachineValuesDTO | undefined {
    return this.conn?.state === 'open' ? this.conn.machine : undefined
  }

  get libraryMachineId(): string | undefined {
    return this.conn?.state === 'open' ? this.conn.libraryMachineId : undefined
  }

  lastCutEdges(): LastCutEdges | undefined {
    const last = this.lastRun
    if (last?.real !== true || this.cutEdges?.jobId !== last.jobId) return undefined
    const { planId, setupId, planHash } = last
    if (planId === undefined || setupId === undefined || planHash === undefined) return undefined
    return { planId, setupId, planHash, edges: this.cutEdges.edges }
  }

  status(): RunStatus {
    const conn = this.conn
    const h = this.hostStatus
    const [plan] = this.ledgers[conn?.target ?? 'serial'].records
    const last = {
      ...(this.lastRun === undefined ? {} : { lastRun: { ...this.lastRun } }),
      ...(this.opRecord === undefined ? {} : { operationRecord: this.opRecord }),
      ...(plan === undefined || plan.jobId === this.opRecord?.jobId ? {} : { planRecord: plan }),
    }
    const reconnect = this.reconnectStatus()
    if (conn === undefined || h === undefined) {
      const s: RunStatus = { ...closedStatus(this.timeScale), ...last }
      // DF129 RC4: also while auto-reconnect's attempt connects
      if (this.lost !== undefined)
        s.connection.lost = {
          target: this.lost.target,
          ...(this.lost.port === undefined ? {} : { port: { ...this.lost.port } }),
        }
      if (reconnect !== undefined) s.connection.reconnect = reconnect
      return conn === undefined
        ? s
        : {
            ...s,
            state: 'Connecting',
            connection: { ...s.connection, state: conn.state },
          }
    }
    const { job: hostJob, timeScale, ...rest } = h
    // `ackedAtReport` is the estimate's input, not part of the status (DF84)
    const job = hostJob === undefined ? undefined : statusJob(hostJob)
    const executing = this.job?.executing?.line
    const zeroSetWith = this.zeroSetWith()
    return {
      ...rest,
      connection: {
        state: conn.state,
        ...(conn.target === undefined ? {} : { target: conn.target }),
        ...(conn.port === undefined ? {} : { port: { ...conn.port } }),
        timeScale,
        ...(reconnect === undefined ? {} : { reconnect }),
      },
      ...(job === undefined || this.job?.jobId !== job.jobId
        ? {}
        : {
            job: {
              ...job,
              ...(job.toolChange === undefined
                ? {}
                : { toolChange: waitNow(this.job, job.toolChange, h.wpos) }),
              startedAt: this.job.startedAt,
              ...(job.zeroOther !== undefined && this.sameTool(this.job)
                ? { zeroOther: { ...job.zeroOther, sameTool: true as const } }
                : {}),
              ...this.aboutJob(this.job, job.line),
              ...programmedAt(this.job, job.line),
              ...(executing === undefined ? {} : { executing }),
              ...(this.canSleep ? { canSleep: true as const } : {}),
              ...this.operationNow(this.job),
            },
          }),
      ...last,
      ...(this.step === undefined ? {} : { alignment: structuredClone(this.step) }),
      ...this.inSpindle(),
      ...(zeroSetWith === undefined ? {} : { zeroSetWith }),
      ...this.zConfirmedNow(),
      ...this.keptOffer(conn.machineKey, h),
      ...(this.limits.pending === undefined ? {} : { pendingRestore: this.limits.pending }),
      ...(this.limits.foundOff === undefined
        ? {}
        : { limitsOff: { settings: this.limits.foundOff } }),
      ...this.laserHead(),
      ...(this.heads.offer === undefined ? {} : { pendingHeadRestore: this.heads.offer }),
    }
  }

  // ── Z0 confirmed, DF1675 (docs/modes/run.md#z0-confirmed-df1675) ──

  /** The tool Z0 is of: the one in the spindle, at a tool change's wait the one asked for. */
  private zTool(): SpindleTool | undefined {
    const { job } = this
    return job?.waiting === undefined ? this.inSpindle().toolInSpindle?.tool : job.asked?.tool
  }

  /** The confirmation, when every value it was given for is still the live one. */
  private zStanding(): ZRecord | undefined {
    if (this.zConfirmed === undefined || this.conn?.state !== 'open') return undefined
    return zStands(this.zConfirmed, this.hostStatus, this.zTool())
  }

  private zConfirmedNow(): Pick<RunStatus, 'zConfirmed'> {
    const z = this.zStanding()
    if (z === undefined) return {}
    return { zConfirmed: { tool: z.tool, planId: z.of.planId, setupId: z.of.setupId } }
  }

  /** Drops it for good once a value differs: one that comes back does not bring it back. */
  private checkZConfirmed(): void {
    this.zConfirmed = this.zStanding()
  }

  confirmZ(ask: ZConfirmAsk): AppResult<void> {
    const where = `${WHERE}.confirmZ`
    const host = this.hostStatus
    if (this.conn?.state !== 'open' || host === undefined) return this.notConnected()
    const { job } = this
    const r = confirmZ(
      {
        host,
        tool: this.zTool(),
        busy: this.reserved !== undefined || this.acting > 0,
        ...(job === undefined
          ? {}
          : {
              job: {
                about: job.about,
                waits: job.waiting !== undefined && host.job?.phase === 'toolChange',
                zUnset: host.job?.zUnset !== undefined,
              },
            }),
      },
      ask,
      where,
    )
    if (r.isErr()) return Err(r.unwrapErr())
    this.zConfirmed = r.unwrap()
    this.notify()
    return Ok(undefined)
  }

  unconfirmZ(): void {
    if (this.zConfirmed === undefined) return
    this.zConfirmed = undefined
    this.notify()
  }

  planNow(planId: string, planHash: string | undefined): void {
    const of = this.zConfirmed?.of
    if (of?.planId === planId && of.planHash !== planHash) this.unconfirmZ()
  }

  /** DF712: the open connection's machine, as the spindle record names it. */
  private spindleOwner(): { target: TargetKind; machine: SpindleMachine } | undefined {
    const c = this.conn
    if (c?.state !== 'open' || c.target === undefined) return undefined
    return { target: c.target, machine: spindleMachine(c) }
  }

  /**
   * DF712: what its spindle holds (status field). A real machine's is always said, not known
   * included; a virtual machine that has run nothing has the run's first tool in.
   */
  private inSpindle(): { toolInSpindle?: ToolInSpindle } {
    const o = this.spindleOwner()
    if (o === undefined) return {}
    const record = this.spindles[o.target]
    if (o.target === 'virtual' && record?.machine.id !== o.machine.id) return {}
    return { toolInSpindle: toolOn(record, o.machine) }
  }

  /** DF712: the spindle now holds `tool` (undefined: not known); a real machine's goes to disk. */
  private setSpindle(tool: SpindleTool | undefined): void {
    const o = this.spindleOwner()
    if (o === undefined) return
    const record: SpindleRecord = {
      format: SPINDLE_RECORD_FORMAT,
      machine: o.machine,
      ...(tool === undefined ? {} : { tool }),
      ...(tool !== undefined && this.job?.small === true ? { cutSince: true as const } : {}),
      at: new Date(this.now()).toISOString(),
    }
    this.spindles[o.target] = record
    this.checkZConfirmed()
    if (o.target === 'serial') this.opts.spindleTool?.save(record)
  }

  /**
   * DF712: before a program starts. One whose first tool does not wait runs with it in the spindle
   * (the start checked it); one without a tool change (a file, a quick cut) runs with a tool DFYOM
   * cannot tell, unless it names the one known to be in. A simulated spindle changes only at a
   * tool change.
   */
  private spindleAtStart(program: SenderProgram): void {
    const now = this.inSpindle().toolInSpindle
    const first = program.toolChanges?.[0]
    if (first?.pauses === true) return
    if (first !== undefined) {
      const known = now === undefined && first.key !== undefined
      // DF1628: it cuts with the zero as it is: from now on this tool's
      this.setZeroTool(first.key === undefined ? undefined : { key: first.key, name: first.name })
      if (now !== undefined && holdsTool(now, first.key)) return
      this.setSpindle(known ? { key: first.key, name: first.name } : undefined)
      return
    }
    if (this.conn?.target !== 'serial' || now?.tool === undefined) return
    if (program.toolKey === undefined || now.tool.key !== program.toolKey) {
      this.setSpindle(undefined)
      this.setZeroTool(undefined)
    }
  }

  /**
   * DF1232: a small cut beside a stopped one marks the tool it leaves in (`cutSince`); a recorded
   * run takes the mark away.
   */
  private markCutSince(on: boolean): void {
    const o = this.spindleOwner()
    const record = o === undefined ? undefined : this.spindles[o.target]
    if (o === undefined || record?.tool === undefined || (record.cutSince === true) === on) return
    const { cutSince: _old, ...rest } = record
    const marked: SpindleRecord = on ? { ...rest, cutSince: true } : rest
    this.spindles[o.target] = marked
    if (o.target === 'serial') this.opts.spindleTool?.save(marked)
  }

  /**
   * DF712: a wait at a tool change: from its start on the old tool may be out, and only Continue
   * says the asked one is in. A wait that ends any other way leaves it not known.
   */
  private spindleAtPhase(
    job: Job,
    phase: string,
    toolChange: { readonly n: number; readonly name: string; readonly level?: number } | undefined,
  ): void {
    const level = toolChange?.level
    if (phase === 'toolChange') {
      // a tool number names one tool; its runs may differ in stickout, then nothing is claimed
      const keys = new Set(job.tools.filter((t) => t.n === toolChange?.n).map((t) => t.key))
      const [key] = keys
      job.asked =
        toolChange !== undefined && keys.size === 1 && key !== undefined
          ? { tool: { key, name: toolChange.name } }
          : {}
      const { about } = job
      // a plan's start at a line waits first in its lead-in, where Keep this tool is not offered
      // (docs/modes/run-air-pass.md#keep-this-tool-ap2; DF801)
      const leadIn =
        job.waited !== true &&
        about !== undefined &&
        !('file' in about) &&
        about.origin?.resumed !== undefined
      job.waiting = {
        level: leadIn ? undefined : (level ?? 0),
        before: this.inSpindle().toolInSpindle?.tool,
      }
      job.waited = true
      this.setSpindle(undefined)
      return
    }
    const { asked, waiting, keeps } = job
    delete job.asked
    delete job.waiting
    delete job.keeps
    if (waiting === undefined) return
    if (phase === 'streaming') job.went = true
    if (phase !== 'streaming') {
      // the wait ended another way: what the zero then refers to is not known
      job.zeroLevel = undefined
      return
    }
    if (keeps !== undefined) {
      job.raised = keeps
      this.setSpindle(waiting.before)
      // DF1628: a zero set at this wait was set with the tool that stays
      if (asked?.tool !== undefined && this.zeroSetWith()?.key === asked.tool.key)
        this.setZeroTool(waiting.before)
      return
    }
    delete job.raised
    job.zeroLevel = waiting.level
    // DF1628: set at the wait, or said to be right for this tool
    this.setZeroTool(asked?.tool)
    if (asked?.tool !== undefined) this.setSpindle(asked.tool)
  }

  /** DF172 TS3: the kept setter reference, when offered on this connection (status field). */
  private keptOffer(machineKey: string, h: HostStatus): { keptToolSetter?: KeptSetter } {
    const k = this.keptSetter
    if (k === undefined || k.machineKey !== machineKey || !keptOffered(k.kept, h)) return {}
    return { keptToolSetter: { ...k.kept } }
  }

  /**
   * DF172 TS3: follows the host's setter reference into the kept one (`keepSetter`) and the run
   * record (journaled at once when it changed).
   */
  private followSetter(h: HostStatus): void {
    const conn = this.conn
    if (conn === undefined) return
    if (h.toolSetter !== undefined) this.setterSeen = true
    const mine = this.keptSetter?.machineKey === conn.machineKey
    const next = keepSetter(mine ? this.keptSetter?.kept : undefined, h, this.setterSeen)
    if (next !== undefined) this.keptSetter = { kept: next, machineKey: conn.machineKey }
    else if (mine) this.keptSetter = undefined
    this.recordSetter()
  }

  /** DF1570: the tool this wait asks for was in the spindle when it began. */
  private sameTool(job: Job | undefined): boolean {
    const asked = job?.asked?.tool?.key
    return asked !== undefined && job?.waiting?.before?.key === asked
  }

  /** DF1558: the open connection's machine, as the kept zero levels name it. */
  private zeroOwner(): { target: TargetKind; machine: SpindleMachine } | undefined {
    const o = this.spindleOwner()
    if (o?.target !== 'virtual') return o
    return { ...o, machine: { ...o.machine, link: `virtual:${this.conn!.machineKey}` } }
  }

  /** DF1558: follows the level of the Z zero; a real machine's goes to disk. */
  private followZero(h: HostStatus): void {
    const o = this.zeroLevelSent ? this.zeroOwner() : undefined
    if (o === undefined) return
    const was = this.zeroLevels[o.target]
    this.followZeroSetWith(h, o, was)
    const next = followZeroLevel(was, o.machine, h, this.now(), this.zeroSeen)
    if (next === was) return
    this.zeroLevels[o.target] = next
    if (o.target === 'serial') this.opts.zeroLevel?.save(next)
  }

  /**
   * DF1628: follows the tool of the Z zero. Set at a tool change's wait it is the tool asked for;
   * else the one known to be in. The first status after a restart: the tool on record, while G54 Z
   * is the one on record (`levels`, before this status goes there).
   */
  private followZeroSetWith(
    h: HostStatus,
    o: { target: TargetKind; machine: SpindleMachine },
    levels: readonly KeptZeroLevel[],
  ): void {
    const z = h.workZero[2]
    const inSpindle = this.inSpindle().toolInSpindle?.tool
    const { job } = this
    let was = this.zeroTools[o.target]
    if (was === undefined) {
      const kept = keptFor(levels, o.machine)
      if (kept !== undefined)
        was = { machine: o.machine, workZeroZ: kept.workZeroZ, tool: inSpindle }
    }
    // the first of a connection: a zero that moved meanwhile was set by something else
    const now = !this.zeroToolSeen
      ? undefined
      : job?.waiting !== undefined
        ? job.asked?.tool
        : inSpindle
    this.zeroToolSeen = true
    this.zeroTools[o.target] = followZeroTool(was, o.machine, z, now)
  }

  /** DF1628: the live Z zero counts as set with `tool` (undefined: not known). */
  private setZeroTool(tool: SpindleTool | undefined): void {
    const o = this.zeroOwner()
    const z = this.hostStatus?.workZero[2]
    if (o !== undefined && z !== undefined)
      this.zeroTools[o.target] = { machine: o.machine, workZeroZ: z, tool }
  }

  /** DF1628: the tool the live Z zero was set with, when known. */
  private zeroSetWith(): SpindleTool | undefined {
    const o = this.zeroOwner()
    const known = o === undefined ? undefined : this.zeroTools[o.target]
    const z = this.hostStatus?.workZero[2]
    if (o === undefined || known === undefined || z === undefined) return undefined
    return followZeroTool(known, o.machine, z, undefined).tool
  }

  /**
   * DF1633: the tool the live Z zero was set with, when the zero is certainly of the stock the run
   * cuts: no run has cut with it yet, or this one goes on with the piece the last one cut.
   */
  private zeroOfStock(
    about: JobAbout | FileJobAbout | undefined,
    newPiece: boolean,
    last: OperationRecord | undefined,
  ): SpindleTool | undefined {
    const o = this.zeroOwner()
    const uncut = o !== undefined && this.zeroTools[o.target]?.uncut === true
    const goesOn =
      !newPiece &&
      about !== undefined &&
      frameOf(about).kind !== 'full' &&
      sameWork(last?.key, about)
    return uncut || goesOn ? this.zeroSetWith() : undefined
  }

  /** DF1633: a run has cut with the live Z zero: the next stock may be another one. */
  private zeroCutWith(job: Job): void {
    const o = this.zeroOwner()
    const known = o === undefined ? undefined : this.zeroTools[o.target]
    if (o === undefined || known?.uncut !== true || airPassOf(job.about) !== undefined) return
    if (job.tools[0]?.pauses === true && job.went !== true) return
    const { uncut: _uncut, ...rest } = known
    this.zeroTools[o.target] = rest
  }

  /**
   * DF1558: hands what is known of the Z zero to the host of a new connection. `newZero`: the
   * connect sets its own work zero (a virtual machine's), so the old one is no guide.
   */
  private async sendZeroLevel(newZero: boolean): Promise<void> {
    const o = this.zeroOwner()
    if (o === undefined) return
    // DF1628: nobody set it with a tool
    if (newZero) this.zeroTools[o.target] = { machine: o.machine, workZeroZ: NaN }
    const port = o.target === 'serial' ? this.opts.zeroLevel : undefined
    // read again at every connection: another copy of the app may have set Z zero meanwhile
    const sources = (await port?.recall()) ?? [{ machines: this.zeroLevels[o.target] }]
    const { records, lost } = knownZeros(sources, o.machine)
    // an own record that is not the newest says nothing any more: what is known next is written
    const own = sources[0]?.machines ?? []
    this.zeroLevels[o.target] = own.filter((k) => k === records[0] || !records.includes(k))
    this.zeroSeen = records[0]?.at
    if ((records.length > 0 || lost) && !newZero) {
      const said = records.map(({ workZeroZ, level, surface }) => ({
        ...{ workZeroZ, level },
        ...(surface === undefined ? {} : { surface }),
      }))
      const action = { kind: 'keptZeroLevel', records: said, lost } as const
      const sent = await this.request({ type: 'machine', requestId: '', action })
      if (sent.isErr())
        return this.log.warn({ err: sent.unwrapErr() }, 'zero level not sent to the host')
    }
    this.zeroLevelSent = true
  }

  /** DF172 TS3: the kept setter reference into the run record of the same machine. */
  private recordSetter(): void {
    const rec = this.record?.recorder
    if (rec === undefined) return
    const k = this.keptSetter
    this.journal(rec.setToolSetter(k?.machineKey === rec.machineKey ? k.kept : undefined))
  }

  /** DF129 RC4: auto-reconnect's state for the status, while trying and after it ended. */
  private reconnectStatus(): RunStatus['connection']['reconnect'] {
    const r = this.reconnecting
    if (r === undefined) return undefined
    return {
      phase: r.progress.phase,
      attempt: r.progress.attempt,
      ...(r.progress.phase === 'waiting' && r.nextAt !== undefined ? { nextAt: r.nextAt } : {}),
    }
  }

  /**
   * DF129 RC4: after a connection lost during a run, open it again by itself: the same port path or
   * USB serial number, backoff for 2 minutes; only a plain connect (handshake and reads), never a
   * move, homing, unlock or resume (docs/modes/run-recovery.md#auto-reconnect).
   */
  private startReconnect(asked = false): void {
    const reopen = this.reopen
    if (reopen === undefined || (!asked && this.opts.reconnect?.enabled?.() === false)) return
    this.reconnecting?.r.cancel()
    const target = reopen.target
    const r: Reconnector = new Reconnector({
      timers: this.reconnectTimers,
      // DF1229: with the profile as it is then (an edit since the loss is in it)
      attempt: (path) =>
        this.whileActing(() => this.reconnectAttempt(r, this.reopen ?? reopen, path)),
      ...(target.kind === 'serial'
        ? {
            serial: {
              lost: { path: target.path, ...reopen.usb },
              list: () => this.listPorts(),
            },
          }
        : {}),
      onChange: (progress) => {
        if (this.reconnecting?.r !== r) return
        this.reconnecting.progress = progress
        this.reconnecting.nextAt =
          progress.nextInMs === undefined ? undefined : this.now() + progress.nextInMs
        this.log.info({ ...progress }, 'reconnect')
        this.notify()
      },
    })
    this.reconnecting = { r, progress: r.progress }
    this.log.info({ target: target.kind }, 'reconnecting after a lost connection')
    r.start()
    this.notify()
  }

  /** One reconnect attempt: the connection as last opened, at `path` (serial). */
  private async reconnectAttempt(
    r: Reconnector,
    reopen: Reopen,
    path: string | undefined,
  ): AsyncAppResult<unknown> {
    const where = `${WHERE}.reconnect`
    if (this.conn !== undefined) return fail('run.busy', 'a connection is open', { where })
    const t = reopen.target
    let target: ConnectTarget
    if (t.kind === 'serial') target = { ...t, path: path ?? t.path }
    else {
      if (this.simulatedUntil !== undefined && this.reconnectTimers.now() < this.simulatedUntil)
        return fail('machine.connection', 'the simulated cable is unplugged', { where })
      // powers up where it stopped, G54 kept (EEPROM), never prepared (prepare homes)
      const { prepare: _prepare, ...rest } = t
      const seen = this.lastSeen
      target = {
        ...rest,
        // the time scale the connection had when lost
        timeScale: this.timeScale,
        // DF342: the simulated stock as the cable pull left it (cuts, pose, findings)
        keepSimulation: true,
        ...(seen === undefined ? {} : { position: seen.mpos, workZero: seen.workZero }),
      }
    }
    // `lost` stays while trying: the safety warning is not announced again per attempt
    const opened = await this.open(target, reopen.profile, true)
    if (opened.isErr()) return opened
    // "Stop trying" while this attempt connected: let go again (reads only happened)
    if (this.reconnecting?.r !== r) {
      await this.disconnect()
      return fail('op.aborted', 'reconnecting was stopped', { where })
    }
    // the next loss reopens this port (a re-enumerated device keeps its new path)
    this.reopen = { target, profile: reopen.profile, usb: this.connUsb() ?? reopen.usb }
    return opened
  }

  /** DF129 RC4: the user's "Stop trying": ends auto-reconnect (the lost warning stays). */
  cancelReconnect(): void {
    const r = this.reconnecting
    if (r === undefined) return
    r.r.cancel()
    this.reconnecting = undefined
    this.notify()
  }

  /**
   * DF129, Q173: "Simulate a lost connection" on the virtual machine during a run: its cable is
   * pulled (the connection is lost as a real one is) and comes back after `SIMULATED_UNPLUG_MS`,
   * so auto-reconnect and the recovery can be practised. Renderer only (no command, no agent tool).
   */
  async simulateConnectionLoss(): AsyncAppResult<void> {
    const where = `${WHERE}.simulateConnectionLoss`
    if (this.conn?.state !== 'open') return this.notConnected()
    if (this.conn.target !== 'virtual')
      return fail('run.state', 'only the virtual machine can simulate a lost connection', { where })
    if (this.job === undefined)
      return fail('run.state', 'a lost connection is simulated during a run', { where })
    this.simulatedUntil = this.reconnectTimers.now() + SIMULATED_UNPLUG_MS
    const r = await this.request({
      type: 'machine',
      requestId: '',
      action: { kind: 'simulateLostConnection' },
    })
    // the host may be gone before its reply is read: lost is what was asked for
    return r.isErr() && r.unwrapErr().code === 'machine.connection'
      ? Ok(undefined)
      : r.map(() => undefined)
  }

  /**
   * DF134: a limit switch (`x`/`y`/`z`) or the safety door of the virtual machine pressed or
   * released, for practising the alarm flow. Renderer only (no command, no agent tool).
   * Doc: docs/modes/run-machine.md#after-a-hard-limit-df134
   */
  /** DF1205: the lines the app sends itself (the Console's "Show all"); returns the unsubscribe. */
  onLine(listener: (line: AppLine) => void): () => void {
    this.lineListeners.add(listener)
    return () => this.lineListeners.delete(listener)
  }

  /**
   * DF227 SM4: the simulated stock's tile messages (docs/modes/run-simulation.md#where-it-runs);
   * returns the unsubscribe.
   */
  onSimTiles(listener: (tiles: SimTiles) => void): () => void {
    this.simTileListeners.add(listener)
    return () => this.simTileListeners.delete(listener)
  }

  /**
   * DF1514: a step of a held jog's lease (docs/modes/run-machine.md#a-hold-is-leased-df1514): whether
   * the lease still lives. Straight to the host, past everything a command waits for.
   */
  async jogLease(lease: string, step: JogLeaseStep): AsyncAppResult<boolean> {
    const r = await this.request({ type: 'jogLease', requestId: '', lease, step })
    return r.map((live) => live === true)
  }

  /**
   * DF227 SM4: asks the host for a full snapshot of the simulated stock's tiles (a window that
   * starts listening); nothing without a simulated stock.
   */
  async simSnapshot(): AsyncAppResult<void> {
    if (this.conn?.state !== 'open' || this.conn.target !== 'virtual') return Ok(undefined)
    if (this.hostStatus?.simulation === undefined) return Ok(undefined)
    const r = await this.request({
      type: 'machine',
      requestId: '',
      action: { kind: 'simStock', snapshot: true },
    })
    return r.map(() => undefined)
  }

  async simulateInput(input: SimulatedInput, pressed: boolean): AsyncAppResult<void> {
    if (this.conn?.state !== 'open') return this.notConnected()
    if (this.conn.target !== 'virtual')
      return fail('run.state', 'only the virtual machine can simulate an input', {
        where: `${WHERE}.simulateInput`,
      })
    const r = await this.request({
      type: 'machine',
      requestId: '',
      action: { kind: 'simulateInput', input, pressed },
    })
    return r.map(() => undefined)
  }

  /** The computer stays awake for a real run (`true`) or no longer (`false`). */
  private awake(on: boolean): void {
    if (!on) this.canSleep = false
    this.opts.keepAwake?.(on)
  }

  /** DF1668: whether the lock on sleep keys and menus was had for the real run under way. */
  sleepLockHeld(held: boolean): void {
    if (this.canSleep === !held) return
    this.canSleep = !held
    this.notify()
  }

  alignmentStep(): AlignmentStep | undefined {
    return this.step === undefined ? undefined : structuredClone(this.step)
  }

  setAlignmentStep(step: AlignmentStep | undefined): void {
    this.step = step === undefined ? undefined : structuredClone(step)
    this.notify()
  }

  /** The plan, setup and current operation of a job (M7). */
  private aboutJob(
    job: Job,
    line: number,
  ): Pick<
    NonNullable<RunStatus['job']>,
    'plan' | 'planOperationId' | 'file' | 'airPass' | 'mayKeepTool'
  > {
    const about = job.about
    if (about === undefined) return {}
    const air = about.airPass
    const pass = {
      ...(air === undefined
        ? {}
        : {
            airPass: {
              lift: air.lift,
              gap: air.gap,
              ...(job.raised === undefined || job.raised === 0 ? {} : { raised: job.raised }),
            },
          }),
      ...(this.keepRaises(job) === undefined ? {} : { mayKeepTool: true as const }),
    }
    if ('file' in about) return { file: { ...about.file }, ...pass }
    const op = operationAt(about, Math.max(1, line))
    return {
      plan: { ...about.plan },
      ...(op === undefined ? {} : { planOperationId: op }),
      ...pass,
    }
  }

  /**
   * How much higher an air pass runs when it goes on with the tool and the Z zero in the spindle
   * (mm ≥ 0): its zero may be on a higher surface than the one the next tool is to touch. Undefined
   * where it cannot: no such wait, a zero nobody vouches for, or one on a lower surface, with which
   * every Z would be too low (docs/modes/run-air-pass.md#keep-this-tool-ap2).
   */
  private keepRaises(job: Job): number | undefined {
    const { about, waiting } = job
    if (airPassOf(about) === undefined || !job.atToolChange || waiting === undefined)
      return undefined
    // a file without `Z0 for tool` lines: its Z always refers to the one live zero (DF1557)
    if (about !== undefined && 'file' in about && !job.levelled) return 0
    if (waiting.level === undefined || job.zeroLevel === undefined) return undefined
    // where the run's last tool was to touch, or where Z was really set last: the lower one
    const live = Math.min(job.zeroLevel, this.hostStatus?.zeroLevel ?? 0)
    const higher = live - waiting.level
    return higher < -1e-6 ? undefined : Math.max(0, higher)
  }

  /** The plan run that last finished on this connection. */
  private doneHere: string | undefined
  /** Records how a job ended (M5); an interrupted run with its interruption (DF129 RC5). */
  private ended(job: Job, r: AppResult<RunSummary>): void {
    const about = job.about
    const rec = this.recorder(job.jobId)?.snapshot()
    const interruption =
      rec?.state === 'interrupted' && rec.reason !== undefined
        ? this.interruptionOf(rec, rec.reason, job.atToolChange)
        : undefined
    if (about === undefined || airPassOf(about) !== undefined) return
    // a file run keeps a record only when interrupted (DF93's runs end with the file loaded)
    if ('file' in about) {
      if (interruption !== undefined)
        this.lastRun = {
          jobId: job.jobId,
          file: { ...about.file },
          outcome: 'failed',
          interruption,
        }
      return
    }
    // the record's acknowledged lines are newer than the throttled progress (a pulled cable)
    const done = Math.max(job.done, rec?.progress.acknowledged ?? 0)
    const section = r.isOk() ? undefined : stoppedSection(about, done, job.atToolChange, job.idleAt)
    const op = section?.planOperationId
    const outcome = r.isOk() ? 'done' : r.unwrapErr().code === 'op.aborted' ? 'stopped' : 'failed'
    if (outcome === 'done') this.doneHere = job.jobId
    // DF135 C2: what the run finished, with what the run it resumed had (cut-state.md#marking)
    // DF1644: lost before it cut: what the run before finished stands, also of what this one was to
    // cut again
    const last = job.cuts === true ? undefined : job.before?.lastRun
    const stood =
      last !== undefined && ofSameProgram(last, { ...nextOf(about), real: job.real })
        ? last
        : undefined
    const carried = stood === undefined ? job.carried : (stood.finished ?? [])
    // DF1688: less those whose mark was taken back since they were cut
    const back = unmarkedIds(this.opRecord)
    const finished = [
      ...new Set([
        ...carried,
        ...(stood === undefined
          ? finishedOperations(about.operations, outcome, op, section?.fromLine)
          : []),
      ]),
    ].filter((id) => !back.has(id))
    // DF1167: with the edges of the operations it took over from the run it resumed
    const cut = new Set(finished)
    const streamed = new Set(
      stood === undefined ? about.operations.map((o) => o.planOperationId) : [],
    )
    this.cutEdges = {
      jobId: job.jobId,
      edges: [
        ...(this.cutEdges?.edges ?? []).filter(
          (c) => carried.includes(c.planOperationId) && !streamed.has(c.planOperationId),
        ),
        ...(about.cutEdges ?? []).filter((c) => cut.has(c.planOperationId)),
      ],
    }
    // PW7: an operation cut in sections resumes at the section's first pass
    const apart =
      section !== undefined &&
      about.operations.filter((o) => o.planOperationId === section.planOperationId).length > 1
    // and where it stopped is where the next resume starts
    const stop = stood?.planOperationId
    const stoppedIn = stop ?? op
    const passId =
      stop !== undefined ? stood?.passId : apart ? job.passAt(section.fromLine) : undefined
    this.lastRun = {
      jobId: job.jobId,
      planId: about.plan.planId,
      setupId: about.plan.setupId,
      outcome,
      ...(stoppedIn === undefined ? {} : { planOperationId: stoppedIn }),
      ...(passId === undefined ? {} : { passId }),
      ...(about.planHash === undefined ? {} : { planHash: about.planHash }),
      ...(about.order === undefined ? {} : { operations: [...about.order] }),
      ...(interruption === undefined ? {} : { interruption }),
      ...(finished.length === 0 ? {} : { finished }),
      ...(job.real ? { real: true as const } : {}),
    }
  }

  /** DF129 RC5: the interruption of the last job's record, its lines in the original program. */
  private interruptionOf(rec: RunJournal, reason: InterruptionReason, waiting: boolean) {
    const about = this.lastAbout
    return interruptionOf(rec, reason, {
      program: this.lastProgram?.lines ?? [],
      // DF225 U3: resume points by role (a resumed run's come from its origin's roles)
      lineRoles: this.lastProgram?.lineRoles,
      operationStarts:
        about !== undefined && 'operations' in about
          ? about.operations.map((o) => o.fromLine)
          : undefined,
      origin: about?.origin,
      waiting,
    })
  }

  /**
   * DF129 RC5 (Q171): "The machine lost power" after a run ended (stopped, failed, interrupted):
   * the record becomes `interrupted` / `machinePowerLost` with the operation start suggested, and
   * the open connection forgets that it is homed (GRBL on USB power cannot know). DF1652: nothing
   * the last run streamed counts as cut then, also when it ran to its end. Renderer only.
   * Doc: docs/modes/run-recovery.md#implementation-rc5
   */
  async markMachinePowerLost(): AsyncAppResult<void> {
    const where = `${WHERE}.markMachinePowerLost`
    const rec = this.record
    if (this.job !== undefined)
      return fail('run.state', 'not while a run is going', { where, data: { state: 'run' } })
    this.unconfirmZ()
    // the DRO menu while idle (no ended run to recover): only the position is lost
    // (an untraced job ran since: the power was not lost in the recorded run)
    if (rec === undefined || this.untracedSince || !rec.recorder.markPowerLost(this.now())) {
      if (this.conn?.state !== 'open') return this.notConnected()
      if (!this.untracedSince) this.forgetCuts()
      await this.forgetHoming()
      this.notify()
      return Ok(undefined)
    }
    this.forgetCuts()
    if (rec.journaled) this.saveJournal(rec.recorder.snapshot())
    const interruption = this.interruptionOf(rec.recorder.snapshot(), 'machinePowerLost', false)
    const about = this.lastAbout
    const last = this.lastRun?.jobId === rec.jobId ? this.lastRun : undefined
    if (last !== undefined) this.lastRun = { ...last, interruption }
    else if (about !== undefined && 'file' in about)
      this.lastRun = { jobId: rec.jobId, file: { ...about.file }, outcome: 'stopped', interruption }
    if (this.conn?.state === 'open') await this.forgetHoming()
    this.notify()
    return Ok(undefined)
  }

  /**
   * DF1652: the last run's operations count as cut no more (`powerLostRecord`), in its record, the
   * already-cut offer and the edges it cut, and in the journal; marks already made stay.
   */
  private forgetCuts(): void {
    const last = this.lastRun
    const jobId = this.record?.jobId ?? last?.jobId ?? this.opRecord?.jobId
    if (jobId === undefined) return
    const record = this.opRecord === undefined ? undefined : powerLostRecord(this.opRecord, jobId)
    if (last?.finished !== undefined) {
      const { finished: _f, ...rest } = last
      const { planId, setupId, planHash } = last
      const own =
        record !== undefined &&
        planId !== undefined &&
        setupId !== undefined &&
        record.key === recordKey({ plan: { planId, setupId }, planHash })
          ? record.operations
          : []
      const finished = last.finished.filter(
        (id) =>
          own.some((e) => e.id === id) && own.every((e) => e.id !== id || e.status === 'done'),
      )
      this.lastRun = { ...rest, ...(finished.length === 0 ? {} : { finished }) }
      if (this.cutEdges !== undefined) {
        const edges = this.cutEdges.edges.filter((c) => finished.includes(c.planOperationId))
        this.cutEdges = { ...this.cutEdges, edges }
      }
    }
    if (record === undefined) return
    this.opRecord = record
    const kept = recordOfPlan(
      this.ledgers[record.real === true ? 'serial' : 'virtual'],
      record.plan?.planId,
    )
    if (kept?.jobId === jobId) this.keepRecord(powerLostRecord(kept, jobId))
    const rec = this.record
    if (rec !== undefined) {
      const due = rec.recorder.setOperationRecord(record)
      if (due && rec.journaled) this.saveJournal(rec.recorder.snapshot())
    } else if (this.onDisk !== undefined)
      this.saveJournal({ ...this.onDisk.journal, operations: record })
  }

  /**
   * DF1688: marks taken back in Design (`MachineService.cutMarksCleared`): in the record of the
   * last run or of the one that runs, in what `putBack` would restore, and on disk, so a crash
   * after it does not bring them back.
   */
  cutMarksCleared(planOperationIds: readonly string[]): void {
    const ids = new Set(planOperationIds)
    const record = this.opRecord === undefined ? undefined : unmarkedRecord(this.opRecord, ids)
    const job = this.job
    const before = job?.before
    const was = before?.opRecord === undefined ? undefined : unmarkedRecord(before.opRecord, ids)
    const { serial } = this.ledgers
    const records = serial.records.map((r) => unmarkedRecord(r, ids))
    const kept = records.every((r, i) => r === serial.records[i])
    if (record === this.opRecord && was === before?.opRecord && kept) return
    if (!kept) this.setLedger('serial', { ...serial, records })
    this.opRecord = record
    // the live record of a job is made anew from this one at each update
    if (job?.record !== undefined && record !== undefined) job.record = record
    this.lastRun = withoutUnmarked(this.lastRun, record)
    if (job !== undefined && before !== undefined)
      job.before = {
        ...before,
        opRecord: was,
        lastRun: withoutUnmarked(before.lastRun, was),
        onDisk: unmarkedOnDisk(before.onDisk, ids),
      }
    if (before?.record !== undefined && was !== undefined)
      before.record.recorder.setOperationRecord(was)
    const rec = this.record
    const stands = job === undefined ? record : (this.standing(job) ?? record)
    if (stands !== undefined) rec?.recorder.setOperationRecord(stands)
    // what is on disk, not the recorder's: a dismissed run's journal is gone and stays so
    const disk = unmarkedOnDisk(this.onDisk, ids)
    if (disk !== undefined && disk !== this.onDisk) this.saveJournal(disk.journal)
    this.notify()
  }

  /** Q171: the host forgets that the machine is homed (the position is lost). */
  private async forgetHoming(): Promise<void> {
    const r = await this.request({
      type: 'machine',
      requestId: '',
      action: { kind: 'forgetHoming' },
    })
    if (r.isErr()) this.log.warn({ code: r.unwrapErr().code }, 'could not mark the position lost')
  }

  /**
   * DF129 RC6: the interrupted run found in the run journal at launch becomes the last run's record
   * (`lastRun.interruption` with `launch`) and its kept program the last program (the gCode panel),
   * unless a run already started or ended since. Doc: docs/modes/run-recovery.md#implementation-rc6
   */
  restoreLaunch(record: LaunchRecord): void {
    if (this.job !== undefined || this.lastRun !== undefined || this.record !== undefined) return
    if (record.lastRun !== undefined) this.lastRun = record.lastRun
    if (record.program !== undefined) this.lastProgram = record.program
    // DF172 TS3: the journal's setter reference, offered once connected to its machine
    if (record.toolSetter !== undefined && this.keptSetter === undefined)
      this.keptSetter = { kept: record.toolSetter.kept, machineKey: record.toolSetter.machineKey }
    // DF226 RO3: the record's statuses and stop lines (the operation it ran: interrupted)
    if (record.operations !== undefined) this.opRecord = record.operations
    if (record.journal !== undefined) {
      const { job } = record.journal
      const name = job.plan?.planName ?? (job.file === undefined ? SMALL_CUT : job.file.name)
      this.setLedger(
        'serial',
        withJournal(this.ledgers.serial, { jobId: job.jobId, name }, record.operations),
      )
    }
    if (
      record.operations !== undefined &&
      (record.journal === undefined || record.operations.real !== true)
    ) {
      const name = record.journal?.job.plan?.planName ?? ''
      // it cut last there: "Same" is chosen at first after a stop (`likelySamePiece`)
      if (record.operations.real !== true)
        this.ledgers.virtual = cutBy(
          this.ledgers.virtual,
          { jobId: record.operations.jobId, name },
          undefined,
        )
      this.keepRecord(record.operations)
    }
    if (record.journal !== undefined)
      this.onDisk = { journal: record.journal, lines: record.program?.lines }
    // DF1232: a record without a last run is of a run the operator stopped (or that failed)
    this.journalKept =
      (record.lastRun === undefined && record.operations !== undefined) || leftToResume(record)
    this.notify()
  }

  /**
   * DF129 RC5: "Dismiss" in the recovery panel: the interruption is forgotten (the record of a
   * file run with it) and the run journal removed. Renderer only.
   */
  dismissInterruption(): void {
    const last = this.lastRun
    if (last?.interruption === undefined) return
    if (last.file !== undefined) this.lastRun = undefined
    else {
      const { interruption: _gone, ...rest } = last
      this.lastRun = rest
    }
    this.opts.journal?.discard?.()
    this.onDisk = undefined
    this.journalKept = false
    this.notify()
  }

  /**
   * DF129 RC5: "Reconnect now" while auto-reconnect waits (the next attempt at once), and "Try
   * again" after it gave up, was stopped or is off: a new episode on the connection last opened.
   */
  reconnectNow(): AppResult<void> {
    if (this.conn !== undefined) return Ok(undefined)
    const r = this.reconnecting?.r
    if (r?.active === true) {
      r.now()
      return Ok(undefined)
    }
    if (this.reopen === undefined)
      return fail('run.state', 'no connection to reopen', { where: `${WHERE}.reconnectNow` })
    this.startReconnect(true)
    return Ok(undefined)
  }

  /**
   * DF84: the program of run job `jobId` as streamed, while kept (the current run, or the last
   * one until the next starts); `undefined` otherwise. Renderer only
   * (docs/modes/run.md#gcode-panel-df84).
   */
  program(jobId: string): RunProgram | undefined {
    return this.lastProgram?.jobId === jobId ? this.lastProgram : undefined
  }

  /**
   * DF129: the record of the current job, or of the last one until the next starts (a copy);
   * RC5's recovery panel reads it. Doc: docs/modes/run-recovery.md#what-dfyom-keeps
   */
  runRecord(): RunJournal | undefined {
    return this.record?.recorder.snapshot()
  }

  /** DF129: writes the record to the journal when `due` and the job is journaled. */
  private journal(due: boolean): void {
    const r = this.record
    if (due && r?.journaled === true) this.saveJournal(r.recorder.snapshot())
  }

  private saveJournal(journal: RunJournal): void {
    this.journalKept = leftToResume({ journal })
    this.onDisk = { ...this.onDisk, journal }
    this.opts.journal?.save(journal)
  }

  /** DF1232: a cut that did not finish can still be resumed, in this session or from the journal. */
  private cutToResume(): boolean {
    return (
      this.journalKept ||
      leftToResume({
        lastRun: this.lastRun,
        operations: this.opRecord,
        journal: this.record?.recorder.snapshot(),
      })
    )
  }

  /** DF129: the record's update for the current job `jobId`, if it is the recorded one. */
  private recorder(jobId: string | undefined): RunRecorder | undefined {
    return jobId !== undefined && this.record?.jobId === jobId ? this.record.recorder : undefined
  }

  /**
   * DF84: traces the job's program in slices, a macrotask each, while it is the current job; DF226
   * RO1: its timeline too, then its operations.
   */
  private traceSlices(job: Job): void {
    if (this.job !== job) return
    const traced = job.tracer.step(TRACE_SLICE)
    const timed = job.timer === undefined || job.timer.step(TRACE_SLICE)
    if (timed && job.ops === undefined && job.timer?.timeline !== undefined) {
      this.makeOps(job, job.timer.timeline)
    }
    if (traced && timed) return
    setTimeout(() => this.traceSlices(job), 0)
  }

  /**
   * DF226 RO1: the job's operations from its timeline, for the renderers' list too (RO2, with the
   * program); RO3: the operation record the job starts from them.
   */
  private makeOps(job: Job, timeline: Float64Array): void {
    job.ops = job.makeOps(timeline)
    job.timeline = timeline
    if (this.lastProgram?.jobId === job.jobId)
      this.lastProgram = { ...this.lastProgram, runOperations: job.ops }
    if (job.recordKey === undefined) return
    job.record = startRecord(
      this.opRecord,
      job.recordKey,
      job.jobId,
      job.ops,
      job.frame,
      job.about?.origin?.programHash,
      job.about !== undefined && 'cuts' in job.about && job.about.cuts !== undefined
        ? {
            ...job.about.cuts,
            plan: { planId: job.about.plan.planId, setupId: job.about.plan.setupId },
            real: job.serial,
          }
        : undefined,
    )
    // DF1234: a file's too, whose zero says nothing on the other kind of connection
    if (job.serial) job.record = { ...job.record, real: true }
    this.updateRecord(job)
  }

  /**
   * DF1692: whether the X/Y zero of the real machine was set elsewhere after the last cut: what that
   * run cut then counts only by the user's word (`cutsUnsure`), also once it is moved back.
   */
  private followIdleXY(h: HostStatus): void {
    if (this.conn?.target !== 'serial') return
    const { serial } = this.ledgers
    const seen = this.xySeen
    this.xySeen = h.workZero
    // (in a run that has cut, the run's own: `followXY`)
    if (this.job?.cuts === true || serial.last === undefined || serial.moved === true) return
    if (movedFrom(seen, h.workZero)) this.setLedger('serial', { ...serial, moved: true })
  }

  /** DF1692: whether the X/Y zero moved during the job. */
  private followXY(h: HostStatus): void {
    const { job } = this
    if (job === undefined || h.job?.jobId !== job.jobId) return
    // a feed move that may have started counts as cut
    const reached = Math.max(h.job.sent ?? 0, job.done)
    if (job.cuts !== true && (job.firstCut === undefined || reached < job.firstCut)) {
      job.zero = h.workZero
      job.zeroMoved = movedFrom(job.about?.cutZero, h.workZero)
      return
    }
    if (!movedFrom(job.zero, h.workZero)) return
    if (job.cuts === true) this.forgetPiece(job)
    if (job.zeroMoved) return
    job.zeroMoved = true
    if (job.record === undefined) return
    this.updateRecord(job)
    // on disk at once: nothing else tells after a crash
    if (job.cuts === true && this.opRecord !== undefined) this.keepRecord(this.opRecord)
  }

  /** DF226 RO3: the record from the job's executing line; a status change is journaled at once. */
  private updateRecord(job: Job): void {
    const timeline = job.timeline
    if (job.record === undefined || job.ops === undefined || timeline === undefined) return
    // DF1234: the zero it cuts at; one set at a wait counts once the job goes on
    const h = this.hostStatus
    if (h !== undefined && (job.record.workZero === undefined || h.job?.phase === 'streaming'))
      job.record = { ...job.record, workZero: h.workZero }
    job.record = zeroNoted(job, job.record)
    const record = liveRecord(job.record, this.recordJob(job, timeline), job.executing?.line)
    this.opRecord = record
    // DF1644: a crash before it cuts leaves the record before it
    const kept = this.standing(job) ?? record
    const due = this.recorder(job.jobId)?.setOperationRecord(kept) === true
    // DF1692: as long as it cut nothing, its plan's record is the one before it
    if (job.cuts === true) this.keepRecord(record, due)
    this.journal(due)
  }

  /** DF1692: what cut on the connection there is; without one: on the real machine. */
  cutLedger(): CutLedger {
    const target = this.conn?.target ?? 'serial'
    return this.ledgers[target]
  }

  /** DF1692: see `MachineService.finishedHere`. */
  finishedHere(): string | undefined {
    return this.doneHere
  }

  /** DF1692: see `MachineService.newPiece`. */
  newPiece(): void {
    const target = this.conn?.target
    if (target === undefined || this.job !== undefined) return
    const journal = this.onDisk?.journal.job.jobId ?? this.record?.jobId
    this.setLedger(target, newPieceLedger(target === 'serial' ? journal : undefined))
  }

  private setLedger(target: TargetKind, ledger: CutLedger): void {
    if (ledger === this.ledgers[target]) return
    this.ledgers[target] = ledger
    if (target === 'serial') this.opts.cutLedger?.save(ledger)
  }

  /** DF1692: `record`, a plan's, in the ledger; written with `write` (a status changed). */
  private keepRecord(record: OperationRecord, write = true): void {
    if (record.plan === undefined) return
    const target = record.real === true ? 'serial' : 'virtual'
    const ledger = withRecord(this.ledgers[target], record)
    if (write) this.setLedger(target, ledger)
    else this.ledgers[target] = ledger
  }

  /**
   * DF1692: `job` cut (or may have, when the link was lost): it is what cut last. Its own plan's
   * record is replaced by its own as that is updated (`keepRecord`).
   */
  private tellCut(job: Job): void {
    const { about } = job
    if (job.laserTest || airPassOf(about) !== undefined) return
    const target = job.serial ? 'serial' : 'virtual'
    const run =
      about !== undefined && 'planHash' in about && about.planHash !== undefined
        ? {
            setupId: about.plan.setupId,
            hash: about.planHash,
            zero: [job.zero[0], job.zero[1]] as const,
            homed: this.hostStatus?.homed === true,
          }
        : undefined
    this.setLedger(
      target,
      cutBy(this.ledgers[target], { jobId: job.jobId, name: jobName(about) }, run),
    )
  }

  /** DF1692: the zero moved while `job` cuts: its cuts are not all where the plan has them. */
  private forgetPiece(job: Job): void {
    const target = job.serial ? 'serial' : 'virtual'
    if (this.ledgers[target].piece !== undefined)
      this.setLedger(target, pieceUnknown(this.ledgers[target]))
  }

  /** DF1644: the operation record that stands while `job` has cut nothing (`standingRecord`). */
  private standing(job: Job): OperationRecord | undefined {
    if (job.cuts === true || job.before === undefined) return undefined
    return standingRecord(
      job.before.opRecord,
      { jobId: job.jobId, key: job.recordKey, real: job.serial },
      job.before.lastRun?.interruption?.reason === 'machinePowerLost',
    )
  }

  /** DF1644: whether the controller has got a line of the job that may cut. */
  private followCuts(job: Job, sent = 0): void {
    if (job.cuts === true || job.firstCut === undefined) return
    if (Math.max(sent, job.done) < job.firstCut) return
    job.cuts = true
    this.tellCut(job)
    this.updateRecord(job)
    if (job.record !== undefined && this.opRecord !== undefined) this.keepRecord(this.opRecord)
  }

  /**
   * DF1644: a run that ended before it cut leaves the last run as it was, in memory and on disk.
   * Doc: docs/modes/run-operations.md#a-run-that-cut-nothing-df1644
   */
  private putBack(job: Job, before: LastCut): void {
    this.lastRun = before.lastRun
    this.lastAbout = before.lastAbout
    this.lastProgram = before.lastProgram
    this.opRecord = before.opRecord
    const journaled = this.record?.jobId === job.jobId && this.record.journaled
    this.record = before.record
    // a power loss from now on is not the last run's
    this.untracedSince = true
    const setter = this.keptSetter
    if (setter !== undefined && before.record?.recorder.machineKey === setter.machineKey)
      before.record.recorder.setToolSetter(setter.kept)
    const { onDisk } = before
    // nothing was there: this run's own journal stays, with the record before it
    if (!journaled || onDisk === undefined) return
    // the program first: the journal's hash must find it
    if (onDisk.lines !== undefined) this.opts.journal?.saveProgram?.(onDisk.lines)
    this.onDisk = onDisk
    const { toolSetter: _old, ...journal } = onDisk.journal
    const kept = setter?.machineKey === journal.machine.machineKey ? setter.kept : undefined
    this.saveJournal(kept === undefined ? journal : { ...journal, toolSetter: { ...kept } })
  }

  private recordJob(job: Job, timeline: Float64Array) {
    return { jobId: job.jobId, ops: job.ops ?? [], frame: job.frame, timeline }
  }

  /**
   * DF226 RO3: the record when job `job` ends: done, or the operation it was in stopped (or
   * completed (stopped), or skipped) with its stop line, by whom; written to the journal. A job
   * whose operations were not made yet (a stop in its first moments) makes them now.
   */
  private endOperations(job: Job, r: AppResult<RunSummary>): void {
    if (job.recordKey === undefined) return
    if (job.ops === undefined) {
      const timer = job.timer
      if (timer !== undefined) timer.step(Number.MAX_SAFE_INTEGER)
      this.makeOps(job, timer?.timeline ?? new Float64Array(job.lineCount))
    }
    const timeline = job.timeline
    if (job.record === undefined || job.ops === undefined || timeline === undefined) return
    const rec = this.recorder(job.jobId)
    const interrupted = rec?.state === 'interrupted'
    const code = r.isOk() ? undefined : r.unwrapErr().code
    const outcome = r.isOk() ? 'done' : code === 'op.aborted' ? 'stopped' : 'failed'
    const by: RecordEnd['by'] = interrupted
      ? 'interruption'
      : outcome === 'stopped'
        ? 'user'
        : 'failure'
    const record = this.standing(job) ?? {
      ...endRecord(zeroNoted(job, job.record), this.recordJob(job, timeline), {
        outcome,
        by,
        executing: job.executing?.line,
        acknowledged: Math.max(job.done, rec?.snapshot().progress.acknowledged ?? 0),
        atToolChange: job.atToolChange,
      }),
      endedAt: new Date(this.now()).toISOString(),
    }
    this.opRecord = record
    if (job.cuts === true) this.keepRecord(record)
    if (rec?.setOperationRecord(record) === true && this.record?.journaled === true)
      this.saveJournal(rec.snapshot())
  }

  /**
   * DF226 RO1: a new job's timeline (timed with the controller's `$$`, from the machine position
   * and G54 at its start) and how its operations are made: a plan's from the line map, a file's
   * from its text, a run without either (quick and calibration cuts) one operation.
   */
  private jobOperations(
    program: SenderProgram,
    about: JobAbout | FileJobAbout | undefined,
  ): Pick<Job, 'timer' | 'makeOps' | 'streamingSeconds'> {
    const timing = timingOf(this.conn?.settings, this.controllerBuild?.options)
    const h = this.hostStatus
    const frame = h === undefined ? {} : { frame: { mpos: h.mpos, workZero: h.workZero } }
    return {
      timer:
        timing === undefined ? undefined : new ProgramTimer(program.lines, { ...timing, ...frame }),
      streamingSeconds: 0,
      makeOps: (timeline) => {
        if (about === undefined) return wholeProgram(program.lines, timeline)
        if (!('file' in about))
          return programOperations(
            program.lines,
            {
              lineOps: program.lineOps,
              toolChanges: program.toolChanges,
              sections: program.sections,
              operations: about.operations,
              linePasses: program.linePasses,
              passes: program.passes,
            },
            timeline,
          )
        const ops = programOperations(program.lines, null, timeline)
        // DF226 RO3: a file started at a line: its operations as the whole file's (the record's)
        const resumed = about.origin?.resumed
        return resumed === undefined ? ops : inOriginFile(ops, resumed)
      },
    }
  }

  /**
   * DF226 RO1: the current operation and the time left for the status, once the operations are
   * known (docs/modes/run-operations.md#agent-api).
   */
  private operationNow(job: Job): Pick<NonNullable<RunStatus['job']>, 'operation' | 'secondsLeft'> {
    const timeline = job.timer?.timeline
    if (job.ops === undefined || timeline === undefined) return {}
    const line = job.executing?.line
    const done = line === undefined ? 0 : (timeline[line - 1] ?? 0)
    const pace = runPace(job.streamingSeconds, done)
    const now = currentOperation(job.ops, timeline, line, pace)
    // DF248: the operation and the copy or feature above the pass
    const levels = runLevels(job.ops, timeline, line, {
      lineOps: job.lineOps,
      copies: job.copies,
      features: job.about !== undefined && 'features' in job.about ? job.about.features : undefined,
      pace,
    })
    const round = <L extends { progress: number; secondsLeft: number }>(l: L): L => ({
      ...l,
      progress: Math.round(l.progress * 1000) / 1000,
      secondsLeft: Math.round(l.secondsLeft),
    })
    const shown = {
      ...(levels.operation === undefined ? {} : { operation: round(levels.operation) }),
      ...(levels.feature === undefined ? {} : { feature: round(levels.feature) }),
    }
    return {
      secondsLeft: Math.round(now.secondsLeft),
      ...(now.operation === undefined
        ? {}
        : {
            operation: {
              ...round(now.operation),
              ...(Object.keys(shown).length === 0 ? {} : { levels: shown }),
            },
          }),
    }
  }

  /** DF226 RO1: adds the controller time since the last status to the job's streaming seconds. */
  private clockStreaming(job: Job, h: HostStatus): void {
    const j = h.job
    if (j?.jobId !== job.jobId) return
    const last = job.clock
    if (last?.phase === 'streaming' && j.phase === 'streaming')
      job.streamingSeconds += Math.max(0, j.elapsedSeconds - last.elapsed)
    job.clock = { phase: j.phase, elapsed: j.elapsedSeconds }
  }

  /** DF84: the executing line from a host status of the job (docs/modes/run.md#gcode-panel-df84). */
  private estimate(job: Job, h: HostStatus): void {
    const j = h.job
    if (j?.jobId !== job.jobId || j.sent === undefined || j.ackedAtReport === undefined) return
    const e = estimateExecuting(job.tracer.trace, {
      acknowledged: j.ackedAtReport,
      sent: j.sent,
      blocksFree: h.buffer?.blocks,
      capacity: this.plannerCapacity,
      position: h.wpos,
      previous: job.position,
      floor: job.executing?.block,
    })
    job.position = h.wpos
    if (e === undefined) return
    const before = job.executing
    job.executing = {
      line: Math.max(e.line, before?.line ?? 0),
      block: Math.max(e.block, before?.block ?? -1),
    }
  }

  /** DF129: how job `jobId` ended, into its record; the journal's last write; awake no longer. */
  private recordEnd(jobId: string, r: AppResult<RunSummary>): void {
    const rec = this.recorder(jobId)
    if (rec === undefined) return
    const due = rec.end(
      r.isOk() ? { ok: true } : { ok: false, code: r.unwrapErr().code },
      this.now(),
    )
    if (this.record?.journaled === true) {
      this.journal(due)
      this.awake(false)
    }
  }

  onStatus(listener: (s: RunStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async connect(target: ConnectTarget, profile?: ConnectProfile): AsyncAppResult<ConnectedInfo> {
    if (this.conn !== undefined)
      return fail('run.busy', 'a machine connection is already open', { where: `${WHERE}.connect` })
    // the user's own connect ends auto-reconnect and its state (DF129 RC4)
    this.cancelReconnect()
    // `profile` was read now: what waited is in it
    if (profile?.libraryMachineId !== undefined) this.edits.delete(profile.libraryMachineId)
    return this.whileActing(async () => {
      const r = await this.open(target, profile)
      if (r.isOk()) this.reopen = { target, profile, usb: this.connUsb() }
      return r
    })
  }

  /** Opens `target` (a connect, the user's or auto-reconnect's). */
  private async open(
    target: ConnectTarget,
    profile: ConnectProfile | undefined,
    auto = false,
  ): AsyncAppResult<ConnectedInfo> {
    const machineKey = target.machineKey
    if (this.conn !== undefined)
      return fail('run.busy', 'a machine connection is already open', { where: `${WHERE}.connect` })
    // DF1675: nobody confirmed anything on this connection
    this.zConfirmed = undefined
    this.doneHere = undefined
    // the kind is known from the start, so a connection lost while opening is reported too
    this.conn = {
      state: 'connecting',
      machineKey,
      target: target.kind,
      libraryMachineId: profile?.libraryMachineId,
    }
    this.setterSeen = false
    this.zeroLevelSent = false
    this.zeroToolSeen = false
    this.heads.drop()
    this.dropLimits()
    if (!auto) this.lost = undefined
    this.plannerCapacity = PLANNER_BLOCKS
    // a real controller always runs at 1× (docs/modes/run-machine.md#amendments-to-run-v01md)
    this.timeScale = target.kind === 'virtual' ? target.timeScale : 1
    this.notify()
    const host = this.spawn()
    const ready = await host.ready
    if (ready.isErr()) return this.connectFailed(ready.unwrapErr())
    const scatter = this.opts.virtualHomingScatter
    const scattered: ConnectTarget =
      target.kind === 'virtual' && scatter !== undefined && target.homingScatter === undefined
        ? { ...target, homingScatter: { x: scatter, y: scatter, z: scatter } }
        : target
    const build = this.opts.virtualBuild
    const withScatter: ConnectTarget =
      scattered.kind === 'virtual' && build !== undefined && scattered.build === undefined
        ? { ...scattered, build }
        : scattered
    // DF167: a virtual machine keeps its G54 over connections, as GRBL's EEPROM does
    const kept = target.kind === 'virtual' ? this.virtualG54.get(machineKey) : undefined
    const sent: ConnectTarget =
      withScatter.kind === 'virtual' &&
      kept !== undefined &&
      withScatter.workZero === undefined &&
      withScatter.prepare === undefined
        ? { ...withScatter, workZero: kept }
        : withScatter
    // DF227 SM4b: the remembered quality preset, laid from the start (no re-grid after connect)
    const preset = this.opts.simPreset?.()
    // DF227 SM8: practice errors from a new seed each simulation
    const practice =
      this.opts.simPractice?.() === true
        ? { seed: Math.floor(Math.random() * 0x100000000) }
        : undefined
    const laid: ConnectTarget =
      sent.kind === 'virtual' &&
      sent.simulation !== undefined &&
      (preset !== undefined || practice !== undefined)
        ? {
            ...sent,
            simulation: {
              ...sent.simulation,
              ...(preset === undefined
                ? {}
                : { preset, cell: simulationCell(sent.simulation.stock, preset) }),
              ...(practice === undefined || sent.simulation.practice !== undefined
                ? {}
                : { practice }),
            },
          }
        : sent
    const r = await this.request({ type: 'connect', requestId: '', target: laid })
    const info = r.andThen((v) => parseWith(ControllerInfoSchema, v, `${WHERE}.connect`))
    if (info.isErr()) return this.connectFailed(info.unwrapErr())
    const connected = info.unwrap()
    // DF174: the build's planner size until a report's `Bf` says more
    if (connected.build?.blocks !== undefined) this.plannerCapacity = connected.build.blocks
    const usb =
      connected.target === 'serial' ? await this.usbIdentity(connected.port?.path) : undefined
    // DF1536: the port is this app's now; another copy may have changed the tool until then
    if (connected.target === 'serial' && this.opts.spindleTool !== undefined)
      this.spindles.serial = await this.opts.spindleTool.recall()
    // DF1680: nothing moves until the limits an interrupted calibration left off are looked at
    this.limitsBusy = 'connecting'
    const epoch = this.limitsEpoch
    this.conn = {
      state: 'open',
      machineKey,
      target: connected.target,
      ...(connected.port === undefined ? {} : { port: connected.port }),
      ...(usb === undefined ? {} : { usb }),
      settings: connected.settings,
      controller: {
        version: connected.version,
        ...(connected.label === undefined ? {} : { label: connected.label }),
        ...(connected.build === undefined ? {} : { options: connected.build }),
      },
      ...(profile?.spindleMinSpeed === undefined
        ? {}
        : { spindleMinSpeed: profile.spindleMinSpeed }),
      ...(profile?.machine === undefined ? {} : { machine: profile.machine }),
      ...(profile?.libraryMachineId === undefined
        ? {}
        : { libraryMachineId: profile.libraryMachineId }),
    }
    await this.sendZeroLevel(sent.kind === 'virtual' && sent.workZero !== kept)
    this.laser = runLaser(profile?.machine)
    // v0.5 RV7: the work area goes to the host with every open (auto-reconnect included)
    if (profile?.workArea !== undefined) await this.sendWorkArea(profile.workArea)
    const headRestored = await this.applyHeadRestore()
    // what the controller has now: the settings check and the library's snapshot go by it
    const settings = this.controllerSettings ?? connected.settings
    this.limitsBefore = {
      librarySoftLimits: profile?.machine?.softLimits,
      lastSettings: profile?.lastSettings,
    }
    await this.applyPendingRestore(settings, epoch)
    // else another connection's by now
    if (epoch === this.limitsEpoch) this.limitsBusy = undefined
    // auto-reconnect kept the lost warning while trying (the user's connect cleared it at once)
    if (auto) this.lost = undefined
    this.log.info({ target: connected.target, version: connected.version }, 'connected')
    this.notify()
    return Ok({
      ...connected,
      settings: { ...settings },
      ...(headRestored === undefined ? {} : { headRestored }),
    })
  }

  // ── The spindle's settings after a laser run, DF234 LZ3 (docs/modes/run-laser.md#the-restore) ──

  /** The connected machine's laser (status field). */
  private laserHead(): Pick<RunStatus, 'laser'> {
    const l = this.laser
    if (l === undefined) return {}
    const { name, powerCheck, offset } = l
    return { laser: { name, powerCheck, ...(offset === undefined ? {} : { offset }) } }
  }

  /** The open connection's machine, as the records name it. */
  private headMachine(): HeadMachine | undefined {
    const c = this.conn
    if (c?.state !== 'open' || c.target === undefined) return undefined
    return {
      target: c.target,
      machineKey: c.machineKey,
      ...(c.libraryMachineId === undefined ? {} : { libraryMachineId: c.libraryMachineId }),
    }
  }

  /** At a connect: the machine's record written back, read back and forgotten; the lines written. */
  private async applyHeadRestore(): Promise<string[] | undefined> {
    const machine = this.headMachine()
    const settings = this.controllerSettings
    if (machine === undefined || settings === undefined) return undefined
    if ((await this.heads.connected(machine, settings)) !== 'auto') return undefined
    const r = await this.writeHeadBack()
    return r.isOk() ? this.hostStatus?.headRestored : undefined
  }

  /** The record's values through the host; kept and offered when they are not confirmed. */
  private async writeHeadBack(): AsyncAppResult<void> {
    this.unconfirmZ()
    const pending = this.heads.pending
    if (pending === undefined) return Ok(undefined)
    const r = await this.request({
      type: 'machine',
      requestId: '',
      action: { kind: 'restoreHead', settings: pending.settings },
    })
    if (r.isErr() && this.heads.pending === pending) {
      this.heads.failed()
      this.log.warn({ err: r.unwrapErr().toJSON() }, 'spindle settings not restored; kept')
      this.notify()
    }
    return r.map(() => undefined)
  }

  async headRestore(restore: boolean): AsyncAppResult<void> {
    this.unconfirmZ()
    if (this.conn?.state !== 'open') return this.notConnected()
    if (this.heads.offer === undefined)
      return fail('run.state', 'no laser run left settings to restore', {
        where: `${WHERE}.headRestore`,
      })
    const r = restore ? await this.writeHeadBack() : Ok(undefined)
    if (!restore) this.heads.forget()
    this.notify()
    return r
  }

  /** Before a head change to the laser: the record, durable, and the tick (asked before it). */
  private async recordHead(job: Job, powerOff: boolean): AsyncAppResult<HeadSettings | undefined> {
    if (job.headTo !== 'laser') return Ok(undefined)
    if (!powerOff && this.laser?.powerCheck !== false) {
      const message = "switch the spindle's supply off and tick it first"
      return fail('run.state', message, {
        where: `${WHERE}.controlJob`,
        issues: [{ path: ['powerOff'], rule: 'powerOff', message }],
      })
    }
    const machine = this.headMachine()
    if (machine === undefined) return this.notConnected()
    return this.heads.record(machine, this.controllerSettings)
  }

  /**
   * DF221: a calibration that could not write `$20`/`$21` back (lost connection, crash) left a
   * record; this connect to the same controller writes them back. Any other record is offered in the
   * status (`pendingRestore`). Doc: docs/modes/run.md#limits-left-off-df1680
   */
  private async applyPendingRestore(
    settings: Readonly<Record<string, number>>,
    epoch: number,
  ): Promise<void> {
    if (epoch !== this.limitsEpoch) return
    const machine = this.limitsMachine()
    if (machine === undefined || this.conn?.target !== 'serial') return
    await this.limits.connected(machine, settings, this.limitsBefore)
    if (epoch === this.limitsEpoch && this.limits.auto) await this.retryLimits()
  }

  private limitsMachine(): LimitsMachine | undefined {
    const c = this.conn
    if (c?.state !== 'open') return undefined
    return {
      machineKey: c.machineKey,
      libraryMachineId: c.libraryMachineId,
      serialNumber: c.usb?.serialNumber,
    }
  }

  /** The pending values through the host; the record goes once they are written. */
  private async writeLimits(): AsyncAppResult<unknown> {
    const pending = this.limits.pending
    if (pending === undefined) return Ok(undefined)
    const { settings, lines } = pending
    const epoch = this.limitsEpoch
    const r = await this.request({
      type: 'machine',
      requestId: '',
      action: { kind: 'restoreSettings', settings },
    })
    // another connection's by now: the record stays for this controller
    if (epoch !== this.limitsEpoch) return r
    if (r.isOk()) this.setLimits(settings)
    // kept by the user meanwhile
    if (this.limits.pending?.at !== pending.at) return r
    if (r.isErr()) {
      if (this.limits.failed(refusedForGood(r.unwrapErr())))
        this.log.warn({ err: r.unwrapErr().toJSON(), lines }, 'limits not written back')
      return r
    }
    await this.limits.written()
    this.log.info({ lines }, 'settings restored after a calibration')
    this.notify()
    return r
  }

  /** DF1680: writes this controller's limits back, again every second until it takes them. */
  private async retryLimits(): Promise<void> {
    this.cancelLimits?.()
    this.cancelLimits = undefined
    const epoch = this.limitsEpoch
    await this.writeLimits()
    if (epoch !== this.limitsEpoch) return
    if (this.conn?.state !== 'open' || !this.limits.auto) return this.notify()
    this.cancelLimits = this.reconnectTimers.setTimeout(
      () => void this.retryLimits(),
      LIMITS_RETRY_MS,
    )
  }

  /** A calibration has a real controller's limits off now. */
  private calibratingReal(): boolean {
    return this.limitsBusy === 'calibrating' && this.conn?.target === 'serial'
  }

  /** `$20`/`$21` as this connection's `$$` has them from now on. */
  private setLimits(values: Partial<Record<'20' | '21', number>>): void {
    const conn = this.conn
    if (conn?.state !== 'open') return
    const settings = { ...conn.settings }
    for (const [k, v] of Object.entries(values)) if (v !== undefined) settings[k] = v
    this.conn = { ...conn, settings }
  }

  /** The connection is gone: the record stays for the next one. */
  private dropLimits(): void {
    this.cancelLimits?.()
    this.cancelLimits = undefined
    this.limits.drop()
    this.limitsEpoch++
    this.limitsBusy = undefined
  }

  /** DF1680: the user keeps the controller as it is (another machine, or limits off on purpose). */
  async keepLimits(): AsyncAppResult<void> {
    const machine = this.limitsMachine()
    if (machine === undefined) return this.notConnected()
    this.cancelLimits?.()
    this.cancelLimits = undefined
    const epoch = this.limitsEpoch
    await this.limits.keep(machine.machineKey)
    // another record may name limits that are off here too
    await this.applyPendingRestore(this.conn?.settings ?? {}, epoch)
    this.notify()
    return Ok(undefined)
  }

  /** DF1680: why nothing may move or start now, about the limits. */
  private limitsGate(): AppResult<void> {
    if (this.limitsBusy !== undefined)
      return fail(
        'run.busy',
        this.limitsBusy === 'calibrating'
          ? 'the work area calibration is running'
          : 'the connection is still opening',
        { where: WHERE },
      )
    const pending = this.limits.pending
    if (pending === undefined) return Ok(undefined)
    const message = `a work area calibration left soft and hard limits off (${pending.lines.join(' ')} not written back): restore or keep them in Run, Connection`
    return fail('run.state', message, {
      where: WHERE,
      issues: [{ path: [], rule: 'limitsPending', message }],
    })
  }

  /**
   * DF221: Work area calibration: the original values are durable before the host turns `$20`/`$21`
   * off (refused otherwise), and forgotten once the host wrote them back.
   */
  private async calibrate(action: MachineAction & { kind: 'workAreaCalibrate' }) {
    const conn = this.conn
    const machine = this.limitsMachine()
    if (conn === undefined || machine === undefined) return this.notConnected()
    this.limitsBusy = 'calibrating'
    const epoch = this.limitsEpoch
    try {
      const recorded = await this.limits.record(
        machine,
        conn.settings ?? {},
        conn.target === 'serial',
      )
      if (recorded.isErr())
        return Err(recorded.unwrapErr().withContext(`${WHERE}.workAreaCalibrate`))
      const record = recorded.unwrap()
      if (epoch !== this.limitsEpoch) {
        // the connection it was for is gone: nothing was written
        if (conn.target === 'serial') await this.limits.forget(record)
        return Err(connectionLost())
      }
      const r = await this.request({ type: 'machine', requestId: '', action })
      const restored = r.isOk() || seekErrorFlags(r.unwrapErr()).restored
      const ran = r.isOk() || seekRan(r.unwrapErr()) || !r.unwrapErr().code.startsWith('run.')
      const open = epoch === this.limitsEpoch
      // the host refused it before the seek: nothing was written
      if (restored || (open && !ran)) {
        if (conn.target === 'serial') await this.limits.forget(record)
      } else if (open) {
        this.setLimits({ '20': 0, '21': 0 })
        this.limits.left(record, conn.target === 'serial')
        void this.retryLimits()
        this.notify()
      }
      return r
    } finally {
      if (epoch === this.limitsEpoch) this.limitsBusy = undefined
    }
  }

  /** DF129 RC4: the open connection's USB identity (a method: narrowing does not see `open`). */
  private connUsb(): UsbIdentity | undefined {
    return this.conn?.usb
  }

  /** DF129 RC4: the USB identity the OS reports for `path` (undefined: none or no list). */
  private async usbIdentity(path: string | undefined): Promise<UsbIdentity | undefined> {
    if (path === undefined) return undefined
    const listed = await this.request({ type: 'listPorts', requestId: '' })
    const ports = listed.andThen((v) => parseWith(PortListSchema, v, `${WHERE}.connect`))
    const p = ports.isOk() ? ports.unwrap().find((x) => x.path === path) : undefined
    if (p === undefined || (p.serialNumber ?? p.vendorId ?? p.productId) === undefined)
      return undefined
    return {
      ...(p.serialNumber === undefined ? {} : { serialNumber: p.serialNumber }),
      ...(p.vendorId === undefined ? {} : { vendorId: p.vendorId }),
      ...(p.productId === undefined ? {} : { productId: p.productId }),
    }
  }

  async listPorts(): AsyncAppResult<SerialPortInfo[]> {
    const host = this.spawn()
    const ready = await host.ready
    if (ready.isErr()) return Err(ready.unwrapErr().withContext(`${WHERE}.listPorts`))
    const r = await this.request({ type: 'listPorts', requestId: '' })
    return r.andThen((v) => parseWith(PortListSchema, v, `${WHERE}.listPorts`))
  }

  async disconnect(): AsyncAppResult<void> {
    // the user's own disconnect ends auto-reconnect and its state (DF129 RC4)
    this.cancelReconnect()
    this.halts++
    const host = this.host
    if (host === undefined || this.conn === undefined) return Ok(undefined)
    // DF1731: a start still being checked is stopped; a run that streams refuses this
    const starting = this.starting
    if (starting !== undefined) {
      await this.controlJob(starting.jobId, 'stop')
      await starting.over
      // lost meanwhile: nothing left to close
      if ((this.conn as unknown) === undefined) return Ok(undefined)
    }
    if (this.job !== undefined)
      return fail('run.busy', `job ${this.job.jobId} is running`, { where: `${WHERE}.disconnect` })
    host.expectExit = true
    if (this.conn.target === 'virtual' && this.hostStatus !== undefined)
      this.virtualG54.set(this.conn.machineKey, [...this.hostStatus.workZero] as unknown as Vec3)
    const sent = await this.request({ type: 'disconnect', requestId: '' })
    // the host may exit before its reply is read: gone is disconnected too
    const r = sent.isErr() && sent.unwrapErr().code === 'machine.connection' ? Ok(undefined) : sent
    this.conn = undefined
    this.heads.drop()
    this.dropLimits()
    this.hostStatus = undefined
    this.step = undefined
    host.handle.terminate()
    this.log.info('disconnected')
    this.notify()
    return r.map(() => undefined)
  }

  machine(action: MachineAction): AsyncAppResult<unknown> {
    return this.whileActing(() => this.act(action))
  }

  stopsAsked = 0

  /** DF1731: what ended a start besides `stopsAsked`: an alarm, a reset, a connection gone. */
  private halts = 0
  /** … and the jog cancels in `stopsAsked` that only ended a held jog. */
  private releases = 0

  get startStops(): number {
    return this.stopsAsked - this.releases + this.halts
  }

  jogsLost = 0

  private async act(action: MachineAction): AsyncAppResult<unknown> {
    if (action.kind === 'jogCancel' || action.kind === 'feedHold' || action.kind === 'reset')
      this.stopsAsked++
    if (action.kind === 'jogCancel' && action.release === true) this.releases++
    // DF1675: before it is sent, whether or not the values come out the same
    if (!keptByAction(action)) this.unconfirmZ()
    if (this.conn?.state !== 'open') return this.notConnected()
    // the emergency paths and overrides (real-time bytes) always pass; anything else waits while
    // a job checks its program
    const passes =
      action.kind === 'reset' ||
      action.kind === 'jogCancel' ||
      action.kind === 'override' ||
      action.kind === 'overrideTo' ||
      action.kind === 'feedHold' ||
      action.kind === 'cycleStart' ||
      action.kind === 'workArea'
    // v0.5 RV7: a reconnect after a loss sends the latest work area
    if (action.kind === 'workArea' && this.reopen !== undefined) {
      const { workArea: _old, ...rest } = this.reopen.profile ?? {}
      this.reopen = {
        ...this.reopen,
        profile: action.area === undefined ? rest : { ...rest, workArea: action.area },
      }
    }
    if (this.reserved !== undefined && !passes)
      return fail('run.busy', `job ${this.reserved} is starting`, {
        where: `${WHERE}.machine`,
        data: { jobId: this.reserved },
      })
    // DF1230: the head is not known to be the spindle until its settings are back
    if (action.kind === 'laserMove' && this.heads.pending !== undefined) return this.headPending()
    if (moves(action)) {
      const gate = this.limitsGate()
      if (gate.isErr()) return Err(gate.unwrapErr())
    }
    if (action.kind === 'workAreaCalibrate') return this.calibrate(action)
    if (action.kind === 'probeSetter') return this.probeSetter(action)
    if (action.kind === 'writeSettings') return this.writeSettings(action)
    if (action.kind === 'restoreSettings') return this.writeLimits()
    const r = await this.request({ type: 'machine', requestId: '', action })
    if (r.isErr() && isJogUnconfirmed(r.unwrapErr())) this.jogsLost++
    return r
  }

  /**
   * DF233: the host writes and reads `$$` back; the read-back becomes this connection's settings
   * (the settings check, a run's checks; docs/modes/run-grbl-settings.md#the-write).
   */
  private async writeSettings(
    action: Extract<MachineAction, { kind: 'writeSettings' }>,
  ): AsyncAppResult<SettingsWriteOutcome> {
    const where = `${WHERE}.writeSettings`
    const epoch = this.limitsEpoch
    const r = await this.request({ type: 'machine', requestId: '', action })
    const outcome = r.andThen((v) => parseWith(SettingsWriteOutcomeSchema, v, where))
    if (outcome.isOk()) {
      const settings = outcome.unwrap().settings
      if (settings !== undefined && this.conn?.state === 'open')
        this.conn = { ...this.conn, settings: { ...settings } }
      if (settings !== undefined) this.heads.readBack(settings)
      if (settings !== undefined && epoch === this.limitsEpoch) await this.limits.readBack(settings)
    }
    return outcome
  }

  /**
   * DF172 TS3: `restore` hands the kept setter reference to the host (refused when none is
   * offered: `noKeptSetter`); `clear` also forgets the kept one.
   */
  private async probeSetter(
    action: Extract<MachineAction, { kind: 'probeSetter' }>,
  ): AsyncAppResult<unknown> {
    let sent = action
    if (action.step === 'restore') {
      const h = this.hostStatus
      const offer = h === undefined ? {} : this.keptOffer(this.conn?.machineKey ?? '', h)
      if (offer.keptToolSetter === undefined)
        return fail('run.state', 'no kept setter reference to use', {
          where: `${WHERE}.probeSetter`,
          issues: [{ path: ['step'], rule: 'noKeptSetter', message: 'nothing kept' }],
        })
      sent = { ...action, kept: offer.keptToolSetter }
    }
    const r = await this.request({ type: 'machine', requestId: '', action: sent })
    if (r.isOk() && action.step === 'clear') {
      this.keptSetter = undefined
      this.recordSetter()
      this.notify()
    }
    return r
  }

  reserve(jobId: string): AppResult<void> {
    if (this.conn?.state !== 'open') return this.notConnected()
    const holder = this.job?.jobId ?? this.reserved
    if (holder !== undefined && holder !== jobId)
      return fail('run.busy', `job ${holder} is running`, { where: `${WHERE}.reserve` })
    this.reserved = jobId
    return Ok(undefined)
  }

  release(jobId: string): void {
    if (this.reserved === jobId) this.reserved = undefined
    this.takeEdits()
  }

  /** DF1731: the host waits with a checked program: an answer always, or it waits for good. */
  private async answerReady(jobId: string): Promise<void> {
    const job = this.job?.jobId === jobId ? this.job : undefined
    const go = job !== undefined && (await job.listener.go())
    await this.request({ type: 'jobGo', requestId: '', jobId, go: go && this.job === job })
  }

  /** DF1731: the start the host has not answered yet. */
  private starting: { readonly jobId: string; readonly over: Promise<unknown> } | undefined

  async startJob(...args: Parameters<MachineClient['startNow']>): AsyncAppResult<RunningJob> {
    const answered = this.startNow(...args)
    const starting = { jobId: args[0], over: answered.then(() => undefined) }
    this.starting = starting
    const r = await answered
    if (this.starting === starting) this.starting = undefined
    return r
  }

  private async startNow(
    jobId: string,
    program: SenderProgram,
    listener: JobListener,
    expect: {
      readonly workZero: Vec3
      readonly machineKey: string
      readonly laserSafety?: boolean
      readonly laserTest?: LaserJobKind
    },
    about?: JobAbout | FileJobAbout,
  ): AsyncAppResult<RunningJob> {
    if (this.conn?.state !== 'open' || this.conn.target === undefined) return this.notConnected()
    if (this.job !== undefined || (this.reserved !== undefined && this.reserved !== jobId))
      return fail('run.busy', `job ${this.job?.jobId ?? this.reserved} is running`, {
        where: `${WHERE}.startJob`,
      })
    if (this.heads.pending !== undefined) return this.headPending()
    const limits = this.limitsGate()
    if (limits.isErr()) return Err(limits.unwrapErr())
    // DF1675: also when the start is refused after this
    const fires = expect.laserSafety === true || expect.laserTest !== undefined
    if (this.zConfirmed !== undefined && !keptByJob(this.zConfirmed, about, fires))
      this.unconfirmZ()
    // DF1558: a quick cut checks its own (`startQuickCut`); a calibration waits at its tool
    if (about !== undefined && expect.laserTest === undefined) {
      const right = zeroRightFor(startZero(program), this.hostStatus ?? {}, `${WHERE}.startJob`)
      if (right.isErr()) return Err(right.unwrapErr())
    }
    const laser = this.laser
    let resolveEnd: (r: AppResult<RunSummary>) => void = () => {}
    const ended = new Promise<AppResult<RunSummary>>((resolve) => (resolveEnd = resolve))
    const air = airPassOf(about)
    // DF1232: a job without a plan or a file (a quick cut, a calibration cut) keeps no record of
    // its own while a stopped cut can still be resumed: there is one journal, and it is that cut's
    // (docs/modes/run-recovery.md#a-small-cut-beside-a-stopped-one-hardening-df1232)
    const small = about === undefined && expect.laserTest === undefined && this.cutToResume()
    // DF1231: a laser test or session, as an air pass, cuts nothing: the last cut's records stay
    const untraced = air !== undefined || expect.laserTest !== undefined || small
    const serial = this.conn.target === 'serial'
    // a new run replaces the record of the last one (back if the host refuses the start)
    const before = {
      lastRun: this.lastRun,
      lastAbout: this.lastAbout,
      lastProgram: this.lastProgram,
    }
    const newPiece = about !== undefined && 'newPiece' in about && about.newPiece === true
    const real = this.conn.target === 'serial' || this.opts.virtualCutMarks === true
    const job: Job = {
      jobId,
      listener,
      startedAt: new Date(this.now()).toISOString(),
      zero: expect.workZero,
      zeroMoved: movedFrom(about?.cutZero, expect.workZero),
      end: (r) => {
        this.zeroCutWith(job)
        // DF1692: a lost link hides the last lines sent: they may have cut
        if (job.cuts !== true && r.isErr() && r.unwrapErr().code === 'machine.connection')
          this.tellCut(job)
        if (untraced) {
          this.followCuts(job)
          // no record of its own: the last cut's program and records are still the last
          this.lastProgram = before.lastProgram
          if (serial) this.awake(false)
          resolveEnd(r)
          return
        }
        // steps may be lost: where it cut last is not known
        if (this.hostStatus?.positionUnverified === true) this.forgetPiece(job)
        // the record's final state first: an interrupted run's lastRun carries it (RC5)
        this.recordEnd(jobId, r)
        this.followCuts(job)
        // one that ran to its end is the last run, whatever it held
        if (r.isOk() && job.cuts !== true) {
          job.cuts = true
          if (about !== undefined && 'plan' in about) this.tellCut(job)
        }
        // DF226 RO3: the operation it was in stops with its line (after the end: interrupted?)
        this.endOperations(job, r)
        // DF1644: stopped (or failed) before it cut; an interruption keeps its own last run, with
        // where the recovery goes on
        if (
          r.isErr() &&
          job.cuts !== true &&
          job.before?.opRecord !== undefined &&
          this.recorder(jobId)?.state !== 'interrupted'
        ) {
          this.putBack(job, job.before)
          resolveEnd(r)
          return
        }
        this.ended(job, r)
        resolveEnd(r)
      },
      about,
      done: 0,
      atToolChange: false,
      tools: program.toolChanges ?? [],
      rates: programmedRates(program.lines),
      tracer: new ProgramTracer(program.lines, {
        arcTolerance: this.conn.settings?.['12'] ?? DEFAULT_ARC_TOLERANCE,
        ...(this.hostStatus === undefined ? {} : { start: this.hostStatus.wpos }),
      }),
      real,
      serial,
      small,
      laserTest: expect.laserTest !== undefined,
      carried:
        about !== undefined && 'operations' in about && !newPiece
          ? carriedFinished(this.lastRun, { ...nextOf(about), real }, about.operations)
          : [],
      ...this.jobOperations(program, about),
      recordKey: untraced ? undefined : recordKey(about),
      firstCut: firstCutLine(program.lines),
      before:
        untraced || about === undefined || newPiece
          ? undefined
          : {
              ...before,
              record: this.record,
              opRecord: this.opRecord,
              onDisk: this.onDisk,
            },
      frame: frameOf(about),
      lineCount: program.lines.length,
      passAt: (line) => {
        const k = program.linePasses?.[line - 1]
        return k === undefined || k < 0 ? undefined : program.passes?.[k]?.id
      },
      lineOps: program.lineOps,
      copies: programCopies(program.lines, program.lineOps),
      zeroLevel: zeroLevelAtStart(program, about),
      levelled: air !== undefined && zeroLevels(program.lines).some((l) => l < 0),
    }
    this.job = job
    // DF226 RO3: a run of another setup program or file starts a new record, DF694: so does one of
    // a new piece (back if refused)
    const beforeRecord = this.opRecord
    // DF1692: a plan's goes on with its own connection's, whatever ran since
    const goesOn =
      about !== undefined && 'plan' in about
        ? recordOfPlan(this.ledgers[this.conn.target], about.plan.planId)
        : this.opRecord
    if (!untraced) this.opRecord = newPiece || job.recordKey !== goesOn?.key ? undefined : goesOn
    // a new run: "Reconnected" has done its job (DF129 RC4)
    if (this.reconnecting?.r.active === false) this.reconnecting = undefined
    // an air pass, a laser test and a small cut beside a stopped one leave the last cut's record,
    // run and journal (docs/modes/run-air-pass.md#no-trace)
    if (!untraced) {
      if (about !== undefined) this.lastRun = undefined
      this.lastAbout = about
    }
    this.lastProgram = {
      jobId,
      lines: program.lines,
      sections: program.sections,
      operations: about !== undefined && 'operations' in about ? about.operations : [],
      // DF225 U1: the gCode panel's role marks (renderer only)
      ...(program.lineRoles === undefined ? {} : { lineRoles: program.lineRoles }),
      ...(air?.lifted === undefined ? {} : { lifted: air.lifted }),
    }
    this.traceSlices(job)
    const previous = this.record
    if (!untraced)
      this.record = {
        jobId,
        journaled: false,
        recorder: new RunRecorder({
          jobId,
          program,
          about,
          machine: {
            target: this.conn.target,
            port: this.conn.port,
            usb: this.conn.usb,
            machineKey: this.conn.machineKey,
            envelope: this.hostStatus?.envelope,
            // DF174: a larger planner than GRBL's 15 widens the executing-line margin
            ...(this.plannerCapacity > PLANNER_BLOCKS
              ? { plannerBlocks: this.plannerCapacity }
              : {}),
          },
          workZero: expect.workZero,
          programHash: this.opts.hashProgram?.(program.lines.join('\n')),
          origin: about?.origin,
          arcTolerance: this.conn.settings?.['12'],
          now: this.now(),
        }),
      }
    // DF172 TS3: the kept setter reference goes into the new run's journal from its start
    if (!untraced)
      this.record?.recorder.setToolSetter(
        this.keptSetter?.machineKey === this.conn.machineKey ? this.keptSetter.kept : undefined,
      )
    // DF712: recorded before anything moves (back if the host refuses the start)
    const beforeSpindle = this.spindles[this.conn.target]
    const beforeZero = this.zeroTools[this.conn.target]
    const zeroTool = otherZeroTool(this.zeroSetWith(), firstToolOf(program))
    const zeroFrom = untraced ? undefined : this.zeroOfStock(about, newPiece, beforeRecord)
    this.spindleAtStart(program)
    if (small || !untraced) this.markCutSince(small)
    const streamed = programOf(about, program)
    const r = await this.request({
      type: 'jobStart',
      requestId: '',
      jobId,
      program: {
        lines: [...streamed.lines],
        sections: streamed.sections.map((s) => ({ ...s })),
        ...(streamed.toolChanges === undefined
          ? {}
          : { toolChanges: streamed.toolChanges.map(hostToolChange) }),
        ...(streamed.zeroKept === undefined ? {} : { zeroKept: streamed.zeroKept }),
      },
      expect: {
        workZero: [...expect.workZero] as unknown as Vec3,
        machineKey: expect.machineKey,
        target: this.conn.target,
      },
      ...(laser === undefined ? {} : { laser }),
      ...(expect.laserSafety === true ? { laserSafety: true } : {}),
      ...(expect.laserTest === undefined ? {} : { laserTest: expect.laserTest }),
      ...(zeroTool === undefined ? {} : { zeroTool }),
      ...(zeroFrom === undefined ? {} : { zeroFrom: namedTool(zeroFrom) }),
    })
    this.release(jobId)
    if (r.isErr()) {
      if (this.job === job) this.job = undefined
      const t = serial ? 'serial' : 'virtual'
      if (beforeZero === undefined) delete this.zeroTools[t]
      else this.zeroTools[t] = beforeZero
      if (this.spindles[t] !== beforeSpindle) {
        this.spindles[t] = beforeSpindle
        if (serial && beforeSpindle !== undefined) this.opts.spindleTool?.save(beforeSpindle)
      }
      // a refused start ran nothing: the last run's record stays
      if (this.record?.jobId === jobId) {
        this.record = previous
        this.opRecord = beforeRecord
        this.lastRun = before.lastRun
        this.lastAbout = before.lastAbout
      }
      // the last program too (DF1649: of any run), unless another job's came since
      if (this.lastProgram?.jobId === jobId) this.lastProgram = before.lastProgram
      this.takeEdits()
      return Err(r.unwrapErr())
    }
    if (untraced) {
      this.untracedSince = true
      if (serial && this.job === job) this.awake(true)
      return Ok({ ended })
    }
    this.untracedSince = false
    // DF129: a real run is journaled from its start (replacing the last journal) and keeps the
    // computer awake until it ends (docs/modes/run-recovery.md#what-dfyom-keeps)
    if (serial && this.record?.jobId === jobId && this.record.recorder.state === 'running') {
      this.record.journaled = true
      this.awake(true)
      // RC6: the original program first, so the start's journal finds it after a crash
      const original = about?.origin?.resumed?.lines ?? program.lines
      this.opts.journal?.saveProgram?.(original)
      this.onDisk = { journal: this.record.recorder.snapshot(), lines: original }
      this.journal(true)
    }
    return Ok({ ended })
  }

  async controlJob(
    jobId: string,
    action: JobControlAction,
    asked?: {
      readonly toolChange?: number
      readonly pause?: number
      readonly headChange?: number
      readonly line?: number
      readonly keepTool?: boolean
      readonly zIsRight?: boolean
      readonly zAnyway?: ZeroAnyway
      readonly powerOff?: boolean
      readonly start?: boolean
    },
  ): AsyncAppResult<void> {
    if (this.conn?.state !== 'open') return this.notConnected()
    const { keepTool, ...expect } = asked ?? {}
    const job = this.job?.jobId === jobId ? this.job : undefined
    let recorded: HeadSettings | undefined
    // Start laser (LZ4) is after the switch: what is recorded is recorded
    const switched = this.hostStatus?.job?.headChange?.stage === 'laser'
    if (
      action === 'continue' &&
      expect.headChange !== undefined &&
      job !== undefined &&
      !switched
    ) {
      const r = await this.recordHead(job, expect.powerOff === true)
      if (r.isErr()) return Err(r.unwrapErr())
      recorded = r.unwrap()
    }
    if (action === 'continue') {
      if (keepTool === true && (job === undefined || this.keepRaises(job) === undefined)) {
        const message = 'the tool in the spindle cannot be kept at this wait'
        return fail('run.state', message, {
          where: `${WHERE}.controlJob`,
          issues: [{ path: ['keepTool'], rule: 'keepTool', message }],
        })
      }
      const room = this.airPassRoom(jobId)
      if (room.isErr()) return room
      if (job !== undefined) {
        if (keepTool === true) job.keeps = this.keepRaises(job)
        else delete job.keeps
      }
    }
    const r = await this.request({
      type: 'jobControl',
      requestId: '',
      jobId,
      action,
      ...(asked === undefined
        ? {}
        : // a kept tool cuts nothing, and its zero is accounted for (`keepRaises`)
          {
            expect:
              keepTool === true
                ? { ...expect, zIsRight: true, keptTool: true as const }
                : { ...expect, ...(this.sameTool(job) ? { sameTool: true as const } : {}) },
          }),
      ...(recorded === undefined ? {} : { recorded }),
    })
    // refused (the wait it names is over): the tool is asked for as before
    if (r.isErr() && job !== undefined) delete job.keeps
    return r.map(() => undefined)
  }

  /** DF234 LZ4: a step before Start laser (docs/modes/run-laser.md#laser-steps). */
  async laserStep(
    jobId: string,
    n: number,
    step: LaserStep,
    fire?: LaserFire,
  ): AsyncAppResult<LaserReading | undefined> {
    this.unconfirmZ()
    if (this.conn?.state !== 'open') return this.notConnected()
    const r = await this.request({
      type: 'laserStep',
      requestId: '',
      jobId,
      n,
      step,
      ...(fire === undefined ? {} : { fire }),
    })
    if (step !== 'measure') return r.map(() => undefined)
    return r.andThen((v) => parseWith(LaserReadingSchema, v, `${WHERE}.laserStep`))
  }

  /**
   * DF1229: a library machine was edited: the connection made for it (and its auto-reconnect)
   * goes by the new values from the next check on, once nothing is under way. Nothing is written
   * to the controller; the machine key and the controller's settings stay as connected.
   * Doc: docs/modes/run-machine.md#edits-of-the-connected-machine-df1229
   */
  machineEdited(profile: ConnectProfile): void {
    const id = profile.libraryMachineId
    if (id === undefined) return
    if (id !== this.conn?.libraryMachineId && id !== this.reopen?.profile?.libraryMachineId) return
    this.edits.set(id, profile)
    this.takeEdits()
  }

  /** Takes the waiting edits, unless a run, a connect or a machine action is under way. */
  private takeEdits(): void {
    if (this.edits.size === 0) return
    if (this.job !== undefined || this.reserved !== undefined || this.acting > 0) return
    const edits = [...this.edits]
    this.edits.clear()
    for (const [id, profile] of edits) {
      if (this.reopen?.profile?.libraryMachineId === id) this.reopen = { ...this.reopen, profile }
      if (this.conn?.state !== 'open' || this.conn.libraryMachineId !== id) continue
      const { machine, spindleMinSpeed, workArea: area } = profile
      this.conn = { ...this.conn, machine, spindleMinSpeed }
      this.laser = runLaser(machine)
      this.log.info({ id }, 'the connection follows its edited library machine')
      // the host's own limit, no line to the controller
      void this.sendWorkArea(area)
      this.notify()
    }
  }

  /** v0.5 RV7: the work area the host keeps jogs and probes in. */
  private async sendWorkArea(area: ConnectProfile['workArea']): Promise<void> {
    const sent = await this.request({
      type: 'machine',
      requestId: '',
      action: { kind: 'workArea', ...(area === undefined ? {} : { area }) },
    })
    if (sent.isErr()) this.log.warn({ err: sent.unwrapErr() }, 'work area not sent to the host')
  }

  /** Runs `f` with the edits waiting, then takes them. */
  private async whileActing<T>(f: () => AsyncAppResult<T>): AsyncAppResult<T> {
    this.acting++
    try {
      return await f()
    } finally {
      this.acting--
      this.takeEdits()
    }
  }

  /**
   * Before an air pass goes on after a tool change: its moves up to the next one, above the zero
   * the tool now has, stay under the machine top and over the stock (the export could only estimate
   * that zero; docs/modes/run-air-pass.md#program, #files-ap2).
   */
  private airPassRoom(jobId: string): AppResult<void> {
    const h = this.hostStatus
    const air = this.job?.jobId === jobId ? airPassOf(this.job.about) : undefined
    if (air === undefined || h === undefined || this.job?.atToolChange !== true)
      return Ok(undefined)
    // the wait's line is its marker's or its M0's, one further
    const line = h.job?.phase === 'toolChange' ? h.job.line + 1 : 0
    const at = air.waits.filter((w) => w.line <= line).at(-1)
    // not known yet which wait it is: all of them
    const here = at === undefined ? air.waits : [at]
    const refuse = (path: string, rule: string, message: string, params: { [k: string]: number }) =>
      fail('run.airPass', message, {
        where: `${WHERE}.airPassRoom`,
        data: params,
        issues: [{ path: ['airPass', path], rule, message, params }],
      })
    const mm = (v: number) => String(Math.ceil(v * 100 - 1e-6) / 100)
    const over = h.workZero[2] + Math.max(...here.map((w) => w.top)) - machineTopZ(h.envelope)
    if (over > 1e-6)
      return refuse(
        'lift',
        'airPassNoRoom',
        `With this tool's zero the air pass goes ${mm(over)} mm over the Z top: zero Z again, or stop and start it with a lift at least ${mm(over)} mm smaller.`,
        { over },
      )
    // a file that goes across before it gives a Z: at the height the tool has now
    const least = Math.max(...here.map((w) => w.start ?? -Infinity))
    if (h.wpos[2] < least - 1e-6)
      return refuse(
        'start',
        'airPassRaise',
        `The program moves across first: raise the tool to at least Z ${mm(least)} mm.`,
        { least, z: h.wpos[2] },
      )
    // a file's G53 heights over this tool's zero
    const under = Math.max(
      ...here.map((w) =>
        w.machineLow === undefined
          ? -Infinity
          : h.workZero[2] + w.machineLow.above - w.machineLow.z,
      ),
    )
    if (under > 1e-6)
      return refuse(
        'start',
        'airPassMachineLow',
        `With this tool's zero a machine move (G53) of the program goes ${mm(under)} mm too low over the stock.`,
        { under },
      )
    return Ok(undefined)
  }

  async setTimeScale(scale: TimeScale): AsyncAppResult<void> {
    if (this.conn?.state !== 'open') return this.notConnected()
    const r = await this.request({ type: 'timeScale', requestId: '', scale })
    if (r.isOk()) this.timeScale = scale
    return r.map(() => undefined)
  }

  /**
   * App quit or headless exit: a controlled end first (the host stops a running job with hold and
   * reset, then closes the controller), bounded by `timeoutMs`; then the host is ended.
   */
  async shutdown(timeoutMs = 3000): Promise<void> {
    this.reconnecting?.r.cancel()
    // DF209: the app quits during a run: its record ends `appClosed`, offered at the next launch
    // (docs/modes/run-recovery.md#the-run-reopens-where-it-was-saved-hardening-df209)
    this.recorder(this.job?.jobId)?.flag('appClosed')
    const host = this.host
    if (host === undefined) return
    host.expectExit = true
    if (this.conn?.state === 'open') {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        this.request({ type: 'disconnect', requestId: '' }),
        new Promise((r) => (timer = setTimeout(r, timeoutMs))),
      ])
      clearTimeout(timer)
    }
    if (this.host === host) host.handle.terminate()
  }

  /** Ends the host at once, without a controlled stop (tests; a host that does not answer). */
  close(): void {
    this.reconnecting?.r.cancel()
    const host = this.host
    if (host === undefined) return
    host.expectExit = true
    host.handle.terminate()
  }

  // ── host lifecycle ────────────────────────────────────────────────────────────────────────

  private spawn(): Host {
    const current = this.host
    if (current !== undefined && !current.expectExit) return current
    // A host told to end whose exit is still on its way (a worker's or utility process's comes
    // late under load) is not reused: it would take the next connect and then exit under it.
    if (current !== undefined) this.drop(current, hostExited(null))
    let resolveReady: (r: AppResult<void>) => void = () => {}
    const ready = new Promise<AppResult<void>>((r) => (resolveReady = r))
    const events = {
      message: (m: unknown) => this.onMessage(host, m),
      exit: (code: number | null) => this.onExit(host, code),
    }
    const host: Host = {
      handle: this.opts.factory(events),
      ready,
      resolveReady,
      expectExit: false,
    }
    this.host = host
    host.handle.post({ type: 'init', protocol: PROTOCOL_VERSION, logLevel: this.opts.logLevel })
    return host
  }

  private onMessage(host: Host, raw: unknown): void {
    if (host !== this.host) return
    const parsed = parseWith(HostMessage, raw, `${WHERE}.message`)
    if (parsed.isErr()) {
      this.log.warn({ err: parsed.unwrapErr().toJSON() }, 'malformed message from the machine host')
      return
    }
    const m = parsed.unwrap()
    switch (m.type) {
      case 'ready':
        if (m.protocol !== PROTOCOL_VERSION)
          host.resolveReady(
            fail(
              'internal.unexpected',
              `machine host protocol ${m.protocol}, expected ${PROTOCOL_VERSION}`,
              {
                where: WHERE,
              },
            ),
          )
        else host.resolveReady(Ok(undefined))
        return
      case 'reply': {
        const resolve = this.pending.get(m.requestId)
        this.pending.delete(m.requestId)
        resolve?.(fromWire(m.result))
        return
      }
      case 'status':
        // DF342: a kept host's last word on a lost connection
        if (this.conn === undefined) return
        this.hostStatus = m.status
        this.followIdleXY(m.status)
        this.followXY(m.status)
        this.followSetter(m.status)
        this.followZero(m.status)
        if (m.status.buffer !== undefined)
          this.plannerCapacity = Math.max(this.plannerCapacity, m.status.buffer.blocks)
        if (this.job !== undefined) {
          this.estimate(this.job, m.status)
          this.clockStreaming(this.job, m.status)
          const rec = this.recorder(this.job.jobId)
          if (m.status.job?.jobId === this.job.jobId) this.followCuts(this.job, m.status.job.sent)
          if (rec !== undefined && m.status.job?.jobId === this.job.jobId)
            this.journal(rec.status(m.status, this.job.executing?.line, this.now()))
          this.updateRecord(this.job)
        }
        this.step = reconcileStep(this.step, this.status())
        this.notify()
        return
      case 'progress':
        if (this.job?.jobId === m.jobId) {
          this.job.done = m.done
          this.journal(this.recorder(m.jobId)?.progress(m.done, this.now()) === true)
          this.job.listener.progress({ done: m.done, total: m.total, label: m.label })
        }
        return
      case 'jobReady':
        void this.answerReady(m.jobId)
        return
      case 'phase': {
        if (this.job?.jobId === m.jobId && WAIT_OR_STREAM.includes(m.phase))
          this.job.atToolChange = m.phase === 'toolChange'
        // the wait's own progress came just before it (DF138 F10)
        if (this.job?.jobId === m.jobId && (m.phase === 'toolChange' || m.phase === 'headChange'))
          this.job.idleAt = this.job.done + 1
        if (this.job?.jobId === m.jobId) this.job.headTo = m.headChange?.to
        // DF1675: from the start of a wait on another tool or head may be in
        if (m.phase === 'toolChange' || m.phase === 'headChange') this.unconfirmZ()
        const asked =
          m.toolChange === undefined
            ? undefined
            : this.job?.jobId === m.jobId
              ? waitNow(this.job, m.toolChange, this.hostStatus?.wpos)
              : withoutSpot(m.toolChange)
        if (this.job?.jobId === m.jobId) this.spindleAtPhase(this.job, m.phase, asked)
        this.checkZConfirmed()
        // DF234 LZ4: the pause that asks for the tool out before the laser: not known any more
        if (
          this.job?.jobId === m.jobId &&
          m.phase === 'programPause' &&
          m.message?.includes(TOOL_OUT_PAUSE) === true
        )
          this.setSpindle(undefined)
        if (this.job?.jobId === m.jobId)
          this.journal(
            this.recorder(m.jobId)?.phase(m.phase, this.now(), {
              toolChange: asked,
              message: m.message,
            }) === true,
          )
        if (this.job?.jobId === m.jobId)
          this.job.listener.phase({
            phase: m.phase,
            ...(m.heldBy === undefined ? {} : { heldBy: m.heldBy }),
            ...(asked === undefined ? {} : { toolChange: asked }),
            ...(m.headChange === undefined ? {} : { headChange: m.headChange }),
            ...(m.message === undefined ? {} : { message: m.message }),
          })
        return
      }
      case 'jobEnd': {
        const job = this.job
        if (job?.jobId !== m.jobId) return
        this.job = undefined
        const r = fromWire(m.result).andThen((v) =>
          parseWith(RunSummarySchema, v, `${WHERE}.jobEnd`),
        )
        const end = () => {
          job.end(r)
          this.takeEdits()
          this.notify()
        }
        // DF234 LZ3: the host could not confirm the spindle's settings: once more, now that the
        // run is over, then the offer; the run ends for its caller with that known
        if (this.heads.pending === undefined) end()
        else void this.writeHeadBack().then(end)
        return
      }
      case 'headSettings':
        if (this.conn?.state !== 'open') return
        this.conn = { ...this.conn, settings: { ...m.settings } }
        this.heads.readBack(m.settings)
        return
      case 'line':
        for (const l of [...this.lineListeners]) l(m.line)
        return
      case 'simTiles':
        for (const l of [...this.simTileListeners]) l(m.tiles)
        return
      case 'event':
        if (m.kind === 'connectionLost') {
          this.halts++
          // the host has dropped the connection: closed here too, and a fresh host next time
          this.log.warn({ ...m.data }, 'machine connection lost')
          this.recorder(this.job?.jobId)?.flag('connectionLost')
          this.markLost()
          const reconnect = this.job !== undefined || this.calibratingReal()
          // DF342: the virtual machine's host stays for the reconnect: it keeps the simulated
          // stock (its cuts, pose and findings), as a real cable drop moves neither. Only an
          // open one: a loss while connecting (and every serial loss) ends the host, as before,
          // so the connect still in flight cannot reopen a connection that was let go of
          const keep = this.conn?.state === 'open' && this.conn.target === 'virtual'
          this.conn = undefined
          this.heads.drop()
          this.dropLimits()
          this.hostStatus = undefined
          this.step = undefined
          this.reserved = undefined
          if (keep) this.endWaiters(connectionLost())
          else {
            host.expectExit = true
            host.handle.terminate()
          }
          this.takeEdits()
          // DF129 RC4: lost during a run: reconnect by itself; DF1680: a calibration too, whose
          // limits are off until then (never otherwise)
          if (reconnect) this.startReconnect()
          this.notify()
          return
        }
        // (a reset of DFYOM's own was counted when it was asked for)
        if (m.kind === 'alarm' || (m.kind === 'reset' && m.data['expected'] === false)) this.halts++
        // DF129: a restart DFYOM did not cause while a job streams ends it as interrupted
        if (m.kind === 'reset' && m.data['expected'] === false)
          this.recorder(this.job?.jobId)?.flag('controllerReset')
        // DF1675: a clean Stop's own reset keeps the position; an alarm and a restart may not
        if (m.kind === 'alarm' || (m.kind === 'reset' && !cleanReset(m.data))) this.unconfirmZ()
        if (m.kind === 'alarm') this.log.warn({ kind: m.kind, ...m.data }, 'machine event')
        else this.log.debug({ kind: m.kind, ...m.data }, 'machine event')
        return
      case 'log':
        this.opts.onLog?.(m.batch)
        return
    }
  }

  private onExit(host: Host, code: number | null): void {
    if (host !== this.host) return
    this.halts++
    const e = hostExited(code)
    const lostRun =
      !host.expectExit &&
      this.conn !== undefined &&
      (this.job !== undefined || this.calibratingReal())
    if (!host.expectExit && this.conn !== undefined) {
      this.log.error({ err: e.toJSON() }, 'machine host exited unexpectedly')
      this.markLost()
      this.recorder(this.job?.jobId)?.flag('hostExit')
    }
    this.drop(host, e)
    this.conn = undefined
    this.heads.drop()
    this.dropLimits()
    this.hostStatus = undefined
    this.step = undefined
    this.reserved = undefined
    this.takeEdits()
    // DF129 RC4: the host died during a run (DF1680: or a calibration): reconnect by itself
    if (lostRun) this.startReconnect()
    this.notify()
  }

  /** Forgets the current `host`: its waiters and its job get `e`; the next spawn starts afresh. */
  private drop(host: Host, e: AppError): void {
    this.host = undefined
    host.resolveReady(Err(e))
    this.endWaiters(e)
  }

  /** The waiting requests and the job get `e` (the host itself may stay, DF342). */
  private endWaiters(e: AppError): void {
    for (const resolve of this.pending.values()) resolve(Err(e))
    this.pending.clear()
    const job = this.job
    this.job = undefined
    job?.end(Err(e))
  }

  private markLost(): void {
    const c = this.conn
    const h = this.hostStatus
    if (h !== undefined) this.lastSeen = { mpos: h.mpos, workZero: h.workZero }
    if (c?.target === undefined) return
    this.lost = { target: c.target, ...(c.port === undefined ? {} : { port: { ...c.port } }) }
  }

  private request(m: MainMessage & { requestId: string }): AsyncAppResult<unknown> {
    const host = this.host
    if (host === undefined) return Promise.resolve(this.notConnected())
    const requestId = `r${++this.seq}`
    return new Promise((resolve) => {
      this.pending.set(requestId, resolve)
      host.handle.post({ ...m, requestId })
    })
  }

  private connectFailed(e: AppError): AppResult<never> {
    const host = this.host
    this.conn = undefined
    this.heads.drop()
    this.dropLimits()
    this.hostStatus = undefined
    this.step = undefined
    if (host !== undefined) {
      host.expectExit = true
      host.handle.terminate()
    }
    this.notify()
    return Err(e.withContext(`${WHERE}.connect`))
  }

  private headPending(): AppResult<never> {
    const message = "the spindle's settings are not restored after the laser: restore them first"
    return fail('run.state', message, {
      where: WHERE,
      issues: [{ path: [], rule: 'headRestorePending', message }],
    })
  }

  private notConnected(): AppResult<never> {
    return fail('run.notConnected', 'no machine connection', { where: WHERE })
  }

  private notify(): void {
    this.checkZConfirmed()
    if (this.listeners.size === 0) return
    const s = this.status()
    for (const l of [...this.listeners]) l(s)
  }
}
