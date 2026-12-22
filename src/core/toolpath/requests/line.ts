/**
 * An `engrave` pass's request (a Line, engraved-patterns.md E1) and a `mark` pass's (a witness
 * mark, alignment.md S14).
 */
import { fail, type AppResult } from '../../../shared/result'
import type { PassOfType } from '../../plan/passes/model'
import { defaultCornerRadius } from '../corner-rounding'
import { regionContains } from '../../geometry/2d/measure'
import { signedArea } from '../../geometry/2d/model'
import { profileChain, profileOutlines, type ProfileGeometry } from '../../geometry/outline'
import { isCutter } from '../line'
import type { GeneratorRequest, SingleRequest } from '../request'
import { SPF, WHERE, cutting, single, type RequestContext } from './context'
import { regionProfileOperation } from './profile'

export function lineRequest(
  ctx: RequestContext,
  pass: PassOfType<'engrave'>,
): AppResult<GeneratorRequest> {
  const { turned, tool, base, material, id } = ctx
  const s = pass.params
  // DF1198 LC4: held by tabs it is cut as the profile along its loops
  if (ctx.targets[0]?.kind === 'profile') return tabbedRequest(ctx, pass)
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

/**
 * A tabbed through Line (engraved-patterns.md § LC-3): the general profile generator `on` each of
 * its loops with a slot as wide as the tool (`targetGeometry`), one after the other, those inside
 * others first. The slot takes no finishing pass and no stepover: the tool stays on the line.
 */
function tabbedRequest(
  ctx: RequestContext,
  pass: PassOfType<'engrave'>,
): AppResult<GeneratorRequest> {
  const { turned, tool, base, material, id, stock } = ctx
  const s = pass.params
  return single(ctx, 'profile').andThen((op) =>
    cutting(pass.feeds, [...SPF, 'stepdown'], id).map((c): GeneratorRequest => {
      const parts = insideFirst(profileOutlines(op)).map((outline): SingleRequest => ({
        kind: 'regionProfile',
        ...turned,
        inputs: [
          {
            ...base,
            ...material,
            cutting: {
              spindleSpeed: c.spindleSpeed,
              feedRate: c.feedRate,
              plungeRate: c.plungeRate,
              stepdown: c.stepdown,
              stepover: tool.diameter / 2,
            },
            operation: regionProfileOperation(outline, stock),
            strategy: {
              entry: s.entry,
              rampAngle: s.rampAngle,
              breakthrough: s.breakthrough ?? 0,
              finishAllowance: 0,
              finishStepdown: tool.fluteLength,
              // the profile's defaults, so the two cut alike
              direction: 'climb',
              cornerRadius: defaultCornerRadius(tool.diameter),
              leadRadius: tool.diameter / 2,
            },
          },
        ],
      }))
      return parts.length === 1
        ? parts[0]!
        : { kind: 'group', parts, operationIds: parts.map(() => op.id) }
    }),
  )
}

/** Loops inside others first, else in their order: a loop's area is over that of any inside it. */
function insideFirst<T extends ProfileGeometry>(outlines: readonly T[]): T[] {
  const area = (o: T) => Math.abs(signedArea(profileChain(o).chain))
  const inside = (a: T, b: T): boolean => {
    const p = profileChain(a).chain.elements[0]?.a
    const outer = profileChain(b).chain
    return p !== undefined && regionContains({ pieces: [{ outer, holes: [] }] }, p)
  }
  // each outline after those inside it
  const out: T[] = []
  const left = [...outlines]
  while (left.length > 0) {
    const i = left.findIndex((o) => !left.some((q) => q !== o && area(q) < area(o) && inside(q, o)))
    out.push(...left.splice(Math.max(0, i), 1))
  }
  return out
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
