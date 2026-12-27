/**
 * OP6 (DF1155): what `plan.operation.optimize` may search on a plan operation, or why it cannot:
 * shared by the job and by the inspector's Optimize button, which is off for the same reasons.
 * Doc: docs/plans/proposal-optimal-paths.md#optimize-op6
 *
 * Pure, headless.
 */
import { cutIds } from './cut'
import type { CutSpace } from './cut-search'
import { evaluateOperation } from './evaluate'
import { targetOf } from './passes/persisted'
import { machiningDTO } from './passes/roughing'
import type { LoadedPlan } from './plan'
import type { PassDTO } from './plan.dto'

/** The rule of the refusal (`error.details.issues[].rule`). */
export type OptimizeRefusal =
  | 'unknownPlanOperation'
  | 'optimizeKind'
  | 'optimizeCut'
  | 'optimizePass'
  | 'optimizeShared'
  | 'optimizeTool'

export interface OptimizeSpace {
  readonly space: CutSpace
  /** The clearing pass the values are set on. */
  readonly pass: PassDTO
}

/** Whether the search has a value to try: none when the user entered them all. */
export const anyToTry = (s: CutSpace): boolean =>
  s.otherClearing || s.entry || s.stepover || s.stepdown

/** What the search may move on the operation, or why it cannot. */
export function optimizeSpace(plan: LoadedPlan, opId: string): OptimizeSpace | OptimizeRefusal {
  const op = plan.operations.find((o) => o.id === opId)
  if (op === undefined) return 'unknownPlanOperation'
  const e = evaluateOperation(plan, op)
  const s = e.strategy
  if (s.kind !== 'pocket' || !e.ops.every((o) => o.kind === 'pocket')) return 'optimizeKind'
  if (cutIds(machiningDTO(plan.dto)).has(opId)) return 'optimizeCut'
  const passes = plan.dto.setups
    .flatMap((x) => x.passes)
    .filter((p) => p.type === 'clear' && p.enabled && targetOf(p, opId) !== undefined)
  const pass = passes[0]
  if (pass === undefined || passes.length > 1) return 'optimizePass'
  if (pass.targets.length > 1) return 'optimizeShared'
  if (e.tool.isNone() || e.feeds.isNone()) return 'optimizeTool'
  const entered = pass.feeds?.overrides ?? {}
  const params = { ...pass.params, ...targetOf(pass, opId)?.overrides }
  // a preset's pair is its own (OQ1): only the entry is left to try
  const free = e.feeds.unwrap().auto === 'on' && entered.feedRate === undefined
  return {
    pass,
    space: {
      diameter: e.tool.unwrap().diameter.canonical,
      clearing: s.clearing ?? 'offset',
      otherClearing:
        free &&
        params.clearing === undefined &&
        entered.stepover === undefined &&
        entered.stepdown === undefined,
      entry: params.entry === undefined,
      stepover: free && entered.stepover === undefined,
      stepdown:
        free &&
        entered.stepdown === undefined &&
        e.ops.some((o) => 'slope' in o && o.slope !== undefined),
    },
  }
}
