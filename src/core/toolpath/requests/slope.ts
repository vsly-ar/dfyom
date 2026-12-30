/**
 * Sloped floors' requests (hardening DF280): the clearing of a sloped pocket or facing as
 * stepped Z levels (each level a region pocket input over the part of the region the level may
 * clear without reaching the slope plus its leave), and the slope finish pass (`<op>_slope`,
 * the decorative passes' machinery with the `slope` pattern).
 * Doc: docs/modes/sloped-floor.md#roughing-stepped-levels,
 * docs/modes/sloped-floor.md#finishing-the-slope-pass
 */
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import { chainBounds, line, regionArea, regionLoops, type Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import { tipFloorGap } from '../../geometry/chamfer-recess'
import type { OperationGeometry, Vec2 } from '../../geometry/model'
import { faceRectangle, ON_EDGE, openRegion, opensStock } from '../../geometry/open-sides'
import { pocketRegion, shapeOutline } from '../../geometry/outline'
import {
  regionRange,
  SLOPE_BREAKOUT,
  flippedSide,
  slopeUphill,
  slopeZ,
  type SlopeFloor,
} from '../../geometry/slope'
import { stepUpLayers } from '../../feeds-speeds/slope-time'
import { slopeFlipOf } from '../../design/plane'
import type { DerivedPass, PassOfType, WallsParams } from '../../plan/passes/model'
import { levels } from '../common'
import {
  facingRegion,
  holderReach,
  keepOutRegion,
  keepOutZones,
  regionFacingArea,
  type Unmachined,
} from '../keep-out'
import type { DecorOperation, SlopeLayer } from '../decorative'
import { APPROACH_MARGIN, cuttingHeight, TRAVEL_MARGIN } from '../material-check'
import {
  contactStart,
  layerDepth,
  marginBox,
  restOffset,
  slopeRows,
  type Box,
  type SlopeRow,
} from '../slope-finish'
import { AIR_EPS, clearTip, cutTip, materialIn, truthTop, type SlopeTruth } from '../slope-truth'
import { toolProfile } from '../tool-profile'
import { segLength, segPoint } from '../path'
import { loopRing } from '../region-rings'
import type { GeneratorRequest } from '../request'
import type { RegionPocketInput, SideClearing } from '../region-pocket'
import { narrowForAdaptive } from '../side-clearing'
import { cutting, milling, WHERE, type RequestContext } from './context'
import { paramsOf, wallsOf } from './params'
import { below, closedCentres, FAR, openTop } from './slope-closed'
import { clearedBeside, finishBeside, flatFloors, type Beside } from './slope-beside'
import { facingOpening, keptFromOthers, wasteBand } from './waste'

/** DF904: a layer depth below this (mm) cannot take a step: no layers. */
const LEAST_LAYER = 0.05
/** SL7: the levels of a slope that falls one stepdown at most, where the tool has room for them. */
const SHALLOW_LEVELS = 4
/** DF1636: a last level at the closed low end is worth cutting from this much below the others (mm). */
const LAST_LEVEL = 0.2
/** DF1636: how much wider than the tool that level is (mm), so its path is no single line. */
const LAST_ROOM = 0.05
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
): AppResult<{ readonly region: Region; readonly onZ: number; readonly open?: true }> {
  if (op.kind === 'pocket') {
    const o = pocketRegion(op)
    const open = o.region.pieces.length > 0 && opensStock(port, o.region, ctx.stock)
    return (open ? openRegion(port, o.region, ctx.stock, reach) : Ok(o.region)).map((region) => ({
      region,
      onZ: o.onZ,
      ...(open ? { open: true as const } : {}),
    }))
  }
  const area =
    op.region === undefined
      ? Ok(facingRegion(ctx.stock.length, ctx.stock.width, overshoot))
      : regionFacingArea(port, op.region, ctx.stock, overshoot)
  return area.map((region) => ({ region, onZ: 0 }))
}

/**
 * DF1455: a sloped facing's region with the waste past the part frame its slope pass's tool reaches
 * into (`slopeReach`), as a flat facing's overshoot (`facingOpening`: not where tabs or a skin hold
 * the part, nor another part stands). Undefined: its region ends at the frame.
 */
function intoWaste(
  ctx: RequestContext,
  port: Region2dPort,
  op: Sloped,
  lowest: number,
  overshoot: number,
): AppResult<Region | undefined> {
  const { waste, stock, input, band } = ctx
  if (op.kind !== 'facing' || op.region === undefined || waste === undefined) return Ok(undefined)
  const outline = shapeOutline(op.region)
  if (outline.kind !== 'region') return Ok(undefined)
  const { region } = outline
  const at = facingOpening(port, region, waste, stock, lowest, band, input.cutAfter ?? [])
  if (!at.waste || at.face.at === undefined) return Ok(undefined)
  const part = { at: at.face.at, length: at.face.length, width: at.face.width }
  const past = Math.max(overshoot, input.slopeReach ?? 0)
  return regionFacingArea(port, op.region, stock, past, part).andThen((r) =>
    keptFromOthers(port, r, waste),
  )
}

/** DF891: the box of a region (face frame: min u, min v, max u, max v). */
function boxOf(r: AppResult<Region>): AppResult<Box> {
  return r.map((region) => {
    const b = chainBounds(region.pieces.flatMap((p) => p.outer.elements))
    return b === undefined ? [0, 0, 0, 0] : [b.min[0], b.min[1], b.max[0], b.max[1]]
  })
}

/** DF891: `box` as a region, its unbounded sides `FAR` past `bounds`. */
function boxRegion(box: Box, bounds: Box): Region {
  const [u0, v0, u1, v1] = [
    Math.max(box[0], bounds[0] - FAR),
    Math.max(box[1], bounds[1] - FAR),
    Math.min(box[2], bounds[2] + FAR),
    Math.min(box[3], bounds[3] + FAR),
  ]
  if (!(u1 > u0 && v1 > v0)) return { pieces: [] }
  const p: Vec2[] = [
    [u0, v0],
    [u1, v0],
    [u1, v1],
    [u0, v1],
  ]
  return { pieces: [{ outer: { elements: p.map((a, i) => line(a, p[(i + 1) % 4]!)) }, holes: [] }] }
}

/** DF572: the lowest Z a sloped floor's cut goes to: `SLOPE_BREAKOUT` below the stock bottom. */
const breakoutZ = (ctx: RequestContext): number => -ctx.stock.thickness - SLOPE_BREAKOUT

/** A pocket strategy without adaptive clearing (offset rings). */
export function offsetOnly<S extends { readonly clearing?: 'adaptive' }>(
  s: S,
): Omit<S, 'clearing'> {
  const { clearing: _, ...rest } = s
  return rest
}

/** DF1196: material less than this (mm) above the surface is no step (the truth's own height). */
const LEAST_STEP = 0.05

/** DF1196: the top (face Z) of what stands above `onZ` in `region`; undefined when nothing does. */
function stepTop(truth: SlopeTruth, region: Region, onZ: number): number | undefined {
  const top = truthTop(truth, region)
  return top !== undefined && top > onZ + LEAST_STEP ? top : undefined
}

/** DF1110, DF1152: a level whose clearing cuts the slope's step, its ring only the real walls. */
interface LevelWalls {
  /** The region of the walls' ring: the level's own edge up the slope. */
  readonly ring: Region
  /** The pocket's whole outline with the cleared areas: what lies outside it are real walls. */
  readonly outline: Region
}

/** DF1110: a level that opens into cleared areas (`Beside`). */
interface LevelBeside extends Beside, LevelWalls {}

/** DF1110: how near (mm) the tool comes to a wall that it finishes. */
const AT_WALL = 0.02

/**
 * DF1110: the tool-centre positions of the walls' ring that finish the pocket's own walls (all that
 * stands outside its outline and the cleared areas), and as far on as the clearing rounds the
 * corner there; the rest of the ring follows the step of the slope, which the clearing cut.
 */
function ownWalls(
  port: Region2dPort,
  level: LevelWalls,
  stock: RequestContext['stock'],
  R: number,
  allowance: number,
): AppResult<Region> {
  return port
    .difference(faceRectangle(stock), level.outline)
    .andThen((stands) =>
      stands.pieces.length === 0 ? Ok(stands) : port.offset(stands, -(R + AT_WALL)),
    )
    .andThen((near) =>
      port.offset(level.ring, R - AT_WALL / 2).andThen((c) => port.intersect(near, c)),
    )
    .andThen((at) => (at.pieces.length === 0 ? Ok(at) : port.offset(at, -(R / 2 + allowance))))
}

/** DF1152: a strip narrower than twice this (mm) that the clearing leaves is none. */
const LEFT_SLIVER = 0.05

/**
 * DF1152: the tool-centre positions where the walls' ring reaches what the clearing of `cleared`
 * leaves of the level: a strip its tool does not fit in with the walls' allowance, which the ring
 * alone cuts. What stands off the walls by the allowance is the walls' own part (`ownWalls`).
 */
function leftToRing(
  port: Region2dPort,
  level: LevelWalls,
  cleared: Region,
  stock: RequestContext['stock'],
  R: number,
  allowance: number,
): AppResult<Region> {
  const face = faceRectangle(stock)
  const grown = (r: Region, by: number) => (r.pieces.length === 0 ? Ok(r) : port.offset(r, -by))
  return port
    .offset(cleared, R + allowance)
    .andThen((centre) => grown(centre, R))
    .andThen((swept) =>
      port
        .difference(face, level.outline)
        .andThen((stands) => grown(stands, allowance + AT_WALL))
        .andThen((walls) => port.union(swept, walls)),
    )
    .andThen((gone) =>
      port.intersect(level.ring, face).andThen((own) => port.difference(own, gone)),
    )
    .andThen((left) => (left.pieces.length === 0 ? Ok(left) : port.offset(left, LEFT_SLIVER)))
    .andThen((left) => grown(left, LEFT_SLIVER + R))
}

/** DF1152: how far apart (mm) the walls' ring is looked at. */
const RING_STEP = 0.5
/** DF1152: seconds a ring cut in runs takes besides its plunges: its ways and the entry after it. */
const RUNS_COST = 4

/**
 * DF1152: whether the walls' ring of a level, cut along the real walls alone (`own`), is quicker
 * than whole: always without a wall, else when what it leaves out takes longer than the plunges of
 * its runs. `present`: where the ring reaches material (absent: everywhere).
 */
function quickerAlone(
  port: Region2dPort,
  at: {
    readonly ring: Region
    readonly own: Region
    readonly present: Region | undefined
    readonly radius: number
    readonly depth: number
    readonly feed: number
    readonly plunge: number
  },
): AppResult<boolean> {
  if (at.own.pieces.length === 0) return Ok(true)
  return port.offset(at.ring, at.radius).map((centre) => {
    let left = 0
    let runs = 0
    for (const loop of regionLoops(centre)) {
      let on: boolean | undefined
      for (const seg of loopRing(loop)) {
        const n = Math.max(1, Math.ceil(segLength(seg) / RING_STEP))
        for (let k = 0; k < n; k++) {
          const p = segPoint(seg, (k + 0.5) / n)
          const cut = at.present === undefined || port.contains(at.present, p)
          const wall = cut && port.contains(at.own, p)
          if (cut && !wall) left += segLength(seg) / n
          if (wall && on === false) runs++
          on = wall
        }
      }
    }
    return left / at.feed > (Math.max(1, runs) * at.depth) / at.plunge + RUNS_COST / 60
  })
}

/**
 * DF903: how far past an open side a sloped pocket's level may grow when its strip of the region
 * (open by `R + allowance`) is too narrow for the tool: `2 (R + allowance)` (+ `ON_EDGE`), so the
 * tool centre can stand `R + allowance` past the stock edge and its edge still reach a strip of
 * material down to nothing wide. Outside the stock only (`openRegion`): never past a closed side.
 */
export const narrowReach = (r: number, allowance: number): number => 2 * (r + allowance) + ON_EDGE

/**
 * DF280: a sloped pocket's or facing's clearing: from the cut top down to the floor's
 * shallowest point plus the leave over the whole region, then one level per stepdown down the
 * slope, each over the region ∩ the half-plane where the slope plus the leave (vertical: the
 * normal leave / cos θ) is at or below the level, its material top the level above. The tool
 * stays inside each level's region (its radius inset), so no level reaches the slope. DF903: on
 * a pocket's open side a level whose strip is too narrow for the tool runs over the region
 * opened by `narrowReach` instead (the tool partly in air past the stock edge), when the tool
 * then reaches the stock there.
 */
export function slopeRoughRequest(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
  op: Sloped,
): AppResult<GeneratorRequest> {
  const { region2d: port, tool, base, turned } = ctx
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
  const { region: own, open } = where.unwrap()
  // DF1196 (ND4): a floor that runs out in its surface also cuts what stands higher in its outline
  // (an earlier floor's step) down to the plane: the levels start at its top
  const step =
    op.slope.runsOut === true && ctx.input.slopeTruth !== undefined
      ? stepTop(ctx.input.slopeTruth, own, where.unwrap().onZ)
      : undefined
  const onZ = step ?? where.unwrap().onZ
  // DF903: the region opened far enough for a narrow level on an open side (made when needed)
  let wide: AppResult<Region> | undefined
  const wideRegion = (): AppResult<Region> =>
    (wide ??= slopeRegion(ctx, port, op, narrowReach(R, allowance), 0).map((w) => w.region))
  const stockFace = faceRectangle(ctx.stock)
  const { g, up } = slopeUphill(op.slope)
  // slice 3: a sloped pocket's roughing operation (its `rough` pass) leaves its floor stock on
  // top of the slope pass's, and no finishing ring (its walls keep their roughing margin)
  const roughing = op.kind === 'pocket' && op.roughing === true
  const leave =
    (ctx.input.slopeLeave ?? 0) * Math.sqrt(1 + g * g) +
    (roughing ? (ctx.input.roughingFloor ?? 0) : 0)
  // the slope's shallowest and deepest z over the region (its uphill and downhill extremes)
  const [lo, hi] = regionRange(own, up)
  const zAt = (d: number) => op.slope.z0 + g * d
  const shallow = Math.min(onZ, zAt(hi) + leave)
  // DF572 (SF8, breakout): where the plane runs out through the stock bottom the levels stop
  // `SLOPE_BREAKOUT` below it (the last level cuts through there)
  const deep = Math.max(zAt(lo) + leave, breakoutZ(ctx))
  // the waste past the frame stands at the stock face, and is cut no deeper than the region
  const opened = intoWaste(ctx, port, op, deep, s.overshoot ?? 0)
  if (opened.isErr()) return Err(opened.unwrapErr())
  const region = opened.unwrap() ?? own
  const band = opened.unwrap() === undefined ? ctx.band : wasteBand(ctx.band)
  return milling(pass, passes, ctx.id, ctx.tool).andThen((c): AppResult<GeneratorRequest> => {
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
    const inputs: RegionPocketInput[] = []
    const truth = ctx.input.slopeTruth
    // DF1110: the flat floors a level may open into
    const floors = flatFloors(ctx, op)
    // slice 3 (WH-D as a flat pocket's): each level goes around the workholding that reaches
    // down to it; what it leaves there is reported once per item (its largest area)
    const keepOut = ctx.input.keepOut
    const unmachined = new Map<string, Unmachined>()
    const around = (r: Region, z: number): AppResult<Region> => {
      if (keepOut === undefined) return Ok(r)
      return keepOutRegion(port, r, keepOut, z, ctx.wcs).map((k) => {
        if (k === undefined) return r
        for (const u of k.unmachined)
          if ((unmachined.get(u.itemId)?.area ?? -1) < u.area) unmachined.set(u.itemId, u)
        return k.region
      })
    }
    // SE-c: a level open at the stock's edge is cleared by side passes from there, the walls' ring
    // after them in an input of its own. Only where adaptive clearing is set and the level is too
    // narrow for it (SED2; SED5: at its rated load). Not on a tilted or tiled setup, with another
    // tool than a flat end mill, nor below the stock (its returns would run in what it lies on):
    // those as before. A framed part's waste outside the level's region stands (opening into it:
    // SE-e)
    const sideways =
      c.adaptive !== undefined &&
      tool.type === 'flatEndMill' &&
      !(tool.cornerRadius > 0) &&
      ctx.input.setup.tilt === undefined &&
      op.plane === undefined &&
      ctx.input.tiled !== true
    const sideOf = (
      r: Region,
      z: number,
      present: Region | undefined,
      beside = false,
      /** DF1152: the level itself, where `r` reaches past its step. */
      own: Region = r,
    ): AppResult<SideClearing | undefined> => {
      if (!sideways || z < -ctx.stock.thickness + 1e-9 || !opensStock(port, r, ctx.stock))
        return Ok(undefined)
      let narrow = false
      for (const piece of own.pieces) {
        const one = narrowForAdaptive(port, { pieces: [piece] }, R, allowance)
        if (one.isErr()) return Err(one.unwrapErr())
        narrow ||= one.unwrap()
      }
      if (!narrow && !beside) return Ok(undefined)
      const blocked =
        keepOut === undefined
          ? Ok<Region>({ pieces: [] })
          : keepOutZones(port, keepOut.zones, keepOut.margin, z, ctx.wcs)
      return blocked.map((k) => ({
        region: r,
        ...(present === undefined ? {} : { present }),
        ...(k.pieces.length === 0 ? {} : { blocked: k }),
        // DF1163: at the deepest level for all: what one level went over the next ones go over too
        ...(k.pieces.length === 0 || keepOut?.holder === undefined
          ? {}
          : { reach: holderReach(keepOut, deep) }),
        ...(w === undefined || roughing ? { last: true as const } : {}),
        // DF1152: narrow itself, though `r` reaches past its step
        ...(beside || own !== r ? { beside: true as const } : {}),
      }))
    }
    // DF1152: the slope finish follows and takes what the walls' ring would leave on the steps:
    // the ring runs along the pocket's real walls alone
    const wallsOnly =
      op.kind === 'pocket' && w !== undefined && !roughing && ctx.input.slopeLeave !== undefined
    // the whole of `r` holds material: one input clears it and cuts its walls, or (SE-c) two
    const whole = (
      material: Pick<RegionPocketInput, 'material'>,
      operation: RegionPocketInput['operation'],
      side: SideClearing | undefined,
      own?: LevelWalls & { readonly keep: Region; readonly rest?: Region },
    ): void => {
      const one = { ...base, ...material, cutting: c } as const
      if (own !== undefined) {
        // DF1152: the clearing cuts the step itself, then the ring along the walls alone
        inputs.push({
          ...one,
          operation: {
            ...operation,
            roughing: true as const,
            within: own.ring,
            ...(side === undefined ? {} : { side }),
          },
          strategy,
        })
        if (own.keep.pieces.length > 0 || own.rest !== undefined)
          inputs.push({
            ...one,
            operation: {
              ...operation,
              region: own.ring,
              restAfter: { cleared: own.ring, floorDepth: operation.depth },
              finishKeep: own.keep,
              ...(own.rest === undefined ? {} : { finishKeepRest: own.rest }),
              ...(side === undefined ? {} : { afterSide: true as const }),
            },
            strategy: offsetOnly(strategy),
          })
        return
      }
      if (side === undefined) {
        inputs.push({ ...one, operation, strategy })
        return
      }
      inputs.push({ ...one, operation: { ...operation, roughing: true as const, side }, strategy })
      if (side.last !== true)
        inputs.push({
          ...one,
          operation: {
            ...operation,
            restAfter: { cleared: operation.region, floorDepth: operation.depth },
            afterSide: true as const,
          },
          strategy: offsetOnly(strategy),
        })
    }
    // one level: `r` cut from `from` down to `z`. Slice 2, against the truth before the
    // operation: its roughing keeps only the part of `r` that still holds material above `z`
    // (grown so the tool's edge reaches every bit of it), from the highest material there, and
    // the walls' finishing ring of the whole `r` follows on its runs where the tool reaches
    // material; a level with none is left out
    // DF1110: `beside`: `r` holds the area earlier operations cleared beside the level too. The
    // material is taken from there: by side passes where the level also opens at the stock's edge,
    // else by offset rings at the slot's values, entered from the cleared area
    const level = (
      reaching: Region,
      z: number,
      from: number,
      first = false,
      beside?: LevelBeside,
      walls: LevelWalls | undefined = beside,
      /** DF1153: what the deeper levels of its layer cut, down past this one. */
      gone?: Region,
    ): AppResult<void> => {
      let r = reaching
      let own = walls
      const real = own === undefined ? undefined : ownWalls(port, own, ctx.stock, R, allowance)
      if (real?.isErr()) return Err(real.unwrapErr())
      let ownKeep = real?.unwrap()
      // DF1152: where the clearing does not come to the step the ring cuts it. Side passes do come
      // there, unless they leave the level to the rings: known when they are made (`rest`)
      let rest: Region | undefined
      if (beside === undefined && own !== undefined && ownKeep !== undefined) {
        // what the clearing is given (below): the material in `reaching`, when the tool fits there
        const given =
          truth === undefined
            ? Ok(reaching)
            : materialIn(
                port,
                truth,
                reaching,
                () => z,
                R + allowance + 2 * truth.sample.cell,
              ).andThen((m) =>
                regionArea(m) >= regionArea(reaching) * (1 - 1e-6)
                  ? Ok(reaching)
                  : port.offset(m, R).map((f) => (f.pieces.length === 0 ? f : m)),
              )
        if (given.isErr()) return Err(given.unwrapErr())
        const left = leftToRing(port, own, given.unwrap(), ctx.stock, R, allowance)
        if (left.isErr()) return Err(left.unwrapErr())
        if (left.unwrap().pieces.length > 0) {
          const all = port.union(ownKeep, left.unwrap())
          if (all.isErr()) return Err(all.unwrapErr())
          const side = sideOf(reaching, z, undefined, false, own.ring)
          if (side.isErr()) return Err(side.unwrapErr())
          if (side.unwrap() === undefined) ownKeep = all.unwrap()
          else rest = all.unwrap()
        }
        const reached =
          truth === undefined || ownKeep.pieces.length === 0
            ? undefined
            : materialIn(port, truth, own.ring, () => z, R + 2 * truth.sample.cell)
        if (reached?.isErr()) return Err(reached.unwrapErr())
        const quicker = quickerAlone(port, {
          ring: own.ring,
          own: ownKeep,
          present: reached?.unwrap(),
          radius: R,
          depth: from - z,
          feed: c.finishFeedRate ?? c.feedRate,
          plunge: c.plungeRate,
        })
        if (quicker.isErr()) return Err(quicker.unwrapErr())
        if (!quicker.unwrap()) {
          // the ring whole, the step included: the level as without a slope finish
          r = own.ring
          own = undefined
          ownKeep = undefined
          rest = undefined
        }
      }
      const alone =
        own === undefined || ownKeep === undefined
          ? undefined
          : { ...own, keep: ownKeep, ...(rest === undefined ? {} : { rest }) }
      const operation = {
        region: r,
        onZ,
        depth: onZ - z,
        ...(roughing ? { roughing: true as const } : {}),
      }
      if (truth === undefined) {
        // slice 1: the first input over the band, each level from the level above
        const material =
          first && band === ctx.band ? ctx.material : { material: { ...band, top: from } }
        return sideOf(r, z, undefined, false, own?.ring).map((side) =>
          whole(material, operation, side, alone),
        )
      }
      const cell = truth.sample.cell
      // beside a cleared area the rings' centres reach the strip's far edge whatever its width
      const rough = materialIn(
        port,
        truth,
        r,
        () => z,
        (beside === undefined ? 1 : 2) * (R + allowance) + 2 * cell,
      )
      if (rough.isErr()) return Err(rough.unwrapErr())
      const m = rough.unwrap()
      const t = Math.min(from, truthTop(truth, m, R) ?? -Infinity)
      if (m.pieces.length === 0 || t <= z + 1e-9) return Ok(undefined)
      const material = { material: { ...band, top: t } }
      // all of `r` holds material: as without a truth
      if (beside === undefined && regionArea(m) >= regionArea(r) * (1 - 1e-6)) {
        return sideOf(r, z, undefined, false, own?.ring).map((side) =>
          whole(material, operation, side, alone),
        )
      }
      const keep = materialIn(port, truth, r, () => z, R + 2 * cell)
      if (keep.isErr()) return Err(keep.unwrapErr())
      const wallTop = truthTop(truth, r)
      // slice 3: material only where the tool does not fit (the corners a larger roughing tool
      // left): no clearing, the walls' runs take it
      const fits = port.offset(m, R)
      if (fits.isErr()) return Err(fits.unwrapErr())
      // SE-c: from the side the tool also reaches a strip it does not fit in
      const present = materialIn(port, truth, r, () => z, 2 * cell).andThen((x) =>
        gone === undefined ? Ok(x) : port.difference(x, gone),
      )
      if (present.isErr()) return Err(present.unwrapErr())
      const side = sideOf(r, z, present.unwrap(), beside !== undefined, own?.ring)
      if (side.isErr()) return Err(side.unwrapErr())
      const from0 =
        gone === undefined || side.unwrap() === undefined
          ? side.unwrap()
          : { ...side.unwrap()!, known: true as const }
      if (fits.unwrap().pieces.length > 0 || from0 !== undefined)
        inputs.push({
          ...base,
          ...material,
          cutting: c,
          operation: {
            ...operation,
            region: m,
            roughing: true as const,
            ...(from0 === undefined ? {} : { side: from0 }),
            ...(beside === undefined
              ? {}
              : { beside: { claim: beside.cleared, cleared: beside.cleared } }),
            ...(own === undefined ? {} : { within: own.ring }),
          },
          strategy: beside === undefined ? strategy : offsetOnly(strategy),
        })
      // DF1110, DF1152: the clearing cut the step itself; only the pocket's own walls get the
      // ring (none where the level has none)
      const kept =
        ownKeep === undefined ? Ok(keep.unwrap()) : port.intersect(ownKeep, keep.unwrap())
      if (kept.isErr()) return Err(kept.unwrapErr())
      const ring = kept.unwrap()
      if (
        w !== undefined &&
        !roughing &&
        (own === undefined || ring.pieces.length > 0 || rest !== undefined)
      )
        inputs.push({
          ...base,
          ...material,
          cutting: c,
          operation: {
            ...operation,
            ...(own === undefined ? {} : { region: own.ring }),
            restAfter: { cleared: own?.ring ?? r, floorDepth: onZ - z },
            finishKeep: ring,
            ...(rest === undefined ? {} : { finishKeepRest: rest }),
            // slice 3: the partial runs enter from just above the material over the region
            ...(wallTop === undefined ? {} : { finishKeepTop: Math.min(t, wallTop) }),
            ...(from0 === undefined ? {} : { afterSide: true as const }),
          },
          // the walls only (everything counts as cleared): offset, never seeded (SM-8 would
          // re-clear from the truth before the operation)
          strategy: offsetOnly(strategy),
        })
      return Ok(undefined)
    }
    // DF1110: the level at `z` with what is cleared beside it. `step`: its edge up the slope, cut
    // by the clearing itself: the clearing keeps the walls' allowance off everything, so its
    // region reaches that much farther uphill there (`ring`, the walls' ring's, does not)
    const besideOf = (z: number, step: boolean): AppResult<LevelBeside | undefined> => {
      if (truth === undefined || floors.length === 0) return Ok(undefined)
      const from = open === true ? wideRegion() : Ok(region)
      const at = (more: number): AppResult<Beside | undefined> =>
        from
          .andThen((x) => (step ? port.intersect(x, below(op.slope, z - leave + g * more)) : Ok(x)))
          .andThen((p) => clearedBeside(port, truth, floors, p, z, R + allowance, ctx.stock, up))
      const ring = at(0)
      if (ring.isErr()) return Err(ring.unwrapErr())
      const exact = ring.unwrap()
      if (exact === undefined) return Ok(undefined)
      const wide = !step || roughing || allowance <= 0 ? Ok(exact) : at(allowance)
      return wide.andThen((v) =>
        around((v ?? exact).region, z).andThen((r) =>
          around(exact.region, z).andThen((own) =>
            port
              .intersect((v ?? exact).cleared, r)
              .andThen((cleared) =>
                from
                  .andThen((x) => port.union(x, exact.region))
                  .map((outline) => ({ region: r, cleared, ring: own, outline })),
              ),
          ),
        ),
      )
    }
    const levelPart = (r: Region, z: number, more = 0) =>
      port.intersect(r, below(op.slope, z - leave + g * more)).andThen((x) => around(x, z))
    // DF1153: in layers of up to the stepdown, each cut at its deepest level first and then up
    // the slope in finer steps, every pass from the layer's top; only where the whole slope opens
    // into cleared areas
    const upward = (top: number): AppResult<boolean> => {
      const most = Math.min(c.stepdown, tool.fluteLength)
      if (c.stepUp === undefined || c.stepUp >= most || g < 1e-9) return Ok(false)
      const layers = stepUpLayers(
        [
          ...(top > shallow + 1e-9 ? [shallow] : []),
          ...levels(shallow, deep, c.stepUp).filter((z) => z < Math.min(top, shallow) - 1e-9),
        ].map((z) => top - z),
        most,
      ).map((l) => l.map((d) => top - d))
      const all: { readonly z: number; readonly at: LevelBeside }[][] = []
      for (const layer of layers) {
        const made: (typeof all)[number] = []
        for (const z of layer) {
          const at = besideOf(z, z < shallow - 1e-9)
          if (at.isErr()) return Err(at.unwrapErr())
          const b = at.unwrap()
          if (b !== undefined) {
            made.push({ z, at: b })
            continue
          }
          // past the slope's low end nothing stands
          const stands = (open === true ? wideRegion() : Ok(region))
            .andThen((x) => levelPart(x, z))
            .andThen((x) => port.intersect(x, stockFace))
          if (stands.isErr()) return Err(stands.unwrapErr())
          if (regionArea(stands.unwrap()) >= LEAST_AREA) return Ok(false)
        }
        if (made.length > 0) all.push(made)
      }
      let from = top
      for (const layer of all) {
        let gone: Region | undefined
        for (const { z, at } of [...layer].reverse()) {
          const got = level(at.region, z, from, false, at, at, gone)
          if (got.isErr()) return Err(got.unwrapErr())
          gone = at.region
        }
        from = layer.at(-1)!.z
      }
      return Ok(true)
    }
    // the whole region down to the shallowest point plus the leave
    const top = step ?? Math.min(band.top ?? onZ, onZ)
    const risen = upward(top)
    if (risen.isErr()) return Err(risen.unwrapErr())
    const stepped = risen.unwrap()
    if (!stepped && top > shallow + 1e-9) {
      const r = around(region, shallow)
      if (r.isErr()) return Err(r.unwrapErr())
      const wider = besideOf(shallow, false)
      if (wider.isErr()) return Err(wider.unwrapErr())
      const beside = wider.unwrap()
      // around workholding, a level left too narrow for the tool clears nothing
      const inset = r.unwrap() === region ? undefined : port.offset(r.unwrap(), R + allowance)
      if (inset?.isErr()) return Err(inset.unwrapErr())
      if (beside !== undefined || inset === undefined || regionArea(inset.unwrap()) >= LEAST_AREA) {
        const all = r.unwrap()
        const got = level(
          beside?.region ?? all,
          shallow,
          top,
          true,
          beside,
          beside ?? (wallsOnly && open === true ? { ring: all, outline: region } : undefined),
        )
        if (got.isErr()) return Err(got.unwrapErr())
      }
    }
    // then down the slope: equal steps from there to the deepest point plus the leave. SL7: a fall
    // of one stepdown at most would be one level, at its lowest point, that clears next to nothing:
    // finer steps, as long as each uncovers a strip the tool fits in and is no less than the leave
    const fall = shallow - deep
    const least = Math.max(2 * g * (R + allowance), leave, LEAST_LAYER)
    const stepdown =
      fall > c.stepdown + 1e-9
        ? c.stepdown
        : fall / Math.max(1, Math.min(SHALLOW_LEVELS, Math.floor(fall / least + 1e-9)))
    let above = Math.min(top, shallow)
    for (const z of stepped || g < 1e-9 ? [] : levels(shallow, deep, stepdown)) {
      if (z >= above - 1e-9) continue
      const wider = besideOf(z, true)
      if (wider.isErr()) return Err(wider.unwrapErr())
      const beside = wider.unwrap()
      if (beside !== undefined) {
        const got = level(beside.region, z, above, false, beside)
        if (got.isErr()) return Err(got.unwrapErr())
        above = z
        continue
      }
      let from = region
      let part = levelPart(region, z)
      if (part.isErr()) return Err(part.unwrapErr())
      let inset = port.offset(part.unwrap(), R + allowance)
      if (inset.isErr()) return Err(inset.unwrapErr())
      if (regionArea(inset.unwrap()) < LEAST_AREA) {
        // DF903: on an open side, the strip between the stock edge and the slope narrower than
        // the tool: the level over the wider open region, kept when the tool's edge then reaches
        // the stock (else the level lies wholly past the edge: air)
        if (open !== true) continue
        const wider = wideRegion()
        if (wider.isErr()) return Err(wider.unwrapErr())
        from = wider.unwrap()
        part = levelPart(from, z)
        if (part.isErr()) return Err(part.unwrapErr())
        inset = port.offset(part.unwrap(), R + allowance)
        if (inset.isErr()) return Err(inset.unwrapErr())
        if (regionArea(inset.unwrap()) < LEAST_AREA) continue
        const reached = port
          .offset(inset.unwrap(), -R)
          .andThen((foot) => port.intersect(foot, stockFace))
        if (reached.isErr()) return Err(reached.unwrapErr())
        if (regionArea(reached.unwrap()) < LEAST_AREA) continue
      }
      // DF1152: the clearing keeps the walls' allowance off everything, so its region reaches that
      // much farther up the slope and it cuts the step itself
      const ring = part.unwrap()
      const cleared = wallsOnly && allowance > 0 ? levelPart(from, z, allowance) : Ok(ring)
      if (cleared.isErr()) return Err(cleared.unwrapErr())
      const own = wallsOnly ? { ring, outline: from } : undefined
      const got = level(cleared.unwrap(), z, above, false, undefined, own)
      if (got.isErr()) return Err(got.unwrapErr())
      above = z
    }
    // DF1636: the levels too narrow for the tool are left out, so at a closed low end up to a
    // stepdown more stood than the tool must leave: one more where it just fits
    if (
      !stepped &&
      op.kind === 'pocket' &&
      open !== true &&
      g > 1e-9 &&
      above > deep + LAST_LEVEL
    ) {
      const at = (z: number) =>
        levelPart(region, z).andThen((r) =>
          port
            .offset(r, R + allowance + LAST_ROOM)
            .map((inset) => ({ r, fits: regionArea(inset) >= LEAST_AREA })),
        )
      let [no, yes] = [deep, above]
      while (yes - no > 0.01) {
        const z = (no + yes) / 2
        const got = at(z)
        if (got.isErr()) return Err(got.unwrapErr())
        if (got.unwrap().fits) yes = z
        else no = z
      }
      if (above - yes >= LAST_LEVEL) {
        const ring = levelPart(region, yes)
        if (ring.isErr()) return Err(ring.unwrapErr())
        const cleared =
          wallsOnly && allowance > 0 ? levelPart(region, yes, allowance) : Ok(ring.unwrap())
        if (cleared.isErr()) return Err(cleared.unwrapErr())
        const own = wallsOnly ? { ring: ring.unwrap(), outline: region } : undefined
        const got = level(cleared.unwrap(), yes, above, false, undefined, own)
        if (got.isErr()) return Err(got.unwrapErr())
      }
    }
    // slice 2: every level already cut by earlier operations: nothing to cut
    if (inputs.length === 0)
      inputs.push({
        ...base,
        ...ctx.material,
        cutting: c,
        operation: { region, onZ, depth: onZ - deep, air: true as const },
        strategy,
      })
    return Ok({
      kind: 'regionPocket',
      ...turned,
      ...(unmachined.size === 0 ? {} : { unmachined: [...unmachined.values()] }),
      ...(inputs.length < 2 ? {} : { levels: true as const }),
      inputs,
    } as GeneratorRequest)
  })
}

/**
 * DF280: the slope finish pass's request: the tool-centre area (a pocket's outline inset by the
 * tool radius; a facing's face, whose open edges the tool may run past) and the sloped floor.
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
  // a pocket: the tool never touches a wall; a facing's centre covers its face, but where the
  // design stands higher past an edge (SL1)
  // SL6: nor stays a radius off an edge without one
  const edge = op.kind === 'pocket' ? openTop(ctx, port, op, region, onZ) : Ok(undefined)
  if (edge.isErr()) return Err(edge.unwrapErr())
  const top = edge.unwrap()
  const own =
    op.kind === 'pocket'
      ? port
          .offset(region, tool.diameter / 2)
          .andThen((c) => (top === undefined ? Ok(c) : port.union(c, top.centre)))
      : closedCentres(ctx, port, op, region).andThen((no) =>
          no === undefined ? Ok(region) : port.difference(region, no),
        )
  // slice 3 (WH-D): the tool keeps out of the workholding that reaches down to the slope (its
  // keep-out zones grown by the tool's radius); the clearing reports what is left there
  const keepOut = ctx.input.keepOut
  const { g, up } = slopeUphill(op.slope)
  const deepest = op.slope.z0 + g * regionRange(region, up)[0]
  // DF1110: a pocket's side that opens into an earlier cut is no wall: the tool may stand there,
  // its tip no lower than that cut's floor; DF1683: a pointed one a gap above it, where the slope's
  // low end does not need it lower
  const truth = ctx.input.slopeTruth
  const profile = toolProfile(tool)
  const rest = restOffset(profile, g)
  const need = deepest + rest - contactStart(profile, g) * g
  const gapOver = (z: number) => (tool.type === 'bullNoseEndMill' ? 0 : tipFloorGap(need - z))
  const beside =
    truth === undefined || op.kind !== 'pocket'
      ? Ok(undefined)
      : finishBeside(
          port,
          truth,
          flatFloors(ctx, op),
          region,
          tool.diameter / 2,
          ctx.stock,
          up,
          (z) => below(op.slope, z + gapOver(z) - rest),
          onZ - op.depth,
        )
  if (beside.isErr()) return Err(beside.unwrapErr())
  const wider = beside.unwrap()
  const centre = wider === undefined ? own : own.andThen((c) => port.union(c, wider.centre))
  const beyond = wider?.room ?? region
  const over = top === undefined ? Ok(beyond) : port.union(beyond, top.room)
  if (over.isErr()) return Err(over.unwrapErr())
  const room = over.unwrap()
  const whole =
    keepOut === undefined
      ? centre
      : centre.andThen((c) =>
          keepOutRegion(port, room, keepOut, Math.max(deepest, breakoutZ(ctx)), ctx.wcs).andThen(
            (k) =>
              k === undefined
                ? Ok(c)
                : port
                    .difference(room, k.region)
                    .andThen((blocked) => port.offset(blocked, -tool.diameter / 2))
                    .andThen((grown) => port.difference(c, grown)),
          ),
        )
  if (whole.isErr()) return Err(whole.unwrapErr())
  // DF572 (SF8, breakout): the tool's tip stops `SLOPE_BREAKOUT` below the stock bottom: where the
  // plane runs out lower the pass leaves out the axis positions whose tip would rest below that
  // (what lies there was cut through by the clearing)
  const lowest = breakoutZ(ctx) - rest
  const kept =
    deepest >= lowest - 1e-9
      ? whole
      : whole.andThen((w) => port.difference(w, below(op.slope, lowest)))
  if (kept.isErr()) return Err(kept.unwrapErr())
  // DF1196: a floor that runs out in its surface is finished to that line and one tool radius past
  // it, no farther: before it there is air, unless a step stands there
  const runsOut =
    op.slope.runsOut === true && (truth === undefined || stepTop(truth, region, onZ) === undefined)
      ? port.intersect(kept.unwrap(), below(op.slope, onZ + (g * tool.diameter) / 2))
      : kept
  if (runsOut.isErr()) return Err(runsOut.unwrapErr())
  // slice 2: only where the truth before the pass holds material above the slope (grown by the
  // tool's radius: a ball touches uphill of its axis); a floor earlier operations finished or cut
  // below the plane gets no pass
  const slope = op.slope
  const area =
    truth === undefined
      ? runsOut
      : materialIn(
          port,
          truth,
          region,
          (u, v) => slope.z0 + slope.gradient[0] * u + slope.gradient[1] * v,
          tool.diameter / 2 + 2 * truth.sample.cell,
          // within the scallop of the plane: finished
          (s.scallop ?? 0.02) + AIR_EPS,
          room,
        ).andThen((m) => (m.pieces.length === 0 ? Ok(m) : port.intersect(m, runsOut.unwrap())))
  if (area.isErr()) return Err(area.unwrapErr())
  // DF891: a pass margin keeps the tool centre short of the chosen sides of the tool-centre
  // region's box (measured before the material and the workholding cut it down); one that leaves
  // nothing of an area that had something to finish is refused
  // DF1194: named on the source; a mirrored instance's lie opposite
  const flip = slopeFlipOf(ctx.input.operations.find((o) => o.id === op.id))
  const sides = (s.marginSides ?? []).map((x) => flippedSide(x, flip))
  const bounds = sides.length === 0 ? undefined : boxOf(centre)
  if (bounds?.isErr()) return Err(bounds.unwrapErr())
  const b = bounds?.unwrap()
  const box = marginBox(b, s.margin, sides)
  if (box !== undefined && area.unwrap().pieces.length > 0) {
    const left = port.intersect(area.unwrap(), boxRegion(box, b!))
    if (left.isErr()) return Err(left.unwrapErr())
    if (regionArea(left.unwrap()) < LEAST_AREA)
      return fail('plan.check', 'the margin leaves no slope to finish', {
        issues: [
          {
            path: [ctx.id],
            rule: 'slopeMarginEmpty',
            message: 'margin leaves no slope to finish',
            params: { margin: s.margin ?? 0 },
          },
        ],
        where: WHERE,
        data: { planOperationId: ctx.id },
      })
  }
  // DF904: the steps the clearing left, taken in layers before the finish; DF982: every row entered
  // by a rapid down to just over the material
  const strategy = {
    angle: s.angle,
    ...(s.scallop === undefined ? {} : { scallop: s.scallop }),
    ...(sides.length === 0 ? {} : { margin: s.margin ?? 0, marginSides: sides }),
  }
  // DF1151: near workholding (the holder is wider than the tool) the ways between the rows keep to
  // the retract height
  const near =
    keepOut === undefined
      ? Ok<Region>({ pieces: [] })
      : keepOutZones(
          port,
          keepOut.zones,
          keepOut.margin,
          Math.max(deepest, breakoutZ(ctx)),
          ctx.wcs,
        ).andThen((k) =>
          k.pieces.length === 0
            ? Ok(k)
            : // (sampled a cell apart: what lies between)
              port.offset(
                k,
                -(
                  holderReach(keepOut, deepest) +
                  (keepOut.holder === undefined ? 0 : (truth?.sample.cell ?? 0))
                ),
              ),
        )
  if (near.isErr()) return Err(near.unwrapErr())
  const finish = () =>
    slopeRows({
      tool,
      slope,
      area: area.unwrap(),
      reach: runsOut.unwrap(),
      ...(b === undefined ? {} : { bounds: b }),
      strategy,
    })
  const runs: AppResult<SlopeRuns> =
    truth === undefined || area.unwrap().pieces.length === 0
      ? // DF1207: workholding cuts sides into the area that the generator cannot tell
        Ok(keepOut === undefined ? {} : { rows: finish().rows })
      : overTruth(port, truth, region, tool, slope, g, finish(), near.unwrap())
  if (runs.isErr()) return Err(runs.unwrapErr())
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
            ...(b === undefined ? {} : { bounds: b }),
            ...runs.unwrap(),
          },
          strategy: {
            pattern: 'slope',
            depthMax: 0,
            depthMin: 1,
            pitch: 0,
            ...strategy,
            ...(s.stockAxial === undefined ? {} : { stockAxial: s.stockAxial }),
            seed: 0,
          },
        },
      ],
    }),
  )
}

/** The slope finish's runs of a pass that knows the truth before it (`DecorOperation`). */
type SlopeRuns = Pick<DecorOperation, 'rows' | 'layers'>

/** DF983: how far (mm) a layer's run reaches past what it cuts, at each end. */
const RUN_LEAD = 1

/** DF983: a layer's runs on one row closer than this (mm) are one: crossing is quicker than lifting. */
const RUN_JOIN = 10

/**
 * The slope finish's runs over the truth before it: its finishing rows and (DF904) its step layers,
 * each entered by a rapid to just over the material (DF982). What the material stands over each
 * finishing row is measured along it with the tool's own shape (DF983, `cutTip`); its highest, H, is
 * taken in equal bites of at most `c` (`layerDepth`, what one layer may take), the finish the last
 * of them. A layer runs only where the material stands higher than it, so the next one meets at
 * most one bite everywhere, cut above or not. None lies higher than the tool's cutting height (a
 * clearing that leaves more is still refused by the check). Highest first. None when one layer
 * cannot help (`c` = 0) or the finish takes it all.
 * Doc: docs/modes/sloped-floor.md#taking-the-steps-df904, #one-way-climb-df982
 */
function overTruth(
  port: Region2dPort,
  truth: SlopeTruth,
  region: Region,
  tool: RequestContext['tool'],
  slope: SlopeFloor,
  g: number,
  finish: ReturnType<typeof slopeRows>,
  /** Where workholding is near (DF1151). */
  near: Region,
): AppResult<SlopeRuns> {
  const profile = toolProfile(tool)
  const clear = clearTip(truth, profile)
  const entered = (rows: readonly SlopeRow[], lift: number): SlopeRow[] =>
    rows.map(({ from, to }) => ({
      from,
      to,
      entry: Math.max(
        slopeZ(slope, from) + finish.offset + lift + APPROACH_MARGIN,
        clear(from[0], from[1]) + TRAVEL_MARGIN,
      ),
    }))
  /** DF1151: what stands between the runs' starts, in the order they are cut (`SlopeRow.over`). */
  let before: Vec2 | undefined
  const linked = (rows: readonly SlopeRow[]): SlopeRow[] =>
    rows.map((row) => {
      const a = before
      before = row.from
      if (a === undefined) return row
      const n = Math.ceil(
        Math.hypot(row.from[0] - a[0], row.from[1] - a[1]) / truth.sample.cell + 1e-9,
      )
      let over = -Infinity
      for (let k = 0; k <= n; k++) {
        const u = n === 0 ? 0 : k / n
        const p: Vec2 = [a[0] + (row.from[0] - a[0]) * u, a[1] + (row.from[1] - a[1]) * u]
        if (near.pieces.length > 0 && port.contains(near, p)) return row
        over = Math.max(over, clear(p[0], p[1]))
      }
      // sampled a cell apart: the margin covers what lies between
      return { ...row, over: Math.max(over, slopeZ(slope, row.from)) + TRAVEL_MARGIN }
    })
  const rows = entered(finish.rows, 0)
  const c = layerDepth(tool, g)
  if (!(c > LEAST_LAYER)) return Ok({ rows: linked(rows) })
  // nothing stands a bite over the plane: no need to measure the rows
  const over = materialIn(port, truth, region, (a, b) => slopeZ(slope, [a, b]) + c, 0)
  if (over.isErr()) return Err(over.unwrapErr())
  if (over.unwrap().pieces.length === 0) return Ok({ rows: linked(rows) })
  const cut = cutTip(truth, profile)
  const measured = finish.rows.map((row) => {
    const length = Math.hypot(row.to[0] - row.from[0], row.to[1] - row.from[1])
    const n = Math.max(1, Math.ceil(length / truth.sample.cell))
    const at = (d: number): Vec2 => [
      row.from[0] + ((row.to[0] - row.from[0]) * d) / length,
      row.from[1] + ((row.to[1] - row.from[1]) * d) / length,
    ]
    const stands = Array.from({ length: n + 1 }, (_, k) => {
      const q = at((k * length) / n)
      return cut(q[0], q[1]) - slopeZ(slope, q) - finish.offset
    })
    return { length, n, at, stands }
  })
  const highest = measured.reduce((m, r) => r.stands.reduce((a, b) => Math.max(a, b), m), 0)
  const wanted = Math.ceil(highest / c - 1e-9) - 1
  const count = Math.min(wanted, Math.floor(cuttingHeight(tool) / c + 1e-9))
  if (count <= 0) return Ok({ rows: linked(rows) })
  const bite = count < wanted ? c : highest / (count + 1)
  const layers = Array.from({ length: count }, (_, k): SlopeLayer => {
    const lift = (count - k) * bite
    const runs = measured.flatMap(({ length, n, at, stands }) => {
      const spans: [number, number][] = []
      stands.forEach((h, i) => {
        if (h <= lift) return
        const a = Math.max(0, (i * length) / n - RUN_LEAD)
        const b = Math.min(length, (i * length) / n + RUN_LEAD)
        const last = spans.at(-1)
        if (last !== undefined && a - last[1] < RUN_JOIN) last[1] = b
        else spans.push([a, b])
      })
      return spans.map(([a, b]) => ({ from: at(a), to: at(b) }))
    })
    return { lift, rows: entered(runs, lift) }
  })
  // in cutting order: the layers, then the finishing rows
  const steps = layers.map((l): SlopeLayer => ({ ...l, rows: linked(l.rows) }))
  return Ok({ rows: linked(rows), layers: steps })
}

/**
 * DF280 slice 2: a flat pocket or facing on a face with a sloped floor, against the truth before
 * it (`slopeTruth`): over air only (no material above its floor in its region) the request that
 * cuts nothing; else the context with the material's top no higher than the truth's over the
 * region (the levels above it were air). Without a truth, the context as it is.
 * Doc: docs/modes/sloped-floor.md#implementation-notes-df280-slice-2
 */
export function flatAgainstTruth(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
  where: { readonly region: Region; readonly onZ: number; readonly depth: number },
): AppResult<{ readonly ctx: RequestContext } | { readonly request: GeneratorRequest }> {
  const truth = ctx.input.slopeTruth
  const port = ctx.region2d
  if (truth === undefined || port === undefined) return Ok({ ctx })
  const R = ctx.tool.diameter / 2
  const floor = where.onZ - where.depth
  const m = materialIn(port, truth, where.region, () => floor, R)
  if (m.isErr()) return Err(m.unwrapErr())
  if (m.unwrap().pieces.length === 0)
    return milling(pass, passes, ctx.id, ctx.tool).map((c) => ({
      request: {
        kind: 'regionPocket',
        ...ctx.turned,
        inputs: [
          {
            ...ctx.base,
            ...ctx.material,
            cutting: c,
            operation: { ...where, air: true as const },
            strategy: {
              entry: 'ramp' as const,
              helixDiameter: 0.8 * ctx.tool.diameter,
              rampAngle: RAMP_ANGLE,
              finishAllowance: 0,
              finishStepdown: where.depth,
              direction: 'climb' as const,
            },
          },
        ],
      } as GeneratorRequest,
    }))
  const top = truthTop(truth, m.unwrap(), R)
  const was = ctx.band.top ?? where.onZ
  if (top === undefined || top >= was - 1e-9) return Ok({ ctx })
  const band = { ...ctx.band, top }
  return Ok({ ctx: { ...ctx, band, material: { material: band } } })
}
