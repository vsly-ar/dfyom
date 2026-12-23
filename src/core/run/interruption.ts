/**
 * The interruption record of the last run (hardening DF129, slice RC5): what the recovery panel and
 * agents read in `run.status.get` → `lastRun.interruption` – why the run ended without DFYOM
 * wanting it to, where the machine was (the last report, the tool, the operation, the spindle),
 * the range of lines that may have been running, and the suggested resume point (Q160). Every
 * line is a line of the **original** program: a run that itself started at a line (a lead-in plus
 * the program from the line on) is mapped back, so a resume always refers to the program as
 * exported or read. Pure and headless; `MachineClient` builds it from the run record (journal.ts).
 * Doc: docs/modes/run-recovery.md#agent-api, #implementation-rc5
 */
import { z } from 'zod'
import { PortSchema, TARGET_KINDS, Vec3Schema } from './host/protocol'
import type { RunJournal } from './journal'
import { headAt, headChanges } from '../post/grbl/head-change'
import { nearStop } from './near-stop'
import {
  lowerBound,
  resumePoints,
  scanProgram,
  suggestResume,
  type ResumePoint,
  type ScannedLine,
} from './recovery'

/** Why a run ended without DFYOM wanting it to (docs/modes/run-recovery.md#what-dfyom-keeps). */
export const INTERRUPTION_REASONS = [
  'connectionLost',
  'controllerReset',
  'hostExit',
  'machinePowerLost',
  'appCrashed',
  // DF209: DFYOM was quit during the run (the host stopped it under control); reopened at launch
  'appClosed',
] as const
export type InterruptionReason = (typeof INTERRUPTION_REASONS)[number]

/**
 * Where the executing line comes from: `reported` – GRBL's `Ln:` (a controller built with line
 * numbers, a program with `N` words); `estimate` – DF84's estimate from `Bf` and the position;
 * `planner` – the acknowledged lines minus a full planner (no estimate yet).
 */
export const EXECUTING_SOURCES = ['reported', 'estimate', 'planner'] as const

/**
 * DF203: what the run was waiting at when it ended: a tool change (the tool it waited for) or a
 * program pause (its message). Nothing was cutting then.
 * Doc: docs/modes/run-recovery.md#waiting-at-a-change-hardening-df203
 */
export const WAIT_KINDS = ['toolChange', 'programPause'] as const
export const WaitingSchema = z.object({
  kind: z.enum(WAIT_KINDS),
  tool: z.object({ n: z.number().int(), name: z.string().max(500) }).exactOptional(),
  message: z.string().max(500).exactOptional(),
})
export type Waiting = z.output<typeof WaitingSchema>

const PointSchema = z.object({
  line: z.number().int(),
  /** `near`: inside a pass, shortly before the stop (DF1222). */
  kind: z.enum(['operation', 'pass', 'near']),
  label: z.string().exactOptional(),
})

/** What a file run's file is at launch: its hash unchanged, changed, or no longer at its path. */
export const LAUNCH_FILE_STATES = ['same', 'changed', 'missing'] as const
export type LaunchFileState = (typeof LAUNCH_FILE_STATES)[number]

/**
 * DF129 RC6: an interruption read from the run journal at launch (the app or the computer died
 * during the run, or the app was quit after an interruption): the connection to come back to
 * (never opened by itself, Q158), the project or file the run was from and whether it is still
 * there, and whether the kept program copy was found (the suggestion needs it).
 * Doc: docs/modes/run-recovery.md#implementation-rc6
 */
export const LaunchSchema = z.object({
  machine: z.object({
    target: z.enum(TARGET_KINDS),
    port: PortSchema.exactOptional(),
    usb: z
      .object({
        serialNumber: z.string().exactOptional(),
        vendorId: z.string().exactOptional(),
        productId: z.string().exactOptional(),
      })
      .exactOptional(),
  }),
  /** A plan run's project: its id, its file once saved, and whether that file is gone. */
  project: z
    .object({ id: z.string(), path: z.string().exactOptional(), missing: z.boolean() })
    .exactOptional(),
  /** A plan run's plan and setup, by name. */
  plan: z
    .object({
      planName: z.string(),
      setupName: z.string(),
      setup: z.number().int(),
      setups: z.number().int(),
    })
    .exactOptional(),
  /** A file run's file at its path (Q170: it resumes by line only while `same`). */
  file: z.enum(LAUNCH_FILE_STATES).exactOptional(),
  /** The kept copy of the program was found with the journal's hash (else no suggestion). */
  program: z.boolean(),
})
export type LaunchInfo = z.output<typeof LaunchSchema>

/** `lastRun.interruption` (docs/modes/run-recovery.md#agent-api). Lines: the original program's. */
export const InterruptionSchema = z.object({
  reason: z.enum(INTERRUPTION_REASONS),
  /** ISO time the run ended (main's clock); `startedAt` when it started. */
  at: z.string(),
  startedAt: z.string(),
  /** Lines of the original program. */
  lines: z.number().int(),
  /** Written to the controller: the upper bound of where it stopped. */
  sent: z.number().int(),
  /** Acknowledged (in the planner). */
  acknowledged: z.number().int(),
  /** Moving at the last report (0: none yet): the lower bound. */
  executing: z.number().int(),
  executingFrom: z.enum(EXECUTING_SOURCES),
  /** The last status report of the run (mm, machine and work). */
  lastReport: z
    .object({
      at: z.string(),
      state: z.string(),
      mpos: Vec3Schema,
      wpos: Vec3Schema,
      feed: z.number(),
      spindle: z.number(),
    })
    .exactOptional(),
  /** G54 (machine, mm) at the run's start and as last reported. */
  workZero: z.object({ start: Vec3Schema, last: Vec3Schema }),
  tool: z.object({ n: z.number().int(), name: z.string() }).exactOptional(),
  /** The plan operation and the section label (operation or tool run) at the executing line. */
  operation: z
    .object({ planOperationId: z.string().exactOptional(), label: z.string().exactOptional() })
    .exactOptional(),
  /** DF203: the run was waiting at a tool change or a program pause (nothing was cutting). */
  waiting: WaitingSchema.exactOptional(),
  /** The programmed spindle at the executing line (rpm; `off` when stopped). */
  spindle: z.object({ dir: z.enum(['off', 'cw', 'ccw']), rpm: z.number() }),
  /** SHA-256 of the original program: pass it with `fromLine` to `run.job.start`. */
  programHash: z.string().exactOptional(),
  /** The suggested resume point (Q160) and the operation start it belongs to ("safest"). */
  suggestion: PointSchema.exactOptional(),
  /** DF1222: with a `near` suggestion, the start of its pass. */
  pass: PointSchema.exactOptional(),
  safest: PointSchema.exactOptional(),
  /**
   * DF129 RC6: the interrupted run itself started at a line: that line and its lead-in's length,
   * to find the original lines in the streamed program (the gCode panel's range).
   */
  resumedRun: z.object({ fromLine: z.number().int(), leadIn: z.number().int() }).exactOptional(),
  /** DF129 RC6: read from the run journal at launch. */
  launch: LaunchSchema.exactOptional(),
})
export type Interruption = z.output<typeof InterruptionSchema>

/**
 * A run that started at a line (DF129 RC2): the original program's lines and resume points, and
 * how the streamed program maps to it (`leadIn` lines, then the original from `fromLine` on).
 */
export interface ResumedOrigin {
  readonly fromLine: number
  readonly leadIn: number
  /**
   * DF226 RO5 ("Stop after"): the last original line the run streamed before its lead-out; the
   * lead-out's lines map to it (absent: the program ran to its end).
   */
  readonly until?: number | undefined
  readonly lines: readonly string[]
  /** A plan's operation lines in the original program (`resumePoints`' operation starts). */
  readonly operationStarts?: readonly number[] | undefined
  /** DF225 U3: the original program's line roles (a plan's, in this session; not journaled). */
  readonly lineRoles?: Uint8Array | undefined
}

/** What the run's lines refer to: the original program's hash, and its lead-in when resumed. */
export interface RunOrigin {
  readonly programHash?: string | undefined
  readonly resumed?: ResumedOrigin | undefined
}

/**
 * Line `line` (1-based) of the streamed program as a line of the original program: a lead-in line
 * is the resume line itself (nothing of the program ran yet), a later one shifted back, a lead-out
 * line (DF226 RO5) the last line before it; 0 stays 0.
 */
export function originalLine(
  line: number,
  resumed:
    | (Pick<ResumedOrigin, 'fromLine' | 'leadIn' | 'until'> & Partial<Pick<ResumedOrigin, 'lines'>>)
    | undefined,
): number {
  if (resumed === undefined || line <= 0) return line
  if (line <= resumed.leadIn) return resumed.fromLine
  return Math.min(line - resumed.leadIn + resumed.fromLine - 1, resumed.until ?? Infinity)
}

const pointOf = (p: z.output<typeof PointSchema>): z.output<typeof PointSchema> => ({
  line: p.line,
  kind: p.kind,
  ...(p.label === undefined ? {} : { label: p.label }),
})

/** DF1222: the point near a stop; none for a laser, whose beam would burn the same place again. */
function nearIn(
  lines: readonly string[],
  scan: readonly ScannedLine[],
  points: readonly ResumePoint[],
  lower: number,
  first: number,
): z.output<typeof PointSchema> | undefined {
  const line = nearStop(scan, points, lower, first)
  if (line === undefined) return undefined
  const heads = headChanges(lines)
  if (heads.isErr() || headAt(heads.unwrap(), line) === 'laser') return undefined
  return { line, kind: 'near' }
}

/**
 * The interruption of a run from its final record (`state: interrupted`, or a Stop the operator
 * then marked `machinePowerLost`): lines mapped to the original program, and the suggestion –
 * near where it stopped (DF1222, `nearStop`), else the latest resume point at or before the lower
 * bound (Q160); for `machinePowerLost` the
 * operation start, since the progress after the power went is fiction (Q171). `program`: the
 * streamed program's lines; `operationStarts`: a plan's operation lines in it (not resumed).
 */
export function interruptionOf(
  record: RunJournal,
  reason: InterruptionReason,
  input: {
    readonly program: readonly string[]
    readonly operationStarts?: readonly number[] | undefined
    /** DF225 U3: the streamed program's line roles (a plan run in this session, not resumed). */
    readonly lineRoles?: Uint8Array | undefined
    readonly origin?: RunOrigin | undefined
    /**
     * The run was waiting at a tool change or pause when it ended (the client's own view; the
     * record's `waiting` says it too since DF203, also after a launch).
     */
    readonly waiting?: boolean | undefined
  },
): Interruption {
  const resumed = input.origin?.resumed
  const map = (l: number) => originalLine(l, resumed)
  const p = record.progress
  const lines = resumed?.lines ?? input.program
  // DF225 U3: pass starts by role when the run's program had a line map
  const lineRoles = resumed !== undefined ? resumed.lineRoles : input.lineRoles
  const scan = scanProgram(lines, { lineRoles })
  const points = resumePoints(
    scan,
    resumed !== undefined
      ? resumed.operationStarts === undefined
        ? {}
        : { operationStarts: resumed.operationStarts }
      : input.operationStarts === undefined || input.operationStarts.length === 0
        ? {}
        : { operationStarts: input.operationStarts },
  )
  // a resumed run's own start line is a point to come back to (an interruption in its lead-in
  // suggests the same start again, docs/modes/run-recovery.md#edge-cases)
  if (resumed !== undefined && !points.some((x) => x.line === resumed.fromLine)) {
    const i = points.findIndex((x) => x.line > resumed.fromLine)
    points.splice(i < 0 ? points.length : i, 0, { line: resumed.fromLine, kind: 'pass' })
  }
  const executing = map(p.executing)
  const acknowledged = map(p.acknowledged)
  const wait = record.waiting
  const waitingAt =
    wait !== undefined ? map(wait.line) : input.waiting === true ? acknowledged : undefined
  const at = { executing, acknowledged, plannerBlocks: record.machine.plannerBlocks }
  const s = suggestResume(points, {
    ...at,
    ...(waitingAt === undefined ? {} : { waitingAt }),
  })
  const near =
    reason === 'machinePowerLost' || waitingAt !== undefined || s === undefined
      ? undefined
      : nearIn(lines, scan, points, lowerBound(at), s.safest.line)
  const suggestion = reason === 'machinePowerLost' ? s?.safest : (near ?? s?.suggestion)
  const section =
    record.position.section === 'Lead-in'
      ? record.job.sections.find((x) => x.label !== 'Lead-in')?.label
      : record.position.section
  const r = record.lastReport
  const op = record.position.planOperationId
  const hash =
    input.origin?.programHash ?? (resumed === undefined ? record.job.programHash : undefined)
  return {
    reason,
    at: record.updatedAt,
    startedAt: record.startedAt,
    lines: lines.length,
    sent: map(p.sent),
    acknowledged,
    executing,
    executingFrom: p.executingFrom,
    ...(r === undefined
      ? {}
      : {
          lastReport: {
            at: r.at,
            state: r.state,
            mpos: r.mpos,
            wpos: r.wpos,
            feed: r.feed,
            spindle: r.spindle,
          },
        }),
    workZero: { start: record.workZero.start, last: record.workZero.last },
    ...(record.position.tool === undefined ? {} : { tool: { ...record.position.tool } }),
    ...(op === undefined && section === undefined
      ? {}
      : {
          operation: {
            ...(op === undefined ? {} : { planOperationId: op }),
            ...(section === undefined ? {} : { label: section }),
          },
        }),
    ...(wait === undefined
      ? {}
      : {
          waiting: {
            kind: wait.kind,
            ...(wait.tool === undefined ? {} : { tool: { ...wait.tool } }),
            ...(wait.message === undefined ? {} : { message: wait.message }),
          },
        }),
    spindle: { dir: record.position.modal.spindle, rpm: record.position.modal.spindleSpeed },
    ...(hash === undefined ? {} : { programHash: hash }),
    ...(suggestion === undefined ? {} : { suggestion: pointOf(suggestion) }),
    ...(near === undefined || s === undefined ? {} : { pass: pointOf(s.suggestion) }),
    ...(s === undefined ? {} : { safest: pointOf(s.safest) }),
    ...(resumed === undefined
      ? {}
      : { resumedRun: { fromLine: resumed.fromLine, leadIn: resumed.leadIn } }),
  }
}

/**
 * Line `line` (1-based) of the original program in the program a run streamed: shifted past the
 * lead-in of a run that started at a line; undefined for a line before that start (not streamed).
 */
export function streamedLine(
  line: number,
  resumed: { readonly fromLine: number; readonly leadIn: number } | undefined,
): number | undefined {
  if (resumed === undefined) return line
  if (line < resumed.fromLine) return undefined
  return line - resumed.fromLine + 1 + resumed.leadIn
}
