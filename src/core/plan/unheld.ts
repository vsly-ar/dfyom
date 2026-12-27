/**
 * A plan without its workholding (hardening DF1430): most of what a plan derives from its geometry
 * (through depths, bands, Z references, regions, tool depths) does not depend on what holds the
 * stock, but is kept by the loaded plan, so moving a clamp threw all of it away.
 *
 * `withoutHolding` answers the **same** object for every plan that differs only in workholding, so
 * the memos by loaded plan find their values again. It is found by the text of the whole plan but
 * the workholding, and the view has no workholding: a computation that is given only the view
 * cannot depend on a clamp unseen, so its value is never stale. What does read the workholding must
 * be given the plan itself.
 * Doc: docs/architecture/commands.md#kept-without-the-workholding
 */
import { current, isDraft } from 'immer'
import {
  edgeRunsOf,
  keepEdgeRuns,
  keepLoopBevels,
  keepPartMesh,
  loopBevelsOf,
  partMeshOf,
} from './edge-runs'
import { regionStackFlag } from './flags'
import { keptAnswers } from './kept-by-content'
import { isLoaded, keepsDerived, settleLoaded } from './kept-plan'
import type { LoadedPlan } from './plan'
import type { PlanDTO, SetupDTO } from './plan.dto'

/** Views held, the least recently used goes first: the shown plan, its trials, and undo. */
export const KEPT_VIEWS = 16

interface View {
  readonly key: string
  /** The evaluation the runs of its chamfers are from (`edge-runs.ts`). */
  readonly mesh: object | undefined
  readonly plan: LoadedPlan
}

/** Most recently used first. */
let kept: readonly View[] = []
const views = new WeakMap<LoadedPlan, View>()
/** Unsettled plans that found no view, with their mesh: their text is written once, not per call. */
const without = new WeakMap<LoadedPlan, object | null>()
const isView = new WeakSet<LoadedPlan>()

const bare = (s: SetupDTO): SetupDTO => {
  const { workholding, workholdingMargin, ...rest } = s
  return workholding === undefined && workholdingMargin === undefined ? s : rest
}

/** What a command's draft holds now: read through the draft, the text of a large plan is slow. */
const plain = <T extends object>(x: T): T => (isDraft(x) ? (current<object>(x) as T) : x)

/**
 * `plan` without the workholding of its setups; `plan` itself when there is no such view to share.
 * Only a settled plan (kept-plan.ts) makes a view, which shares its records; a command's plan may
 * find one. A plan spread from a loaded one is left alone: its models need not match its text.
 * The view's operations are equal to the plan's, not the same objects: match them by id.
 */
export function withoutHolding(plan: LoadedPlan): LoadedPlan {
  if (!keptAnswers.on || isView.has(plan) || !isLoaded(plan)) return plan
  const mesh = partMeshOf(plan.dto)
  const known = views.get(plan)
  if (known !== undefined && known.mesh === mesh) return known.plan
  if (without.get(plan) === (mesh ?? null)) return plan
  const setups = plan.setups.map((s) => bare(plain(s)))
  const key = JSON.stringify([plan.units, regionStackFlag.bands, { ...plain(plan.dto), setups }])
  let view = kept.find((v) => v.key === key && v.mesh === mesh)
  if (view === undefined) {
    if (!keepsDerived(plan)) {
      without.set(plan, mesh ?? null)
      return plan
    }
    const dto: PlanDTO = { ...plan.dto, setups }
    const made: LoadedPlan = { ...plan, dto, setups }
    const [runs, loops] = [edgeRunsOf(plan.dto), loopBevelsOf(plan.dto)]
    if (runs !== undefined) keepEdgeRuns(dto, runs)
    if (loops !== undefined) keepLoopBevels(dto, loops)
    if (mesh !== undefined) keepPartMesh(dto, mesh)
    isView.add(made)
    settleLoaded(made)
    view = { key, mesh, plan: made }
  }
  const found = view
  kept = [found, ...kept.filter((v) => v !== found)].slice(0, KEPT_VIEWS)
  views.set(plan, found)
  return found.plan
}
