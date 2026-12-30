/**
 * The operation record of a run (hardening DF226, slice RO3): each operation of a setup program
 * (or a file) with its status across the jobs of one run — pending, running, done, stopped,
 * completed (stopped) above 90 %, skipped — and, for a stopped one, its **stop line** in the
 * origin program's numbering (the setup's full program, or the file as prepared), so "line 4,705"
 * means the same line in every job. Pure and headless: `MachineClient` starts a record per job
 * (carrying the one before it when the key matches), updates it from the executing line and ends
 * it with the job's outcome; the run journal keeps it (a real connection).
 * Doc: docs/modes/run-operations.md#the-run-record-across-jobs, #operation-status, #stop-line
 */
import { z } from 'zod'
import { Vec3Schema } from './host/protocol'
import { originalLine, type ResumedOrigin } from './interruption'
import {
  fileOperations,
  operationProgress,
  operationStatuses,
  type RunOperation,
} from './operations'
import { RanMovesSchema, type RanMoves } from './ran-moves'

/** Statuses of the record (docs/modes/run-operations.md#operation-status). */
export const RECORD_STATUSES = [
  'pending',
  'running',
  'done',
  'stopped',
  'completedStopped',
  'skipped',
] as const
export type RecordStatus = (typeof RECORD_STATUSES)[number]

/**
 * Why a running operation stopped. `skip` is only read: "Stop and start next" wrote it into journals
 * until it was removed (DF693), and a journal with it still loads.
 */
export const STOPPED_BY = ['user', 'skip', 'failure', 'interruption'] as const
export type StoppedBy = (typeof STOPPED_BY)[number]

/**
 * A stopped operation is completed (stopped) above this share of its estimated time (strictly:
 * 90.0 % is stopped; OQ5).
 */
export const COMPLETED_ABOVE = 0.9

const Line = z.number().int().min(0)
/** Names kept in `since`; the first ones stay. */
const SINCE_MOST = 20

export const RecordEntrySchema = z.object({
  /** The origin program's operation index (a plan's export index; a file's place). */
  index: z.number().int(),
  /** The plan operation; absent for files. */
  id: z.string().max(200).exactOptional(),
  /** Plan workbench PW7: the setup's pass the entry is (`index` is then the pass's index). */
  passId: z.string().max(300).exactOptional(),
  label: z.string().max(500),
  tool: z.object({ n: z.number().int(), name: z.string().max(500) }).exactOptional(),
  /** DF234 LZ4: the laser's name, in place of the tool. */
  laser: z.string().max(200).exactOptional(),
  status: z.enum(RECORD_STATUSES),
  /** Share of its estimated time done (0–1, 3 decimals); 1 when done. */
  progress: z.number(),
  /** Its first and last line in the origin program, when known. */
  first: Line.exactOptional(),
  last: Line.exactOptional(),
  /**
   * Stopped, completed (stopped): the executing line where it stopped, in the origin program's
   * numbering; while running, the line it is at (so an interrupted run keeps it). Absent when the
   * job's lines cannot be mapped to the origin program (a re-entry before any full run of it).
   */
  stopLine: Line.exactOptional(),
  /** The last line the controller had acknowledged then (the upper bound), same numbering. */
  stopAcknowledged: Line.exactOptional(),
  stoppedBy: z.enum(STOPPED_BY).exactOptional(),
  /** The job that last ran it. */
  jobId: z.string().max(200).exactOptional(),
  /** Hardening DF691: which cut it was (`cutKeys`), of a plan's operation. */
  cutKey: z.string().max(100).exactOptional(),
  /** Hardening DF1121: the toolpath it was cut by; absent in records of before. */
  moves: RanMovesSchema.exactOptional(),
  /**
   * Hardening DF1688: its already-cut mark was taken back after it was done: no run that takes it
   * over marks it again. It is still proven cut (docs/modes/cut-state.md#over-a-crash-df1688).
   */
  unmarked: z.literal(true).exactOptional(),
})
export type RecordEntry = z.output<typeof RecordEntrySchema>

/** What is proven cut of one operation (hardening DF691): itself, its passes, or both. */
export const StandsSchema = z.object({
  operationId: z.string().max(200),
  /** Which cut it was (`cutKeys`): proven only while the plan has the same. */
  cutKey: z.string().max(100),
  /** DF1121: the toolpath it was cut by; absent: not recorded, or the operator's word (DF1186). */
  moves: RanMovesSchema.exactOptional(),
  ids: z.array(z.string().max(300)).readonly(),
})
export type Stands = z.output<typeof StandsSchema>

export const OperationRecordSchema = z.object({
  /** What jobs carry it: the plan, setup and `planHash`, or the file and its SHA-256. */
  key: z.string().max(5000),
  /** The job that last updated it. */
  jobId: z.string().max(200),
  /**
   * DF226 RO5: SHA-256 of the origin program the stop lines number (`programHash`), when a job of
   * the record ran it in full or from a line; a resume at a stop line needs the same program.
   */
  programHash: z.string().max(100).exactOptional(),
  operations: z.array(RecordEntrySchema).readonly(),
  /** DF691: the plan and setup the jobs ran; absent for files. */
  plan: z.object({ planId: z.string().max(200), setupId: z.string().max(200) }).exactOptional(),
  /**
   * Hardening DF691: what was proven cut when the last job started, of this and the earlier
   * setups (plan operations and passes by id, with their `cutKey`), less what that job cuts
   * itself; with its own done operations, what the next start may count on (`earlierCuts`).
   */
  stands: z.array(StandsSchema).readonly().exactOptional(),
  /** DF691: the entry (`index`) the last job started inside, past the line it had stopped at. */
  partial: z.number().int().exactOptional(),
  /** Hardening DF694: ISO time the last job ended (absent while it runs), for the piece choice. */
  endedAt: z.string().max(40).exactOptional(),
  /**
   * Hardening DF1234: the work zero (G54, machine mm) the last job cut at, and where the plan had it
   * on the setup's stock (mm from the corner), for `zeroMovedSince`.
   */
  workZero: Vec3Schema.exactOptional(),
  zeroAt: z.tuple([z.number(), z.number()]).exactOptional(),
  /**
   * DF1692: the X/Y zero moved between two cuts in this piece, also when it was moved back: what is
   * cut lies not where the plan's coordinates say. Until a new piece.
   */
  zeroMoved: z.literal(true).exactOptional(),
  /** DF691: the jobs ran on a real machine (a record of the virtual one proves nothing there). */
  real: z.literal(true).exactOptional(),
  /**
   * DF1692: what also cut this piece, by name, and is not in `operations` as the plan has it now: a
   * file or a quick cut run after it, an operation cut before it was changed in the plan. No place
   * on the stock top is known to stand.
   */
  since: z.array(z.string().max(500)).max(SINCE_MOST).readonly().exactOptional(),
})
export type OperationRecord = z.output<typeof OperationRecordSchema>

/**
 * The record's key of a run (docs/modes/run-operations.md#the-run-record-across-jobs): plan, setup
 * and `planHash`, or the file's path and the origin program's hash; none for a job without a plan
 * or a file (quick and calibration cuts keep no record).
 */
export function recordKey(
  about:
    | {
        readonly plan?: { readonly planId: string; readonly setupId: string }
        readonly planHash?: string | undefined
        readonly file?: { readonly path: string }
        readonly origin?: { readonly programHash?: string | undefined } | undefined
      }
    | undefined,
): string | undefined {
  if (about?.plan !== undefined)
    return `plan:${about.plan.planId}:${about.plan.setupId}:${about.planHash ?? ''}`
  if (about?.file !== undefined) return `file:${about.file.path}:${about.origin?.programHash ?? ''}`
  return undefined
}

/**
 * DF1692: the record of the last plan run on a connection (`serial`: a real machine), also after a
 * file or a quick cut there, or a run on the other kind of connection.
 * Doc: docs/modes/run-operations.md#what-else-ran-df1692
 */
export const planRecordOf = (
  status: {
    readonly operationRecord?: OperationRecord
    readonly planRecord?: OperationRecord
  },
  serial: boolean,
): OperationRecord | undefined =>
  [status.operationRecord, status.planRecord].find(
    (r) => r?.plan !== undefined && (r.real === true) === serial,
  )

/** DF1692: `record` after `names` cut the same piece; itself when it says so already. */
export function cutSince(record: OperationRecord, names: readonly string[]): OperationRecord {
  const was = record.since ?? []
  const since = [...new Set([...was, ...names.map((n) => n.slice(0, 500))])].slice(0, SINCE_MOST)
  return since.length === was.length ? record : { ...record, since }
}

/** Whether the record with `key` is of the setup or file `about` runs, whatever was edited since. */
export function sameWork(
  key: string | undefined,
  about: {
    readonly plan?: { readonly planId: string; readonly setupId: string }
    readonly file?: { readonly path: string }
  },
): boolean {
  const of =
    about.plan !== undefined
      ? `plan:${about.plan.planId}:${about.plan.setupId}:`
      : `file:${about.file?.path ?? ''}:`
  return key?.startsWith(of) === true
}

/**
 * How a job's program relates to the origin program: the program itself (`full`), a start at a
 * line (`lines`: the lead-in, then the origin from `fromLine` on, DF129 RC2) or an operation
 * re-entry (`reentry`, M5: the post's own program from an operation on; its operations keep their
 * export index, and their lines after the re-entry's own are the origin's).
 */
export type RecordFrame =
  | { readonly kind: 'full' }
  | {
      readonly kind: 'lines'
      readonly fromLine: number
      readonly leadIn: number
      /** DF226 RO5: the last origin line before a lead-out ("Stop after"). */
      readonly until?: number | undefined
    }
  /** DF691 `apart`: the operations an unproven one changed: no line of theirs is the origin's. */
  | { readonly kind: 'reentry'; readonly apart?: readonly string[] }

/**
 * A file's operations when the job started it at a line (DF129 RC2): each takes the index, label
 * and tool of the whole file's operation holding its last line (`fileOperations` of the prepared
 * file), so the record matches across jobs; operations of the lead-in alone keep their own (the
 * record leaves them out).
 */
export function inOriginFile(ops: readonly RunOperation[], resumed: ResumedOrigin): RunOperation[] {
  const origin = fileOperations(resumed.lines, new Float64Array(resumed.lines.length))
  return ops.map((op) => {
    if (op.last <= resumed.leadIn) return op
    const line = originalLine(op.last, resumed)
    const o = origin.find((x) => x.first <= line && line <= x.last)
    if (o === undefined) return op
    const { tool: _t, laser: _l, ...rest } = op
    return {
      ...rest,
      originIndex: o.index,
      label: o.label,
      ...(o.tool === undefined ? {} : { tool: { ...o.tool } }),
      ...(o.laser === undefined ? {} : { laser: o.laser }),
    }
  })
}

/** A job's operation in the record's terms: its origin index and lines, when known. */
interface Placed {
  readonly op: RunOperation
  readonly index: number
  readonly first?: number | undefined
  readonly last?: number | undefined
}

const keyOf = (op: RunOperation): number => op.originIndex ?? op.index

/** The job's operations placed in the origin program (a lead-in-only operation has no place). */
function place(
  ops: readonly RunOperation[],
  frame: RecordFrame,
  base: ReadonlyMap<number, RecordEntry>,
): Placed[] {
  const out: Placed[] = []
  for (const op of ops) {
    const index = keyOf(op)
    const known = base.get(index)
    if (frame.kind === 'full') out.push({ op, index, first: op.first, last: op.last })
    else if (frame.kind === 'lines') {
      if (op.last <= frame.leadIn) continue
      const resumed = frame
      out.push({
        op,
        index,
        // the operation holding the resume line starts after the lead-in: its first is earlier
        first: op.first <= frame.leadIn + 1 ? known?.first : originalLine(op.first, resumed),
        last: originalLine(op.last, resumed),
      })
    } else out.push({ op, index, first: known?.first, last: known?.last })
  }
  return out
}

/**
 * Line `line` (1-based) of the job's program, inside `p`'s operation, in the origin program's
 * numbering; undefined when unknown. A re-entry's operation matches the origin's from its end
 * (only its start differs: the re-entry's lift, tool change and approach).
 */
function toOrigin(line: number, frame: RecordFrame, p: Placed): number | undefined {
  if (line <= 0) return undefined
  if (frame.kind === 'full') return line
  if (frame.kind === 'lines') return originalLine(line, frame)
  if (p.first === undefined || p.last === undefined) return undefined
  if (p.op.id !== undefined && frame.apart?.includes(p.op.id) === true) return undefined
  return Math.max(p.first, p.last - (p.op.last - Math.min(line, p.op.last)))
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000

function entryOf(p: Placed, jobId: string, cuts: StartCuts | undefined): RecordEntry {
  const { op } = p
  const cutKey = op.id === undefined ? undefined : cuts?.keys?.[op.id]
  const moves = op.id === undefined ? undefined : cuts?.moves?.[op.id]
  return {
    index: p.index,
    ...(op.id === undefined ? {} : { id: op.id }),
    ...(op.passId === undefined ? {} : { passId: op.passId }),
    label: op.label,
    ...(op.tool === undefined ? {} : { tool: { ...op.tool } }),
    ...(op.laser === undefined ? {} : { laser: op.laser }),
    status: 'pending',
    progress: 0,
    ...(p.first === undefined ? {} : { first: p.first }),
    ...(p.last === undefined ? {} : { last: p.last }),
    jobId,
    ...(cutKey === undefined ? {} : { cutKey }),
    ...(moves === undefined ? {} : { moves }),
  }
}

const byIndex = (a: RecordEntry, b: RecordEntry): number => a.index - b.index

/**
 * The record a job starts (docs/modes/run-operations.md#the-run-record-across-jobs): the record
 * before it when the key matches (else a new one), with every operation the job streams pending
 * again and the ones it leaves out as they were — pending ones become skipped (left out by the
 * start point). `ops`: the job's operations (`programOperations`). A plan's record of the other
 * kind of connection is not carried (DF694): what the virtual machine cut is in no real piece.
 */
export function startRecord(
  last: OperationRecord | undefined,
  key: string,
  jobId: string,
  ops: readonly RunOperation[],
  frame: RecordFrame,
  /** DF226 RO5: the origin program's hash as the job knows it (`RunOrigin.programHash`). */
  programHash?: string,
  /** DF691: what the start counted on (`JobAbout.cuts`), and the kind of connection. */
  cuts?: StartCuts,
): OperationRecord {
  const before = cuts !== undefined && (last?.real === true) !== cuts.real ? undefined : last
  const carried = before?.key === key ? before.operations : []
  // a re-entry streams the post's own program, not the origin: the hash before it stays
  const hash =
    frame.kind === 'reentry' ? (before?.key === key ? before.programHash : undefined) : programHash
  const base = new Map(carried.map((e) => [e.index, e]))
  const placed = place(ops, frame, base)
  const streamed = new Set(placed.map((p) => p.index))
  const operations: RecordEntry[] = carried
    .filter((e) => !streamed.has(e.index))
    .map((e) =>
      e.status === 'pending' || e.status === 'running'
        ? { ...e, status: 'skipped' as const, progress: 0 }
        : e,
    )
  for (const p of placed) operations.push(entryOf(p, jobId, cuts))
  const first = placed.reduce<number | undefined>(
    (a, p) => (a === undefined || p.index < a ? p.index : a),
    undefined,
  )
  // what the job cuts itself is proven by its own statuses, not by what was there before
  const recut = new Set(placed.flatMap((p) => [p.op.id, p.op.passId]))
  const stands = (cuts?.stands ?? []).flatMap((s) => {
    const ids = s.ids.filter((id) => !recut.has(id))
    return ids.length === 0 ? [] : [{ ...s, ids }]
  })
  // a file from its beginning may be on another blank; no one is asked
  const moved =
    cuts === undefined
      ? frame.kind === 'lines' && before?.key === key && before.zeroMoved === true
      : cuts.zeroMoved === true
  return {
    key,
    jobId,
    ...(moved ? { zeroMoved: true as const } : {}),
    ...(hash === undefined ? {} : { programHash: hash }),
    operations: operations.sort(byIndex),
    ...(cuts?.plan === undefined ? {} : { plan: cuts.plan }),
    ...(stands.length === 0 ? {} : { stands }),
    ...(cuts?.partial === true && first !== undefined ? { partial: first } : {}),
    ...(cuts?.zeroAt === undefined ? {} : { zeroAt: [...cuts.zeroAt] as [number, number] }),
    ...(cuts?.real === true ? { real: true as const } : {}),
    ...(cuts?.since === undefined || cuts.since.length === 0
      ? {}
      : { since: cuts.since.slice(0, SINCE_MOST) }),
  }
}

/** A feed move, or a canned cycle (`G1`, `G01`, `G1.0`; not `G10`, `G38.2`). */
const CUTTING_WORD = /G0*(?:[123]|7[36]|8[1-9])(?:\.0*)?(?![\d.])/i
/** A rapid: from here on a line without a motion word is one too. */
const RAPID_WORD = /G0+(?:\.0*)?(?![\d.])/i
/** Axis words that are no move by themselves: `G10`, `G28`, `G30`, `G38.x`, `G92`. */
const NO_MODAL_MOVE = /G(?:10|28|30|38|92)(?!\d)/i

/**
 * DF1644: the program's first line (1-based) that may cut; undefined: none does. A move before any
 * motion word counts: it runs in the mode the last program left, and `M30` leaves `G1`.
 */
export function firstCutLine(lines: readonly string[]): number | undefined {
  let rapid = false
  const i = lines.findIndex((l) => {
    const code = l.replace(/\([^)]*\)|;.*|\s/g, '')
    if (CUTTING_WORD.test(code)) return true
    if (RAPID_WORD.test(code)) rapid = true
    return !rapid && /[XYZ]/i.test(code) && !NO_MODAL_MOVE.test(code)
  })
  return i < 0 ? undefined : i + 1
}

/**
 * DF1644: the record that stands while job `jobId` has cut nothing: the one before it, as the
 * job's own when it is of the same program (`key`), so the program's list still shows it.
 * Undefined: none, or of the other kind of connection. `powerLost`: the machine lost power in the
 * run before, so where it stopped is not known: that is said by its last run, which the job's
 * replaces, so the record goes on without the stop lines.
 * Doc: docs/modes/run-operations.md#a-run-that-cut-nothing-df1644
 */
export function standingRecord(
  last: OperationRecord | undefined,
  job: { readonly jobId: string; readonly key: string | undefined; readonly real: boolean },
  powerLost = false,
): OperationRecord | undefined {
  if (last === undefined || (last.real === true) !== job.real) return undefined
  const before = powerLost ? withoutStopLines(last) : last
  if (before.key !== job.key) return before
  // the entries of the record's own job go along: what they prove is read by that match
  const operations = before.operations.map((e) =>
    e.jobId === before.jobId ? { ...e, jobId: job.jobId } : e,
  )
  return { ...before, jobId: job.jobId, operations }
}

const withoutStopLines = (r: OperationRecord): OperationRecord => ({
  ...r,
  operations: r.operations.map(({ stopLine: _l, stopAcknowledged: _a, ...e }) => e),
})

/** DF691: what a start counted on, for its record. */
export interface StartCuts {
  readonly stands: readonly Stands[]
  /** The plan's `cutKeys` as streamed, by operation id. */
  readonly keys?: Readonly<Record<string, string>>
  /** DF1121: the plan's own toolpaths as streamed, by operation id (`PlanExport.ranMoves`). */
  readonly moves?: Readonly<Record<string, RanMoves>>
  readonly plan?: { readonly planId: string; readonly setupId: string }
  /** It started inside an operation, past the line that one had stopped at. */
  readonly partial?: boolean
  /** DF1234: where the plan has the work zero on the setup's stock (mm from its corner). */
  readonly zeroAt?: readonly [number, number]
  /** DF1692: what cut the piece besides (`OperationRecord.since`). */
  readonly since?: readonly string[]
  /** DF1692: `OperationRecord.zeroMoved` of the record it goes on with. */
  readonly zeroMoved?: true
  readonly real: boolean
}

/** The job's side of an update: its operations, how they map, its timeline. */
export interface RecordJob {
  readonly jobId: string
  readonly ops: readonly RunOperation[]
  readonly frame: RecordFrame
  readonly timeline: Float64Array
}

/**
 * The record while the job streams: its operations pending, running (with progress and the line it
 * is at) or done by the executing line (`operationStatuses`: done only once the line passed it).
 */
export function liveRecord(
  record: OperationRecord,
  job: RecordJob,
  executing: number | undefined,
): OperationRecord {
  const base = new Map(record.operations.map((e) => [e.index, e]))
  const placed = place(job.ops, job.frame, base)
  const statuses = operationStatuses(
    placed.map((p) => p.op),
    executing,
  )
  const next = new Map(base)
  placed.forEach((p, i) => {
    const e = base.get(p.index)
    if (e === undefined) return
    const s = statuses[i]!
    const progress =
      s === 'done' ? 1 : s === 'running' ? operationProgress(p.op, job.timeline, executing!) : 0
    const line = s === 'running' ? toOrigin(executing!, job.frame, p) : undefined
    const { stopLine: _l, stopAcknowledged: _a, stoppedBy: _b, ...rest } = e
    next.set(p.index, {
      ...rest,
      status: s,
      progress: round3(progress),
      ...(line === undefined ? {} : { stopLine: line }),
    })
  })
  return { ...record, jobId: job.jobId, operations: [...next.values()].sort(byIndex) }
}

/** How a job ended, for its record. */
export interface RecordEnd {
  readonly outcome: 'done' | 'stopped' | 'failed'
  /** Who stopped it (not `done`). */
  readonly by: Exclude<StoppedBy, 'skip'>
  /** The executing line at the end (1-based; undefined: never estimated). */
  readonly executing: number | undefined
  /** The lines the controller had acknowledged. */
  readonly acknowledged: number
  /** It ended while waiting at a tool change (nothing of the operation waited for was cut). */
  readonly atToolChange: boolean
}

/**
 * The record when the job ends (docs/modes/run-operations.md#operation-status): `done` → every
 * operation streamed is done; otherwise those the executing line passed are done, the one it is in
 * is stopped, or completed (stopped) above `COMPLETED_ABOVE`, or skipped when nothing of it was cut
 * (progress 0, or the run waited at its tool change), with its stop line and who stopped it; later
 * ones stay pending.
 */
export function endRecord(
  record: OperationRecord,
  job: RecordJob,
  end: RecordEnd,
): OperationRecord {
  const live = liveRecord(record, job, end.outcome === 'done' ? undefined : end.executing)
  const base = new Map(live.operations.map((e) => [e.index, e]))
  const placed = place(job.ops, job.frame, base)
  for (const p of placed) {
    const e = base.get(p.index)
    if (e === undefined) continue
    if (end.outcome === 'done') {
      base.set(p.index, { ...e, status: 'done', progress: 1 })
      continue
    }
    if (e.status !== 'running') continue
    const line = end.executing ?? 0
    const stopLine = toOrigin(line, job.frame, p)
    const acked = toOrigin(Math.max(line, end.acknowledged), job.frame, p)
    const status: RecordStatus =
      end.atToolChange || e.progress <= 0
        ? 'skipped'
        : e.progress > COMPLETED_ABOVE
          ? 'completedStopped'
          : 'stopped'
    const { stopLine: _l, ...rest } = e
    base.set(p.index, {
      ...rest,
      status,
      ...(status === 'skipped' ? { progress: 0 } : {}),
      ...(status === 'skipped' || stopLine === undefined ? {} : { stopLine }),
      ...(status === 'skipped' || acked === undefined ? {} : { stopAcknowledged: acked }),
      ...(status === 'skipped' ? {} : { stoppedBy: end.by }),
    })
  }
  return { ...live, operations: [...base.values()].sort(byIndex) }
}

/**
 * A record read from the run journal of a run that did not end (a crash, a lost machine): the
 * operation it was running is stopped or completed (stopped) at its last journaled progress and
 * line, by `interruption` (docs/modes/run-operations.md#operation-status).
 */
export function interruptedRecord(record: OperationRecord): OperationRecord {
  return {
    ...record,
    operations: record.operations.map((e) =>
      e.status !== 'running'
        ? e
        : e.progress <= 0
          ? (({ stopLine: _l, ...rest }) => ({ ...rest, status: 'skipped' as const }))(e)
          : {
              ...e,
              status: e.progress > COMPLETED_ABOVE ? 'completedStopped' : 'stopped',
              stoppedBy: 'interruption',
            },
    ),
  }
}

/**
 * DF1652: the record after "The machine lost power": the controller went on without the motors,
 * from when is not known, so nothing job `jobId` streamed counts as cut. Its operations are stopped
 * at no known line (so they start again at their beginning); those of the jobs before it, which it
 * did not stream, stay. Doc: docs/modes/run-recovery.md#what-a-run-cut-before-the-power-went-df1652
 */
export function powerLostRecord(record: OperationRecord, jobId: string): OperationRecord {
  return {
    ...record,
    operations: record.operations.map((e) => {
      if (e.jobId !== jobId || e.status === 'pending' || e.status === 'skipped') return e
      const { stopLine: _l, stopAcknowledged: _a, ...rest } = e
      return { ...rest, status: 'stopped', progress: 0, stoppedBy: 'interruption' }
    }),
  }
}

/**
 * DF1688: the record after the already-cut marks of `ids` (plan operations) were taken back: those
 * done by now keep that until a job streams them again (`startRecord`); the same record when none is.
 */
export function unmarkedRecord(record: OperationRecord, ids: ReadonlySet<string>): OperationRecord {
  const done = (id: string) => record.operations.every((e) => e.id !== id || e.status === 'done')
  const hit = (e: RecordEntry) =>
    e.id !== undefined && e.unmarked !== true && ids.has(e.id) && done(e.id)
  if (!record.operations.some(hit)) return record
  return {
    ...record,
    operations: record.operations.map((e) => (hit(e) ? { ...e, unmarked: true as const } : e)),
  }
}

/** DF1688: the plan operations of `record` whose mark was taken back since they were done. */
export const unmarkedIds = (record: OperationRecord | undefined): ReadonlySet<string> =>
  new Set(
    record?.operations.flatMap((e) => (e.unmarked === true && e.id !== undefined ? [e.id] : [])),
  )

/** Whether two records say the same statuses (a journal write is due when they do not). */
export function sameStatuses(a: OperationRecord | undefined, b: OperationRecord): boolean {
  if (a === undefined || a.key !== b.key || a.operations.length !== b.operations.length)
    return false
  return a.operations.every((e, i) => {
    const o = b.operations[i]!
    return e.index === o.index && e.status === o.status
  })
}
