/**
 * A `chamfer` pass's request: a one-sided chamfer along a through Line as Line rings (DF147
 * SL4), a general edge's loop (edge-chamfers.md E1), else one ring per circular chamfer in
 * nearest-neighbour order (plan-v0.4.md § Chamfer toolpath).
 */
import { fail, Ok, type AppResult } from '../../../shared/result'
import { isLoopChamfer, isWallChamfer, type OperationGeometry } from '../../geometry/model'
import type { PassOfType } from '../../plan/passes/model'
import type { EdgeChamferOperation, EdgeChamferStrategy } from '../edge-chamfer'
import type { BevelRoughInput } from '../../plan/inputs'
import type { ChamferInput, ChamferOperation, ChamferStrategy } from '../model'
import type { GeneratorRequest } from '../request'
import { wallChamferRings } from '../wall-chamfer'
import { toWcs } from '../wcs'
import {
  SPF,
  WHERE,
  cutting,
  holeBand,
  nearestNeighbourOrder,
  single,
  type RequestContext,
} from './context'

/** The loop chamfer a plan operation machines alone (edge-chamfers.md E1). */
function loopChamferOf(
  op: OperationGeometry,
  planOperationId: string,
): AppResult<EdgeChamferOperation> {
  if (op.kind === 'chamfer' && isLoopChamfer(op)) return Ok(op)
  return fail('internal.unexpected', 'a loop chamfer is planned alone', {
    where: WHERE,
    data: { planOperationId },
  })
}

/** DF601: the edge chamfer strategy's roughing field (edge-chamfers.md § Roughing a wide bevel). */
function bevelStrategy(b: BevelRoughInput | undefined): Partial<EdgeChamferStrategy> {
  if (b === undefined) return {}
  const rough = { stepdown: b.stepdown, stepover: b.stepover, leave: b.leave }
  return b.role === 'rough' ? { rough } : { roughed: { ...rough, diameter: b.diameter } }
}

export function chamferRequest(
  ctx: RequestContext,
  pass: PassOfType<'chamfer'>,
): AppResult<GeneratorRequest> {
  const { input, stock, wcs, turned, tool, base, targets, id } = ctx
  const s = pass.params
  // DF147 SL4: a one-sided chamfer along a through Line: never grouped; its rings cut as Lines
  // along the wall (one pass each, entered from outside the stock at open ends)
  if (targets.some((o) => o.kind === 'chamfer' && isWallChamfer(o)))
    return single(ctx, 'chamfer').andThen((op) =>
      (isWallChamfer(op)
        ? wallChamferRings(
            // the slot as wide as the plan's tool on the Line
            input.edgeSlot === undefined
              ? op
              : { ...op, wall: { ...op.wall, halfWidth: input.edgeSlot / 2 } },
            tool,
            stock,
          )
        : fail('internal.unexpected', 'not a wall chamfer', { where: WHERE })
      ).andThen((rings) =>
        rings.length === 0
          ? fail('model.invariant', `${op.id}: nothing of the wall is left to chamfer`, {
              where: WHERE,
              data: { planOperationId: id },
            })
          : cutting(pass.feeds, SPF, id).map((c): GeneratorRequest => ({
              kind: 'line',
              ...turned,
              inputs: rings.map((r) => ({
                ...base,
                cutting: {
                  spindleSpeed: c.spindleSpeed,
                  feedRate: c.feedRate,
                  plungeRate: c.plungeRate,
                  // each ring in one pass at its level (as the edge chamfer's rings)
                  stepdown: r.depth,
                },
                operation: r.operation,
                strategy: { entry: 'ramp' as const, rampAngle: s.rampAngle },
              })),
            })),
      ),
    )
  // a general edge (edge-chamfers.md E1): never grouped, its own generator in the face frame
  if (targets.some((o) => o.kind === 'chamfer' && isLoopChamfer(o)))
    return single(ctx, 'chamfer').andThen((op) =>
      loopChamferOf(op, id).andThen((operation: EdgeChamferOperation) =>
        cutting(pass.feeds, SPF, id).map((c): GeneratorRequest => ({
          kind: 'edgeChamfer',
          ...turned,
          inputs: [
            {
              ...base,
              // a recut chamfer's bevel already cut (DF135 C4 follow-up)
              ...holeBand(input.materials?.get(op.id)),
              cutting: {
                spindleSpeed: c.spindleSpeed,
                feedRate: c.feedRate,
                plungeRate: c.plungeRate,
              },
              operation,
              // climb, as the circular chamfer's ring (plan-v0.4.md § Chamfer toolpath); DF601:
              // a bevel roughing's terraces, or the V-bit after them
              strategy: { direction: 'climb', ...bevelStrategy(input.bevelRough) },
            },
          ],
        })),
      ),
    )
  const chamfers = targets.filter(
    (o): o is ChamferOperation => o.kind === 'chamfer' && !isLoopChamfer(o) && !isWallChamfer(o),
  )
  const visits = nearestNeighbourOrder(
    chamfers.map((operation) => ({
      operation,
      center: wcs === undefined ? operation.center : toWcs(operation.center, wcs),
    })),
  )
  // one ring in climb direction (plan-v0.4.md § Chamfer toolpath); entry resolved by the plan,
  // per chamfer `stepped` when it has a stepdown (F7)
  const strategyOf = (op: ChamferOperation): ChamferStrategy => ({
    entry: op.stepdown !== undefined ? 'stepped' : s.entry === 'stepped' ? 'contour' : s.entry,
    rampAngle: s.rampAngle,
    direction: 'climb',
  })
  return cutting(pass.feeds, SPF, id).map((c) => ({
    kind: 'chamfer',
    ...turned,
    inputs: visits.map(({ operation }): ChamferInput => ({
      ...base,
      // a recut chamfer's bevel already cut (DF135 C4 follow-up)
      ...holeBand(input.materials?.get(operation.id)),
      cutting: { spindleSpeed: c.spindleSpeed, feedRate: c.feedRate, plungeRate: c.plungeRate },
      operation,
      strategy: strategyOf(operation),
    })),
  }))
}
