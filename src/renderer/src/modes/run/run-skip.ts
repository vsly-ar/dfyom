// Hardening DF226 RO4: "Stop and start next": what the button offers for the run in progress
// (the operation that stops, how it will be marked by the 90 % rule, the operation that starts and
// whether it uses the same tool), or why it is disabled. Pure: the store runs the sequence
// (run-store.ts `confirmSkip`), the dialog shows it (RunSkip.tsx).
// Doc: docs/modes/run-operations.md#stop-this-operation-and-start-the-next
import { COMPLETED_ABOVE, type OperationRecord } from '../../../../core/run/operation-record'
import type { GcodeFileAnalysis } from '../../../../core/run/gcode-file-analysis'
import { togetherEnd, type RunOperation } from '../../../../core/run/operations'
import type { RunProgram, RunStatus } from '../../../../core/run/service'
import { runMessages } from '../../messages/run'

const m = runMessages.skip

/**
 * Off since 2026-12-13 (hardening DF693, the user: "not that useful in practice"): no button and
 * no dialog. Code level, nothing persisted; its own tests switch it on.
 * Doc: docs/modes/run-operations.md#stop-this-operation-and-start-the-next
 */
export const stopAndStartNextFlag = { on: false }

type Tool = { readonly n: number; readonly name: string }

/** The operation "Stop and start next" stops and the one it starts. */
export interface SkipTarget {
  readonly jobId: string
  readonly current: {
    readonly label: string
    readonly progress: number
    /** How the record will mark it (the 90 % rule, docs/modes/run-operations.md#operation-status). */
    readonly status: 'stopped' | 'completedStopped' | 'skipped'
    /** The line it stands at, in the origin program's numbering, when known. */
    readonly stopLine?: number | undefined
    readonly tool?: Tool | undefined
  }
  readonly next: {
    readonly label: string
    readonly tool?: Tool | undefined
    /** A plan run: the plan operation (`run.job.start { from }`). */
    readonly id?: string | undefined
    /** A file run: the line it starts at (`run.job.start { file, fromLine }`, after a lead-in). */
    readonly fromLine?: number | undefined
  }
  /** The next operation's tool is the stopped one's (number and name): no wait by default (OQ2). */
  readonly sameTool: boolean
  /** The run: a plan's setup, or a file. */
  readonly run:
    | { readonly kind: 'plan'; readonly planId: string; readonly setupId: string }
    | { readonly kind: 'file'; readonly path: string }
}

export type SkipOffer =
  /** No button: no run, or a program of one operation (quick and calibration cuts). */
  | { readonly kind: 'none' }
  | { readonly kind: 'disabled'; readonly reason: string }
  | { readonly kind: 'ready'; readonly target: SkipTarget }

const sameTool = (a: Tool | undefined, b: Tool | undefined): boolean =>
  a !== undefined && b !== undefined && a.n === b.n && a.name === b.name

/** How the record marks an operation stopped at `progress` (core's `endRecord` rule). */
export function stopStatus(progress: number): SkipTarget['current']['status'] {
  return progress <= 0 ? 'skipped' : progress > COMPLETED_ABOVE ? 'completedStopped' : 'stopped'
}

/** What a file run's next operation is read from: the loaded file's operations and points (DF93). */
export type SkipFile = Pick<GcodeFileAnalysis, 'operations' | 'points'>

/**
 * The file's operation after the one `index` names, from the prepared file (the record's
 * numbering), and the line to start it at: its first operation resume point (as "Start at →
 * Operation…"), else its first line.
 */
function fileNext(
  file: SkipFile,
  index: number,
): { op: RunOperation; fromLine: number } | undefined {
  const op = file.operations.find((o) => o.index === index + 1)
  if (op === undefined) return undefined
  const point = file.points.find(
    (p) => p.kind === 'operation' && p.line >= op.first && p.line <= op.last,
  )
  return { op, fromLine: point?.line ?? op.first }
}

/**
 * What the button offers for `job` streaming `program`: none without a card, disabled with the
 * reason (waiting, between operations, the last operation), else the target.
 */
export function skipOffer(input: {
  readonly program: RunProgram | undefined
  readonly job: RunStatus['job']
  readonly record: OperationRecord | undefined
  /** The file this window shows (a file run's next operation comes from it). */
  readonly file: SkipFile | undefined
}): SkipOffer {
  const { program, job, record, file } = input
  const ops = program?.runOperations
  const now = job?.operation
  if (
    job === undefined ||
    program === undefined ||
    ops === undefined ||
    program.jobId !== job.jobId
  )
    return { kind: 'none' }
  const own = record?.jobId === job.jobId ? record : undefined
  // a re-entry's program may hold one operation; the record still knows the earlier ones
  if (now === undefined || (ops.length < 2 && (own?.operations.length ?? 0) < 2))
    return { kind: 'none' }
  if (job.phase === 'toolChange' || job.phase === 'programPause' || job.phase === 'headChange')
    return { kind: 'disabled', reason: m.waiting }
  if (job.phase !== 'streaming' && job.phase !== 'held') return { kind: 'none' }
  if (now.phase !== 'running') return { kind: 'disabled', reason: m.between }
  const k = ops.findIndex((o) => o.index === now.index)
  const cur = ops[k]
  if (cur === undefined) return { kind: 'none' }
  const origin = cur.originIndex ?? cur.index
  const entry = own?.operations.find((e) => e.index === origin)
  const later = own?.operations.some((e) => e.index > origin) ?? k < ops.length - 1
  // DF247: passes cut in turns (a clone group's Clearing and Walls, pocket by pocket) stop
  // together: the next is the first row after all of them, never the other pass
  const end = togetherEnd(ops, cur)
  const inTurns = ops.some((o, i) => i !== k && o.first <= end && o.last >= cur.first)
  const n = ops.findIndex((o, i) => i > k && o.first > end)
  if (inTurns && n < 0) return { kind: 'disabled', reason: m.inTurns }
  if (!later || k === ops.length - 1) return { kind: 'disabled', reason: m.last }
  const current = {
    label: cur.label,
    progress: now.progress,
    status: stopStatus(now.progress),
    stopLine: entry?.stopLine ?? job.executing,
    tool: now.tool ?? cur.tool,
  }
  if (job.plan !== undefined) {
    const next = ops[n]!
    if (next.id === undefined) return { kind: 'disabled', reason: m.unknown }
    return {
      kind: 'ready',
      target: {
        jobId: job.jobId,
        current,
        // PW7: a pass's row resumes at that pass
        next: { label: next.label, tool: next.tool, id: next.passId ?? next.id },
        sameTool: sameTool(current.tool, next.tool),
        run: { kind: 'plan', planId: job.plan.planId, setupId: job.plan.setupId },
      },
    }
  }
  if (job.file === undefined || file === undefined) return { kind: 'disabled', reason: m.unknown }
  const next = fileNext(file, origin)
  if (next === undefined) return { kind: 'disabled', reason: m.last }
  return {
    kind: 'ready',
    target: {
      jobId: job.jobId,
      current,
      next: { label: next.op.label, tool: next.op.tool, fromLine: next.fromLine },
      sameTool: sameTool(current.tool, next.op.tool),
      run: { kind: 'file', path: job.file.path },
    },
  }
}
