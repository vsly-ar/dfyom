/**
 * Where a line of a run program is, by level (hardening DF248): its **pass** (the Passes row,
 * PW7), its plan **operation** and, inside a clone group, its Clones **copy** (the export's
 * position comment `(Clones 1 #12)` before each instance's passes, plan-v0.4.md P-E), or the
 * design **feature** the operation cuts. Start at and the resume dialog name a line by them
 * (`linePlace`); the run card shows a progress bar per level (`runLevels`). Pure and headless.
 * Doc: docs/modes/run-operations.md#levels-on-the-card-df248,
 * docs/modes/run-recovery.md#start-at-and-resume-name-the-place-hardening-df248
 */
import { unitOfOperation } from '../design/disabled'
import type { PlanDTO } from '../plan/plan.dto'
import { operationAt, secondsOf, spansOf, type RunOperation } from './operations'

// ── Clones copies ─────────────────────────────────────────────────────────────────────────

/** A clone position comment of the program (`positionComment`: `Clones 1 #12`). */
export interface ProgramCopy {
  /** 1-based line of the comment. */
  readonly line: number
  /** Its export operation (`lineOps`). */
  readonly op: number
  /** The Clones' name. */
  readonly name: string
}

/** The post's position comment: `(<Clones name> #<n>)`. */
const COPY_COMMENT = /^\((.+) #(\d+)\)$/

/**
 * The clone position comments of a DFYOM program, in order: whole-line comments `(<name> #<n>)`
 * inside an export operation (`lineOps` ≥ 0) that are not the operation's first line (its label
 * comment, which may end in `#n` too). Empty without a line map.
 */
export function programCopies(
  lines: readonly string[],
  lineOps: Int32Array | undefined,
): ProgramCopy[] {
  if (lineOps === undefined || lineOps.length !== lines.length) return []
  const out: ProgramCopy[] = []
  for (let i = 0; i < lines.length; i++) {
    const op = lineOps[i]!
    if (op < 0 || i === 0 || lineOps[i - 1] !== op) continue
    const m = COPY_COMMENT.exec(lines[i]!.trim())
    if (m !== null) out.push({ line: i + 1, op, name: m[1]! })
  }
  return out
}

/** The copy a line is in: the Clones' name, its place among the operation's copies, its lines. */
export interface CopyAt {
  readonly name: string
  /** 1-based, in machining order (not the Clones' own position number). */
  readonly n: number
  readonly count: number
  readonly first: number
  readonly last: number
}

/**
 * The copy holding `line` (1-based): the last position comment of the line's export operation at
 * or before it (its first copy for a line before the first comment); undefined outside a clone
 * group (an operation with fewer than two copies). A copy's lines run to the next comment, the
 * last one's to the operation's last line.
 */
export function copyAt(
  copies: readonly ProgramCopy[],
  lineOps: Int32Array | undefined,
  line: number,
): CopyAt | undefined {
  if (lineOps === undefined || line < 1 || line > lineOps.length) return undefined
  const op = lineOps[line - 1]!
  if (op < 0) return undefined
  const own = copies.filter((c) => c.op === op)
  if (own.length < 2) return undefined
  const k = Math.max(
    0,
    own.findLastIndex((c) => c.line <= line),
  )
  const c = own[k]!
  let opLast = c.line
  for (let i = lineOps.length - 1; i >= 0; i--)
    if (lineOps[i] === op) {
      opLast = i + 1
      break
    }
  const last = k + 1 < own.length ? own[k + 1]!.line - 1 : opLast
  return { name: c.name, n: k + 1, count: own.length, first: c.line, last }
}

// ── A line's place (Start at, resume) ────────────────────────────────────────────────────

/** The line map a place is read from (`SenderProgram`'s fields). */
export interface PlaceMap {
  readonly lineOps?: Int32Array | undefined
  readonly linePasses?: Int32Array | undefined
  readonly passes?: readonly PassEntry[] | undefined
}

/** A pass of the program (`SenderProgram.passes`). */
interface PassEntry {
  readonly id: string
  readonly planOperationId: string
  readonly label: string
}

/** Where a line is: its pass row (label "Pocket 1 × 48 · Walls"), and its copy in a clone group. */
export interface LinePlace {
  readonly passId?: string
  readonly planOperationId?: string
  /** The pass row's label (the operation's and the pass's name). */
  readonly pass?: string
  readonly copy?: { readonly name: string; readonly n: number; readonly count: number }
}

/** How far a point's pass is looked for after it (comments and the post's own lines). */
const PASS_LOOKAHEAD = 64

/**
 * The place of `line` (1-based): the pass of the line, else of the first line after it in the
 * same export operation that names one (an operation start is its label or approach line); the
 * copy (`copyAt`). Empty for a program without a line map.
 */
export function linePlace(map: PlaceMap, copies: readonly ProgramCopy[], line: number): LinePlace {
  const ops = map.lineOps
  const lp = map.linePasses
  let pass: PassEntry | undefined
  if (lp !== undefined && ops !== undefined && line >= 1 && line <= lp.length) {
    const op = ops[line - 1]!
    for (let i = line - 1; i < Math.min(lp.length, line - 1 + PASS_LOOKAHEAD); i++) {
      if (op >= 0 && ops[i] !== op) break
      const k = lp[i]!
      if (k >= 0) {
        pass = map.passes?.[k]
        break
      }
    }
  }
  const copy = copyAt(copies, ops, line)
  return {
    ...(pass === undefined
      ? {}
      : { passId: pass.id, planOperationId: pass.planOperationId, pass: pass.label }),
    ...(copy === undefined ? {} : { copy: { name: copy.name, n: copy.n, count: copy.count } }),
  }
}

// ── Resume after a stop (M5) ──────────────────────────────────────────────────────────────

/**
 * How the operation resume ("Resume run?", M5) finds its start in the program it exports now:
 * `same` – the plan is unchanged, the program is the one that ran; `operation` – the plan changed,
 * so the stop is found by its plan operation and pass (never by line) and the resume starts at
 * that pass's first line in the new program; `none` – the operation the run stopped in is gone
 * and the user has not chosen another start (refused: nothing maps).
 */
export type ResumeMapping =
  | {
      readonly kind: 'same' | 'operation'
      /** The start's line in the program exported now, once its points are known. */
      readonly line?: number
      /** Where it is (the program's point, with its pass and copy). */
      readonly place?: LinePlace
    }
  | { readonly kind: 'none' }

/**
 * Hardening DF248 (docs/modes/run-recovery.md#start-at-and-resume-name-the-place-hardening-df248):
 * where the operation resume of `from` (a plan operation, or a pass of one, PW7) starts in the
 * program's `points` (`run.job.check { program }`, placed): the first point of its pass, else of
 * its plan operation. `changed`: the plan's hash differs from the run's; `stopGone`: the run
 * stopped in an operation the setup no longer has and `from` is only the fallback (the user did
 * not choose it).
 */
export function resumeMapping(
  from: { readonly planOperationId: string; readonly passId?: string | undefined } | undefined,
  points: readonly (LinePlace & { readonly line: number })[] | undefined,
  opts: { readonly changed: boolean; readonly stopGone: boolean },
): ResumeMapping {
  if (from === undefined || opts.stopGone) return { kind: 'none' }
  const kind = opts.changed ? 'operation' : 'same'
  const point =
    (from.passId === undefined ? undefined : points?.find((p) => p.passId === from.passId)) ??
    points?.find((p) => p.planOperationId === from.planOperationId)
  if (point === undefined) return { kind }
  const { line, ...place } = point
  return { kind, line, place: { ...place } }
}

/** DF1222: a resume at `line` of the stopped run's own program: the place of the point before it. */
export function resumeLineMapping(
  line: number,
  points: readonly (LinePlace & { readonly line: number })[] | undefined,
): ResumeMapping {
  const point = points?.filter((p) => p.line <= line).at(-1)
  if (point === undefined) return { kind: 'same', line }
  const { line: _line, ...place } = point
  return { kind: 'same', line, place: { ...place } }
}

// ── Levels on the card ────────────────────────────────────────────────────────────────────

/** One level of the run card: its label, progress (0–1) and seconds left at the run's pace. */
export interface LevelNow {
  readonly label: string
  readonly progress: number
  readonly secondsLeft: number
  /** A copy: its place among the clone group's copies (1-based) and their count. */
  readonly n?: number
  readonly count?: number
}

/** The levels above the card's pass: the plan operation, and the copy or design feature. */
export interface RunLevels {
  /** The plan operation, when it has several pass rows (else the pass is the operation). */
  readonly operation?: LevelNow
  /** `copy`: the Clones copy in a clone group; `feature`: the design feature the operation cuts. */
  readonly feature?: LevelNow & { readonly kind: 'copy' | 'feature' }
}

/** The design feature a plan operation cuts (`JobAbout.features`, `planFeatures`). */
export interface OperationFeature {
  readonly planOperationId: string
  readonly id: string
  readonly label: string
}

/** What the levels are read from beside the rows and the timeline. */
export interface LevelInput {
  readonly lineOps?: Int32Array | undefined
  readonly copies?: readonly ProgramCopy[]
  readonly features?: readonly OperationFeature[] | undefined
  readonly pace?: number
}

/** The operation part of a pass row's label ("Pocket 1 × 48 · Walls" → "Pocket 1 × 48"). */
export function operationLabelOf(label: string): string {
  const k = label.lastIndexOf(' · ')
  return k > 0 ? label.slice(0, k) : label
}

/** Seconds done and in all of `spans` with the executing line at `line`. */
function spansTime(
  spans: readonly (readonly [number, number])[],
  timeline: Float64Array,
  line: number,
): { done: number; total: number; lines: number; linesDone: number } {
  let done = 0
  let total = 0
  let lines = 0
  let linesDone = 0
  for (const [a, b] of spans) {
    total += secondsOf(timeline, a, b)
    lines += b - a + 1
    if (line < a) continue
    done += secondsOf(timeline, a, Math.min(line, b))
    linesDone += Math.min(line, b) - a + 1
  }
  return { done, total, lines, linesDone }
}

function level(
  label: string,
  spans: readonly (readonly [number, number])[],
  timeline: Float64Array,
  line: number,
  pace: number,
): LevelNow {
  const t = spansTime(spans, timeline, line)
  const p = t.total > 0 ? t.done / t.total : t.lines > 0 ? t.linesDone / t.lines : 0
  const progress = Math.min(1, Math.max(0, p))
  return { label, progress, secondsLeft: Math.max(0, t.total - t.done) * pace }
}

/**
 * The card's levels at `line` (1-based executing line; undefined before the first estimate):
 * the plan operation of the current pass row when it has several rows (all their spans), and the
 * feature level: the Clones copy holding the line (a clone group, `copyAt`), else the design
 * feature of the operation (`features`: every row of its plan operations). Progress by estimated
 * time, as the pass's (docs/modes/run-operations.md#levels-on-the-card-df248).
 */
export function runLevels(
  ops: readonly RunOperation[],
  timeline: Float64Array,
  executing: number | undefined,
  input: LevelInput = {},
): RunLevels {
  const line = executing ?? 0
  const pace = input.pace ?? 1
  const at = operationAt(ops, line)
  if (at === undefined) return {}
  const { op } = at
  const rowsOf = (ids: ReadonlySet<string>) =>
    ops.filter((o) => o.id !== undefined && ids.has(o.id))
  const spansOfRows = (rows: readonly RunOperation[]) =>
    rows.flatMap((o) => spansOf(o)).sort((a, b) => a[0] - b[0])
  let operation: LevelNow | undefined
  if (op.id !== undefined && op.passId !== undefined) {
    const rows = rowsOf(new Set([op.id]))
    if (rows.length > 1)
      operation = level(operationLabelOf(op.label), spansOfRows(rows), timeline, line, pace)
  }
  let feature: RunLevels['feature']
  const copy = at.holds ? copyAt(input.copies ?? [], input.lineOps, line) : undefined
  if (copy !== undefined) {
    const l = level(copy.name, [[copy.first, copy.last]], timeline, line, pace)
    feature = { ...l, kind: 'copy', n: copy.n, count: copy.count }
  } else if (op.id !== undefined) {
    const f = input.features?.find((x) => x.planOperationId === op.id)
    if (f !== undefined) {
      const ids = new Set(
        input.features!.filter((x) => x.id === f.id).map((x) => x.planOperationId),
      )
      feature = {
        ...level(f.label, spansOfRows(rowsOf(ids)), timeline, line, pace),
        kind: 'feature',
      }
    }
  }
  return {
    ...(operation === undefined ? {} : { operation }),
    ...(feature === undefined ? {} : { feature }),
  }
}

/**
 * The design feature each of a setup's plan operations cuts (`JobAbout.features`): the top-level
 * unit (`unitOfOperation`) of all its design operations when they share one and it is a feature
 * other than a Clones (a Clones' level is its copies, from the program). Plan operations of
 * plain operations, or of several units (equal drillings grouped across features), have none.
 */
export function planFeatures(plan: PlanDTO, setupId: string): OperationFeature[] {
  const part = plan.design.part
  const setup = plan.setups.find((s) => s.id === setupId)
  const features = new Map((part.features ?? []).map((f) => [f.id, f]))
  return (setup?.operations ?? []).flatMap((op) => {
    const units = new Set(op.designOperationIds.map((id) => unitOfOperation(part, id)))
    if (units.size !== 1) return []
    const id = [...units][0]!
    const f = features.get(id)
    return f === undefined || f.kind === 'clones'
      ? []
      : [{ planOperationId: op.id, id, label: f.name }]
  })
}
