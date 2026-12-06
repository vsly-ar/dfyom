/**
 * A facing's request (the `rough` pass of a facing): rows over the face, or (WH-D) a region
 * pocket around the workholding. Doc: docs/modes/workholding.md#keep-out-in-toolpaths
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import type { Vec2 } from '../../geometry/model'
import type { DerivedPass, PassOfType } from '../../plan/passes/model'
import { facingRegion, keepOutRegion, regionFacingArea } from '../keep-out'
import type { GeneratorRequest } from '../request'
import { milling, single, type RequestContext } from './context'
import { paramsOf } from './params'

/** Ramp angle of a facing cleared around workholding (degrees, as the pocket default). */
const FACING_RAMP_ANGLE = 3

export function facingRequest(
  ctx: RequestContext,
  pass: PassOfType<'rough'>,
  passes: readonly DerivedPass[],
): AppResult<GeneratorRequest> {
  const { input, region2d, stock, wcs, turned, tool, base, material, machine } = ctx
  return paramsOf(pass, 'facing', ctx.id).andThen((s) =>
    single(ctx, 'facing').andThen((operation) =>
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
