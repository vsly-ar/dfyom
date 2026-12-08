/**
 * Sloped floors' requests (hardening DF280): the clearing of a sloped pocket or facing as
 * stepped Z levels (each level a region pocket input over the part of the region the level may
 * clear without reaching the slope plus its leave), and the slope finish pass (`<op>_slope`,
 * the decorative passes' machinery with the `slope` pattern).
 * Doc: docs/modes/sloped-floor.md#roughing-stepped-levels,
 * docs/modes/sloped-floor.md#finishing-the-slope-pass
 */
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import { line, regionArea, reverseLoop, signedArea, type Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import type { OperationGeometry, Vec2 } from '../../geometry/model'
import { openRegion, opensStock } from '../../geometry/open-sides'
import { pocketRegion } from '../../geometry/outline'
import { regionRange, slopeUphill, type SlopeFloor } from '../../geometry/slope'
import type { DerivedPass, PassOfType, WallsParams } from '../../plan/passes/model'
import { levels } from '../common'
import { facingRegion, regionFacingArea } from '../keep-out'
import type { GeneratorRequest } from '../request'
import { cutting, milling, WHERE, type RequestContext } from './context'
import { paramsOf, wallsOf } from './params'

/** Far enough to stand for the half-plane's open sides (mm). */
const FAR = 1e5
/** A level's region smaller than this (mm²) after the tool's inset clears nothing. */
const LEAST_AREA = 1e-4
/** Ramp angle of a sloped facing's levels (degrees, as a facing around workholding). */
const RAMP_ANGLE = 3

type Sloped = Extract<OperationGeometry, { kind: 'pocket' | 'facing' }> & {
  readonly slope: SlopeFloor
}

/** The operation's sloped floor, when it has one. */
export const slopedOf = (op: OperationGeometry | undefined): Sloped | undefined =>
  (op?.kind === 'pocket' || op?.kind === 'facing') && op.slope !== undefined
    ? (op as Sloped)
    : undefined

/**
 * The region an operation cuts in its face frame and its `onZ`: a pocket's outline (grown past
 * the stock's edges on its open sides), a facing's face or region grown by `overshoot`.
 */
function slopeRegion(
  ctx: RequestContext,
  port: Region2dPort,
  op: Sloped,
  reach: number,
  overshoot: number,
): AppResult<{ readonly region: Region; readonly onZ: number }> {
  if (op.kind === 'pocket') {
    const o = pocketRegion(op)
    const open = o.region.pieces.length > 0 && opensStock(port, o.region, ctx.stock)
    return (open ? openRegion(port, o.region, ctx.stock, reach) : Ok(o.region)).map((region) => ({
      region,
      onZ: o.onZ,
    }))
  }
  const area =
    op.region === undefined
      ? Ok(facingRegion(ctx.stock.length, ctx.stock.width, overshoot))
      : regionFacingArea(port, op.region, ctx.stock, overshoot)
  return area.map((region) => ({ region, onZ: 0 }))
}

/** The half-plane `slope(p) ≤ z` as a large rectangle (face frame). */
function below(slope: SlopeFloor, z: number): Region {
  const { g, up } = slopeUphill(slope)
  // slope(p) = z0 + g (up · p): the half-plane is up · p ≤ (z − z0) / g
  const edge = (z - slope.z0) / g
  const along: Vec2 = [-up[1], up[0]]
  const at = (s: number, d: number): Vec2 => [along[0] * s + up[0] * d, along[1] * s + up[1] * d]
  const p = [at(-FAR, edge - FAR), at(FAR, edge - FAR), at(FAR, edge), at(-FAR, edge)]
  const loop = { elements: p.map((a, i) => line(a, p[(i + 1) % 4]!)) }
  return { pieces: [{ outer: signedArea(loop) > 0 ? loop : reverseLoop(loop), holes: [] }] }
}

/**
 * DF280: a sloped pocket's or facing's clearing: from the cut top down to the floor's
 * shallowest point plus the leave over the whole region, then one level per stepdown down the
 * slope, each over the region ∩ the half-plane where the slope plus the leave (vertical: the
 * normal leave / cos θ) is at or below the level, its material top the level above. The tool
 * stays inside each level's region (its radius inset), so no level reaches the slope.
 */
export function slopeRoughRequest(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
  op: Sloped,
): AppResult<GeneratorRequest> {
  const { region2d: port, tool, base, band, turned } = ctx
  if (port === undefined)
    return fail('internal.unexpected', 'a sloped floor needs the 2D port', {
      where: WHERE,
      data: { planOperationId: ctx.id },
    })
  const walls: AppResult<WallsParams | undefined> =
    op.kind === 'pocket' ? wallsOf(passes, ctx.id) : Ok(undefined)
  if (walls.isErr()) return Err(walls.unwrapErr())
  const w = walls.unwrap()
  const s = pass.params as { readonly overshoot?: number; readonly direction?: string }
  const allowance = w?.finishAllowance ?? 0
  const R = tool.diameter / 2
  const where = slopeRegion(ctx, port, op, R + allowance, s.overshoot ?? 0)
  if (where.isErr()) return Err(where.unwrapErr())
  const { region, onZ } = where.unwrap()
  const { g, up } = slopeUphill(op.slope)
  const leave = (ctx.input.slopeLeave ?? 0) * Math.sqrt(1 + g * g)
  // the slope's shallowest and deepest z over the region (its uphill and downhill extremes)
  const [lo, hi] = regionRange(region, up)
  const zAt = (d: number) => op.slope.z0 + g * d
  const shallow = Math.min(onZ, zAt(hi) + leave)
  const deep = zAt(lo) + leave
  return milling(pass, passes, ctx.id).andThen((c): AppResult<GeneratorRequest> => {
    const pocket = op.kind === 'pocket' ? paramsOf(pass, 'pocket', ctx.id) : undefined
    if (pocket?.isErr()) return Err(pocket.unwrapErr())
    const p = pocket?.unwrap()
    const strategy =
      p === undefined || w === undefined
        ? {
            entry: 'ramp' as const,
            helixDiameter: 0.8 * tool.diameter,
            rampAngle: RAMP_ANGLE,
            finishAllowance: 0,
            finishStepdown: onZ - deep,
            direction: (s.direction ?? 'climb') as 'climb' | 'conventional',
            cornerRadius: 0,
          }
        : {
            entry: p.entry,
            helixDiameter: p.helixDiameter,
            rampAngle: p.rampAngle,
            finishAllowance: w.finishAllowance,
            finishStepdown: w.finishStepdown,
            direction: p.direction,
            cornerRadius: p.cornerRadius,
            ...(p.clearing === 'adaptive' ? { clearing: 'adaptive' as const } : {}),
          }
    const inputs = []
    const top = band.top ?? onZ
    // the whole region down to the shallowest point plus the leave
    if (Math.min(top, onZ) > shallow + 1e-9)
      inputs.push({
        ...base,
        ...ctx.material,
        cutting: c,
        operation: { region, onZ, depth: onZ - shallow },
        strategy,
      })
    // then down the slope: equal steps from there to the deepest point plus the leave
    let above = Math.min(top, shallow)
    for (const z of g < 1e-9 ? [] : levels(shallow, deep, c.stepdown)) {
      if (z >= above - 1e-9) continue
      const part = port.intersect(region, below(op.slope, z - leave))
      if (part.isErr()) return Err(part.unwrapErr())
      const inset = port.offset(part.unwrap(), R + allowance)
      if (inset.isErr()) return Err(inset.unwrapErr())
      if (regionArea(inset.unwrap()) < LEAST_AREA) continue
      inputs.push({
        ...base,
        material: { ...band, top: above },
        cutting: c,
        operation: { region: part.unwrap(), onZ, depth: onZ - z },
        strategy,
      })
      above = z
    }
    return Ok({ kind: 'regionPocket', ...turned, inputs } as GeneratorRequest)
  })
}

/**
 * DF280: the slope finish pass's request: the tool-centre area (a pocket's outline inset by the
 * tool radius; a facing's face, whose edges the tool may run past) and the sloped floor.
 */
export function slopeRequest(
  ctx: RequestContext,
  pass: PassOfType<'slope'>,
  _passes: readonly DerivedPass[],
): AppResult<GeneratorRequest> {
  const { region2d: port, tool, base, turned } = ctx
  const op = slopedOf(ctx.targets[0])
  if (port === undefined || op === undefined || ctx.targets.length !== 1)
    return fail('internal.unexpected', 'a slope pass needs its one sloped target and the 2D port', {
      where: WHERE,
      data: { planOperationId: ctx.id },
    })
  const s = pass.params
  const where = slopeRegion(ctx, port, op, tool.diameter / 2, 0)
  if (where.isErr()) return Err(where.unwrapErr())
  const { region, onZ } = where.unwrap()
  // a pocket: the tool never touches a wall; a facing's centre covers its face
  const area = op.kind === 'pocket' ? port.offset(region, tool.diameter / 2) : Ok(region)
  if (area.isErr()) return Err(area.unwrapErr())
  return cutting(pass.feeds, ['spindleSpeed', 'feedRate', 'plungeRate'], ctx.id).map(
    (c): GeneratorRequest => ({
      kind: 'decor',
      ...turned,
      inputs: [
        {
          ...base,
          cutting: { spindleSpeed: c.spindleSpeed, feedRate: c.feedRate, plungeRate: c.plungeRate },
          operation: {
            id: op.id,
            surface: onZ - op.depth,
            area: area.unwrap(),
            slope: { gradient: op.slope.gradient, z0: op.slope.z0 },
          },
          strategy: {
            pattern: 'slope',
            depthMax: 0,
            depthMin: 1,
            pitch: 0,
            angle: s.angle,
            ...(s.scallop === undefined ? {} : { scallop: s.scallop }),
            ...(s.stockAxial === undefined ? {} : { stockAxial: s.stockAxial }),
            seed: 0,
          },
        },
      ],
    }),
  )
}
