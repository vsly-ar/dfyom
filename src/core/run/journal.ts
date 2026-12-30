/**
 * The run record and journal (hardening DF129, slice RC1): what DFYOM keeps about a streaming job
 * so that a run that ends without DFYOM wanting it to can be recovered: the sent, acknowledged and
 * executing lines, the last status report, the work zero, the tool, the operation and the modal
 * state at the executing line. `RunRecorder` builds it in main (`MachineClient`) from the host's
 * status, progress and phases; main writes it through `RunJournalPort` (a real connection only),
 * throttled by `JournalThrottle`. Headless: the file IO is main's (src/main/persistence/run-journal.ts).
 * Doc: docs/modes/run-recovery.md#what-dfyom-keeps, #implementation-rc1
 */
import { z } from 'zod'
import type { SenderProgram } from './grbl/sender'
import type { ParserState } from './grbl/emulator/gcode'
import { PLANNER_BLOCKS, type Vec3 } from './grbl/emulator/planner'
import { DEFAULT_ARC_TOLERANCE } from './executing'
import { initialModal, stepModal, type ModalState } from './recovery'
import {
  KeptSetterSchema,
  PortSchema,
  TARGET_KINDS,
  Vec3Schema,
  type HostStatus,
  type TargetKind,
} from './host/protocol'
import {
  RunFileSchema,
  RunPlanSchema,
  type FileJobAbout,
  type JobAbout,
  type LastRun,
} from './service'
import {
  EXECUTING_SOURCES,
  INTERRUPTION_REASONS,
  WAIT_KINDS,
  type InterruptionReason,
  type RunOrigin,
} from './interruption'
import { OperationRecordSchema, sameStatuses, type OperationRecord } from './operation-record'
import type { KeptSetter } from './tool-setter'

/** DF172 TS3: two kept setter references are the same (every field). */
function sameKept(a: KeptSetter | undefined, b: KeptSetter | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return (
    a.height === b.height &&
    a.setupId === b.setupId &&
    a.measuredAt === b.measuredAt &&
    a.lowestContact === b.lowestContact &&
    a.workZeroZ === b.workZeroZ
  )
}

/** The journal's own format; another one at launch is discarded (pre-alpha, no migration). */
export const JOURNAL_FORMAT = 1

/** At most one periodic write per this many ms (Q159); events write at once. */
export const JOURNAL_INTERVAL_MS = 1000

export { INTERRUPTION_REASONS, EXECUTING_SOURCES, type InterruptionReason } from './interruption'

export const JOURNAL_STATES = ['running', 'interrupted', 'stopped', 'failed', 'done'] as const
export type JournalState = (typeof JOURNAL_STATES)[number]

/**
 * Motion lines GRBL may hold besides the one moving: its planner plans up to 15 blocks ahead; one
 * more for margin (as `PLANNER_LINES` of host/client.ts, M5).
 */
const PLANNER_MARGIN_LINES = PLANNER_BLOCKS + 1

const Num = z.number().refine(Number.isFinite, 'must be finite')
const Line = z.number().int().min(0)
const Time = z.string().max(40)

export const RunJournalSchema = z.object({
  format: z.literal(JOURNAL_FORMAT),
  state: z.enum(JOURNAL_STATES),
  /** With `interrupted`. */
  reason: z.enum(INTERRUPTION_REASONS).exactOptional(),
  startedAt: Time,
  updatedAt: Time,
  job: z.object({
    jobId: z.string().max(200),
    /** `program`: a job started without a plan or a file (agents, tests). */
    kind: z.enum(['plan', 'file', 'program']),
    plan: RunPlanSchema.extend({
      planHash: z.string().max(200).exactOptional(),
      operations: z
        .array(z.object({ planOperationId: z.string().max(200), fromLine: Line }))
        .readonly(),
    }).exactOptional(),
    file: RunFileSchema.exactOptional(),
    /** SHA-256 (hex) of the program's lines joined with `\n`; absent where main cannot hash. */
    programHash: z.string().max(100).exactOptional(),
    /**
     * DF129 RC5: a run started at a line: the original program's hash, the line and the lead-in's
     * length, so its lines map back to the original program (docs/modes/run-recovery.md#implementation-rc5).
     */
    resumed: z
      .object({
        programHash: z.string().max(100).exactOptional(),
        fromLine: Line,
        leadIn: Line,
        /** DF226 RO5: "Stop after"'s last original line before the lead-out. */
        until: Line.exactOptional(),
        /** DF129 RC6: a plan's operation lines in the original program (the launch's suggestion). */
        operationStarts: z.array(Line).readonly().exactOptional(),
      })
      .exactOptional(),
    /**
     * DF129 RC6: a plan run's project (id, and its file once saved), for "Open project" after a
     * crash (docs/modes/run-recovery.md#implementation-rc6).
     */
    project: z
      .object({ id: z.string().max(200), path: z.string().max(4096).exactOptional() })
      .exactOptional(),
    lines: Line,
    sections: z.array(z.object({ fromLine: Line, label: z.string().max(500) })).readonly(),
    toolChanges: z
      .array(z.object({ line: Line, n: z.number().int(), name: z.string().max(500) }))
      .readonly(),
  }),
  machine: z.object({
    target: z.enum(TARGET_KINDS),
    port: PortSchema.exactOptional(),
    /**
     * DF129 RC4: the port's USB identity as the OS reported it at connect, for reconnecting to the
     * same device under another path (docs/modes/run-recovery.md#implementation-rc4).
     */
    usb: z
      .object({
        serialNumber: z.string().max(200).exactOptional(),
        vendorId: z.string().max(20).exactOptional(),
        productId: z.string().max(20).exactOptional(),
      })
      .exactOptional(),
    machineKey: z.string().max(200),
    /** From the controller's `$$`: the travel and the homing corner (docs/modes/run.md DF33). */
    envelope: z
      .object({ travel: Vec3Schema, homingMask: z.number().int(), pullOff: Num })
      .exactOptional(),
    /**
     * DF174: the controller's planner blocks at the start (`$I`'s `[OPT:]`, or the largest `Bf`
     * seen); the margin of the executing-line fallback. Absent: GRBL's default 15.
     */
    plannerBlocks: z.number().int().positive().max(1000).exactOptional(),
  }),
  /** G54 in machine coordinates (mm): at the start and as last reported. */
  workZero: z.object({ start: Vec3Schema, last: Vec3Schema }),
  progress: z.object({
    /** Lines written to the controller: the upper bound of where it stopped. */
    sent: Line,
    /** Lines the controller acknowledged (took into its planner). */
    acknowledged: Line,
    /** The 1-based line moving at the last report (0: none yet): the lower bound. */
    executing: Line,
    executingFrom: z.enum(EXECUTING_SOURCES),
    sentAt: Time,
    acknowledgedAt: Time,
    executingAt: Time,
  }),
  /** The last status report while the job ran (positions in mm). */
  lastReport: z
    .object({
      at: Time,
      state: z.string().max(50),
      mpos: Vec3Schema,
      wpos: Vec3Schema,
      wco: Vec3Schema,
      feed: Num,
      spindle: Num,
      overrides: z.object({ feed: Num, rapid: Num, spindle: Num }).exactOptional(),
      buffer: z.object({ blocks: Num, rx: Num }).exactOptional(),
    })
    .exactOptional(),
  /**
   * DF203: the run waits at a tool change (the tool it waits for) or a program pause (its
   * message); `line`: the lines done (acknowledged) when the wait began, `at` its time. Cleared
   * when the job streams again or is held (docs/modes/run-recovery.md#waiting-at-a-change-hardening-df203).
   */
  waiting: z
    .object({
      kind: z.enum(WAIT_KINDS),
      line: Line,
      at: Time,
      tool: z.object({ n: z.number().int(), name: z.string().max(500) }).exactOptional(),
      message: z.string().max(500).exactOptional(),
    })
    .exactOptional(),
  /** At the executing line: the tool, the operation or section, and the modal state it starts in. */
  position: z.object({
    tool: z.object({ n: z.number().int(), name: z.string().max(500) }).exactOptional(),
    planOperationId: z.string().max(200).exactOptional(),
    section: z.string().max(500).exactOptional(),
    modal: z.object({
      motion: Num,
      units: z.enum(['mm', 'inch']),
      distance: z.enum(['absolute', 'incremental']),
      /** mm/min; 0 = none programmed yet. */
      feed: Num,
      spindle: z.enum(['off', 'cw', 'ccw']),
      spindleSpeed: Num,
      /** The last `T` word (0 = none). */
      toolWord: z.number().int(),
      /** `G17` (RC2). */
      plane: z.union([z.literal(17), z.literal(18), z.literal(19)]),
      /** `M7` mist and `M8` flood (RC2). */
      coolant: z.object({ mist: z.boolean(), flood: z.boolean() }),
    }),
  }),
  /**
   * Hardening DF226 RO3: the run's operation record (each operation's status, a stopped one's stop
   * line in the origin program), carried across the jobs of one setup program or file; optional in
   * `format: 1` (docs/modes/run-operations.md#the-run-record-across-jobs).
   */
  operations: OperationRecordSchema.exactOptional(),
  /** DF1692: the last plan run's, in the journal of a file or a quick cut run after it. */
  planRecord: OperationRecordSchema.exactOptional(),
  /**
   * Hardening DF172 TS3 (RQ5 (a)): the tool setter reference main keeps (from the host's, while
   * usable; carried over from an earlier connection until replaced or cleared), so recovery after
   * a crash can offer it (docs/modes/run-tool-setter-outline.md#implementation-notes-ts3).
   * Optional in `format: 1`.
   */
  toolSetter: KeptSetterSchema.exactOptional(),
})
export type RunJournal = z.output<typeof RunJournalSchema>
/**
 * DF1232: whether a plan's or file's cut that did not finish is still there to go on with, by what
 * is kept of it: the last run, its operation record, its run record. A job without a plan or a file
 * (a quick cut, a calibration cut) then leaves all of it alone.
 * Doc: docs/modes/run-recovery.md#a-small-cut-beside-a-stopped-one-hardening-df1232
 */
export function leftToResume(o: {
  readonly lastRun?: LastRun | undefined
  readonly operations?: OperationRecord | undefined
  readonly journal?: RunJournal | undefined
}): boolean {
  const { lastRun, journal } = o
  const stopped = (r: OperationRecord | undefined) =>
    r?.operations.some((e) => e.status === 'stopped') === true
  return (
    (lastRun !== undefined &&
      lastRun.outcome !== 'done' &&
      (lastRun.planId !== undefined || lastRun.file !== undefined)) ||
    (journal !== undefined &&
      journal.job.kind !== 'program' &&
      (journal.state !== 'done' || stopped(journal.operations))) ||
    stopped(o.operations)
  )
}

/** DF129 RC4: a serial port's USB identity (any of it the OS reported). */
export type UsbIdentity = NonNullable<RunJournal['machine']['usb']>

/**
 * Main's writer of the run journal (`<appData>/run-journal.json`): saves atomically, the latest
 * journal wins when writes queue up; never throws and never blocks the run (a failed write is
 * logged). Implemented in src/main/persistence/run-journal.ts.
 */
export interface RunJournalPort {
  save(journal: RunJournal): void
  /**
   * DF129 RC6: keeps a copy of the run's original program next to the journal (written once at
   * the start, before the start's journal), so a launch after a crash can suggest where to resume
   * without the project or the file (docs/modes/run-recovery.md#implementation-rc6).
   */
  saveProgram?(lines: readonly string[]): void
  /** DF129 RC5: removes the journal after any queued save ("Dismiss" in the recovery panel). */
  discard?(): void
}

/** At most one periodic write per `intervalMs` (Q159); an event write always goes and restarts it. */
export class JournalThrottle {
  private last = -Infinity

  constructor(private readonly intervalMs = JOURNAL_INTERVAL_MS) {}

  /** Whether to write at `now` (ms): always for an `event`, else once `intervalMs` has passed. */
  take(now: number, event = false): boolean {
    if (!event && now - this.last < this.intervalMs) return false
    this.last = now
    return true
  }
}

/** DFYOM's tool-change marker as a whole line (grbl.md#output-dialect; the sender's `MARKER`). */
const MARKER = /^\(DFYOM TOOL CHANGE (\d+): ([^()]*)\)$/
/** A line number word at the start of a line (`N120 G1 X5`). */
const N_WORD = /^\s*N(\d+)/i

/**
 * The tool changes of a program read from its text (files; a DFYOM program brings them with its
 * line map, `SenderProgram.toolChanges`): the marker's 1-based line, the tool number and name.
 */
export function toolChanges(lines: readonly string[]): { line: number; n: number; name: string }[] {
  const out: { line: number; n: number; name: string }[] = []
  lines.forEach((l, i) => {
    const m = MARKER.exec(l)
    if (m !== null) out.push({ line: i + 1, n: Number(m[1]), name: m[2] ?? '' })
  })
  return out
}

/**
 * The 1-based line of each `N` number, when the program numbers its lines uniquely and ascending
 * (GRBL's `Ln:` reports the `N` word, not the line); `undefined` otherwise, and `Ln:` is not used.
 */
export function lineNumberIndex(lines: readonly string[]): Map<number, number> | undefined {
  const index = new Map<number, number>()
  let last = -1
  lines.forEach((l, i) => {
    const m = N_WORD.exec(l)
    if (m === null || last === -2) return
    const n = Number(m[1])
    if (n <= last) last = -2
    else {
      last = n
      index.set(n, i + 1)
    }
  })
  return last === -2 || index.size === 0 ? undefined : index
}

/**
 * The executing line by source (docs/modes/run-recovery.md#what-dfyom-can-know-about-where-the-job-stopped):
 * GRBL's `Ln:` mapped to a line, else DF84's estimate, else the acknowledged lines minus a full
 * planner (erring early). Never after the acknowledged lines.
 */
export function executingLine(input: {
  readonly acknowledged: number
  readonly estimate?: number | undefined
  readonly reported?: number | undefined
  readonly index?: ReadonlyMap<number, number> | undefined
  /** DF174: the controller's planner blocks (default 15). */
  readonly plannerBlocks?: number | undefined
}): { line: number; from: (typeof EXECUTING_SOURCES)[number] } {
  const { acknowledged } = input
  const margin = Math.max(PLANNER_MARGIN_LINES, (input.plannerBlocks ?? 0) + 1)
  const reported = input.reported === undefined ? undefined : input.index?.get(input.reported)
  if (reported !== undefined) return { line: Math.min(reported, acknowledged), from: 'reported' }
  if (input.estimate !== undefined)
    return { line: Math.min(input.estimate, acknowledged), from: 'estimate' }
  return { line: Math.max(0, acknowledged - margin), from: 'planner' }
}

/**
 * The modal state at the start of each line, parsed forward with the virtual machine's parser
 * (the subset the controller runs; plus the plane and coolant, RC2's `stepModal`) as the
 * executing line advances: each line is parsed once.
 */
export class ModalTracker {
  private state: ModalState = initialModal()
  /** Lines parsed (0-based index of the next one). */
  private next = 0

  constructor(
    private readonly lines: readonly string[],
    private readonly arcTolerance = DEFAULT_ARC_TOLERANCE,
  ) {}

  /** The parser state line `line` (1-based) starts in. */
  at(line: number): ParserState {
    return this.modalAt(line).parser
  }

  /** The state line `line` (1-based) starts in; lines before the last asked for are not re-parsed. */
  modalAt(line: number): ModalState {
    const until = Math.min(Math.max(0, line - 1), this.lines.length)
    while (this.next < until) {
      this.state = stepModal(this.state, this.lines[this.next] ?? '', this.arcTolerance).state
      this.next++
    }
    return this.state
  }
}

export interface RecorderStart {
  readonly jobId: string
  readonly program: SenderProgram
  readonly about: JobAbout | FileJobAbout | undefined
  readonly machine: {
    readonly target: TargetKind
    readonly port?: { readonly path: string; readonly baud: number } | undefined
    readonly usb?: UsbIdentity | undefined
    readonly machineKey: string
    readonly envelope?: HostStatus['envelope']
    /** DF174: the controller's planner blocks (`[OPT:]` or the largest `Bf`); absent: 15. */
    readonly plannerBlocks?: number | undefined
  }
  readonly workZero: Vec3
  readonly programHash?: string | undefined
  /** DF129 RC5: what the run's lines refer to (a start at a line: the original program). */
  readonly origin?: RunOrigin | undefined
  readonly arcTolerance?: number | undefined
  /** Epoch ms. */
  readonly now: number
}

const iso = (ms: number): string => new Date(ms).toISOString()

/** The record without its `waiting` (DF203: the job streams on, or finished). */
function withoutWaiting(j: RunJournal): RunJournal {
  const copy = { ...j }
  delete copy.waiting
  return copy
}

/** The section label holding 1-based `line` (the last section starting at or before it). */
function sectionAt(sections: SenderProgram['sections'], line: number): string | undefined {
  let label: string | undefined
  for (const s of sections) {
    if (s.fromLine > Math.max(1, line)) break
    label = s.label
  }
  return label
}

/**
 * Builds the run record of one job and says when to write it: `start` and every event (a section
 * start, a tool change, a pause or hold, the end) write at once, status reports at most once per
 * `JournalThrottle` interval. Pure bookkeeping: the caller saves `snapshot()` when a method
 * answers `true`.
 */
export class RunRecorder {
  private journal: RunJournal
  private readonly modal: ModalTracker
  private readonly index: Map<number, number> | undefined
  private readonly changes: readonly { line: number; n: number; name: string }[]
  private readonly operations: readonly { planOperationId: string; fromLine: number }[]
  /** Reason flagged by an event before the job's end arrives (a lost link, an own restart). */
  private flagged: InterruptionReason | undefined
  private section: string | undefined

  constructor(
    private readonly start: RecorderStart,
    private readonly throttle = new JournalThrottle(),
  ) {
    const { program, about, now } = start
    this.modal = new ModalTracker(program.lines, start.arcTolerance)
    this.index = lineNumberIndex(program.lines)
    // DF225 R2: a DFYOM program's tool changes come with its line map; a file's from its text
    this.changes =
      program.toolChanges?.map(({ line, n, name }) => ({ line, n, name })) ??
      toolChanges(program.lines)
    this.operations = about !== undefined && 'operations' in about ? about.operations : []
    const t = iso(now)
    this.journal = {
      format: JOURNAL_FORMAT,
      state: 'running',
      startedAt: t,
      updatedAt: t,
      job: {
        jobId: start.jobId,
        kind: about === undefined ? 'program' : 'file' in about ? 'file' : 'plan',
        ...(about !== undefined && 'plan' in about
          ? {
              plan: {
                ...about.plan,
                ...(about.planHash === undefined ? {} : { planHash: about.planHash }),
                operations: about.operations.map((o) => ({ ...o })),
              },
            }
          : {}),
        ...(about !== undefined && 'file' in about ? { file: { ...about.file } } : {}),
        ...(start.programHash === undefined ? {} : { programHash: start.programHash }),
        ...(start.origin?.resumed === undefined
          ? {}
          : {
              resumed: {
                ...(start.origin.programHash === undefined
                  ? {}
                  : { programHash: start.origin.programHash }),
                fromLine: start.origin.resumed.fromLine,
                leadIn: start.origin.resumed.leadIn,
                ...(start.origin.resumed.until === undefined
                  ? {}
                  : { until: start.origin.resumed.until }),
                ...(start.origin.resumed.operationStarts === undefined
                  ? {}
                  : { operationStarts: [...start.origin.resumed.operationStarts] }),
              },
            }),
        ...(about !== undefined && 'plan' in about && about.project !== undefined
          ? { project: { ...about.project } }
          : {}),
        lines: program.lines.length,
        sections: program.sections.map((s) => ({ ...s })),
        toolChanges: this.changes.map((c) => ({ ...c })),
      },
      machine: {
        target: start.machine.target,
        ...(start.machine.port === undefined ? {} : { port: { ...start.machine.port } }),
        ...(start.machine.usb === undefined ? {} : { usb: { ...start.machine.usb } }),
        machineKey: start.machine.machineKey,
        ...(start.machine.envelope === undefined
          ? {}
          : {
              envelope: {
                travel: start.machine.envelope.travel,
                homingMask: start.machine.envelope.homingMask,
                pullOff: start.machine.envelope.pullOff,
              },
            }),
        ...(start.machine.plannerBlocks === undefined
          ? {}
          : { plannerBlocks: start.machine.plannerBlocks }),
      },
      workZero: { start: start.workZero, last: start.workZero },
      progress: {
        sent: 0,
        acknowledged: 0,
        executing: 0,
        executingFrom: 'planner',
        sentAt: t,
        acknowledgedAt: t,
        executingAt: t,
      },
      position: { modal: this.modalAt(0) },
    }
    this.section = sectionAt(program.sections, 1)
    this.throttle.take(now, true)
  }

  /**
   * Hardening DF226 RO3: the run's operation record as it is now; answers whether to write at once
   * (an operation's status changed). Also after the end: the stopped operation's status comes then.
   */
  setOperationRecord(record: OperationRecord): boolean {
    const due = !sameStatuses(this.journal.operations, record)
    this.journal = { ...this.journal, operations: structuredClone(record) }
    return due
  }

  /** DF1692: the last plan run's record beside a job that has none of its own. */
  setPlanRecord(record: OperationRecord | undefined): void {
    const { planRecord: _old, ...rest } = this.journal
    this.journal = record === undefined ? rest : { ...rest, planRecord: structuredClone(record) }
  }

  /**
   * Hardening DF172 TS3: the tool setter reference main keeps now (undefined: none); answers
   * whether to write at once (it changed). Also after the end, so a crash later still finds it.
   */
  setToolSetter(kept: KeptSetter | undefined): boolean {
    const was = this.journal.toolSetter
    if (sameKept(was, kept)) return false
    const { toolSetter: _old, ...rest } = this.journal
    this.journal = kept === undefined ? rest : { ...rest, toolSetter: { ...kept } }
    return true
  }

  /** The record as it is now (a copy). */
  snapshot(): RunJournal {
    return structuredClone(this.journal)
  }

  get state(): JournalState {
    return this.journal.state
  }

  /** The machine the run is on (DF172 TS3: the kept setter reference must be of the same). */
  get machineKey(): string {
    return this.start.machine.machineKey
  }

  /**
   * A host status of the job. `estimate`: DF84's executing line, if estimated. Answers whether
   * to write now (a section starts, or the throttle interval has passed).
   */
  status(h: HostStatus, estimate: number | undefined, now: number): boolean {
    if (this.journal.state !== 'running') return false
    const j = h.job
    const t = iso(now)
    const p = this.journal.progress
    const acknowledged = Math.max(p.acknowledged, j?.ackedAtReport ?? 0, (j?.line ?? 1) - 1)
    const sent = Math.max(p.sent, j?.sent ?? 0)
    const exec = executingLine({
      acknowledged,
      estimate,
      reported: j?.reportedLine,
      index: this.index,
      plannerBlocks: this.start.machine.plannerBlocks,
    })
    const executing = Math.max(p.executing, exec.line)
    this.journal = {
      ...this.journal,
      updatedAt: t,
      workZero: { ...this.journal.workZero, last: h.workZero },
      progress: {
        sent,
        acknowledged,
        executing,
        executingFrom: exec.line >= p.executing ? exec.from : p.executingFrom,
        sentAt: sent === p.sent ? p.sentAt : t,
        acknowledgedAt: acknowledged === p.acknowledged ? p.acknowledgedAt : t,
        // the time of the report that placed it: a lower bound that held then
        executingAt: t,
      },
      lastReport: {
        at: t,
        state: h.state,
        mpos: h.mpos,
        wpos: h.wpos,
        wco: [h.mpos[0] - h.wpos[0], h.mpos[1] - h.wpos[1], h.mpos[2] - h.wpos[2]],
        feed: h.feed,
        spindle: h.spindle,
        ...(h.overrides === undefined ? {} : { overrides: { ...h.overrides } }),
        ...(h.buffer === undefined ? {} : { buffer: { ...h.buffer } }),
      },
      position: this.positionAt(executing),
    }
    return this.throttle.take(now, this.sectionChanged(executing))
  }

  /** Lines acknowledged (the host's progress, newer than the last status). */
  progress(acknowledged: number, now: number): boolean {
    if (this.journal.state !== 'running') return false
    const p = this.journal.progress
    if (acknowledged <= p.acknowledged) return false
    this.journal = {
      ...this.journal,
      updatedAt: iso(now),
      progress: { ...p, acknowledged, acknowledgedAt: iso(now) },
    }
    return this.throttle.take(now)
  }

  /**
   * A phase of the job: a tool change, a program pause or a hold writes at once. DF203: a tool
   * change (with the tool it waits for) or a program pause (with its message) is recorded as
   * `waiting` until the job streams again or is held; stopping keeps it (a Stop during the wait).
   */
  phase(
    phase: string,
    now: number,
    detail: {
      readonly toolChange?: { readonly n: number; readonly name: string } | undefined
      readonly message?: string | undefined
    } = {},
  ): boolean {
    if (this.journal.state !== 'running') return false
    if (phase === 'streaming' && this.journal.waiting !== undefined)
      this.journal = withoutWaiting(this.journal)
    if (phase !== 'toolChange' && phase !== 'programPause' && phase !== 'held') return false
    const rest = withoutWaiting(this.journal)
    const t = iso(now)
    const tool = detail.toolChange
    this.journal =
      phase === 'held'
        ? { ...rest, updatedAt: t }
        : {
            ...rest,
            updatedAt: t,
            waiting: {
              kind: phase,
              line: rest.progress.acknowledged,
              at: t,
              ...(tool === undefined ? {} : { tool: { n: tool.n, name: tool.name } }),
              ...(detail.message === undefined ? {} : { message: detail.message.slice(0, 500) }),
            },
          }
    return this.throttle.take(now, true)
  }

  /** An event says why the job is about to end (the end itself follows). */
  flag(reason: InterruptionReason): void {
    if (this.journal.state === 'running') this.flagged ??= reason
  }

  /**
   * The job ended: `ok`, or the error code it failed with. A flagged reason, a lost link
   * (`machine.connection`) or an own restart (`machine.reset`) make it `interrupted`; a Stop
   * (`op.aborted`) `stopped`; any other failure `failed`. Always writes.
   */
  end(
    result: { readonly ok: true } | { readonly ok: false; readonly code: string },
    now: number,
  ): boolean {
    if (this.journal.state !== 'running') return false
    // DF209: a quit stops the run under control (an abort), yet the next launch offers it
    const reason: InterruptionReason | undefined =
      !result.ok && this.flagged === 'appClosed'
        ? 'appClosed'
        : result.ok || result.code === 'op.aborted'
          ? undefined
          : (this.flagged ??
            (result.code === 'machine.connection'
              ? 'connectionLost'
              : result.code === 'machine.reset'
                ? 'controllerReset'
                : undefined))
    const state: JournalState = result.ok
      ? 'done'
      : reason !== undefined
        ? 'interrupted'
        : result.code === 'op.aborted'
          ? 'stopped'
          : 'failed'
    this.journal = {
      // a run that finished waits for nothing
      ...(result.ok ? withoutWaiting(this.journal) : this.journal),
      state,
      ...(reason === undefined ? {} : { reason }),
      updatedAt: iso(now),
    }
    this.throttle.take(now, true)
    return true
  }

  /**
   * DF129 RC5 (Q171): the operator says the machine lost power while the controller stayed on USB
   * power: a run that ended (stopped, failed or interrupted) becomes `interrupted` /
   * `machinePowerLost`. Answers whether it changed (then write it).
   */
  markPowerLost(now: number): boolean {
    const st = this.journal.state
    if (st === 'running' || st === 'done') return false
    this.journal = {
      ...this.journal,
      state: 'interrupted',
      reason: 'machinePowerLost',
      updatedAt: iso(now),
    }
    return true
  }

  private sectionChanged(executing: number): boolean {
    const s = sectionAt(this.start.program.sections, executing)
    if (s === this.section) return false
    this.section = s
    return true
  }

  private modalAt(line: number): RunJournal['position']['modal'] {
    const m = this.modal.modalAt(line)
    const s = m.parser
    return {
      motion: s.motion,
      units: s.metric ? 'mm' : 'inch',
      distance: s.absolute ? 'absolute' : 'incremental',
      feed: s.feed,
      spindle: s.spindle,
      spindleSpeed: s.spindleSpeed,
      toolWord: s.tool,
      plane: m.plane,
      coolant: { ...m.coolant },
    }
  }

  private positionAt(line: number): RunJournal['position'] {
    let tool: { n: number; name: string } | undefined
    for (const c of this.changes) {
      if (c.line > Math.max(1, line)) break
      tool = { n: c.n, name: c.name }
    }
    let op: string | undefined = this.operations[0]?.planOperationId
    for (const o of this.operations) {
      if (o.fromLine > Math.max(1, line)) break
      op = o.planOperationId
    }
    const section = sectionAt(this.start.program.sections, line)
    return {
      ...(tool === undefined ? {} : { tool }),
      ...(op === undefined ? {} : { planOperationId: op }),
      ...(section === undefined ? {} : { section }),
      modal: this.modalAt(line),
    }
  }
}
