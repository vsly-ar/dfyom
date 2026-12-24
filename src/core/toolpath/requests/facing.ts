/**
 * A facing's request (the `rough` pass of a facing): rows over the face, or (WH-D) a region
 * pocket around the workholding. Doc: docs/modes/workholding.md#keep-out-in-toolpaths
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import type { Vec2 } from '../../geometry/model'
import { line, type Region } from '../../geometry/2d/model'
import {
  COVER_STEPOVER_MAX,
  coverReach,
  flatDiameter,
  isCoverPattern,
  type CoverPattern,
} from '../../plan/passes/cover'
import type { DerivedPass, PassOfType } from '../../plan/passes/model'
import { coverOf, restOf, type CoverBounds } from './cover'
import { facingRegion, keepOutRegion, overKeepOut, regionFacingArea } from '../keep-out'
import type { GeneratorRequest } from '../request'
import type { CuttingParams, FacingCover, FacingOperation, FacingWindow } from '../model'
import type { Machine } from '../../library/machine'
import type { PlanOperationInput } from '../../plan/inputs'
import { faceWindow, setupSize, setupWindow, type ClipAxes } from '../facing-clip'
import { unboundedCutting } from '../common'
import { faceAxisOf } from '../wcs'
import { floorCutting, milling, single, type RequestContext } from './context'
import { shapeOutline } from '../../geometry/outline'
import type { FaceRect } from '../../geometry/open-sides'
import { facingOpening, keptFromOthers, othersNear, wasteBand } from './waste'
import { floorOf, paramsOf } from './params'
import { flatAgainstTruth, slopedOf, slopeRoughRequest } from './slope'

/** Ramp angle of a facing cleared around workholding (degrees, as the pocket default). */
const FACING_RAMP_ANGLE = 3

export function facingRequest(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
): AppResult<GeneratorRequest> {
  const floor = floorOf(passes)
  const own = ctx.input.floorOnly === true
  return single(ctx, 'facing').andThen((whole) => {
    // FP1: a floor pass of another tool cuts the floor level (`<op>_floor`)
    const finish = ctx.input.floorFinish
    const face = finish === undefined ? whole : { ...whole, depth: whole.depth - finish.leave }
    // DF280: a sloped floor is cleared in stepped levels down the slope
    const sloped = slopedOf(face)
    if (sloped !== undefined) return slopeRoughRequest(ctx, pass, passes, sloped)
    // DF280 slice 2: a flat facing after a sloped floor on its face skips what is already cut
    // (not under a covering pattern: it needs its leave everywhere)
    if (
      ctx.input.slopeTruth !== undefined &&
      ctx.region2d !== undefined &&
      !isCoverPattern(floor?.params.floorPattern) &&
      !own &&
      (finish?.reach ?? 0) === 0
    ) {
      const area =
        face.region === undefined
          ? Ok(facingRegion(ctx.stock.length, ctx.stock.width, 0))
          : regionFacingArea(ctx.region2d, face.region, ctx.stock, 0)
      const got = area.andThen((region) =>
        flatAgainstTruth(ctx, pass, passes, { region, onZ: 0, depth: face.depth }),
      )
      if (got.isErr()) return Err(got.unwrapErr())
      const g = got.unwrap()
      if ('request' in g) return Ok(g.request)
      return flatFacing(g.ctx, pass, passes, face, floor)
    }
    if (finish !== undefined)
      return facingOf(ctx, pass, passes, face, -whole.depth, finish.reach).andThen((r) =>
        withRest(ctx, pass, passes, whole, r, finish.leave),
      )
    return flatFacing(ctx, pass, passes, face, floor).map((r) => (own ? lastLevel(r) : r))
  })
}

/** FP1: `r` with its last cut alone: the floor level. */
const lastLevel = (r: GeneratorRequest): GeneratorRequest =>
  r.kind === 'facing'
    ? { ...r, inputs: r.inputs.slice(-1) }
    : r.kind === 'regionPocket'
      ? { ...r, inputs: r.inputs.slice(-1) }
      : r

function flatFacing(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
  face: FacingOperation,
  floor: PassOfType<'floor'> | undefined,
): AppResult<GeneratorRequest> {
  // PW6: a floor pass: the facing stops its allowance above the face depth, then one more
  // level at the depth at the floor pass's feeds (its passes are `floor`)
  const lift = floor?.params.floorAllowance ?? 0
  if (floor !== undefined && isCoverPattern(floor.params.floorPattern))
    return coveredFacing(ctx, pass, passes, face, floor, floor.params.floorPattern)
  // DF988: an allowance of the whole depth: the floor pass is the only level
  if (floor !== undefined && lift >= face.depth - 1e-9)
    return floorOnly(ctx, pass, passes, face, floor)
  const main = facingOf(
    ctx,
    pass,
    passes,
    floor === undefined ? face : { ...face, depth: face.depth - lift },
    -face.depth,
  )
  if (floor === undefined || main.isErr()) return main
  const top = Math.min(ctx.band.top ?? Infinity, -face.depth + lift)
  return main.andThen((r) =>
    floorCutting(floor, ctx.id, ctx.tool).map((c): GeneratorRequest => {
      if (r.kind === 'facing') {
        const i = r.inputs[0]!
        return {
          ...r,
          inputs: [
            i,
            {
              ...i,
              material: { ...ctx.band, top },
              cutting: c,
              operation: face,
              // DF1002: the floor level's own pattern
              strategy: {
                ...i.strategy,
                pattern: rowsOf(floor, i.strategy.pattern),
                floorPass: true,
              },
            },
          ],
        }
      }
      if (r.kind === 'regionPocket') {
        const i = r.inputs[0]!
        return {
          ...r,
          inputs: [
            i,
            {
              ...i,
              material: { ...ctx.band, top },
              cutting: c,
              operation: { ...i.operation, depth: face.depth },
              strategy: { ...i.strategy, finishStepdown: face.depth, floorPass: true },
            },
          ],
        }
      }
      return r
    }),
  )
}

/**
 * FP1: the facing down to the leave, then its floor pass as a covering pattern at the face.
 * Doc: docs/modes/covering-finish.md
 */
function coveredFacing(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
  face: FacingOperation,
  floor: PassOfType<'floor'>,
  pattern: CoverPattern,
): AppResult<GeneratorRequest> {
  const leave = floor.params.floorAllowance
  const { tool } = ctx
  return floorCutting(floor, ctx.id, tool).andThen((c) =>
    facingOf(
      ctx,
      pass,
      passes,
      { ...face, depth: face.depth - leave },
      -face.depth,
      coverReach(c.stepover, tool.diameter),
    ).andThen((r): AppResult<GeneratorRequest> => {
      const direction =
        r.kind === 'facing' || r.kind === 'regionPocket' ? r.inputs[0]!.strategy.direction : 'climb'
      const bounds = coverBounds(ctx, pass)
      return coverOf(ctx, pattern, floor, face, c, direction, bounds).map((cover) =>
        withCover(ctx, r, face, c, cover, leave),
      )
    }),
  )
}

/** What bounds a pattern on this facing: the machine and the facing's clip to its work area. */
function coverBounds(ctx: RequestContext, pass: PassOfType<'clear'>): CoverBounds {
  const { machine, input, stock } = ctx
  const window = (axes: ClipAxes) =>
    machine === undefined
      ? undefined
      : facingWindow(axes, machine, input.setup, [stock.length, stock.width])
  const clip = paramsOf(pass, 'facing', ctx.id).mapOr<ClipAxes | undefined>(
    undefined,
    (s) => s.workAreaClip,
  )
  return {
    reach: window('xy'),
    clip: clip === undefined ? undefined : window(clip),
    windowRegion,
  }
}

/** `r` with a level at the face cut as `cover`; FP6: also where the facing goes round something. */
function withCover(
  ctx: RequestContext,
  r: GeneratorRequest,
  face: FacingOperation,
  cutting: CuttingParams,
  cover: FacingCover,
  leave: number,
): GeneratorRequest {
  const top = Math.min(ctx.band.top ?? Infinity, -face.depth + leave)
  const material = { ...ctx.band, top }
  const kind = cover.rest === true ? {} : { floorPass: true as const }
  if (r.kind === 'facing') {
    const i = r.inputs[0]!
    const strategy = { ...i.strategy, ...kind }
    return {
      ...r,
      inputs: [...r.inputs, { ...i, material, cutting, operation: face, strategy, cover }],
    }
  }
  if (r.kind === 'regionPocket') {
    const i = r.inputs[0]!
    const operation = { ...i.operation, depth: face.depth }
    const strategy = { ...i.strategy, finishStepdown: face.depth, ...kind }
    return { ...r, inputs: [...r.inputs, { ...i, material, cutting, operation, strategy, cover }] }
  }
  return r
}

/** FP6: the clearing's own level where the floor pass's larger tool does not reach. */
function withRest(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
  face: FacingOperation,
  r: GeneratorRequest,
  leave: number,
): AppResult<GeneratorRequest> {
  return restOf(ctx, face, coverBounds(ctx, pass)).andThen((cover) =>
    cover === undefined
      ? Ok(r)
      : milling(pass, passes, ctx.id, ctx.tool).map((c) => {
          // its rows leave no ridge, whatever the clearing's stepover
          const stepover = Math.min(c.stepover, COVER_STEPOVER_MAX * flatDiameter(ctx.tool))
          return withCover(ctx, r, face, unboundedCutting({ ...c, stepover }), cover, leave)
        }),
  )
}

/** The rows of a floor pass that has no covering pattern. */
const rowsOf = (floor: PassOfType<'floor'>, own: 'zigzag' | 'oneWay'): 'zigzag' | 'oneWay' => {
  const p = floor.params.floorPattern
  return p === undefined || isCoverPattern(p) ? own : p
}

/** DF988: the facing as its floor pass alone, at that pass's feeds. */
function floorOnly(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
  face: FacingOperation,
  floor: PassOfType<'floor'>,
): AppResult<GeneratorRequest> {
  return facingOf(ctx, pass, passes, face, -face.depth).andThen((r) =>
    floorCutting(floor, ctx.id, ctx.tool).map((c): GeneratorRequest => {
      if (r.kind === 'facing') {
        const i = r.inputs[0]!
        return {
          ...r,
          inputs: [
            {
              ...i,
              cutting: c,
              strategy: {
                ...i.strategy,
                pattern: rowsOf(floor, i.strategy.pattern),
                floorPass: true,
              },
            },
          ],
        }
      }
      if (r.kind === 'regionPocket') {
        const i = r.inputs[0]!
        return {
          ...r,
          inputs: [{ ...i, cutting: c, strategy: { ...i.strategy, floorPass: true } }],
        }
      }
      return r
    }),
  )
}

/** The facing's own request (its rough pass) over `operation`. */
function facingOf(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
  operation: FacingOperation,
  /** The face's z: with a floor pass that pass's (DF970). */
  lowest: number,
  /**
   * FP1: how far past a frame it opens into the waste, or beside what it goes around (FP6), it cuts
   * at least (mm).
   */
  least = 0,
): AppResult<GeneratorRequest> {
  const { input, region2d, stock, wcs, turned, tool, base, machine } = ctx
  // PF3: a region facing on a framed part's top or bottom (a whole-face facing faces the frame,
  // workpiece.ts) runs its overshoot past the frame into the waste, which stands at the stock face
  const outline = operation.region === undefined ? undefined : shapeOutline(operation.region)
  const opened: { readonly face: FaceRect; readonly waste: boolean } =
    region2d === undefined || outline?.kind !== 'region'
      ? { face: stock, waste: false }
      : facingOpening(
          region2d,
          outline.region,
          ctx.waste,
          stock,
          lowest,
          ctx.band,
          input.cutAfter ?? [],
        )
  const part =
    opened.waste && opened.face.at !== undefined
      ? { at: opened.face.at, length: opened.face.length, width: opened.face.width }
      : undefined
  // DF998: closed at the part frame, its overshoot cuts nothing past the waste beside the part
  const framedClosed = ctx.waste !== undefined && part === undefined
  const material =
    part === undefined
      ? ctx.material
      : (() => {
          const b = wasteBand(ctx.band)
          return Object.keys(b).length === 0 ? {} : { material: b }
        })()
  return paramsOf(pass, 'facing', ctx.id).andThen((own) => {
    const s = part === undefined ? own : { ...own, overshoot: Math.max(own.overshoot, least) }
    return (Ok(operation) as AppResult<FacingOperation>).andThen((operation) =>
      milling(pass, passes, ctx.id, ctx.tool).andThen((c): AppResult<GeneratorRequest> => {
        // DF256: the tool centre clipped to the work area on the chosen machine axes
        const window =
          s.workAreaClip === undefined || machine === undefined
            ? undefined
            : facingWindow(s.workAreaClip, machine, input.setup, [stock.length, stock.width])
        // DF1003: where One way rows may start and end beside the stock
        const reach =
          machine === undefined
            ? undefined
            : facingWindow('xy', machine, input.setup, [stock.length, stock.width])
        // WH-D: around the workholding, a facing clears its region as a pocket does
        // DF145: a region facing's is its region within the face grown by the overshoot
        // PF6 (DF917): a facing whose overshoot past its frame reaches another part's frame
        // clears its area as a pocket does, without the other parts' frames
        const near =
          part !== undefined &&
          ctx.waste !== undefined &&
          othersNear(opened.face, ctx.waste.others, s.overshoot + tool.diameter / 2)
        const past = Math.max(s.overshoot, least)
        const area =
          region2d === undefined || (input.keepOut === undefined && !near)
            ? undefined
            : operation.region === undefined
              ? Ok(facingRegion(stock.length, stock.width, past))
              : regionFacingArea(region2d, operation.region, stock, past, part, framedClosed)
        if (area?.isErr()) return Err(area.unwrapErr())
        // DF256: around workholding the pocket keeps its centre in the window (its edge R past)
        const clipped =
          area === undefined || window === undefined || region2d === undefined
            ? area
            : region2d.intersect(area.unwrap(), windowRegion(window, tool.diameter / 2))
        if (clipped?.isErr()) return Err(clipped.unwrapErr())
        const kept =
          region2d === undefined || input.keepOut === undefined || clipped === undefined
            ? Ok(undefined)
            : keepOutRegion(
                region2d,
                clipped.unwrap(),
                input.keepOut,
                // FP6: a pattern goes round it down to the face, so the clearing does
                least > 0 ? lowest : -operation.depth,
                wcs,
              )
        if (kept.isErr()) return Err(kept.unwrapErr())
        let around = kept.unwrap()
        // FP6: what stays uncut is counted on the face, not on the pattern's reach beside it
        if (around !== undefined && least > 0 && region2d !== undefined) {
          const face =
            operation.region === undefined
              ? Ok(facingRegion(stock.length, stock.width, 0))
              : regionFacingArea(region2d, operation.region, stock, 0)
          const on = face.andThen((r) => keepOutRegion(region2d, r, input.keepOut!, lowest, wcs))
          if (on.isErr()) return Err(on.unwrapErr())
          around = { ...around, unmachined: on.unwrap()?.unmachined ?? [] }
        }
        if (near && region2d !== undefined && clipped !== undefined) {
          const away = keptFromOthers(region2d, around?.region ?? clipped.unwrap(), ctx.waste)
          if (away.isErr()) return Err(away.unwrapErr())
          around = { region: away.unwrap(), unmachined: around?.unmachined ?? [] }
        }
        // DF1370: links across the workholding go over it
        const over =
          region2d === undefined || input.keepOut === undefined || around === undefined
            ? Ok(undefined)
            : overKeepOut(
                region2d,
                input.keepOut,
                base.heights.retractHeight,
                tool.diameter / 2,
                wcs,
              )
        if (over.isErr()) return Err(over.unwrapErr())
        const overHeld = over.unwrap()
        if (around !== undefined)
          return Ok({
            kind: 'regionPocket',
            ...turned,
            unmachined: around.unmachined,
            inputs: [
              {
                ...base,
                ...material,
                // DF1178: rings around workholding are not bounded rows
                cutting: unboundedCutting(c),
                operation: {
                  region: around.region,
                  onZ: 0,
                  depth: operation.depth,
                  ...(overHeld === undefined ? {} : { overHeld }),
                },
                strategy: {
                  entry: 'ramp',
                  helixDiameter: 0.8 * tool.diameter,
                  rampAngle: FACING_RAMP_ANGLE,
                  finishAllowance: 0,
                  finishStepdown: operation.depth,
                  direction: s.direction,
                  // facing keeps its rings as they are (DF220 A1 rounds roughing only)
                  cornerRadius: 0,
                },
              },
            ],
          })
        // DF220 A2: the usable travel along the face frame's X and Y (a quarter turn swaps
        // them) bounds the zigzag's U-turns
        const quarter = input.setup.rotation === 90 || input.setup.rotation === 270
        const travel: Vec2 | undefined =
          machine === undefined
            ? undefined
            : quarter
              ? [machine.usableTravel('y'), machine.usableTravel('x')]
              : [machine.usableTravel('x'), machine.usableTravel('y')]
        return Ok({
          kind: 'facing',
          ...turned,
          inputs: [
            {
              ...base,
              ...material,
              ...(travel === undefined ? {} : { travel }),
              ...(part === undefined ? {} : { part }),
              ...(framedClosed ? { framedClosed } : {}),
              cutting: c,
              operation,
              strategy: {
                pattern: s.pattern,
                // DF671: the rows' axis is the machine's; the generator works in the face frame
                axis: faceAxisOf(s.axis, wcs?.rotation ?? 0),
                overshoot: s.overshoot,
                direction: s.direction,
                ...(window === undefined ? {} : { window }),
                ...(reach === undefined ? {} : { reach }),
              },
            },
          ],
        })
      }),
    )
  })
}

/** Far enough to stand for an open side of the window (mm). */
const FAR = 1e6

/** DF256: the facing's tool-centre window in the face frame (`facing-clip.ts`). */
export function facingWindow(
  clip: ClipAxes,
  machine: Machine,
  setup: Pick<PlanOperationInput['setup'], 'rotation' | 'placement'>,
  faceSize: readonly [number, number],
): FacingWindow {
  const size = setupSize(setup.rotation, [faceSize[0], faceSize[1]])
  const w = setupWindow(
    clip,
    {
      range: { x: machine.usableRange('x'), y: machine.usableRange('y') },
      travel: { x: machine.travel.x.canonical, y: machine.travel.y.canonical },
    },
    size,
    setup.placement,
  )
  return faceWindow(w, setup.rotation, [faceSize[0], faceSize[1]])
}

/** The window grown by `r` as a region (face frame); an open axis spans `FAR`. */
function windowRegion(w: FacingWindow, r: number): Region {
  const u = w.u ?? [-FAR, FAR]
  const v = w.v ?? [-FAR, FAR]
  const p: Vec2[] = [
    [u[0] - r, v[0] - r],
    [u[1] + r, v[0] - r],
    [u[1] + r, v[1] + r],
    [u[0] - r, v[1] + r],
  ]
  return { pieces: [{ outer: { elements: p.map((a, i) => line(a, p[(i + 1) % 4]!)) }, holes: [] }] }
}
