/**
 * OP5 (DF1177): what the choice of a flat pocket's stepdown and stepover by time reads from the
 * plan (the estimate and the choice: `core/feeds-speeds/flat-time.ts`, `slope-pair.ts`).
 * Doc: docs/plans/proposal-optimal-paths.md#flat-pockets-by-time-df1177
 */
import type { Operation, Shape } from '../../design/operation'
import { faceOf, slopeRange } from '../../design/slope-depth'
import { SurfaceTable } from '../../design/surfaces'
import { partFace } from '../../design/workpiece'
import { type FlatWork, WIDEST_FLAT, WIDEST_ROUND } from '../../feeds-speeds/flat-time'
import type { MaterialClass } from '../../library/item'
import type { Tool } from '../../library/tool'
import { machinePlanner } from '../../toolpath/motion-time'
import { operationFrames, type LoadedPlan } from '../plan'
import type { ResolvedStrategy } from '../strategy'
import { planThroughDepth } from '../through'

/** Materials whose pairs are chosen by time in a flat pocket: steel keeps its narrow, cool cut. */
const FLAT_TIMED: ReadonlySet<MaterialClass> = new Set<MaterialClass>([
  'softwood',
  'hardwood',
  'sheetGood',
  'plastic',
  'aluminum',
  'brass',
])

/**
 * OP5 (DF1177): the work a flat pocket's pair is timed on: a pocket cleared adaptively in one go
 * with a plain flat end mill (after a roughing only strips are left, whose widths decide: not asked for).
 * Undefined: the calculator's pair stays.
 * Doc: docs/plans/proposal-optimal-paths.md#flat-pockets-by-time-df1177
 */
export function flatWork(
  plan: LoadedPlan,
  ops: readonly Operation[],
  tool: Tool,
  strategy: ResolvedStrategy,
): FlatWork | undefined {
  if (strategy.kind !== 'pocket' || strategy.bothWays !== undefined || plan.machine.isNone())
    return undefined
  if (tool.type !== 'flatEndMill' || tool.cornerRadius.mapOr(false, (r) => r.canonical > 0))
    return undefined
  if (!FLAT_TIMED.has(plan.stock.material.class)) return undefined
  const pockets = ops.filter((o) => o.kind === 'pocket')
  if (pockets.length === 0 || pockets.length !== ops.length) return undefined
  if (pockets.some((o) => o.slope !== undefined)) return undefined
  const machine = plan.machine.unwrap()
  return {
    kind: 'flat',
    depth: Math.max(...pockets.map((o) => clearedDepth(plan, o, strategy.breakthrough ?? 0))),
    widest: pockets.every((o) => o.shape.kind === 'rectangle' && !roundShape(o.shape))
      ? WIDEST_FLAT
      : WIDEST_ROUND,
    backFeed: Math.min(machine.maxFeedRate.x.canonical, machine.maxFeedRate.y.canonical),
    acceleration: Math.min(...machinePlanner(machine).acceleration.slice(0, 2)),
  }
}

/**
 * How deep a flat pocket is cleared (mm): from the surface it starts on, but from the stock's face
 * where it opens into the waste round the part, which a facing of the part leaves standing (PF3).
 * Read without the 2D port, on which no feed depends; a rotated or general shape counts as open.
 */
function clearedDepth(
  plan: LoadedPlan,
  op: Extract<Operation, { kind: 'pocket' }>,
  breakthrough: number,
): number {
  const on = SurfaceTable.of(plan.part.operations, plan.stock).get(op.on)
  if (on.isNone()) return op.depth.canonical
  const start = on.unwrap().faceZ.toNumber()
  const through = planThroughDepth(plan, [op])
  const floor = through === null ? start - op.depth.canonical : -(through + breakthrough)
  const frame = partFace(operationFrames(plan, op.id).frame, plan.stock, on.unwrap().direction)
  if (frame === undefined) return start - floor
  const face = faceOf(on.unwrap(), plan.stock)
  const at = frame.at ?? [0, 0]
  const open = (['uMin', 'vMin'] as const).some((side, i) => {
    const r = slopeRange(op, side, face)
    const size = i === 0 ? frame.length : frame.width
    return r === undefined || r[0] <= at[i]! + 1e-3 || r[1] >= at[i]! + size - 1e-3
  })
  return open ? -floor : start - floor
}

/** A rectangle rounded to (nearly) a circle: a square whose corners take most of its sides. */
const roundShape = (s: Extract<Shape, { kind: 'rectangle' }>): boolean => {
  const [a, b] = [s.length.canonical, s.width.canonical]
  return Math.max(a, b) < 1.3 * Math.min(a, b) && s.cornerRadius.canonical > 0.35 * Math.min(a, b)
}
