/**
 * What a real machine's last plan run left in the piece, for the place where Z is touched off
 * (hardening DF1692): the operations cut as the plan has them now, whose places it knows, and the
 * names of what cut the piece otherwise (an operation changed, moved or deleted since, a file, a
 * quick cut), whose places nobody kept. Headless.
 * Doc: docs/modes/run-operations.md#what-else-ran-df1692
 */
import { cutIds } from '../plan/cut'
import type { CutHere } from '../plan/earlier-cuts'
import { aidName, planOpLabel, UNKNOWN_OPERATION } from '../plan/labels'
import { machiningDTO } from '../plan/passes/roughing'
import type { PlanDTO } from '../plan/plan.dto'
import type { SenderProgram } from './grbl/sender'
import { recordFor } from './cut-ledger'
import type { OperationRecord, RecordEntry } from './operation-record'
import type { PieceFacts } from './piece'
import { isRunPlan, runPlanHash } from './plan-hash'
import type { RanMoves, SameMoves } from './ran-moves'
import type { MachineService } from './service'
import { zeroMovedSince } from './zero-moved'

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

/** What `made` left in the piece, as the setup finds it; a cut from the other side may go through. */
export function cutHere(o: {
  readonly plan: PlanDTO
  readonly setupId: string
  readonly record: OperationRecord
  readonly made: readonly MadeCut[]
  /** The plan's `cutKeys` now. */
  readonly keys: ReadonlyMap<string, string>
  /** Compares toolpaths; undefined: the plan has the work zero elsewhere, so none can be. */
  readonly sameMoves: SameMoves | undefined
  readonly edited: ReadonlySet<string>
  /** The X/Y zero is not where it was: no place the plan names is the one cut. */
  readonly moved: boolean
}): CutHere & { readonly changed: boolean } {
  const { plan, setupId, record } = o
  const order = plan.setups.map((s) => s.id)
  const marked = cutIds(machiningDTO(plan))
  const setupOf = new Map(
    plan.setups.flatMap((s) => s.operations.map((op) => [op.id, { s, op }] as const)),
  )
  const same = new Map<string, string>()
  const other: string[] = [...(record.since ?? [])]
  let changed = false
  for (const { id, label, cutKey, moves } of o.made) {
    const at = setupOf.get(id)
    const name =
      at === undefined
        ? (label ?? UNKNOWN_OPERATION)
        : planOpLabel(plan.design.part, { ...at.op, ...aidName(plan, id) })
    const asNow =
      o.keys.has(id) &&
      !o.edited.has(id) &&
      ((cutKey !== undefined && cutKey === o.keys.get(id)) ||
        (moves !== undefined && o.sameMoves?.(id, moves) === true))
    changed ||= !asNow
    // what is marked as cut the plan leaves out by itself, as long as it is what was cut
    if (asNow && marked.has(id)) continue
    // a later setup's cuts, from any side, are not in the plan's stock of this one
    const before = at !== undefined && order.indexOf(at.s.id) <= order.indexOf(setupId)
    if (asNow && before && !o.moved) same.set(id, name)
    else other.push(name)
  }
  return { same, other: [...new Set(other)], changed }
}

/** Whether the plan is as the record's last job ran it, and that one ended by itself. */
const unchanged = (plan: PlanDTO, record: OperationRecord): boolean =>
  record.plan !== undefined &&
  record.key.endsWith(`:${runPlanHash(plan, record.plan.setupId)}`) &&
  ranToEnd(record)

export const ranToEnd = (record: OperationRecord): boolean =>
  record.operations.every((e) => e.status === 'done' || e.status === 'skipped')

/**
 * Whether a run of the setup from its beginning makes the same part again: the plan never ran here,
 * or as it is and to its end. Then the clamped piece is likely a new blank and nothing is asked; the
 * wait says that its spot must still be uncut.
 */
export const sameAgain = (
  plan: PlanDTO,
  record: OperationRecord | undefined,
  changed: boolean,
): boolean =>
  record === undefined || (!changed && record.zeroMoved !== true && unchanged(plan, record))

/**
 * Names of what the real machine cut otherwise than `plan` has it, as far as its record says at
 * once (the plan changed since its last run, or something else ran): for windows before a start,
 * which know no piece yet and so name no place on the stock top. Per setup; empty: no place either
 * (no record of the plan, or the X/Y zero moved since); undefined: nothing against the plan's.
 */
export function cutSincePlan(
  plan: PlanDTO,
  machine: MachineService | undefined,
): (setupId: string) => readonly string[] | undefined {
  const ledger = machine?.cutLedger?.()
  const status = machine?.status()
  if (ledger === undefined || status?.connection.target !== 'serial') return () => undefined
  const record = recordFor(ledger, plan)
  const made = madeCuts(plan, record, true)
  if (record === undefined || made === undefined) return () => []
  const moved = zeroMovedSince(record, status.workZero, true, record.zeroAt) !== undefined
  if (made.length === 0 || unchanged(plan, record))
    return (setupId) =>
      moved && (record.zeroMoved === true || record.plan?.setupId === setupId) ? [] : undefined
  const names = [
    ...new Set([...(record.since ?? []), ...made.map((c) => c.label ?? UNKNOWN_OPERATION)]),
  ]
  return () => names
}

/** Whether a wait of the program names another place on the stock top than it would on a new piece. */
export const placeRecut = (changes: SenderProgram['toolChanges']): boolean =>
  (changes ?? []).some((c) => c.pauses && c.place?.recut === true)

/** The piece question of such a start, where nothing else asks it. */
export const recutFacts = (
  here: CutHere | undefined,
  record: OperationRecord | undefined,
): PieceFacts => ({
  finished: here === undefined ? [] : [...new Set([...here.same.values(), ...here.other])],
  stopped: [],
  ...(record?.endedAt === undefined ? {} : { at: record.endedAt }),
})

/**
 * What the record of the run that starts can no longer show, by name (`OperationRecord.since`): what
 * was cut otherwise, and cuts the run makes again on the same piece (`said`) or leaves without a
 * trace. `carried`: the record goes on with the entries before; `stands`: what it keeps as proven.
 */
export function lostCuts(
  here: CutHere | undefined,
  o: {
    readonly said: boolean
    readonly carried: boolean
    readonly streamed: readonly string[]
    readonly stands: ReadonlySet<string>
  },
): string[] {
  if (here === undefined) return []
  const streamed = new Set(o.streamed)
  const lost = [...here.same].flatMap(([id, name]) => {
    const gone = streamed.has(id) ? o.said && id !== o.streamed[0] : !o.carried && !o.stands.has(id)
    return gone ? [name] : []
  })
  return [...new Set([...here.other, ...lost])]
}
