/**
 * The operations of a run program and where the run is in them (hardening DF226, slice RO1):
 * `programTimeline` gives each line's estimated end time (the A7 planner model over the program
 * text, the export's `estimatedSeconds` replayed), `programOperations` the operations in
 * machining order (from the export's line map, DF225 R2; files from their tool changes and
 * operation comments), `currentOperation` the operation at the executing line (DF84) with its
 * progress by time and the time left at the run's pace. Pure and headless; `MachineClient`
 * computes them per job and puts the current operation in `run.status.get`. RO2:
 * `operationStatuses`, each operation's pending/running/done for the Run inspector's list.
 * Doc: docs/modes/run-operations.md#model, #implementation-ro2
 */
import type { ProgramToolChange } from '../post/export'
import { parseHeadChange } from '../post/grbl/head-change'
import type { ProgramPass } from './grbl/sender'
import type { PlannerSettings } from '../toolpath/motion-time'
import { PlannerTimer, type SerialLink } from '../toolpath/motion-time'
import { DEFAULT_ARC_TOLERANCE, normalize } from './executing'
import { PLANNER_BLOCKS_MAX, PLANNER_BLOCKS_MIN } from '../library/controller-settings'
import { initialParserState, parseBlock, type ParserState } from './grbl/emulator/gcode'
import type { Vec3 } from './grbl/emulator/planner'
import { operationBounds, scanProgram } from './recovery'

// ── Timeline ──────────────────────────────────────────────────────────────────────────────

/**
 * What the timeline is timed with: the controller's settings (`timingOf`), and where the run
 * starts, so a `G53` move can be timed.
 */
export interface ProgramTiming {
  /** `$110–$112`, mm/min. */
  readonly maxRate: Vec3
  /** `$120–$122`, `$11`, `$12`; without it feeds at F and rapids at the slowest axis's rate. */
  readonly planner?: PlannerSettings | undefined
  /** `$12` for the arc chords (the planner's when given), mm. */
  readonly arcTolerance?: number | undefined
  /**
   * The machine position and G54 at the start (mm): `G53` moves are timed in that frame. Without
   * it the program starts at the work zero and `G53` moves are not timed (the planner empties), as
   * the export's estimate without the Z headroom fields (plan-v0.1.md#time-estimate).
   */
  readonly frame?: { readonly mpos: Vec3; readonly workZero: Vec3 } | undefined
  /**
   * DF1043: the serial link the program streams over; with it (and `planner`) each line's time
   * includes the waits for its bytes (docs/architecture/grbl.md#serial-throughput-df1043).
   */
  readonly serial?: SerialLink | undefined
}

/**
 * The timing of a controller's `$$` (mm/min, mm/s², mm); undefined without `$110–$112`. DF1051:
 * the planner blocks of its `$I` build (`[OPT:]`), when reported (GRBL's 15 otherwise).
 */
export function timingOf(
  settings: Readonly<Record<string, number>> | undefined,
  build?: { readonly blocks?: number | undefined },
): ProgramTiming | undefined {
  const s = settings ?? {}
  const rate = [s['110'], s['111'], s['112']]
  if (!rate.every((v) => v !== undefined && v > 0)) return undefined
  const accel = [s['120'], s['121'], s['122']]
  const arcTolerance = s['12'] !== undefined && s['12'] > 0 ? s['12'] : DEFAULT_ARC_TOLERANCE
  const b = build?.blocks
  const blocks =
    b !== undefined && b >= PLANNER_BLOCKS_MIN && b <= PLANNER_BLOCKS_MAX ? b : undefined
  return {
    maxRate: rate as unknown as Vec3,
    arcTolerance,
    ...(accel.every((v) => v !== undefined && v > 0)
      ? {
          planner: {
            acceleration: accel as unknown as Vec3,
            junctionDeviation: s['11'] !== undefined && s['11'] >= 0 ? s['11'] : 0.01,
            arcTolerance,
            ...(blocks === undefined ? {} : { blocks }),
          },
        }
      : {}),
  }
}

/**
 * Times a program line by line in slices (`step`), so a long program never holds the caller's
 * thread for long (the executing estimate's `ProgramTracer` works the same way). The program text
 * goes through the virtual machine's parser (arcs as their `$12` chords) and GRBL's planner model
 * (`PlannerTimer`, DF220 A7) with each block's time on its line; the planner empties at every
 * step that waits for it (spindle, dwell, pause, program end), as the export's estimate. Dwells
 * count (the spin-up), operator waits (tool change, `M0`) count 0 s. A line the parser refuses
 * adds no time.
 */
export class ProgramTimer {
  private readonly perLine: Float64Array
  private readonly planner: PlannerTimer | undefined
  private readonly arcTolerance: number
  private readonly timedG53: boolean
  private state: ParserState
  private done = 0
  private result: Float64Array | undefined

  constructor(
    private readonly lines: readonly string[],
    private readonly timing: ProgramTiming,
  ) {
    this.perLine = new Float64Array(lines.length)
    this.planner =
      timing.planner === undefined
        ? undefined
        : new PlannerTimer(timing.maxRate, timing.planner, Math.max(1, lines.length), timing.serial)
    this.arcTolerance = timing.arcTolerance ?? timing.planner?.arcTolerance ?? DEFAULT_ARC_TOLERANCE
    this.timedG53 = timing.frame !== undefined
    const wco = timing.frame?.workZero ?? [0, 0, 0]
    this.state = initialParserState(timing.frame?.mpos ?? wco, wco)
  }

  get finished(): boolean {
    return this.result !== undefined
  }

  /**
   * The cumulative estimated seconds at the end of each line (0-based index), once `finished`;
   * undefined before.
   */
  get timeline(): Float64Array | undefined {
    return this.result
  }

  /** Times up to `n` more lines; returns `finished`. */
  step(n: number): boolean {
    if (this.result !== undefined) return true
    const end = Math.min(this.lines.length, this.done + n)
    for (let i = this.done; i < end; i++) this.line(i)
    this.done = end
    if (end >= this.lines.length) this.finish()
    return this.finished
  }

  private finish(): void {
    const planner = this.planner
    if (planner !== undefined) {
      planner.stop()
      for (let i = 0; i < this.perLine.length; i++)
        this.perLine[i]! += (planner.seconds[i] ?? 0) + (planner.starved[i] ?? 0)
    }
    let sum = 0
    const out = new Float64Array(this.perLine.length)
    for (let i = 0; i < out.length; i++) out[i] = sum += this.perLine[i]!
    this.result = out
  }

  private line(i: number): void {
    const raw = this.lines[i] ?? ''
    this.planner?.send(raw.length + 1)
    const text = normalize(raw)
    if (text === '' || text.startsWith('$')) return
    const parsed = parseBlock(text, this.state, { arcTolerance: this.arcTolerance })
    if (parsed.isErr()) return
    const block = parsed.unwrap()
    const g53 = text.includes('G53')
    let pos = this.state.position
    for (const a of block.actions) {
      if (a.kind !== 'move') {
        this.planner?.stop()
        if (a.kind === 'dwell') this.perLine[i]! += a.seconds
        // a probe ends where it touches: not timed, the next move starts from its target
        if (a.kind === 'probe') pos = a.target
        continue
      }
      const to = a.target
      if (Math.hypot(to[0] - pos[0], to[1] - pos[1], to[2] - pos[2]) < 1e-9) continue
      if (g53 && !this.timedG53) this.planner?.stop()
      else if (this.planner !== undefined)
        this.planner.line(pos, to, a.rapid ? undefined : a.feed, i)
      else this.perLine[i]! += flatSeconds(pos, to, a.rapid ? undefined : a.feed, this.timing)
      pos = to
    }
    this.state = block.state
  }
}

/** Without acceleration: a feed at F, a rapid at the slowest axis's maximum rate (stats.ts). */
function flatSeconds(from: Vec3, to: Vec3, feed: number | undefined, t: ProgramTiming): number {
  if (feed !== undefined)
    return feed > 0
      ? (Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) / feed) * 60
      : 0
  let s = 0
  for (let k = 0; k < 3; k++) s = Math.max(s, Math.abs(to[k]! - from[k]!) / t.maxRate[k]!)
  return s * 60
}

/** The whole program's timeline at once (tests, short programs). */
export function programTimeline(lines: readonly string[], timing: ProgramTiming): Float64Array {
  const t = new ProgramTimer(lines, timing)
  t.step(lines.length)
  return t.timeline!
}

/** Seconds of lines `first..last` (1-based, inclusive) of a timeline. */
export function secondsOf(timeline: Float64Array, first: number, last: number): number {
  if (last < first) return 0
  return (timeline[last - 1] ?? 0) - (first >= 2 ? (timeline[first - 2] ?? 0) : 0)
}

// ── Operations ────────────────────────────────────────────────────────────────────────────

/** One operation of a run program (docs/modes/run-operations.md#operations-of-a-run-program). */
export interface RunOperation {
  /** The export operation's index (`lineOps`); for a file, its place in the list. */
  readonly index: number
  /** The plan operation (`JobAbout.operations`); absent for files. */
  readonly id?: string
  /**
   * Plan workbench PW7: the setup's pass this row is (Run's Passes list); its `index` is then the
   * pass's index in the program's passes. Absent: the row is a whole operation (files, programs
   * without passes).
   */
  readonly passId?: string
  readonly label: string
  /** The operation's tool (the last tool change at or before its last line). */
  readonly tool?: { readonly n: number; readonly name: string }
  /** DF234 LZ4: the laser that makes it (its name, '' for one without), in place of `tool`. */
  readonly laser?: string
  /** First and last line in the program (1-based, as the gCode panel numbers them). */
  readonly first: number
  readonly last: number
  /**
   * Hardening DF247: a pass whose lines are not one run (a clone group cuts each instance's
   * passes in turn: Clearing, Walls, Clearing, …): its runs of lines `[first, last]` in order,
   * from `first` to `last`; absent when the row is one run (docs/modes/run-operations.md#passes-cut-in-turns-df247).
   */
  readonly spans?: readonly (readonly [number, number])[]
  /** Estimated seconds of its lines (of its spans). */
  readonly seconds: number
  /**
   * Hardening DF226 RO3: the same operation's index in the origin program's record (the setup's
   * full program, or the file as prepared) when it differs from `index` (a file resumed at a
   * line); the run's operation record is keyed by it (docs/modes/run-operations.md#the-run-record-across-jobs).
   */
  readonly originIndex?: number
}

/** A DFYOM program's line map and plan operations, as `SenderProgram` and `JobAbout` carry them. */
export interface OperationMap {
  readonly lineOps?: Int32Array | undefined
  readonly toolChanges?: readonly ProgramToolChange[] | undefined
  /** Progress labels (`SenderProgram.sections`): the operation's label after a resume at a line. */
  readonly sections?: readonly { readonly fromLine: number; readonly label: string }[] | undefined
  /** The plan operation of each export operation's first line (`JobAbout.operations`). */
  readonly operations?: readonly { readonly planOperationId: string; readonly fromLine: number }[]
  /** PW7 (`SenderProgram.linePasses`, `passes`): rows per pass when every operation line has one. */
  readonly linePasses?: Int32Array | undefined
  readonly passes?: readonly ProgramPass[] | undefined
}

/** The label of the whole program when a file has no tool change and no operation comment. */
export const WHOLE_PROGRAM = 'Whole program'

/** The program as one operation (quick and calibration cuts, a file without boundaries). */
export function wholeProgram(lines: readonly string[], timeline: Float64Array): RunOperation[] {
  return [
    {
      index: 0,
      label: WHOLE_PROGRAM,
      first: 1,
      last: Math.max(1, lines.length),
      seconds: secondsOf(timeline, 1, lines.length),
    },
  ]
}

/**
 * The operations of a run program in machining order (docs/modes/run-operations.md#model): from
 * the line map (`lineOps`, one per line) when the program has one, else from the text
 * (`fileOperations`). `timeline` (`programTimeline`) gives each its seconds.
 */
export function programOperations(
  lines: readonly string[],
  map: OperationMap | null,
  timeline: Float64Array,
): RunOperation[] {
  return withLasers(lines, operationsOf(lines, map, timeline))
}

/** An operation that starts in a laser stretch is the laser's; the tool only hangs beside it. */
function withLasers(lines: readonly string[], ops: RunOperation[]): RunOperation[] {
  const heads = lines.flatMap((l, i) => {
    const c = l.startsWith('(DFYOM HEAD') ? parseHeadChange(l) : undefined
    return c === undefined ? [] : [{ ...c, line: i + 1 }]
  })
  if (heads.length === 0) return ops
  return ops.map((op) => {
    const head = heads.filter((h) => h.line <= op.first).at(-1)
    if (head?.to !== 'laser') return op
    const { tool: _tool, ...rest } = op
    return { ...rest, laser: head.name ?? '' }
  })
}

function operationsOf(
  lines: readonly string[],
  map: OperationMap | null,
  timeline: Float64Array,
): RunOperation[] {
  const ops = map?.lineOps
  if (ops === undefined || ops.length !== lines.length) return textOperations(lines, timeline)
  const byPass = passOperations(lines, map!, timeline)
  if (byPass !== undefined) return byPass
  const ranges = new Map<number, { first: number; last: number }>()
  ops.forEach((k, i) => {
    if (k < 0) return
    const r = ranges.get(k)
    if (r === undefined) ranges.set(k, { first: i + 1, last: i + 1 })
    else r.last = i + 1
  })
  const changes = map?.toolChanges ?? []
  const ids = new Map((map?.operations ?? []).map((o) => [o.fromLine, o.planOperationId]))
  return [...ranges.entries()]
    .sort((a, b) => a[1].first - b[1].first)
    .map(([index, { first, last }]) => {
      const change = changes.filter((c) => c.line <= last).at(-1)
      const id = ids.get(first)
      return {
        index,
        ...(id === undefined ? {} : { id }),
        label: mappedLabel(lines, map?.sections, first) ?? `Operation ${index + 1}`,
        ...(change === undefined ? {} : { tool: { n: change.n, name: change.name } }),
        first,
        last,
        seconds: secondsOf(timeline, first, last),
      }
    })
}

/**
 * Plan workbench PW7: the program's rows per pass (docs/modes/run-operations.md#passes), when
 * every line of an operation names a pass; undefined otherwise (operations as rows). A row's
 * `index` is its pass's index in `passes`. Hardening DF247: a pass whose lines are several runs
 * (a clone group cuts each instance's passes in turn) has them as `spans`.
 */
function passOperations(
  lines: readonly string[],
  map: OperationMap,
  timeline: Float64Array,
): RunOperation[] | undefined {
  const ops = map.lineOps!
  const lp = map.linePasses
  const passes = map.passes
  if (lp === undefined || passes === undefined || lp.length !== lines.length) return undefined
  const runs = new Map<number, [number, number][]>()
  let previous = -1
  for (let i = 0; i < lp.length; i++) {
    const k = lp[i]!
    if (k < 0) {
      if (ops[i]! >= 0) return undefined
      continue
    }
    const r = runs.get(k)
    if (r === undefined) runs.set(k, [[i + 1, i + 1]])
    else if (previous !== k) r.push([i + 1, i + 1])
    else r.at(-1)![1] = i + 1
    previous = k
  }
  const changes = map.toolChanges ?? []
  return [...runs.entries()]
    .sort((a, b) => a[1][0]![0] - b[1][0]![0])
    .flatMap(([index, spans]) => {
      const p = passes[index]
      if (p === undefined) return []
      const first = spans[0]![0]
      const last = spans.at(-1)![1]
      const change = changes.filter((c) => c.line <= last).at(-1)
      return [
        {
          index,
          id: p.planOperationId,
          passId: p.id,
          label: p.label,
          ...(change === undefined ? {} : { tool: { n: change.n, name: change.name } }),
          first,
          last,
          ...(spans.length > 1 ? { spans } : {}),
          seconds: spans.reduce((t, [a, b]) => t + secondsOf(timeline, a, b), 0),
        },
      ]
    })
}

/** A section label's tool part (`programSections`: `pocket1 · tool 2: 6 mm end mill`). */
const SECTION_TOOL = /(?:^| · )tool \d+: .*$/

/**
 * Hardening DF248: a section label without its tool part (`pocket1 · tool 2: 6 mm end mill` →
 * `pocket1`); undefined when nothing is left (a tool run's own label).
 */
export function sectionName(label: string): string | undefined {
  const name = label.replace(SECTION_TOOL, '')
  return name === '' ? undefined : name
}

/**
 * An operation's label: its first line's comment (the export's label comment), else (a program
 * resumed inside the operation) the operation part of the section in effect there.
 */
function mappedLabel(
  lines: readonly string[],
  sections: OperationMap['sections'],
  first: number,
): string | undefined {
  const text = (lines[first - 1] ?? '').trim()
  if (/^\([^()]*\)$/.test(text)) return text.slice(1, -1)
  const section = sections?.filter((s) => s.fromLine <= first).at(-1)
  const label = section?.label.replace(SECTION_TOOL, '')
  return label === undefined || label === '' || label === 'Lead-in' ? undefined : label
}

/**
 * The operations of a program without a line map (an external file, a journaled program):
 * the boundaries "Start at → Operation…" reads (`operationBounds`: tool-change markers and whole-
 * line operation comments between passes); boundaries without a feed move between them make one
 * operation, labelled by its comment (the last before its tool change, else the last), else by
 * its tool. Feed moves before the first boundary make an operation of their own. Without any
 * boundary the program is one operation, `WHOLE_PROGRAM`. The last operation ends at the last
 * moving line (the footer's own lines belong to none).
 */
export function fileOperations(lines: readonly string[], timeline: Float64Array): RunOperation[] {
  return withLasers(lines, textOperations(lines, timeline))
}

function textOperations(lines: readonly string[], timeline: Float64Array): RunOperation[] {
  const scan = scanProgram(lines)
  const bounds = operationBounds(scan)
  // feed lines up to each line (1-based prefix counts)
  const feeds = new Uint32Array(lines.length + 1)
  let lastMoving = 0
  scan.forEach((l, i) => {
    feeds[i + 1] = feeds[i]! + (l.motion === 'feed' ? 1 : 0)
    if (l.motion !== 'none') lastMoving = i + 1
  })
  const groups: { bounds: typeof bounds }[] = []
  let prev: number | undefined
  for (const b of bounds) {
    const fed = prev === undefined || feeds[b.line - 1]! > feeds[prev]!
    if (fed || groups.length === 0) groups.push({ bounds: [b] })
    else groups.at(-1)!.bounds.push(b)
    prev = b.line
  }
  const heads = groups.map((g) => {
    const tool = g.bounds.filter((b) => b.tool).at(-1)
    const comments = g.bounds.filter((b) => !b.tool)
    const comment =
      (tool === undefined ? undefined : comments.filter((c) => c.line < tool.line).at(-1)) ??
      comments.at(-1)
    const first = Math.min(...[comment, tool].flatMap((b) => (b === undefined ? [] : [b.line])))
    return { first, comment }
  })
  if (heads.length === 0 || feeds[heads[0]!.first - 1]! > 0)
    heads.unshift({ first: 1, comment: undefined })
  const whole = bounds.length === 0
  return heads.map((h, k) => {
    const next = heads[k + 1]
    const last = next === undefined ? Math.max(h.first, lastMoving) : next.first - 1
    const t = scan[last - 1]?.tool
    const tool = t === undefined ? undefined : { n: t.n, name: t.name }
    return {
      index: k,
      label: whole
        ? WHOLE_PROGRAM
        : (h.comment?.label ??
          (tool === undefined ? `Operation ${k + 1}` : `Tool ${tool.n}: ${tool.name}`)),
      ...(tool === undefined ? {} : { tool }),
      first: h.first,
      last,
      seconds: secondsOf(timeline, h.first, last),
    }
  })
}

/**
 * Hardening DF226 RO5 ("Stop after", `untilOperationEnd`): the last line of the operation a start
 * at `line` runs in — the operation holding the line, else the next one (a start in the header or
 * between operations); undefined after the last operation. From the line map when the program has
 * one, else from the text, as `programOperations` reads them
 * (docs/modes/run-operations.md#resume-a-stopped-operation).
 */
export function operationEndAt(
  lines: readonly string[],
  map: OperationMap | null,
  line: number,
): number | undefined {
  const ops = programOperations(lines, map, new Float64Array(lines.length))
  const at = operationAt(ops, line)
  // DF247: passes cut in turns end together (stopping after one would leave the other's turns)
  return at === undefined ? undefined : togetherEnd(ops, at.op)
}

/** An operation's runs of lines: its `spans`, else `[first, last]`. */
export const spansOf = (op: RunOperation): readonly (readonly [number, number])[] =>
  op.spans ?? [[op.first, op.last]]

/**
 * Hardening DF247: the operation holding line `line` (1-based) in one of its spans, else the one
 * whose next span starts first after it (`holds: false`: between operations); undefined after
 * the last.
 */
export function operationAt(
  ops: readonly RunOperation[],
  line: number,
): { op: RunOperation; holds: boolean } | undefined {
  let next: { op: RunOperation; from: number } | undefined
  for (const op of ops)
    for (const [a, b] of spansOf(op)) {
      if (a <= line && line <= b) return { op, holds: true }
      if (a > line && (next === undefined || a < next.from)) next = { op, from: a }
    }
  return next === undefined ? undefined : { op: next.op, holds: false }
}

/**
 * Hardening DF247: the last line of the operations cut together with `op` (passes cut in turns:
 * their line ranges overlap), `op.last` for an operation cut on its own.
 */
export function togetherEnd(ops: readonly RunOperation[], op: RunOperation): number {
  let last = op.last
  for (let grown = true; grown;) {
    grown = false
    for (const o of ops)
      if (o.first <= last && o.last > last && o.last >= op.first) {
        last = o.last
        grown = true
      }
  }
  return last
}

// ── Where the run is ──────────────────────────────────────────────────────────────────────

/** Estimated seconds a job must have done before its pace is used (s). */
export const PACE_AFTER_SECONDS = 30
/** The pace is clamped to this range (a wrong start position or a long hold cannot run away). */
export const PACE_RANGE: readonly [number, number] = [0.5, 2]

/**
 * The run's pace (docs/modes/run-operations.md#progress-and-time-left): streaming seconds (waits
 * excluded) over the estimated seconds done, once `PACE_AFTER_SECONDS` are done, clamped to
 * `PACE_RANGE`; 1 before (the estimate alone).
 */
export function runPace(streamingSeconds: number, estimatedDone: number): number {
  if (!(estimatedDone >= PACE_AFTER_SECONDS) || !(streamingSeconds > 0)) return 1
  return Math.min(PACE_RANGE[1], Math.max(PACE_RANGE[0], streamingSeconds / estimatedDone))
}

/**
 * An operation's progress (0–1) with the executing line at `line` (1-based) inside it: the share
 * of its estimated time done, by lines when it has no time (docs/modes/run-operations.md#progress-and-time-left).
 */
export function operationProgress(op: RunOperation, timeline: Float64Array, line: number): number {
  if (line < op.first) return 0
  const spans = spansOf(op)
  let lines = 0
  let linesDone = 0
  let done = 0
  for (const [a, b] of spans) {
    lines += b - a + 1
    if (line < a) continue
    linesDone += Math.min(line, b) - a + 1
    done += secondsOf(timeline, a, Math.min(line, b))
  }
  const p = op.seconds > 0 ? done / op.seconds : linesDone / lines
  return Math.min(1, Math.max(0, p))
}

/** The current or next operation of a run (`run.status.get` → `job.operation`). */
export interface OperationNow {
  readonly index: number
  readonly id?: string
  /** PW7: the pass the row is. */
  readonly passId?: string
  readonly label: string
  readonly tool?: { readonly n: number; readonly name: string }
  /** DF234 LZ4: the laser's name, in place of the tool. */
  readonly laser?: string
  /** `running`: the executing line is in it; `next`: between operations, the one to come. */
  readonly phase: 'running' | 'next'
  /** Share of its estimated time done (0–1). */
  readonly progress: number
  /** Its estimated seconds left at the run's pace. */
  readonly secondsLeft: number
}

/**
 * Where the run is: the operation holding the executing line (`running`; a tool-change wait inside
 * it too), else the next one (`next`, progress 0); none after the last. Progress by estimated time
 * (by lines when the operation has no time), the time left × `pace`; `secondsLeft` is the
 * program's. `executing`: 1-based, undefined before the first estimate (the run has not started).
 */
export function currentOperation(
  ops: readonly RunOperation[],
  timeline: Float64Array,
  executing: number | undefined,
  pace = 1,
): { operation?: OperationNow; secondsLeft: number } {
  const line = executing ?? 0
  const doneSeconds = line >= 1 ? (timeline[line - 1] ?? 0) : 0
  const total = timeline.length === 0 ? 0 : timeline[timeline.length - 1]!
  const secondsLeft = Math.max(0, total - doneSeconds) * pace
  // DF247: the pass whose span holds the line (passes cut in turns), else the next to start
  const at = operationAt(ops, line)
  if (at === undefined) return { secondsLeft }
  const { op, holds: running } = at
  const progress = line >= op.first ? operationProgress(op, timeline, line) : 0
  const left = op.seconds - (line >= op.first ? progress * op.seconds : 0)
  return {
    secondsLeft,
    operation: {
      index: op.index,
      ...(op.id === undefined ? {} : { id: op.id }),
      ...(op.passId === undefined ? {} : { passId: op.passId }),
      label: op.label,
      ...(op.tool === undefined ? {} : { tool: { ...op.tool } }),
      ...(op.laser === undefined ? {} : { laser: op.laser }),
      phase: running ? 'running' : 'next',
      progress,
      secondsLeft: Math.max(0, left) * pace,
    },
  }
}

/**
 * Hardening DF226 RO2: an operation's status while a run streams or after it, as the list shows
 * it; RO3 adds stopped, completed (stopped) and skipped from the run's record
 * (docs/modes/run-operations.md#operation-status).
 */
export type OperationStatus = 'pending' | 'running' | 'done'

/**
 * Each operation's status at `executing` (1-based, undefined before the first estimate): done
 * once the executing line passed its last line (never guessed early), running while the line is
 * in it (a tool-change wait or a pause inside it too), else pending. `finished`: the job ended
 * `done`, so every operation streamed is done.
 */
export function operationStatuses(
  ops: readonly RunOperation[],
  executing: number | undefined,
  finished = false,
): OperationStatus[] {
  const line = executing ?? 0
  return ops.map((o) =>
    finished || line > o.last ? 'done' : line >= o.first ? 'running' : 'pending',
  )
}
