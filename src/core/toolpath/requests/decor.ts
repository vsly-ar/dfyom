/**
 * A decorative pass's request (PW14, its own operation `<op>_<type>` in the machining view): the
 * surface it decorates (a blind pocket's floor, a facing's face) and the tool-centre area: the
 * floor inset by the tool radius, the floor's fillet and the boundary offset (a pocket: the tool
 * never touches a wall), a faced area inset by the contact radius at the max depth and the
 * boundary offset (the strokes stay off the stock's edges) and, beside a region, off what stands
 * higher (`closedAround`, DF1450); workholding kept out by the tool's whole width (DF1465).
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14 (PW15: the new patterns' keys)
 */
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import { pocketRegion } from '../../geometry/outline'
import type { Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import type { OperationGeometry, SurfaceFinishGeometry } from '../../geometry/model'
import type { DerivedPass, DecorType, PassOfType } from '../../plan/passes/model'
import { contactRadius } from '../decorative'
import {
  facingRegion,
  keepOutRegion,
  overKeepOut,
  regionFacingArea,
  type Unmachined,
} from '../keep-out'
import type { GeneratorRequest } from '../request'
import { faceAngleOf, faceVectorOf } from '../wcs'
import { cutting, WHERE, type RequestContext } from './context'
import { closedAround } from './slope-closed'

/**
 * DF1359: `area` (tool centres) without the places where the tool would touch a wall of the floor
 * the finish stands on (its radius and the floor's fillet; a side open at the stock's edge has
 * none) or the workholding.
 * Doc: docs/modes/surface-finish.md#plan
 */
function clearOf(
  ctx: RequestContext,
  port: Region2dPort,
  op: SurfaceFinishGeometry,
  finished: Region,
  deepest: number,
  area: Region,
): AppResult<Region> {
  const { input, stock, wcs, tool } = ctx
  const radius = tool.diameter / 2
  let out: AppResult<Region> = Ok(area)
  if (op.floor !== undefined) {
    const wall = radius + op.floor.radius
    const free = regionFacingArea(port, op.floor.shape, stock, wall + 1).andThen((r) =>
      port.offset(r, wall),
    )
    out = free.andThen((r) => port.intersect(area, r))
  }
  if (input.keepOut === undefined) return out
  // the places the tool covers there, less the clamps, inset again: where its centre may go
  const kept = port
    .offset(finished, -radius)
    .andThen((r) => keepOutRegion(port, r, input.keepOut!, deepest, wcs))
  if (kept.isErr()) return Err(kept.unwrapErr())
  const left = kept.unwrap()
  if (left === undefined) return out
  return out.andThen((r) => port.offset(left.region, radius).andThen((k) => port.intersect(r, k)))
}

/** Where the tool's centre may go to decorate one target, and what a clamp keeps from it. */
interface DecorArea {
  readonly surface: number
  readonly area: Region
  readonly unmachined: readonly Unmachined[]
}
/** Two targets of one pass lie on the same surface within this (mm). */
const SAME_SURFACE = 1e-6

function decorArea(
  ctx: RequestContext,
  port: Region2dPort,
  op: OperationGeometry,
  s: { readonly depthMax: number; readonly boundaryOffset?: number },
): AppResult<DecorArea> {
  const { input, stock, wcs, tool } = ctx
  const offset = s.boundaryOffset ?? 0
  let surface: number
  let material: AppResult<Region>
  let inset: number
  if (op.kind === 'pocket') {
    if (op.through === true)
      return fail('plan.check', 'a through pocket has no floor to decorate', {
        issues: [{ path: [ctx.id], rule: 'decorThrough', message: 'no floor' }],
        where: WHERE,
        data: { planOperationId: ctx.id },
      })
    const r = pocketRegion(op)
    surface = r.onZ - r.depth
    material = Ok(r.region)
    inset = tool.diameter / 2 + op.floorRadius + offset
  } else if (op.kind === 'facing') {
    surface = -op.depth
    material =
      op.region === undefined
        ? Ok(facingRegion(stock.length, stock.width, 0))
        : regionFacingArea(port, op.region, stock, 0)
    inset = contactRadius(tool, s.depthMax) + offset
  } else if (op.kind === 'surfaceFinish') {
    surface = op.onZ
    const drawn = op.shape ?? op.floor?.shape
    material =
      drawn === undefined
        ? Ok(facingRegion(stock.length, stock.width, 0))
        : regionFacingArea(port, drawn, stock, 0)
    inset = contactRadius(tool, s.depthMax) + offset
  } else
    return fail('internal.unexpected', `a decorative pass on a ${op.kind}`, {
      where: WHERE,
      data: { planOperationId: ctx.id },
    })
  if (material.isErr()) return Err(material.unwrapErr())
  // WH-D: around workholding, the area keeps out of the clamps; DF1359, DF1465: on a face, whose
  // inset is only the tool's contact, by the tool's whole width (`clearOf`, `offClamps`); a
  // surface finish names what stays bare
  const kept =
    input.keepOut === undefined
      ? Ok(undefined)
      : keepOutRegion(port, material.unwrap(), input.keepOut, surface - s.depthMax, wcs)
  if (kept.isErr()) return Err(kept.unwrapErr())
  const finish = op.kind === 'surfaceFinish'
  const around = kept.unwrap()
  const pocket = op.kind === 'pocket' && around !== undefined
  const inside = port.offset(pocket ? around.region : material.unwrap(), inset)
  const offClamps = (r: Region): AppResult<Region> => {
    if (op.kind !== 'facing' || input.keepOut === undefined) return Ok(r)
    return overKeepOut(port, input.keepOut, surface - s.depthMax, tool.diameter / 2, wcs).andThen(
      (zone) => (zone === undefined ? Ok(r) : port.difference(r, zone)),
    )
  }
  const open =
    op.kind === 'surfaceFinish'
      ? inside.andThen((r) => clearOf(ctx, port, op, material.unwrap(), surface - s.depthMax, r))
      : op.kind === 'facing' && op.region !== undefined
        ? // DF1450: off the walls beside the region
          inside.andThen((r) =>
            closedAround(ctx, port, op, material.unwrap(), surface, s.depthMax).andThen((walls) =>
              walls.pieces.length === 0 ? Ok(r) : port.difference(r, walls),
            ),
          )
        : inside
  const area = open.andThen(offClamps)
  if (area.isErr()) return Err(area.unwrapErr())
  return Ok({
    surface,
    area: area.unwrap(),
    unmachined: finish ? (around?.unmachined ?? []) : [],
  })
}

export function decorRequest(
  ctx: RequestContext,
  pass: PassOfType<DecorType>,
  _passes: readonly DerivedPass[],
): AppResult<GeneratorRequest> {
  const { input, region2d: port, wcs, turned, base } = ctx
  const op = ctx.targets[0]
  if (port === undefined || op === undefined)
    return fail('internal.unexpected', 'a decorative pass needs a target and the 2D port', {
      where: WHERE,
      data: { planOperationId: ctx.id },
    })
  const s = pass.params as PassOfType<DecorType>['params'] & { readonly boundaryOffset?: number }
  // clones of one finish are one pass: one pattern over all their areas
  let whole: AppResult<DecorArea> = decorArea(ctx, port, op, s)
  for (const other of ctx.targets.slice(1))
    whole = whole.andThen((sum) =>
      decorArea(ctx, port, other, s).andThen((one) =>
        Math.abs(one.surface - sum.surface) > SAME_SURFACE
          ? fail('internal.unexpected', 'a decorative pass needs its targets on one surface', {
              where: WHERE,
              data: { planOperationId: ctx.id },
            })
          : port.union(sum.area, one.area).map((area) => ({
              surface: sum.surface,
              area,
              unmachined: [...sum.unmachined, ...one.unmachined],
            })),
      ),
    )
  if (whole.isErr()) return Err(whole.unwrapErr())
  const { surface, area, unmachined } = whole.unwrap()
  // DF671: angles from X and the centre's X/Y offset are the machine's; the generator works in
  // the face frame, which the setup's turn takes onto the machine
  const rotation = wcs?.rotation ?? 0
  const centre =
    s.centreX === undefined && s.centreY === undefined
      ? undefined
      : faceVectorOf([s.centreX ?? 0, s.centreY ?? 0], rotation)
  return cutting(pass.feeds, ['spindleSpeed', 'feedRate', 'plungeRate'], ctx.id).map(
    (c): GeneratorRequest => ({
      kind: 'decor',
      ...turned,
      ...(unmachined.length > 0 ? { unmachined } : {}),
      inputs: [
        {
          ...base,
          cutting: { spindleSpeed: c.spindleSpeed, feedRate: c.feedRate, plungeRate: c.plungeRate },
          operation: {
            id: op.id,
            surface,
            area,
            ...(input.keepOut === undefined ? {} : { clamped: true as const }),
          },
          strategy: {
            pattern: s.pattern,
            depthMax: s.depthMax,
            depthMin: s.depthMin,
            pitch: s.pitch,
            angle: faceAngleOf(s.angle, rotation),
            ...(s.angle2 === undefined ? {} : { angle2: faceAngleOf(s.angle2, rotation) }),
            ...(s.strokeLength === undefined ? {} : { strokeLength: s.strokeLength }),
            ...(s.strokeMin === undefined ? {} : { strokeMin: s.strokeMin }),
            ...(s.overlap === undefined ? {} : { overlap: s.overlap }),
            ...(s.variation === undefined ? {} : { variation: s.variation }),
            // PW15
            ...(centre === undefined ? {} : { centreX: centre[0], centreY: centre[1] }),
            ...(s.waves === undefined ? {} : { waves: s.waves }),
            ...(s.hub === undefined ? {} : { hub: s.hub }),
            ...(s.spot === undefined ? {} : { spot: s.spot }),
            ...(s.ramp === undefined ? {} : { ramp: s.ramp }),
            ...(s.spotMotion === undefined ? {} : { spotMotion: s.spotMotion }),
            ...(s.dwell === undefined ? {} : { dwell: s.dwell }),
            seed: s.seed,
          },
        },
      ],
    }),
  )
}
