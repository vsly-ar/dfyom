/**
 * What a real machine's last run of a plan cut, for the question which piece is clamped (hardening
 * DF1692). It names no place on the piece: only the run of a new piece does (`waitNow` in
 * host/client.ts). Headless.
 * Doc: docs/modes/run-operations.md#what-else-ran-df1692
 */
import { UNKNOWN_OPERATION } from '../plan/labels'
import type { PlanDTO } from '../plan/plan.dto'
import { recordFor } from './cut-ledger'
import type { OperationRecord, RecordEntry } from './operation-record'
import type { PieceFacts } from './piece'
import { isRunPlan, runPlanHash } from './plan-hash'
import type { RanMoves, SameMoves } from './ran-moves'
import type { MachineService } from './service'
import { zeroMoved, zeroMovedSince } from './zero-moved'

/** One cut the record has, finished or not. */
export interface MadeCut {
  readonly id: string
  readonly label: string | undefined
  readonly cutKey: string | undefined
  readonly moves: RanMoves | undefined
}

const CUT: readonly RecordEntry['status'][] = ['done', 'running', 'stopped', 'completedStopped']

/** The cuts the record of a real machine has of `plan`; undefined: it says nothing of its piece. */
export function madeCuts(
  plan: PlanDTO,
  record: OperationRecord | undefined,
  serial: boolean,
): readonly MadeCut[] | undefined {
  if (!serial || record?.plan === undefined || record.real !== true) return undefined
  if (!isRunPlan(plan, record.plan.planId)) return undefined
  const labels = new Map(record.operations.map((e) => [e.id, e.label]))
  return [
    ...(record.stands ?? []).map((s) => ({
      id: s.operationId,
      label: labels.get(s.operationId),
      cutKey: s.cutKey,
      moves: s.moves,
    })),
    ...record.operations.flatMap((e) =>
      e.id !== undefined && (CUT.includes(e.status) || e.progress > 0)
        ? [{ id: e.id, label: e.label, cutKey: e.cutKey, moves: e.moves }]
        : [],
    ),
  ]
}

/** Whether a cut of `made` is not one the plan has now: changed, moved or deleted since. */
export const cutOtherwise = (o: {
  readonly made: readonly MadeCut[]
  /** The plan's `cutKeys` now. */
  readonly keys: ReadonlyMap<string, string>
  /** Compares toolpaths; undefined: the plan has the work zero elsewhere, so none can be. */
  readonly sameMoves: SameMoves | undefined
  readonly edited: ReadonlySet<string>
}): boolean =>
  o.made.some(
    ({ id, cutKey, moves }) =>
      !o.keys.has(id) ||
      o.edited.has(id) ||
      !(
        (cutKey !== undefined && cutKey === o.keys.get(id)) ||
        (moves !== undefined && o.sameMoves?.(id, moves) === true)
      ),
  )

/** Whether the plan is as the record's last job ran it, and that one ended by itself. */
const unchanged = (plan: PlanDTO, record: OperationRecord): boolean =>
  record.plan !== undefined &&
  record.key.endsWith(`:${runPlanHash(plan, record.plan.setupId)}`) &&
  ranToEnd(record)

/** Not one stopped before its last operation cut anything: that one is `skipped`, by its own job. */
export const ranToEnd = (record: OperationRecord): boolean =>
  record.operations.every(
    (e) => e.status === 'done' || (e.status === 'skipped' && e.jobId !== record.jobId),
  )

/**
 * Whether a run of the setup from its beginning makes the same part again: the plan never cut here,
 * or as it is and to its end. Then the clamped piece is likely a new blank and nothing is asked.
 */
export const sameAgain = (
  plan: PlanDTO,
  record: OperationRecord | undefined,
  made: readonly MadeCut[] | undefined,
  changed: boolean,
): boolean =>
  record === undefined ||
  made === undefined ||
  made.length === 0 ||
  (!changed && record.zeroMoved !== true && unchanged(plan, record))

/**
 * Why the cuts of a real machine's `record` count only by the user's word, undefined: they count
 * with "Same". The cuts of a run that ended early do as long as nothing else cut since and the X/Y
 * zero is the one they were made with and was never set elsewhere since, also when it was moved
 * back. `zeroAt`: where the plan has the zero on the stock now. `next`: a finished run's cuts
 * before another setup, which has a zero of its own.
 * Doc: docs/modes/run-operations.md#what-counts-with-same
 */
export function cutsUnsure(
  record: OperationRecord | undefined,
  m: MachineService,
  at: { readonly next?: boolean; readonly zeroAt?: readonly [number, number] } = {},
): string | undefined {
  if (record === undefined || record.real !== true || m.target !== 'serial') return undefined
  const { last, moved } = m.cutLedger?.() ?? {}
  if (last !== undefined && last.jobId !== record.jobId) return `${last.name} ran since`
  const elsewhere =
    record.workZero !== undefined &&
    (zeroMoved(m.status().workZero, record.workZero, ['x', 'y']) !== undefined ||
      zeroMovedSince(record, m.status().workZero, true, at.zeroAt ?? record.zeroAt) !== undefined)
  return record.zeroMoved === true || (at.next !== true && (moved === true || elsewhere))
    ? 'The X/Y zero was moved since it was cut'
    : undefined
}

/**
 * Whether the real machine cut otherwise than `plan` has it, as far as its record says at once (the
 * plan changed since its last run, or that one did not finish): then no window before a start says
 * how high the plan's cuts left the stock.
 */
export function cutOtherwiseSince(plan: PlanDTO, machine: MachineService | undefined): boolean {
  const ledger = machine?.cutLedger?.()
  if (ledger === undefined || machine?.status().connection.target !== 'serial') return false
  const record = recordFor(ledger, plan)
  const made = madeCuts(plan, record, true)
  return record !== undefined && (made?.length ?? 0) > 0 && !unchanged(plan, record)
}

/** The piece question of such a start, where nothing else asks it. */
export const madeFacts = (
  made: readonly MadeCut[] | undefined,
  record: OperationRecord | undefined,
): PieceFacts => ({
  finished: [...new Set((made ?? []).map((c) => c.label ?? UNKNOWN_OPERATION))],
  stopped: [],
  ...(record?.endedAt === undefined ? {} : { at: record.endedAt }),
})
