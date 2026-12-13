/**
 * What is proven cut before a plan program starts (hardening DF691), from the run's operation
 * record: only what a run of this plan, as it is now, finished on this kind of connection. An
 * operation that stopped, even above 90 %, was skipped, or that no record knows is not proven.
 * Pure, headless. (Operations marked as already cut are the export's own, `PlanOperationInput.cut`.)
 * Doc: docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691
 */
import type { EarlierCuts } from '../plan/earlier-cuts'
import type { PlanDTO } from '../plan/plan.dto'
import { recordKey, type OperationRecord, type RecordEntry, type Stands } from './operation-record'
import { runPlanHash } from './plan-hash'

export interface ProvenCuts extends EarlierCuts {
  /** The same per setup, for the record of the run that starts (`JobAbout.cuts`). */
  readonly stands: readonly Stands[]
}

const NONE: ProvenCuts = { proven: new Set(), stands: [] }

/**
 * What a start of `setupId` may count on. `serial`: on a real machine. The record counts when it
 * is of this setup, or of one before it in the plan, with the setup unchanged since (`planHash`).
 * This setup's own record with every operation done proves nothing: the next start may be a new
 * piece.
 */
export function earlierCuts(
  plan: PlanDTO,
  setupId: string,
  record: OperationRecord | undefined,
  serial: boolean,
): ProvenCuts {
  if (record === undefined || (record.real === true) !== serial) return NONE
  const at = plan.setups.findIndex((s) => s.id === setupId)
  const hashes = new Map(
    plan.setups.slice(0, at + 1).map((s) => [s.id, runPlanHash(plan, s.id)] as const),
  )
  const of = [...hashes].find(
    ([id, planHash]) =>
      recordKey({ plan: { planId: plan.id, setupId: id }, planHash }) === record.key,
  )
  if (of === undefined) return NONE
  const [recordSetup, recordHash] = of
  const own = recordSetup === setupId
  if (own && record.operations.every((e) => e.status === 'done')) return NONE
  const sets = new Map<string, Set<string>>()
  for (const s of record.stands ?? [])
    if (hashes.get(s.setupId) === s.planHash) sets.set(s.setupId, new Set(s.ids))
  const mine = sets.get(recordSetup) ?? new Set<string>()
  sets.set(recordSetup, mine)
  for (const id of finishedIds(record, mine)) mine.add(id)
  const stands = [...sets].flatMap(([id, ids]) =>
    ids.size === 0
      ? []
      : [
          {
            setupId: id,
            planHash: id === recordSetup ? recordHash : hashes.get(id)!,
            ids: [...ids],
          },
        ],
  )
  return {
    proven: new Set(stands.flatMap((s) => s.ids)),
    stands,
  }
}

/** The passes the record's last job finished, and the operations whose every entry is proven. */
function finishedIds(record: OperationRecord, stands: ReadonlySet<string>): string[] {
  const proven = (e: RecordEntry): boolean =>
    (e.status === 'done' && e.jobId === record.jobId && e.index !== record.partial) ||
    (e.status === 'done' && e.passId !== undefined && stands.has(e.passId)) ||
    (e.status === 'done' && e.id !== undefined && stands.has(e.id))
  const byOp = new Map<string, RecordEntry[]>()
  for (const e of record.operations)
    if (e.id !== undefined) byOp.set(e.id, [...(byOp.get(e.id) ?? []), e])
  return [
    ...record.operations.flatMap((e) => (e.passId !== undefined && proven(e) ? [e.passId] : [])),
    ...[...byOp].flatMap(([id, entries]) => (entries.every(proven) ? [id] : [])),
  ]
}

/**
 * Whether a start at `fromLine` continues the operation the line is in from where it had stopped
 * (or from its first line), so that everything of it before the line is cut. The stop line numbers
 * the program of `programHash` only.
 */
export function continuesAt(
  record: OperationRecord | undefined,
  key: string | undefined,
  programHash: string,
  operationLine: number,
  fromLine: number,
): boolean {
  if (fromLine <= operationLine) return true
  if (record === undefined || record.key !== key || record.programHash !== programHash) return false
  const inside = record.operations.filter(
    (x) =>
      x.first !== undefined && x.last !== undefined && x.first <= fromLine && fromLine <= x.last,
  )
  const e = inside.find((x) => x.stopLine !== undefined && fromLine <= x.stopLine)
  if (e === undefined || e.index === record.partial || e.status === 'pending') return false
  // its passes before this one (cut in their own lines) are done
  return record.operations.every(
    (x) => x.id !== e.id || x.last === undefined || x.last >= fromLine || x.status === 'done',
  )
}
