/**
 * DF987's oracle, independent of the rule's code: the rapid descents that end below the stock's
 * top (z 0) with the tool's edge less than 1 mm from the outside of the stock, at a spot where no
 * fed move has gone down as deep before. The tool is taken as a cylinder, beside the stock: one
 * that reaches over its edge is on a path the levels above cut, or in material (the travel
 * check's).
 */
import type { Toolpath, Vec3 } from '../model'

/** Distance from (x, y), outside the rectangle, to it; negative inside. */
function outside(x: number, y: number, size: readonly [number, number]): number {
  const dx = Math.max(-x, x - size[0])
  const dy = Math.max(-y, y - size[1])
  return dx <= 0 && dy <= 0 ? Math.max(dx, dy) : Math.hypot(Math.max(dx, 0), Math.max(dy, 0))
}

/** `size`: the stock's rectangle from the toolpath's origin; `R`: the tool's radius. */
export function rapidsBesideStock(
  tp: Toolpath,
  R: number,
  size: readonly [number, number],
): Vec3[] {
  const out: Vec3[] = []
  const fed: Vec3[] = []
  let at: Vec3 | undefined
  for (const m of tp.passes.flatMap((p) => p.moves)) {
    if (m.kind === 'drill') {
      at = [m.at[0], m.at[1], m.retract]
      continue
    }
    const [x, y, z] = m.to
    if (m.kind !== 'rapid') fed.push(m.to)
    else if (at !== undefined && z < at[2] && z < -1e-6) {
      const gap = outside(x, y, size) - R
      const gone = fed.some((f) => f[2] <= z + 1e-6 && Math.hypot(f[0] - x, f[1] - y) < 1e-3)
      if (gap > -0.05 && gap < 1 - 0.06 && !gone) out.push(m.to)
    }
    at = m.to
  }
  return out
}
