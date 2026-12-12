/**
 * A decorative pass's request (PW14, its own operation `<op>_<type>` in the machining view): the
 * surface it decorates (a blind pocket's floor, a facing's face) and the tool-centre area: the
 * floor inset by the tool radius, the floor's fillet and the boundary offset (a pocket: the tool
 * never touches a wall), a faced area inset by the contact radius at the max depth and the
 * boundary offset (the strokes stay off the stock's edges); workholding kept out as a facing's.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14 (PW15: the new patterns' keys)
 */
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import { pocketRegion } from '../../geometry/outline'
import type { Region } from '../../geometry/2d/model'
import type { DerivedPass, DecorType, PassOfType } from '../../plan/passes/model'
import { contactRadius } from '../decorative'
import { facingRegion, keepOutRegion, regionFacingArea } from '../keep-out'
import type { GeneratorRequest } from '../request'
import { faceAngleOf, faceVectorOf } from '../wcs'
import { cutting, WHERE, type RequestContext } from './context'

export function decorRequest(
  ctx: RequestContext,
  pass: PassOfType<DecorType>,
  _passes: readonly DerivedPass[],
): AppResult<GeneratorRequest> {
  const { input, region2d: port, stock, wcs, turned, tool, base } = ctx
  const op = ctx.targets[0]
  if (port === undefined || op === undefined || ctx.targets.length !== 1)
    return fail('internal.unexpected', 'a decorative pass needs its one target and the 2D port', {
      where: WHERE,
      data: { planOperationId: ctx.id },
    })
  const s = pass.params as PassOfType<DecorType>['params'] & { readonly boundaryOffset?: number }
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
  } else
    return fail('internal.unexpected', `a decorative pass on a ${op.kind}`, {
      where: WHERE,
      data: { planOperationId: ctx.id },
    })
  if (material.isErr()) return Err(material.unwrapErr())
  // WH-D: around workholding, the area keeps out of the clamps as a facing's does
  const kept =
    input.keepOut === undefined
      ? Ok(undefined)
      : keepOutRegion(port, material.unwrap(), input.keepOut, surface - s.depthMax, wcs)
  if (kept.isErr()) return Err(kept.unwrapErr())
  const area = port.offset(kept.unwrap()?.region ?? material.unwrap(), inset)
  if (area.isErr()) return Err(area.unwrapErr())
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
      inputs: [
        {
          ...base,
          cutting: { spindleSpeed: c.spindleSpeed, feedRate: c.feedRate, plungeRate: c.plungeRate },
          operation: { id: op.id, surface, area: area.unwrap() },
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
            seed: s.seed,
          },
        },
      ],
    }),
  )
}
