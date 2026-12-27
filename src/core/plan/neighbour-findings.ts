/**
 * `plan.neighbourSlot` (FR5, DF871): outlines side by side (outline-neighbours.ts) in the plan. A
 * slot that cuts into another part (`into`) or cuts its tabs off (`tabs`) is an error, so the
 * toolpath is refused until the parts move apart; a thin web between two slots (`web`) a warning.
 * A roughing pass of an outline cuts as far as its tool's Ø + the wall from it (`roughingSlot`),
 * above the tabs: `into` measures that reach. The finding sits on the plan operation that cuts
 * the slot to blame (a clone group's: one per instance, named by its design operation).
 * Doc: docs/modes/features.md#outlines-side-by-side-fr5
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { OperationGeometry, StockGeometry } from '../geometry/model'
import { isOutline, neighbourFindings, type NeighbourFinding } from '../geometry/outline-neighbours'
import type { PlanWarning } from './checks'
import type { OperationEvaluation } from './evaluate'
import { keptByContent } from './kept-by-content'
import type { LoadedPlan } from './plan'
import { partGeometry } from './aids'

/** Searches kept (DF1512): those of a large plan, its roughing trials and its last edits. */
const kept = keptByContent<readonly NeighbourFinding[]>({ entries: 64, chars: 16 * 2 ** 20 })

/** Searches made so far (tests count them). */
export const neighbourSearches = (): number => kept.computed()

/** `neighbourFindings`, kept by the outlines it reads: few edits of a plan change one. */
function between(
  operations: readonly OperationGeometry[],
  stock: StockGeometry,
  reach: ReadonlyMap<string, number>,
  skins: ReadonlySet<string>,
): readonly NeighbourFinding[] {
  const read = operations.filter((g) => isOutline(g) && !skins.has(g.id))
  const reaches = read.map((g) => reach.get(g.id) ?? 0)
  return kept(JSON.stringify([read, stock, reaches]), () =>
    neighbourFindings(read, stock, (id) => reaches[read.findIndex((g) => g.id === id)]),
  )
}

const mm = (v: number): string => `${Number(v.toFixed(3))} mm`

export function neighbourSlotFindings(
  plan: LoadedPlan,
  evaluated: ReadonlyMap<string, OperationEvaluation>,
  port?: Region2dPort,
): PlanWarning[] {
  const outlines = plan.part.operations.filter(
    (o) => o.kind === 'profile' && o.side === 'outside' && o.depth.isNone(),
  )
  if (outlines.length < 2) return []
  const g = partGeometry(plan, port)
  if (g === undefined) return []
  const planOf = new Map<string, string>()
  for (const op of plan.operations)
    for (const id of op.designOperationIds) if (!planOf.has(id)) planOf.set(id, op.id)
  // a roughing pass's reach from its owner's outline: its tool's Ø + the wall
  const reach = new Map<string, number>()
  for (const o of plan.part.operations) {
    if (o.kind !== 'profile' || o.roughing !== true || o.roughingOf === undefined) continue
    const e = evaluated.get(planOf.get(o.id) ?? '')
    if (e === undefined || e.tool.isNone()) continue
    const wall = e.strategy.kind === 'profile' ? e.strategy.finishAllowance : 0
    const r = e.tool.unwrap().diameter.canonical + wall
    reach.set(o.roughingOf, Math.max(reach.get(o.roughingOf) ?? 0, r))
  }
  // a skin pass cuts its owner's outline again, through its skin (passes/skin.ts)
  const skins = new Set(
    plan.part.operations.flatMap((o) =>
      o.kind === 'profile' && o.skinOf !== undefined ? [o.id] : [],
    ),
  )
  return between(g.operations, g.stock, reach, skins).flatMap((f): PlanWarning[] => {
    const planOperationId = planOf.get(f.cutter)
    if (planOperationId === undefined) return []
    const base = { code: 'plan.neighbourSlot' as const, planOperationId, rule: f.kind }
    switch (f.kind) {
      case 'into':
        return [
          {
            ...base,
            severity: 'error',
            message: `${f.cutter}: its slot cuts into the outline of ${f.other}: move them apart`,
            params: { operation: f.cutter, other: f.other },
          },
        ]
      case 'tabs':
        return [
          {
            ...base,
            severity: 'error',
            message: `${f.cutter}: its slot cuts off ${f.cut} of the ${f.count} tabs of ${f.other}, which may come loose: move them apart or line their tabs up`,
            params: { operation: f.cutter, other: f.other, cut: f.cut, count: f.count },
          },
        ]
      case 'web':
        return [
          {
            ...base,
            severity: 'warning',
            message: `${f.cutter}: only ${mm(f.web)} of stock stays between its slot and the slot of ${f.other} (at least ${mm(f.limit)})`,
            params: { operation: f.cutter, other: f.other, web: f.web, limit: f.limit },
          },
        ]
    }
  })
}
