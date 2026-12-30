/**
 * What is proven cut before a plan program starts (hardening DF691), from the run's operation
 * record: only what a run of this plan, or of one it is a duplicate of, finished on this kind of
 * connection, and that is still the same cut (`cutKeys`) by the same toolpath (DF1121). An
 * operation that stopped, even above 90 %, was skipped, or that no record knows is not proven.
 * Pure, headless. (Operations marked as already cut are the export's own,
 * `PlanOperationInput.cut`.)
 * Doc: docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691
 */
import type { EarlierCuts } from '../plan/earlier-cuts'
import type { OlderKey } from '../plan/cut-keys'
import type { PlanDTO } from '../plan/plan.dto'
import type { OperationRecord, RecordEntry, Stands } from './operation-record'
import { isRunPlan } from './plan-hash'
import type { RanMoves, SameMoves } from './ran-moves'

export interface ProvenCuts extends EarlierCuts {
  /** The same per operation, for the record of the run that starts (`JobAbout.cuts`). */
  readonly stands: readonly Stands[]
  /** RE7: chamfers a version before 0.6.70 finished elsewhere than their edges are: not proven. */
  readonly elsewhere?: readonly string[]
}

const anyMoves: SameMoves = () => true

const NONE: ProvenCuts = { proven: new Set(), stands: [] }

/**
 * What a start of `setupId` may count on. `serial`: on a real machine; `keys`: the plan's
 * `cutKeys` now. The record counts when it is of this setup, or of one before it in the plan. This
 * setup's own record with every operation done proves nothing, as the next start may be a new piece,
 * until the operator says it is the `samePiece`.
 * `older`: RE7: the keys chamfers had before 0.6.70: one with the same bevel is the same cut.
 * `sameMoves`: DF1121: whether the plan's toolpath is still the one that ran (`sameMovesNow`).
 */
export function earlierCuts(
  plan: PlanDTO,
  setupId: string,
  record: OperationRecord | undefined,
  serial: boolean,
  keys: ReadonlyMap<string, string>,
  older: ReadonlyMap<string, OlderKey> = new Map(),
  sameMoves: SameMoves = anyMoves,
  samePiece = false,
): ProvenCuts {
  if (record?.plan === undefined || (record.real === true) !== serial) return NONE
  if (!isRunPlan(plan, record.plan.planId)) return NONE
  const place = (id: string) => plan.setups.findIndex((s) => s.id === id)
  const ran = place(record.plan.setupId)
  if (ran < 0 || ran > place(setupId)) return NONE
  const own = record.plan.setupId === setupId
  if (own && !samePiece && record.operations.every((e) => e.status === 'done')) return NONE
  const isOlder = (id: string, key: string | undefined, same: boolean): boolean => {
    const x = older.get(id)
    return x !== undefined && x.same === same && x.key === key
  }
  const sameKey: SameCut = (id, key) =>
    keys.has(id) && key !== undefined && (key === keys.get(id) || isOlder(id, key, true))
  const byInputs = provenIds(record, sameKey)
  const cuts = sameMoves === anyMoves ? byInputs : provenIds(record, sameKey, sameMoves)
  const changed = [...byInputs].flatMap(([id, x]) =>
    x.ids.size > (cuts.get(id)?.ids.size ?? 0) ? [id] : [],
  )
  const elsewhere = [...provenIds(record, (id, key) => isOlder(id, key, false))].flatMap(
    ([id, x]) => (x.ids.has(id) ? [id] : []),
  )
  const stands = [...cuts].map(([operationId, x]) => ({
    operationId,
    cutKey: keys.get(operationId)!,
    ...(x.moves === undefined ? {} : { moves: x.moves }),
    ids: [...x.ids],
  }))
  return {
    proven: new Set(stands.flatMap((s) => s.ids)),
    stands,
    ...(elsewhere.length === 0 ? {} : { elsewhere }),
    ...(changed.length === 0 ? {} : { changed: new Set(changed) }),
  }
}

type SameCut = (operationId: string, cutKey: string | undefined) => boolean

/** What is proven of an operation: itself, its passes, and the toolpath they were cut by. */
interface Proven {
  readonly ids: ReadonlySet<string>
  readonly moves: RanMoves | undefined
}

/**
 * DF1121: the toolpaths the record keeps of the operations it proves by their inputs: what
 * `sameMovesNow` compares with the plan's.
 */
export function recordedMoves(
  record: OperationRecord | undefined,
  { stands }: ProvenCuts,
): ReadonlyMap<string, readonly RanMoves[]> {
  const out = new Map<string, RanMoves[]>()
  for (const { operationId } of stands) {
    const found = [
      ...(record?.stands ?? []).filter((s) => s.operationId === operationId),
      ...(record?.operations ?? []).filter((e) => e.id === operationId),
    ].flatMap((x) => (x.moves === undefined ? [] : [x.moves]))
    if (found.length > 0) out.set(operationId, found)
  }
  return out
}

/**
 * By operation that is still the `same` cut: itself and its passes, as far as they are proven.
 * What stood before the last job is proven by its own toolpath (`Stands.moves`), what that job cut
 * by the job's.
 */
function provenIds(
  record: OperationRecord,
  same: SameCut,
  sameMoves: SameMoves = anyMoves,
): Map<string, Proven> {
  const out = new Map<string, Proven>()
  for (const s of record.stands ?? [])
    if (same(s.operationId, s.cutKey) && sameMoves(s.operationId, s.moves))
      out.set(s.operationId, { ids: new Set(s.ids), moves: s.moves })
  const before = new Set([...out.values()].flatMap((x) => [...x.ids]))
  for (const [operationId, finished] of finishedIds(record, before, same, sameMoves)) {
    const stood = out.get(operationId)
    out.set(operationId, {
      ids: new Set([...(stood?.ids ?? []), ...finished.ids]),
      moves: finished.moves ?? stood?.moves,
    })
  }
  return out
}

/**
 * By operation: the passes the record's last job finished, and the operation itself when its every
 * entry is proven; only of operations that are still the same cut.
 */
function finishedIds(
  record: OperationRecord,
  stands: ReadonlySet<string>,
  same: SameCut,
  sameMoves: SameMoves,
): Map<string, { ids: string[]; moves: RanMoves | undefined }> {
  const byJob = (e: RecordEntry): boolean =>
    e.status === 'done' &&
    e.jobId === record.jobId &&
    e.index !== record.partial &&
    e.id !== undefined &&
    sameMoves(e.id, e.moves)
  const proven = (e: RecordEntry): boolean =>
    e.status === 'done' &&
    (byJob(e) ||
      (e.passId !== undefined && stands.has(e.passId)) ||
      (e.id !== undefined && stands.has(e.id)))
  const byOp = new Map<string, RecordEntry[]>()
  for (const e of record.operations)
    if (e.id !== undefined) byOp.set(e.id, [...(byOp.get(e.id) ?? []), e])
  const out = new Map<string, { ids: string[]; moves: RanMoves | undefined }>()
  for (const [id, entries] of byOp) {
    if (!entries.every((e) => same(id, e.cutKey))) continue
    const found = [
      ...entries.flatMap((e) => (e.passId !== undefined && proven(e) ? [e.passId] : [])),
      ...(entries.every(proven) ? [id] : []),
    ]
    if (found.length > 0) out.set(id, { ids: found, moves: entries.find(byJob)?.moves })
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
