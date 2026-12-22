/**
 * The edges each chamfer and fillet of a plan breaks (RE6), from its part's evaluation: kept per
 * plan object by `machinedDoc` (left-out.ts), read by `planOperationInputs`. A plan object never
 * changes, so neither do its runs; without an evaluation there are none.
 * Doc: docs/modes/edge-chamfers.md#edges-in-the-plan
 */
import type { PartEdge } from '../geometry/part-edges'
import type { PlanDTO } from './plan.dto'

/** The runs of each chamfer that has any, by design operation. */
export type EdgeRuns = ReadonlyMap<string, readonly PartEdge[]>

const kept = new WeakMap<PlanDTO, EdgeRuns>()

export const keepEdgeRuns = (plan: PlanDTO, runs: EdgeRuns): void => void kept.set(plan, runs)

export const edgeRunsOf = (plan: PlanDTO | undefined): EdgeRuns | undefined =>
  plan === undefined ? undefined : kept.get(plan)

/** Runs are the same within this (mm): a mesh of the same edge is not cut in the same places. */
const SAME = 1e-3

/** What a chamfer's input hash has of its runs: where they lie and what they lie between. */
export const runsKey = (runs: readonly PartEdge[]): unknown =>
  runs.map((r) => [
    r.direction,
    r.wall,
    r.face,
    r.ends,
    r.open,
    // -0 and 0 are one place
    r.points.map((p) => p.map((v) => Math.round(v / SAME) + 0)),
  ])
