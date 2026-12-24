/**
 * A `chamfer` pass's request: a one-sided chamfer along a through Line as Line rings (DF147
 * SL4), a general edge's loop (edge-chamfers.md E1), else one ring per circular chamfer in
 * nearest-neighbour order (plan-v0.4.md § Chamfer toolpath).
 */
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import { flankPositions, roundAsLoop, terraceFloors } from '../../geometry/chamfer-recess'
import {
  isLoopChamfer,
  isWallChamfer,
  type OperationGeometry,
  type WallChamferGeometry,
} from '../../geometry/model'
import type { Tool } from '../../library/tool'
import type { PassOfType } from '../../plan/passes/model'
import {
  edgeChamferTipZ,
  stockHeld,
  type EdgeChamferOperation,
  type EdgeChamferStrategy,
  type StockHeld,
  type StockKeepOut,
} from '../edge-chamfer'
import type { ChamferEdges } from '../edge-reach'
import { grooveEdge } from '../groove-runs'
import { chamferEdges } from './chamfer-edges'
import { envelopeOf } from '../holder-envelope'
import { heldItems, keepOutZones } from '../keep-out'
import type { BevelRoughInput } from '../../plan/inputs'
import { chamferTipOffset, coneOf, takesBevelRough } from '../../plan/strategy'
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

/** DF1299: a groove's chamfer as a general edge: its kept wall (the generator has the groove). */
function grooveAsLoop(op: WallChamferGeometry): EdgeChamferOperation {
  const { wall, edge: _e, stepdown: _s, ...rest } = op
  const contour = { kind: 'path' as const, path: { elements: grooveEdge(wall) } }
  return { ...rest, edge: { shape: { center: [0, 0], contour }, side: 'inside' } }
}

/** `op` with its slot as wide as the plan's tool on the Line. */
const slotOf = ({ input }: RequestContext, op: WallChamferGeometry): WallChamferGeometry =>
  input.edgeSlot === undefined ? op : { ...op, wall: { ...op.wall, halfWidth: input.edgeSlot / 2 } }

/** The loop chamfer a plan operation machines alone (edge-chamfers.md E1). */
function loopChamferOf(
  op: OperationGeometry,
  planOperationId: string,
): AppResult<EdgeChamferOperation> {
  if (op.kind === 'chamfer' && isLoopChamfer(op)) return Ok(op)
  // DF1168: a round mouth along its real edges
  if (op.kind === 'chamfer') return Ok(isWallChamfer(op) ? grooveAsLoop(op) : roundAsLoop(op))
  return fail('internal.unexpected', 'a loop chamfer is planned alone', {
    where: WHERE,
    data: { planOperationId },
  })
}

/**
 * EB3b: a stock outline's keep-out (WH-D): the setup's items whose zone (grown by the margin)
 * reaches above the bevel's tip, per item in the face frame, and what each keeps sharp
 * (`dfm.edgeBreakHeld`). Undefined for any other edge, without workholding or without the port.
 */
function stockKeepOut(
  ctx: RequestContext,
  op: EdgeChamferOperation,
  tipOffset: number,
): AppResult<{ zones: StockKeepOut[]; held: StockHeld[] } | undefined> {
  const { input, region2d, wcs, tool } = ctx
  if (op.edge.stock === undefined || input.keepOut === undefined || region2d === undefined)
    return Ok(undefined)
  // DF886: the tip runs its offset below the bevel
  const deepest = edgeChamferTipZ(op) - tipOffset
  const zones: StockKeepOut[] = []
  for (const itemId of new Set(input.keepOut.zones.map((z) => z.itemId))) {
    const r = keepOutZones(
      region2d,
      input.keepOut.zones.filter((z) => z.itemId === itemId),
      input.keepOut.margin,
      deepest,
      wcs,
    )
    if (r.isErr()) return Err(r.unwrapErr())
    if (r.unwrap().pieces.length > 0) zones.push({ itemId, region: r.unwrap() })
  }
  if (zones.length === 0) return Ok(undefined)
  return stockHeld(op, zones, tool, region2d).map((held) => ({ zones, held }))
}

/**
 * DF886: the tip offset chamfer `id` runs with (mm below its bevel), as the plan's depths have it
 * (`chamferTipOffset`); 0 without one asked, for a plunge or another tool.
 */
function tipOffsetFor(
  ctx: RequestContext,
  id: string,
  wanted: number | undefined,
  tool: Tool = ctx.input.tool,
): number {
  const { input } = ctx
  const op = input.operations.find((o) => o.id === id)
  if (wanted === undefined || op?.kind !== 'chamfer' || tool.type !== 'chamferMill') return 0
  return chamferTipOffset(
    op,
    {
      allOps: input.part.operations,
      stock: input.stock,
      planes: input.part.planes,
      ...(input.recesses === undefined ? {} : { recesses: input.recesses }),
      ...(input.tipRooms === undefined ? {} : { tipRooms: input.tipRooms }),
    },
    tool,
    wanted,
  ).offset
}

/**
 * DF1344: what bounds the V-bit of `op` beside a wall nearer than the bevel is wide: the air the cuts
 * before leave under the edge, and how far it is set out (`PlanOperationInput.atWall`), and the workholding it keeps off.
 */
function atWallOf(
  { input, wcs }: RequestContext,
  op: EdgeChamferOperation,
): Pick<EdgeChamferStrategy, 'atWall'> {
  const air = input.tipRooms?.get(op.id)?.air
  if (input.atWall === undefined || air === undefined || input.tool.type !== 'chamferMill')
    return {}
  const usual = op.width / Math.tan((op.angle * Math.PI) / 360)
  const depth = Math.min(air, op.tipLimit ?? Infinity, usual + input.atWall.drop)
  const shank = input.tool.shankDiameter.mapOr(0, (q) => q.canonical) / 2
  if (depth <= usual || input.bevelRough?.role === 'rough') return {}
  const wide = shank > input.tool.diameter.canonical / 2 + 1e-6
  const { keepOut } = input.atWall
  const held =
    keepOut === undefined
      ? {}
      : {
          held: {
            items: heldItems(keepOut, wcs),
            margin: keepOut.margin,
            parts: envelopeOf(input),
          },
        }
  return { atWall: { depth, ...(wide ? { shank } : {}), ...held } }
}

/**
 * DF601: the edge chamfer strategy's roughing field (edge-chamfers.md § Roughing a wide bevel);
 * DF950: its terraces get floors where the V-bit's widest part passes, the same for both.
 */
function bevelStrategy(
  ctx: RequestContext,
  op: EdgeChamferOperation,
  b: BevelRoughInput | undefined,
): Partial<EdgeChamferStrategy> {
  const own = ctx.input.part.operations.find((o) => o.id === op.id)
  if (b === undefined) return {}
  // an edge of a group that its roughing leaves out keeps all its V-bit rings
  if (own?.kind === 'chamfer' && !takesBevelRough(own, ctx.input.part.operations)) return {}
  const positions =
    b.finish === undefined || op.radius !== undefined
      ? undefined
      : flankPositions(
          op,
          coneOf(b.finish.tool),
          tipOffsetFor(ctx, op.id, b.finish.tipOffset, b.finish.tool),
          { leave: b.leave },
        )
  const floors = positions === undefined ? [] : terraceFloors(op, positions, b.leave)
  const rough = {
    stepdown: b.stepdown,
    stepover: b.stepover,
    leave: b.leave,
    ...(floors.length === 0 ? {} : { floors }),
  }
  return b.role === 'rough' ? { rough } : { roughed: { ...rough, diameter: b.diameter } }
}

/**
 * RE7: chamfer or fillet `op`'s real edges and the part around them; undefined without an
 * evaluation.
 */
function edgesOf(ctx: RequestContext, op: EdgeChamferOperation): ChamferEdges | undefined {
  const { input, tool } = ctx
  const runs = input.edges?.get(op.id)
  if (runs === undefined || input.partMesh === undefined) return undefined
  const { length, width, thickness } = input.stock
  return chamferEdges(
    runs,
    input.partMesh,
    [...ctx.partOperations.values()],
    runs[0]?.direction ?? '+z',
    { length: length.canonical, width: width.canonical, thickness: thickness.canonical },
    // the axis stands at most a tool's radius beside the edge, the tool as much beside it
    2 * tool.diameter + op.width,
    op.id,
  )
}

export function chamferRequest(
  ctx: RequestContext,
  pass: PassOfType<'chamfer'>,
): AppResult<GeneratorRequest> {
  const { input, stock, wcs, turned, tool, base, targets, id } = ctx
  const s = pass.params
  // DF147 SL4: a one-sided chamfer along a through Line: never grouped; its rings cut as Lines
  // along the wall (one pass each, entered from outside the stock at open ends)
  // a general edge (edge-chamfers.md E1): never grouped, its own generator in the face frame
  const along = input.strategy.kind === 'chamfer' ? (input.strategy.alongEdges ?? []) : []
  const slot = input.strategy.kind === 'chamfer' ? input.strategy.slot : undefined
  if (targets.some((o) => o.kind === 'chamfer' && isWallChamfer(o) && !along.includes(o.id)))
    return single(ctx, 'chamfer').andThen((op) =>
      (isWallChamfer(op)
        ? wallChamferRings(slotOf(ctx, op), tool, stock, slot)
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
  if (targets.some((o) => o.kind === 'chamfer' && (isLoopChamfer(o) || along.includes(o.id))))
    return single(ctx, 'chamfer').andThen((op) =>
      loopChamferOf(op.kind === 'chamfer' && isWallChamfer(op) ? slotOf(ctx, op) : op, id).andThen(
        (operation: EdgeChamferOperation) => {
          const tipOffset =
            input.bevelRough?.role === 'rough'
              ? 0
              : isWallChamfer(op)
                ? 0
                : tipOffsetFor(ctx, op.id, s.tipOffsetAsked ?? s.tipOffset)
          const edges = edgesOf(ctx, operation)
          const known = input.cutBefore?.get(op.id)
          // EB3b: a stock outline lifts over the setup's workholding (its keep-out, face frame)
          return stockKeepOut(ctx, operation, tipOffset).andThen((keepOut) =>
            cutting(pass.feeds, SPF, id).map((c): GeneratorRequest => ({
              kind: 'edgeChamfer',
              ...turned,
              ...(keepOut === undefined || keepOut.held.length === 0 ? {} : { held: keepOut.held }),
              inputs: [
                {
                  ...base,
                  // a recut chamfer's bevel already cut (DF135 C4 follow-up)
                  ...(known !== undefined && edges === undefined
                    ? {}
                    : holeBand(input.materials?.get(op.id))),
                  // DF1167: where along its edges it stands
                  ...(known === undefined || edges === undefined ? {} : { cutBefore: known }),
                  cutting: {
                    spindleSpeed: c.spindleSpeed,
                    feedRate: c.feedRate,
                    plungeRate: c.plungeRate,
                  },
                  operation,
                  ...(edges === undefined ? {} : { edges }),
                  // DF1299: the slot as wide as the plan's tool on the Line
                  ...(isWallChamfer(op)
                    ? {
                        groove: {
                          wall: slotOf(ctx, op).wall,
                          face: { length: stock.length, width: stock.width },
                          rampAngle: s.rampAngle,
                        },
                      }
                    : {}),
                  // climb, as the circular chamfer's ring (plan-v0.4.md § Chamfer toolpath); DF601:
                  // a bevel roughing's terraces, or the V-bit after them
                  strategy: {
                    direction: 'climb',
                    ...bevelStrategy(ctx, operation, input.bevelRough),
                    ...(keepOut === undefined ? {} : { keepOut: keepOut.zones }),
                    // EB7: a fillet's ball end mill rings, stepped by the pass's scallop
                    ...(s.scallop === undefined ? {} : { scallop: s.scallop }),
                    // DF886: the V-bit's point below the bevel, in air already cut
                    ...(tipOffset > 0 ? { tipOffset } : {}),
                    // DF1338: a groove that is still solid
                    ...(slot === undefined ? {} : { slot }),
                    ...atWallOf(ctx, operation),
                  },
                },
              ],
            })),
          )
        },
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
  const strategyOf = (op: ChamferOperation): ChamferStrategy => {
    const entry =
      op.stepdown !== undefined ? 'stepped' : s.entry === 'stepped' ? 'contour' : s.entry
    // DF886: a contour runs its point below the countersink, in the hole
    const tipOffset =
      entry === 'contour' ? tipOffsetFor(ctx, op.id, s.tipOffsetAsked ?? s.tipOffset) : 0
    return {
      entry,
      rampAngle: s.rampAngle,
      direction: 'climb',
      ...(tipOffset > 0 ? { tipOffset } : {}),
    }
  }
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
