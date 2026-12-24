/**
 * The toolpath of a one-sided chamfer along a through Line (DF147 SL4): the edge chamfer's rings by
 * level (`edgeChamferPasses`, E4a / DF142: one ring when the cutting edge covers the width, else
 * levels from the wall out to the bevel), each cut as a Line along the wall on the kept side
 * (`wallPath`) at the ring's tip depth in one pass, entered from outside the stock at open ends
 * (the through Line's side entry) and by ramp-back at an inner end. Refused when the cone would
 * reach the slot's other wall.
 * Doc: docs/modes/engraved-patterns.md#one-sided-chamfer-along-a-line
 */
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import { contourHit, recessShift, type ChamferRecess } from '../geometry/chamfer-recess'
import type { ChamferWall } from '../geometry/wall-chamfer'
import { edgeChamferPasses } from './edge-chamfer'
import { aboveFloor, groovePath } from './groove-runs'
import type { LineOperation } from './line'
import type { ToolpathTool } from './model'
import { slotLevels, type SlotLimit } from './slot-levels'

/** What the wall chamfer's toolpath needs of its geometry (face frame). */
export interface WallChamferOperation {
  readonly id: string
  readonly onZ: number
  readonly width: number
  readonly angle: number
  readonly wall: ChamferWall
  /** DF709: the walls around the groove. */
  readonly recess?: ChamferRecess
}

/** One ring as a Line: its operation (one pass at `depth`). */
export interface WallChamferRing {
  readonly operation: LineOperation
  readonly depth: number
}

/**
 * The rings of `op` cut by `tool` (a chamfer mill) on a face `length` × `width`, outermost level
 * first, each from the wall out to the bevel; refused (`model.invariant`, rule `otherWall`)
 * when a ring's cone reaches past the slot's other wall at the face.
 */
export function wallChamferRings(
  op: WallChamferOperation,
  tool: ToolpathTool,
  face: { readonly length: number; readonly width: number },
  /** DF1338: the groove is still solid: what bounds each pass. */
  slot?: SlotLimit,
): AppResult<WallChamferRing[]> {
  const dt = tool.tipDiameter ?? 0
  const angle = tool.angle ?? op.angle
  const cone = { diameter: tool.diameter, tipDiameter: dt }
  // DF709: never cut a wall around the groove
  const hit = recessShift(op, cone) === undefined ? contourHit(op, cone) : undefined
  if (hit !== undefined)
    return fail('model.invariant', `${op.id}: the tool would cut the wall around the groove`, {
      where: 'wallChamferRings',
      issues: [
        {
          path: ['tool', 'diameter'],
          rule: 'recess',
          message: 'the tool would cut the recess wall',
          params: { coneReach: hit.reach, clearance: hit.clearance },
        },
      ],
    })
  const rings = edgeChamferPasses(op, cone)
  const levels = slot === undefined ? rings : slotLevels(rings, { ...cone, angle }, slot)
  const above = aboveFloor(op)
  if (above.isErr()) return Err(above.unwrapErr())
  const out: WallChamferRing[] = []
  for (const level of levels)
    for (const ring of level) {
      const path = groovePath(op, ring, tool, face)
      if (path.isErr()) return Err(path.unwrapErr())
      const elements = path.unwrap()
      if (elements === undefined) continue
      out.push({
        depth: ring.depth,
        operation: {
          kind: 'line',
          id: op.id,
          onZ: op.onZ,
          paths: [{ center: [0, 0], contour: { kind: 'path', path: { elements } } }],
          depth: { start: ring.depth, end: ring.depth },
          cutter: { kind: 'vBit', diameter: tool.diameter, angle, tipDiameter: dt },
          // open ends are entered from outside the stock (the through Line's side entry; a capped
          // end runs out only when square on the stock edge, `openLead` checks the lead is air)
          through: true,
        },
      })
    }
  return Ok(out)
}
