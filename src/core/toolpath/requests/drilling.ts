/**
 * A `drill` pass's request: one input per hole of its targets (a registration hole's too), in
 * nearest-neighbour order from the setup's work zero. Doc: docs/modes/plan-v0.1.md
 */
import type { AppResult } from '../../../shared/result'
import type { PassOfType } from '../../plan/passes/model'
import type { DrillingInput, DrillingOperation, DrillingStrategy } from '../model'
import type { GeneratorRequest } from '../request'
import { toWcs } from '../wcs'
import { SPF, cutting, holeBand, nearestNeighbourOrder, type RequestContext } from './context'

export function drillingRequest(
  ctx: RequestContext,
  pass: PassOfType<'drill'>,
): AppResult<GeneratorRequest> {
  const { input, wcs, turned, base } = ctx
  const s = pass.params
  // PW6: the peck schedule (each peck shorter by the decrement, down to the least peck)
  const schedule =
    s.peckDecrement === undefined
      ? {}
      : { peckDecrement: s.peckDecrement, minPeck: s.minPeck ?? s.peckDepth }
  const strategy: DrillingStrategy =
    s.cycle === 'simple'
      ? { cycle: 'simple', breakthrough: s.breakthrough }
      : s.cycle === 'peck'
        ? { cycle: 'peck', breakthrough: s.breakthrough, peckDepth: s.peckDepth, ...schedule }
        : s.cycle === 'chipBreak'
          ? {
              cycle: 'chipBreak',
              breakthrough: s.breakthrough,
              peckDepth: s.peckDepth,
              chipBreakBack: s.chipBreakBack,
              ...schedule,
            }
          : {
              cycle: 'helix',
              breakthrough: s.breakthrough,
              helixPitch: s.helixPitch,
              rampAngle: s.rampAngle,
              direction: s.direction,
            }
  const holes = ctx.targets.filter((o): o is DrillingOperation => o.kind === 'drilling')
  // visiting order from the work zero of the setup's WCS (moved with the setup's zero)
  const visits = nearestNeighbourOrder(
    holes.map((operation) => ({
      operation,
      center: wcs === undefined ? operation.center : toWcs(operation.center, wcs),
    })),
  )
  return cutting(pass.feeds, SPF, ctx.id).map((c) => ({
    kind: 'drilling',
    ...turned,
    inputs: visits.map(({ operation }): DrillingInput => ({
      ...base,
      // a hole below material earlier cuts cleared starts on the material (DF61 follow-up)
      ...holeBand(input.materials?.get(operation.id)),
      cutting: { spindleSpeed: c.spindleSpeed, feedRate: c.feedRate, plungeRate: c.plungeRate },
      operation,
      strategy,
    })),
  }))
}
