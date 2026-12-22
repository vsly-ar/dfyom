/**
 * What is proven cut before a plan program starts (hardening DF691), from the run's operation
 * record: only what a run of this plan, or of one it is a duplicate of, finished on this kind of
 * connection, and that is still the same cut (`cutKeys`). An operation that stopped, even above
 * 90 %, was skipped, or that no record knows is not proven. Pure, headless. (Operations marked as
 * already cut are the export's own, `PlanOperationInput.cut`.)
 * Doc: docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691
 */
import type { EarlierCuts } from '../plan/earlier-cuts'
import type { OlderKey } from '../plan/cut-keys'
import type { PlanDTO } from '../plan/plan.dto'
import type { OperationRecord, RecordEntry, Stands } from './operation-record'
import { isRunPlan } from './plan-hash'

export interface ProvenCuts extends EarlierCuts {
  /** The same per operation, for the record of the run that starts (`JobAbout.cuts`). */
  readonly stands: readonly Stands[]
  /** RE7: chamfers a version before 0.6.70 finished elsewhere than their edges are: not proven. */
  readonly elsewhere?: readonly string[]
}

const NONE: ProvenCuts = { proven: new Set(), stands: [] }

/**
 * What a start of `setupId` may count on. `serial`: on a real machine; `keys`: the plan's
 * `cutKeys` now. The record counts when it is of this setup, or of one before it in the plan. This
 * setup's own record with every operation done proves nothing: the next start may be a new piece.
 * `older`: RE7: the keys chamfers had before 0.6.70: one with the same bevel is the same cut.
 */
export function earlierCuts(
  plan: PlanDTO,
  setupId: string,
  record: OperationRecord | undefined,
  serial: boolean,
  keys: ReadonlyMap<string, string>,
  older: ReadonlyMap<string, OlderKey> = new Map(),
): ProvenCuts {
  if (record?.plan === undefined || (record.real === true) !== serial) return NONE
  if (!isRunPlan(plan, record.plan.planId)) return NONE
  const place = (id: string) => plan.setups.findIndex((s) => s.id === id)
  const ran = place(record.plan.setupId)
  if (ran < 0 || ran > place(setupId)) return NONE
  const own = record.plan.setupId === setupId
  if (own && record.operations.every((e) => e.status === 'done')) return NONE
  const isOlder = (id: string, key: string | undefined, same: boolean): boolean => {
    const x = older.get(id)
    return x !== undefined && x.same === same && x.key === key
  }
  const ids = provenIds(
    record,
    (id, key) =>
      keys.has(id) && key !== undefined && (key === keys.get(id) || isOlder(id, key, true)),
  )
  const elsewhere = [...provenIds(record, (id, key) => isOlder(id, key, false))].flatMap(
    ([id, x]) => (x.has(id) ? [id] : []),
  )
  const stands = [...ids].map(([operationId, x]) => ({
    operationId,
    cutKey: keys.get(operationId)!,
    ids: [...x],
  }))
  return {
    proven: new Set(stands.flatMap((s) => s.ids)),
    stands,
    ...(elsewhere.length === 0 ? {} : { elsewhere }),
  }
}

type SameCut = (operationId: string, cutKey: string | undefined) => boolean

/** By operation that is still the `same` cut: itself and its passes, as far as they are proven. */
function provenIds(record: OperationRecord, same: SameCut): Map<string, Set<string>> {
  const ids = new Map<string, Set<string>>()
  for (const s of record.stands ?? [])
    if (same(s.operationId, s.cutKey)) ids.set(s.operationId, new Set(s.ids))
  const before = new Set([...ids.values()].flatMap((x) => [...x]))
  for (const [operationId, finished] of finishedIds(record, before, same))
    ids.set(operationId, new Set([...(ids.get(operationId) ?? []), ...finished]))
  return ids
}

/**
 * By operation: the passes the record's last job finished, and the operation itself when its every
 * entry is proven; only of operations that are still the same cut.
 */
function finishedIds(
  record: OperationRecord,
  stands: ReadonlySet<string>,
  same: SameCut,
): Map<string, string[]> {
  const proven = (e: RecordEntry): boolean =>
    e.status === 'done' &&
    ((e.jobId === record.jobId && e.index !== record.partial) ||
      (e.passId !== undefined && stands.has(e.passId)) ||
      (e.id !== undefined && stands.has(e.id)))
  const byOp = new Map<string, RecordEntry[]>()
  for (const e of record.operations)
    if (e.id !== undefined) byOp.set(e.id, [...(byOp.get(e.id) ?? []), e])
  const out = new Map<string, string[]>()
  for (const [id, entries] of byOp) {
    if (!entries.every((e) => same(id, e.cutKey))) continue
    const found = [
      ...entries.flatMap((e) => (e.passId !== undefined && proven(e) ? [e.passId] : [])),
      ...(entries.every(proven) ? [id] : []),
    ]
    if (found.length > 0) out.set(id, found)
  }
  return out
}

/**
 * Whether a start at `fromLine` continues the operation the line is in from where it had stopped
 * (or from its first line), so that everything of it before the line is cut.
 */
export function continuesAt(
  record: OperationRecord | undefined,
  key: string | undefined,
  programHash: string,
  operationLine: number,
  fromLine: number,
  serial: boolean,
): boolean {
  if (fromLine <= operationLine) return true
  return stoppedAt(record, key, programHash, fromLine, serial) !== undefined
}

/**
 * The record's stopped entry `fromLine` is in, when it was cut up to that line before it stopped.
 * The stop line numbers the program of `programHash` only, and counts on the kind of connection
 * (`serial`: a real machine) it was recorded on.
 */
export function stoppedAt(
  record: OperationRecord | undefined,
  key: string | undefined,
  programHash: string,
  fromLine: number,
  serial: boolean,
): RecordEntry | undefined {
  if (record === undefined || record.key !== key || record.programHash !== programHash)
    return undefined
  if ((record.real === true) !== serial) return undefined
  const inside = record.operations.filter(
    (x) =>
      x.first !== undefined && x.last !== undefined && x.first <= fromLine && fromLine <= x.last,
  )
  const e = inside.find((x) => x.stopLine !== undefined && fromLine <= x.stopLine)
  if (e === undefined || e.index === record.partial || e.status === 'pending') return undefined
  // its passes before this one (cut in their own lines) are done
  return record.operations.every(
    (x) => x.id !== e.id || x.last === undefined || x.last >= fromLine || x.status === 'done',
  )
    ? e
    : undefined
}
