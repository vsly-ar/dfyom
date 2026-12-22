/**
 * How far a chamfer mill cuts too deep along a bevel on a sloped face (hardening DF1129, DF725). The
 * tool stands upright and is only moved down with the edge's height, so on a side that climbs, and on
 * the uphill side, its cone goes into the bevel and the face beside the place it cuts. Until the
 * toolpath keeps off the part (DF725) a bevel cut too deep by more than `OVERCUT_LIMIT` is refused.
 * Doc: docs/modes/edge-chamfers.md#a-bevel-on-a-slope-df1129
 *
 * Pure, headless; the fit rule (`slope`, tool-fit.ts) and the generator (edge-chamfer.ts) read it.
 */
import {
  bevelLevels,
  flankPositions,
  levelDepths,
  recessShift,
  type Cone,
  type FilletRay,
  type RecessedBevel,
  type ToolStand,
} from './chamfer-recess'
import { FILLET_LIFT, KEY_BUCKET, partPoints, pointKey, type PartPoint } from './fillet-tool'

/**
 * The most a chamfer mill may cut below the designed part (mm): what a fillet's tool may be off the
 * round by (`FILLET_LIFT`), so both kinds of edge break are judged alike.
 */
export const OVERCUT_LIMIT = FILLET_LIFT

const known = new WeakMap<readonly FilletRay[], Map<string, number>>()

/**
 * The deepest a chamfer mill cuts below the designed part along a bevel on a sloped face (mm), its
 * point `tipOffset` below the bevel; 0 on an edge without a sloped face.
 */
export function bevelOvercut(op: RecessedBevel, tool: Cone, tipOffset = 0): number {
  const rays = op.recess?.slope
  if (rays === undefined) return 0
  const key = [op.width, op.angle, tool.diameter, tool.tipDiameter, tool.angle, tipOffset].join()
  let made = known.get(rays)
  if (made === undefined) known.set(rays, (made = new Map()))
  const before = made.get(key)
  if (before !== undefined) return before
  const t = Math.tan((op.angle * Math.PI) / 360)
  const points = partPoints(
    rays,
    { width: op.width, height: (edge, x) => edge - (op.width - x) / t, name: `bevel${op.angle}` },
    Math.ceil(op.width + tool.diameter),
  )
  let worst = 0
  for (const stand of standsOf(op, tool, tipOffset, t))
    worst = Math.max(worst, overcutAt(rays, points, op.width / t, tool, op.angle, stand))
  made.set(key, worst)
  return worst
}

/** Where the tool stands: the deepest ring, and in levels the highest one on the bevel too. */
function standsOf(op: RecessedBevel, tool: Cone, tipOffset: number, t: number): ToolStand[] {
  const tip = (tool.tipDiameter ?? 0) / 2
  const at = (depth: number): ToolStand => ({ offset: tip - (op.width - depth * t), depth })
  // DF429: the ring a wall moves into the air goes deeper as well
  const one = bevelLevels(op, tool) === 1
  const drop = Math.max(tipOffset, one ? (recessShift(op, tool) ?? 0) / t : 0)
  const deepest = at(op.width / t + drop)
  if (one) return [deepest]
  const top =
    flankPositions(op, tool, tipOffset)?.depths.at(-1) ??
    levelDepths(op, tool)?.find((l) => l.bevel)?.depth
  return top === undefined ? [deepest] : [deepest, at(top)]
}

/** The deepest the cone at one stand goes into the part, along the whole edge (mm). */
function overcutAt(
  rays: readonly FilletRay[],
  points: ReadonlyMap<number, readonly PartPoint[]>,
  deep: number,
  tool: Cone,
  angle: number,
  { offset, depth }: ToolStand,
): number {
  const R = tool.diameter / 2
  const tip = (tool.tipDiameter ?? 0) / 2
  const t = Math.tan(((tool.angle ?? angle) * Math.PI) / 360)
  let worst = 0
  // every other place does: they are 0.25 mm apart
  for (let i = 0; i < rays.length; i += 2) {
    const r = rays[i]!
    // the axis stands beside another place of the edge, or the ramp has left the material
    if (r.room < offset || r.up >= deep) continue
    const x = r.at[0] - r.into[0] * offset
    const y = r.at[1] - r.into[1] * offset
    const z = r.edge - depth
    for (let a = Math.floor((x - R) / KEY_BUCKET); a <= Math.floor((x + R) / KEY_BUCKET); a++)
      for (let b = Math.floor((y - R) / KEY_BUCKET); b <= Math.floor((y + R) / KEY_BUCKET); b++)
        for (const p of points.get(pointKey(a, b)) ?? []) {
          const d = Math.hypot(p[0] - x, p[1] - y)
          if (d < R) worst = Math.max(worst, p[2] - z - Math.max(0, d - tip) / t)
        }
  }
  return worst
}
