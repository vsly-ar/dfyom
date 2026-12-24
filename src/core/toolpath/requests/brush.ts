/**
 * A brushed finish's request: the finished area, where the brush's centre may go (clear of walls
 * and workholding by its radius and the reach of its bent bristles, the run-outs beside the part
 * included) and the resolved params.
 * Doc: docs/modes/surface-finish.md#brushed
 */
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import type { Region } from '../../geometry/2d/model'
import type { DerivedPass, PassOfType } from '../../plan/passes/model'
import { BESIDE, bristleReach, runOutRoom, type BrushWork } from '../brush'
import { facingRegion, keepOutRegion, regionFacingArea, type Unmachined } from '../keep-out'
import type { GeneratorRequest } from '../request'
import { cutting, WHERE, type RequestContext } from './context'

export function brushRequest(
  ctx: RequestContext,
  pass: PassOfType<'brush'>,
  _passes: readonly DerivedPass[],
): AppResult<GeneratorRequest> {
  const { input, region2d: port, stock, wcs, turned, tool, base } = ctx
  const op = ctx.targets[0]
  if (port === undefined || op?.kind !== 'surfaceFinish' || ctx.targets.length !== 1)
    return fail('internal.unexpected', 'a brush pass needs its one finish and the 2D port', {
      where: WHERE,
      data: { planOperationId: ctx.id },
    })
  const s = pass.params
  const surface = op.onZ
  const reach = bristleReach(s.depthMax, tool.fluteLength)
  // what stands beside the brush: its radius and its bent bristles
  const clear = tool.diameter / 2 + reach
  const room = runOutRoom(tool.diameter / 2, reach)
  // the whole band the brush may stand in, and where its centre may be in it
  const around = room + clear + 1
  const drawn = op.shape ?? op.floor?.shape
  const finished =
    drawn === undefined
      ? Ok(facingRegion(stock.length, stock.width, 0))
      : regionFacingArea(port, drawn, stock, 0)
  if (finished.isErr()) return Err(finished.unwrapErr())
  let free: Region | undefined
  if (op.floor !== undefined) {
    const inside = regionFacingArea(port, op.floor.shape, stock, around).andThen((r) =>
      port.offset(r, clear + op.floor!.radius),
    )
    if (inside.isErr()) return Err(inside.unwrapErr())
    free = inside.unwrap()
  }
  let unmachined: readonly Unmachined[] = []
  if (input.keepOut !== undefined) {
    // the free tips hang below the face beside the part, `BESIDE` lower still for uneven ones
    const deepest = surface - s.depthMax - BESIDE
    const band = keepOutRegion(
      port,
      facingRegion(stock.length, stock.width, around),
      input.keepOut,
      deepest,
      wcs,
    )
    if (band.isErr()) return Err(band.unwrapErr())
    const kept = band.unwrap()
    if (kept !== undefined) {
      const inset = port.offset(kept.region, clear)
      const both = free === undefined ? inset : inset.andThen((r) => port.intersect(r, free!))
      if (both.isErr()) return Err(both.unwrapErr())
      free = both.unwrap()
      // what stays bare of the finished area itself
      const bare = keepOutRegion(port, finished.unwrap(), input.keepOut, deepest, wcs)
      if (bare.isErr()) return Err(bare.unwrapErr())
      unmachined = bare.unwrap()?.unmachined ?? []
    }
  }
  const area = free === undefined ? finished : port.intersect(finished.unwrap(), free)
  if (area.isErr()) return Err(area.unwrapErr())
  const brush: BrushWork = {
    stock: [stock.length, stock.width],
    ...(free === undefined ? {} : { free }),
  }
  return cutting(pass.feeds, ['spindleSpeed', 'feedRate', 'plungeRate'], ctx.id).map(
    (c): GeneratorRequest => ({
      kind: 'decor',
      ...turned,
      ...(unmachined.length === 0 ? {} : { unmachined }),
      inputs: [
        {
          ...base,
          cutting: { spindleSpeed: c.spindleSpeed, feedRate: c.feedRate, plungeRate: c.plungeRate },
          operation: {
            id: op.id,
            surface,
            area: area.unwrap(),
            brush,
            ...(input.keepOut === undefined ? {} : { clamped: true as const }),
          },
          strategy: {
            pattern: 'brush',
            depthMax: s.depthMax,
            depthMin: 1,
            pitch: s.pitch,
            // the design's angle, in the face frame already
            angle: s.angle,
            ...(s.bothWays === undefined ? {} : { bothWays: s.bothWays }),
            ...(s.strip === undefined ? {} : { strip: s.strip }),
            seed: 0,
          },
        },
      ],
    }),
  )
}
