/**
 * An `engrave` pass's request (a Line, engraved-patterns.md E1) and a `mark` pass's (a witness
 * mark, alignment.md S14).
 */
import { fail, type AppResult } from '../../../shared/result'
import type { PassOfType } from '../../plan/passes/model'
import { isCutter } from '../line'
import type { GeneratorRequest } from '../request'
import { SPF, WHERE, cutting, single, type RequestContext } from './context'

export function lineRequest(
  ctx: RequestContext,
  pass: PassOfType<'engrave'>,
): AppResult<GeneratorRequest> {
  const { turned, tool, base, material, id } = ctx
  const s = pass.params
  // a Line: never grouped; its grooves in the face frame
  return single(ctx, 'line').andThen((operation) =>
    cutting(pass.feeds, [...SPF, 'stepdown'], id).map((c): GeneratorRequest => ({
      kind: 'line',
      ...turned,
      inputs: [
        {
          ...base,
          // a recut Line starts on its as-cut groove's floor (DF135 C4 follow-up) when the
          // plan's tool is the Line's cutter: the run cut the groove with it
          ...(isCutter(tool, operation.cutter) ? material : {}),
          cutting: {
            spindleSpeed: c.spindleSpeed,
            feedRate: c.feedRate,
            plungeRate: c.plungeRate,
            stepdown: c.stepdown,
          },
          // DF147 SL3: a through Line goes `breakthrough` below the opposite face
          operation: throughLine(operation, s.breakthrough),
          strategy: { entry: s.entry, rampAngle: s.rampAngle },
        },
      ],
    })),
  )
}

/** A through Line's depth plus `breakthrough` (DF147 SL3); any other Line unchanged. */
function throughLine<T extends { readonly through?: true; readonly depth: object }>(
  op: T,
  breakthrough: number | undefined,
): T {
  if (op.through !== true || !('start' in op.depth)) return op
  const d = op.depth as { start: number; end: number }
  const b = breakthrough ?? 0
  return { ...op, depth: { start: d.start + b, end: d.end + b } }
}

export function markRequest(
  ctx: RequestContext,
  pass: PassOfType<'mark'>,
): AppResult<GeneratorRequest> {
  const { input, turned, base, id } = ctx
  const aid = input.aid
  if (aid?.kind !== 'mark')
    return fail('internal.unexpected', 'a mark pass without a witness mark', {
      where: WHERE,
      data: { planOperationId: id },
    })
  return cutting(pass.feeds, SPF, id).map((c): GeneratorRequest => ({
    kind: 'mark',
    ...turned,
    inputs: [
      {
        ...base,
        cutting: { spindleSpeed: c.spindleSpeed, feedRate: c.feedRate, plungeRate: c.plungeRate },
        operation: { id, from: aid.from, to: aid.to, depth: aid.depth },
        strategy: {},
      },
    ],
  }))
}
