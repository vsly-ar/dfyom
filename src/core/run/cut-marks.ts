/**
 * Marks from Run (hardening DF135 C2): which plan operations a run finished, from the run's own
 * record (the first line of each operation in the streamed program and where the run ended), and
 * which design units that makes already cut. A real `done` run of an unchanged program marks
 * them; a stopped or interrupted run offers its finished operations once no resume is pending; the
 * virtual machine marks nothing (practising). Pure and headless: `MachineClient` records the
 * finished operations in `lastRun`, Run's UI decides with `runCutMarks`. DF226 RO6 (OQ8): an
 * operation of the run's record that stopped above 90 % (completed (stopped)) is offered too, not
 * ticked, with its percentage: its last 10 % may be the finishing pass. Plan workbench PW8: the
 * run's record and finished list hold the program's ids (the machining view's, a rough pass's
 * `<op>_rough` among them); the marks fold each into the operation it roughs (`foldRoughing`).
 * Doc: docs/modes/cut-state.md#marking, #implementation-c2,
 * docs/modes/run-operations.md#implementation-ro6
 */
import {
  alreadyCutOperations,
  cutSkins,
  recutUnits,
  roughingOwnerOf,
  standingSkins,
} from '../design/already-cut'
import { topLevelUnits, unitOfOperation } from '../design/disabled'
import type { PartDTO } from '../design/part.dto'
import { machiningDTO, ownerPlanOperation } from '../plan/passes/roughing'
import { skinnedPlanOperation } from '../plan/passes/skin'
import { idsByPart, partPlanView, planPartIds } from '../plan/plan-parts'
import type { PlanDTO, PlanOperationDTO } from '../plan/plan.dto'
import type { OperationRecord, RecordEntry } from './operation-record'
import { runPlanHash } from './plan-hash'
import type { LastRun } from './service'

/** A plan operation's first line in the streamed program (`JobAbout.operations`). */
export interface OperationStart {
  readonly planOperationId: string
  readonly fromLine: number
}

/**
 * The plan operations a run finished, in program order: every streamed one for a `done` run;
 * otherwise those before `stoppedIn`, the earliest operation the machine may still have been
 * executing (`stoppedOperation`: the acknowledged lines minus a full planner, or the operation
 * of the tool change it waited at). The operation in progress is never finished (Q197).
 */
export function finishedOperations(
  operations: readonly OperationStart[],
  outcome: LastRun['outcome'],
  stoppedIn: string | undefined,
  /**
   * Plan workbench PW7: the first line of the section it stopped in (an operation cut in
   * sections starts more than once); absent: `stoppedIn`'s first section.
   */
  stoppedFrom?: number,
): string[] {
  const ordered = [...operations].sort((a, b) => a.fromLine - b.fromLine)
  if (outcome === 'done') return [...new Set(ordered.map((o) => o.planOperationId))]
  if (stoppedIn === undefined) return []
  const stop =
    stoppedFrom ??
    ordered.find((o) => o.planOperationId === stoppedIn)?.fromLine ??
    Number.POSITIVE_INFINITY
  // an operation with a section at or after the stop is not finished
  const late = new Set(ordered.filter((o) => o.fromLine >= stop).map((o) => o.planOperationId))
  return [
    ...new Set(
      ordered
        .filter((o) => o.fromLine < stop && !late.has(o.planOperationId))
        .map((o) => o.planOperationId),
    ),
  ]
}

/**
 * What a run that started part-way (a resume, a start at an operation or a line) keeps of the
 * run before it: the operations that run finished and this one does not stream, when both machine
 * the same plan, setup and program (`planHash`). A run from the beginning streams them all, so it
 * keeps nothing. Hardening DF703: nor does one whose kind (`LastRun.real`) is the other: what a
 * simulation finished is in no real piece, and what a real run finished is in no simulated one.
 */
export function carriedFinished(
  before: LastRun | undefined,
  next: NextRun,
  streamed: readonly OperationStart[],
): string[] {
  if (before?.finished === undefined || !ofSameProgram(before, next)) return []
  const ids = new Set(streamed.map((o) => o.planOperationId))
  return before.finished.filter((id) => !ids.has(id))
}

/** The run that `carriedFinished` asks for. */
export interface NextRun {
  readonly planId: string
  readonly setupId: string
  readonly planHash?: string
  /** As the run's `LastRun.real` will be (the test seam `virtualCutMarks` included). */
  readonly real: boolean
}

/** Whether `before` ran the plan, setup and program of `next`, on the same kind of machine. */
export const ofSameProgram = (before: LastRun, next: NextRun): boolean =>
  before.planId === next.planId &&
  before.setupId === next.setupId &&
  before.planHash === next.planHash &&
  (before.real === true) === next.real

/**
 * The top-level units of the plan's design copy that `finished` plan operations cut in full, in
 * design order, minus those `live` (the design as it is now) already lists (unless recut, C4) or no
 * longer has. A unit
 * is cut when each of its design operations (a roughing pass follows its owner) is already cut or
 * machined only by finished plan operations, and at least one by this run.
 */
export function finishedUnits(
  plan: PlanDTO,
  finished: readonly string[],
  live: PartDTO,
  skins: readonly string[] = [],
): string[] {
  return cutUnits(plan, finished, live, skins).map((u) => u.unit)
}

/**
 * `finishedUnits` with, per unit, the plan operations of this run that machined it (for the
 * completed (stopped) ones' percentage). `skins`: the profiles whose skin this run cut; a unit
 * already listed as cut to its skin is cut anew when they are its (docs/modes/onion-skin.md#run).
 */
function cutUnits(
  plan: PlanDTO,
  finished: readonly string[],
  live: PartDTO,
  skins: readonly string[] = [],
): { unit: string; by: string[] }[] {
  const part = plan.design.part
  const standing = standingSkins(live)
  const freed = new Set(skins.filter((d) => standing.has(d)))
  const done = new Set(finished)
  const cut = alreadyCutOperations(part)
  const machinedBy = new Map<string, string[]>()
  for (const s of plan.setups)
    for (const op of s.operations)
      for (const d of op.designOperationIds)
        machinedBy.set(d, [...(machinedBy.get(d) ?? []), op.id])
  const listed = new Set(live.alreadyCut ?? [])
  // C4: a recut unit (edited since a run cut it) the run cut again is marked anew
  const recut = recutUnits(live)
  const known = new Set(topLevelUnits(live))
  const out: { unit: string; by: string[] }[] = []
  for (const unit of topLevelUnits(part)) {
    if (!known.has(unit)) continue
    const ops = part.operations.filter(
      (o) => unitOfOperation(part, o.id) === unit && roughingOwnerOf(o) === undefined,
    )
    if (ops.length === 0) continue
    if (listed.has(unit) && !recut.has(unit)) {
      const by = ops.filter((o) => freed.has(o.id)).flatMap((o) => machinedBy.get(o.id) ?? [])
      if (by.length > 0) out.push({ unit, by })
      continue
    }
    const byRun: string[] = []
    const all = ops.every((o) => {
      if (cut.has(o.id)) return true
      const by = machinedBy.get(o.id) ?? []
      if (by.length === 0 || !by.every((p) => done.has(p))) return false
      byRun.push(...by)
      return true
    })
    if (all && byRun.length > 0) out.push({ unit, by: byRun })
  }
  return out
}

/**
 * DF226 RO6: the plan operations `record` (the run's operation record) holds as completed
 * (stopped), with their progress (0–1), when the record is the one of `lastRun`'s program (its key:
 * plan, setup and `planHash`). Doc: docs/modes/run-operations.md#implementation-ro6
 */
export function completedStoppedOperations(
  lastRun: LastRun,
  record: OperationRecord | undefined,
): Map<string, number> {
  const out = new Map<string, number>()
  const key = `plan:${lastRun.planId}:${lastRun.setupId}:${lastRun.planHash ?? ''}`
  if (record === undefined || record.key !== key) return out
  // PW7: an operation of several passes is completed (stopped) when one of them is and the
  // others are done or completed (stopped), at its lowest progress
  const byOp = new Map<string, RecordEntry[]>()
  for (const e of record.operations)
    if (e.id !== undefined) byOp.set(e.id, [...(byOp.get(e.id) ?? []), e])
  for (const [id, entries] of byOp) {
    const stopped = entries.filter((e) => e.status === 'completedStopped')
    if (stopped.length === 0) continue
    if (!entries.every((e) => e.status === 'completedStopped' || e.status === 'done')) continue
    out.set(id, Math.min(...stopped.map((e) => e.progress)))
  }
  return out
}

/** A unit offered unticked (DF226 RO6): cut in full only if its completed (stopped) work counts. */
export interface PartialUnit {
  readonly unit: string
  /** The lowest progress (0–1) of its completed (stopped) operations. */
  readonly progress: number
}

/**
 * The units cut in full when the completed (stopped) operations `stopped` count as finished, that
 * `finished` alone does not cut, in design order.
 */
function partialUnits(
  plan: PlanDTO,
  finished: readonly string[],
  stopped: ReadonlyMap<string, number>,
  live: PartDTO,
): PartialUnit[] {
  const extra = [...stopped.keys()].filter((id) => !finished.includes(id))
  if (extra.length === 0) return []
  const full = new Set(finishedUnits(plan, finished, live))
  return cutUnits(plan, [...finished, ...extra], live)
    .filter((u) => !full.has(u.unit))
    .map((u) => ({
      unit: u.unit,
      progress: Math.min(...u.by.map((id) => stopped.get(id) ?? 1)),
    }))
}

/**
 * Plan workbench PW8: the run's finished and completed (stopped) operations as the stored plan's.
 * A rough pass is machined as the machining view's `<op>_rough` (`machiningDTO`), its own entry
 * in the program, the run's record and `lastRun.finished`; the operation it roughs counts as
 * finished only when its roughing is too (its clearing cuts only the rest the roughing left), and
 * as completed (stopped) at the lower progress of the two when either stopped above 90 % and the
 * other finished. The `<op>_rough` ids themselves are dropped. So are the skin pass's `<op>_skin`,
 * which the profile does not wait for: it is cut, down to its skin; `skins` are the profiles whose
 * skin is cut too, only when the skin's cut finished (a stopped one may still hold the part).
 * A laser pass's operation is dropped too (docs/modes/laser-passes.md#run).
 * `plan` is the stored plan (or its machining view: the same result).
 * Doc: docs/modes/cut-state.md#roughing-passes-pw8
 */
export function foldRoughing(
  plan: PlanDTO,
  finished: readonly string[],
  stopped: ReadonlyMap<string, number>,
): { finished: string[]; stopped: Map<string, number>; skins: string[] } {
  const byOp = new Map(plan.setups.flatMap((s) => s.operations.map((o) => [o.id, o])))
  const byDesign = new Map(plan.design.part.operations.map((d) => [d.id, d]))
  const skins = finished.flatMap((id) =>
    (byOp.get(skinnedPlanOperation(id) ?? '')?.designOperationIds ?? []).filter((d) => {
      const x = byDesign.get(d)
      return x?.kind === 'profile' && x.skin !== undefined && x.roughing !== true
    }),
  )
  const view = machiningDTO(plan)
  // LZ6: the laser removes nothing: what it drew is not cut, also where it stands for the cut
  const drawn = new Set(
    view.setups.flatMap((s) =>
      (s.operations as readonly PlanOperationDTO[]).flatMap((o) =>
        o.laser === undefined ? [] : [o.id],
      ),
    ),
  )
  const isSkin = (id: string) => skinnedPlanOperation(id) !== undefined
  const apart = (id: string) => isSkin(id) || drawn.has(id)
  finished = finished.filter((id) => !apart(id))
  stopped = new Map([...stopped].filter(([id]) => !apart(id)))
  // PW14: a decorative pass's `<op>_<type>` folds the same way (the owner: all its own-tool ops)
  const roughOf = new Map<string, string[]>()
  for (const s of view.setups)
    for (const o of s.operations) {
      const owner = apart(o.id) ? undefined : ownerPlanOperation(o.id)
      if (owner !== undefined && s.operations.some((x) => x.id === owner))
        roughOf.set(owner, [...(roughOf.get(owner) ?? []), o.id])
    }
  if (roughOf.size === 0) return { finished: [...finished], stopped: new Map(stopped), skins }
  // DF1187: a pass marked as cut is not in the program: finished once the run finished the rest
  const marked = new Set(
    view.setups.flatMap((s) =>
      (s.operations as readonly PlanOperationDTO[]).flatMap((o) =>
        o.cutPass === true ? [o.id] : [],
      ),
    ),
  )
  if (marked.size > 0)
    for (const [owner, list] of roughOf) {
      const all = [owner, ...list]
      const left = all.filter((id) => marked.has(id))
      if (all.some((id) => finished.includes(id) || stopped.has(id)))
        finished = [...new Set([...finished, ...left])]
    }
  const roughs = new Set([...roughOf.values()].flat())
  const done = new Set(finished)
  const progress = (id: string) => (done.has(id) ? 1 : stopped.get(id))
  const outFinished = finished.filter((id) => {
    if (roughs.has(id)) return false
    return (roughOf.get(id) ?? []).every((r) => done.has(r))
  })
  const outStopped = new Map<string, number>()
  for (const [id, p] of stopped) if (!roughs.has(id) && !roughOf.has(id)) outStopped.set(id, p)
  for (const [owner, list] of roughOf) {
    const all = [owner, ...list]
    if (all.every((x) => done.has(x))) continue
    const ps = all.map(progress)
    if (ps.every((x) => x !== undefined)) outStopped.set(owner, Math.min(...ps))
  }
  return { finished: outFinished, stopped: outStopped, skins }
}

/** Why a run marks nothing (Run's notice says it where it helps). */
/** `severalParts`: a plan of several parts (PF6) without the design's parts to mark (DF930). */
export type NoMarkReason =
  'notReal' | 'notPlan' | 'changed' | 'nothing' | 'resumePending' | 'severalParts'

/** What Run does with the design marks after run `lastRun` (docs/modes/cut-state.md#marking). */
export type RunCutMarks =
  /** A real `done` run of an unchanged program: mark at once, with Undo. */
  | {
      readonly kind: 'mark'
      readonly planId: string
      readonly units: readonly string[]
      /** The skinned profiles whose skin the run cut too (docs/modes/onion-skin.md#run). */
      readonly skins?: readonly string[]
    }
  /**
   * A stopped, failed or interrupted run, no resume pending: offer the finished operations
   * (`units`, ticked) and the completed (stopped) ones (`partial`, not ticked; DF226 RO6, OQ8).
   */
  | {
      readonly kind: 'offer'
      readonly planId: string
      readonly units: readonly string[]
      readonly partial?: readonly PartialUnit[]
      readonly skins?: readonly string[]
      /**
       * Hardening DF248: a real `done` run whose project does not mark by itself (Project
       * settings › Mark as cut after a run, off by default): the run end offers "Mark cut".
       */
      readonly done?: true
    }
  | { readonly kind: 'none'; readonly reason: NoMarkReason }

/**
 * The marks of the last run on `plan` (as it is now, with the design `live`): `mark` after a real
 * `done` run, `offer` after a real run that ended otherwise once no interruption waits for a
 * resume, `none` on the virtual machine (`lastRun.real` absent), for a file run, a plan changed
 * since the export (`planHash` differs) or when nothing new finished. DF226 RO6 (OQ8): the
 * completed (stopped) operations of the run's `record` are offered too, not ticked; a `done` job
 * whose record holds one (a skip left it, the job after ran to the end) offers instead of marking,
 * so the user decides about it in the same place. Hardening DF248: `autoMark` is the project's
 * "Mark as cut after a run" (`marksCutAfterRun`); off, a `done` run offers its operations (ticked,
 * `done`) instead of marking them (docs/modes/cut-state.md#mark-as-cut-after-a-run-df248).
 */
export function runCutMarks(
  lastRun: LastRun | undefined,
  plan: PlanDTO | undefined,
  live: PartDTO | undefined,
  record?: OperationRecord,
  autoMark = true,
  /**
   * DF930: the design's parts as they are now (`doc.parts`), for a plan of several parts: each
   * part's units as a plan of it alone gives them, in the merged part's ids; absent, such a plan
   * marks nothing (`severalParts`).
   */
  parts?: Readonly<Record<string, PartDTO | undefined>>,
): RunCutMarks {
  if (lastRun === undefined || lastRun.planId === undefined || lastRun.setupId === undefined)
    return { kind: 'none', reason: 'notPlan' }
  if (lastRun.real !== true) return { kind: 'none', reason: 'notReal' }
  if (plan === undefined || live === undefined || plan.id !== lastRun.planId)
    return { kind: 'none', reason: 'notPlan' }
  // DF930: a plan of several parts marks each part, given the design's parts
  if (plan.design.parts !== undefined && parts === undefined)
    return { kind: 'none', reason: 'severalParts' }
  if (lastRun.planHash === undefined || lastRun.planHash !== runPlanHash(plan, lastRun.setupId))
    return { kind: 'none', reason: 'changed' }
  if (lastRun.outcome !== 'done' && lastRun.interruption !== undefined)
    return { kind: 'none', reason: 'resumePending' }
  // PW8: a rough pass's `<op>_rough` counts toward the operation it roughs
  const { finished, stopped, skins } = foldRoughing(
    plan,
    lastRun.finished ?? [],
    completedStoppedOperations(lastRun, record),
  )
  const { units, partial } =
    plan.design.parts === undefined || parts === undefined
      ? {
          units: finishedUnits(plan, finished, live, skins),
          partial: partialUnits(plan, finished, stopped, live),
        }
      : severalPartsUnits(plan, finished, stopped, skins, parts)
  const freed = skins.length === 0 ? {} : { skins }
  if (units.length === 0 && partial.length === 0) return { kind: 'none', reason: 'nothing' }
  if (lastRun.outcome === 'done' && partial.length === 0)
    return autoMark
      ? { kind: 'mark', planId: plan.id, units, ...freed }
      : { kind: 'offer', planId: plan.id, units, ...freed, done: true }
  return {
    kind: 'offer',
    planId: plan.id,
    units,
    ...freed,
    ...(partial.length === 0 ? {} : { partial }),
  }
}

/**
 * DF930: the finished and completed (stopped) units of a plan of several parts, part by part
 * (`partPlanView`: each part's copy as taken, its plan operations' design ids renamed back, its live
 * record), renamed into the merged part's ids, in part order. A part gone from the design is left out.
 * Doc: docs/plans/proposal-stock-and-part.md#run-marks-df930
 */
function severalPartsUnits(
  plan: PlanDTO,
  finished: readonly string[],
  stopped: ReadonlyMap<string, number>,
  skins: readonly string[],
  parts: Readonly<Record<string, PartDTO | undefined>>,
): { units: string[]; partial: PartialUnit[] } {
  const units: string[] = []
  const partial: PartialUnit[] = []
  const skinsOf = new Map(idsByPart(plan, skins).map((g) => [g.partId, g.ids]))
  for (const id of planPartIds(plan)) {
    const view = partPlanView(plan, id)
    const live = Object.hasOwn(parts, id) ? parts[id] : undefined
    if (view === undefined || live === undefined) continue
    units.push(...finishedUnits(view.plan, finished, live, skinsOf.get(id)).map(view.toMerged))
    partial.push(
      ...partialUnits(view.plan, finished, stopped, live).map((u) => ({
        ...u,
        unit: view.toMerged(u.unit),
      })),
    )
  }
  return { units, partial }
}

/** One part's marks to set (`design.cutMarks.update`'s entry, `design.part.update`'s fields). */
export interface PartMarks {
  readonly partId: string
  readonly alreadyCut: string[]
  readonly recut?: string[]
  readonly skinsCut?: string[]
}

/**
 * DF930: `runMarkUpdate` for each part of `plan` (several parts: `units` and `skins` in the merged
 * part's ids, split by part and renamed back; one part: its own), on the design's `parts` as they
 * are now; parts without a unit are left out. `recut`: the units (as given) marked anew.
 */
export function runMarkUpdates(
  plan: PlanDTO,
  parts: Readonly<Record<string, PartDTO | undefined>>,
  units: readonly string[],
  skins: readonly string[] = [],
): { marks: PartMarks[]; recut: string[] } {
  const skinsOf = new Map(idsByPart(plan, skins).map((g) => [g.partId, g.ids]))
  const marks: PartMarks[] = []
  const recut: string[] = []
  for (const g of idsByPart(plan, units)) {
    const live = Object.hasOwn(parts, g.partId) ? parts[g.partId] : undefined
    const view = partPlanView(plan, g.partId)
    if (live === undefined || view === undefined) continue
    const update = runMarkUpdate(live, g.ids, skinsOf.get(g.partId))
    marks.push({ partId: g.partId, ...update })
    recut.push(...(update.recut ?? []).map(view.toMerged))
  }
  return { marks, recut }
}

/**
 * DF930: what Undo of a run's marks of `plan` sets on each part (`units`, `recut` and `skins` as
 * `runMarkUpdates` took and gave them): each part's list without the units the run added (a recut
 * unit keeps its new mark), and its cut skins without the run's.
 */
export function runMarkUndo(
  plan: PlanDTO,
  parts: Readonly<Record<string, PartDTO | undefined>>,
  units: readonly string[],
  recut: readonly string[] = [],
  skins: readonly string[] = [],
): PartMarks[] {
  const again = new Set(recut)
  const skinsOf = new Map(idsByPart(plan, skins).map((g) => [g.partId, g.ids]))
  return idsByPart(plan, units).flatMap((g): PartMarks[] => {
    const live = Object.hasOwn(parts, g.partId) ? parts[g.partId] : undefined
    const view = partPlanView(plan, g.partId)
    if (live === undefined || view === undefined) return []
    const added = new Set(g.ids.filter((id) => !again.has(view.toMerged(id))))
    const own = skinsOf.get(g.partId) ?? []
    return [
      {
        partId: g.partId,
        alreadyCut: (live.alreadyCut ?? []).filter((id) => !added.has(id)),
        ...(own.length === 0 ? {} : { skinsCut: cutSkins(live).filter((d) => !own.includes(d)) }),
      },
    ]
  })
}

/**
 * The `design.part.update` arguments that mark `units` (a run's, `runCutMarks`) on `live`: the
 * list with the new ones added, and the listed ones (recut units, C4) as `recut` so the run marks
 * them anew. `skins`: the profiles whose skin the run cut too, added to those known to be cut
 * (`skinsCut`); without skins in the design the argument is left out.
 * Doc: docs/modes/cut-state.md#cutting-only-the-difference-c4
 */
export function runMarkUpdate(
  live: PartDTO,
  units: readonly string[],
  skins: readonly string[] = [],
): { alreadyCut: string[]; recut?: string[]; skinsCut?: string[] } {
  const list = live.alreadyCut ?? []
  const recut = units.filter((u) => list.includes(u))
  const skinned = live.operations.some((o) => o.kind === 'profile' && o.skin !== undefined)
  // a unit cut again after an edit is not in `cutSkins`: it stands at its skin until the run cut it
  const marked = new Set(units)
  const ran = skins.filter((d) => marked.has(unitOfOperation(live, d)))
  const skinsCut = [...new Set([...cutSkins(live), ...ran])]
  return {
    alreadyCut: [...list, ...units.filter((u) => !list.includes(u))],
    ...(recut.length === 0 ? {} : { recut }),
    ...(skinned ? { skinsCut } : {}),
  }
}
