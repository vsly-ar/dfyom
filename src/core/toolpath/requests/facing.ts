/**
 * A facing's request (the `rough` pass of a facing): rows over the face, or (WH-D) a region
 * pocket around the workholding. Doc: docs/modes/workholding.md#keep-out-in-toolpaths
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import type { Vec2 } from '../../geometry/model'
import type { DerivedPass, PassOfType } from '../../plan/passes/model'
import { facingRegion, keepOutRegion, regionFacingArea } from '../keep-out'
import type { GeneratorRequest } from '../request'
import type { FacingOperation } from '../model'
import { floorCutting, milling, single, type RequestContext } from './context'
import { floorOf, paramsOf } from './params'

/** Ramp angle of a facing cleared around workholding (degrees, as the pocket default). */
const FACING_RAMP_ANGLE = 3

export function facingRequest(
  ctx: RequestContext,
  pass: PassOfType<'rough'>,
  passes: readonly DerivedPass[],
): AppResult<GeneratorRequest> {
  const floor = floorOf(passes)
  return single(ctx, 'facing').andThen((face) => {
    // PW6: a floor pass: the facing stops its allowance above the face depth, then one more
    // level at the depth at the floor pass's feeds (its passes are `floor`)
    const lift = floor?.params.floorAllowance ?? 0
    const main = facingOf(
      ctx,
      pass,
      passes,
      floor === undefined ? face : { ...face, depth: face.depth - lift },
    )
    if (floor === undefined || main.isErr()) return main
    const top = Math.min(ctx.band.top ?? Infinity, -face.depth + lift)
    return main.andThen((r) =>
      floorCutting(floor, ctx.id).map((c): GeneratorRequest => {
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
                strategy: { ...i.strategy, floorPass: true },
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
  })
}

/** The facing's own request (its rough pass) over `operation`. */
function facingOf(
  ctx: RequestContext,
  pass: PassOfType<'rough'>,
  passes: readonly DerivedPass[],
  operation: FacingOperation,
): AppResult<GeneratorRequest> {
  const { input, region2d, stock, wcs, turned, tool, base, material, machine } = ctx
  return paramsOf(pass, 'facing', ctx.id).andThen((s) =>
    (Ok(operation) as AppResult<FacingOperation>).andThen((operation) =>
      milling(pass, passes, ctx.id).andThen((c): AppResult<GeneratorRequest> => {
        // WH-D: around the workholding, a facing clears its region as a pocket does
        // DF145: a region facing's is its region within the face grown by the overshoot
        const area =
          region2d === undefined || input.keepOut === undefined
            ? undefined
            : operation.region === undefined
              ? Ok(facingRegion(stock.length, stock.width, s.overshoot))
              : regionFacingArea(region2d, operation.region, stock, s.overshoot)
        if (area?.isErr()) return Err(area.unwrapErr())
        const kept =
          region2d === undefined || input.keepOut === undefined || area === undefined
            ? Ok(undefined)
            : keepOutRegion(region2d, area.unwrap(), input.keepOut, -operation.depth, wcs)
        if (kept.isErr()) return Err(kept.unwrapErr())
        const around = kept.unwrap()
        if (around !== undefined)
          return Ok({
            kind: 'regionPocket',
            ...turned,
            unmachined: around.unmachined,
            inputs: [
              {
                ...base,
                ...material,
                cutting: c,
                operation: { region: around.region, onZ: 0, depth: operation.depth },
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
              cutting: c,
              operation,
              strategy: {
                pattern: s.pattern,
                axis: s.axis,
                overshoot: s.overshoot,
                direction: s.direction,
              },
            },
          ],
        })
      }),
    ),
  )
}
