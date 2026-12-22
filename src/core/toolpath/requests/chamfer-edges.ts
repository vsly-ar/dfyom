/**
 * RE7: the real edges of a chamfer and what is around them, for its toolpath: the finished part's
 * triangles near the edges in the face frame of the chamfer, the ones of offcuts and slugs apart.
 * Doc: docs/modes/edge-chamfers.md#the-tip-floor
 */
import { faceFrame, type Direction } from '../../geometry/face'
import { unapplyPlacement, type StockGeometry, type Vec2, type Vec3 } from '../../geometry/model'
import type { OperationGeometry } from '../../geometry/model'
import type { LabelledPart, PartEdge } from '../../geometry/part-edges'
import { surfaceParts } from '../../geometry/surface-shape'
import { faceWaste } from '../../geometry/waste'
import type { ChamferEdges } from '../edge-reach'

/** A triangle is waste when this much inside its corners is (its share towards the middle). */
const INSIDE = 0.01

/**
 * The edges `runs` with the triangles of `part` that a tool reaching `reach` mm from them can meet.
 * `stock`: the part's, not the setup's.
 */
export function chamferEdges(
  runs: readonly PartEdge[],
  part: LabelledPart,
  operations: readonly OperationGeometry[],
  direction: Direction,
  stock: StockGeometry,
  reach: number,
): ChamferEdges {
  const frame = faceFrame(direction, stock)
  const { positions, indices, triangleSurface, surfaces } = part
  const local = new Float64Array(positions.length)
  for (let i = 0; i < positions.length; i += 3)
    local.set(unapplyPlacement(frame, [positions[i]!, positions[i + 1]!, positions[i + 2]!]), i)
  const boxes = runs.map((r) => {
    const of = (k: 0 | 1) => r.points.map((p) => p[k])
    return [
      Math.min(...of(0)) - reach,
      Math.min(...of(1)) - reach,
      Math.max(...of(0)) + reach,
      Math.max(...of(1)) + reach,
    ] as const
  })
  const roles = surfaces.map((id) => surfaceParts(id).role)
  const waste = faceWaste(operations, direction, stock)
  const own: number[] = []
  const cut: number[] = []
  for (let t = 0; 3 * t < indices.length; t++) {
    const at = (k: number): Vec3 => {
      const i = 3 * indices[3 * t + k]!
      return [local[i]!, local[i + 1]!, local[i + 2]!]
    }
    const [a, b, c] = [at(0), at(1), at(2)]
    const [x0, x1] = [Math.min(a[0], b[0], c[0]), Math.max(a[0], b[0], c[0])]
    const [y0, y1] = [Math.min(a[1], b[1], c[1]), Math.max(a[1], b[1], c[1])]
    if (!boxes.some((r) => x1 >= r[0] && x0 <= r[2] && y1 >= r[1] && y0 <= r[3])) continue
    const role = roles[triangleSurface[t]!]!
    const m: Vec2 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3]
    // tabs and a skin hold the part: they are cut last
    const holds = role === 'skin' || /^tab\[\d+\]\./.test(role)
    const isWaste =
      role === 'offcut' ||
      (!holds &&
        waste !== undefined &&
        [m, a, b, c].every((p) =>
          waste.covers([p[0] + (m[0] - p[0]) * INSIDE, p[1] + (m[1] - p[1]) * INSIDE], 0),
        ))
    ;(isWaste ? cut : own).push(...a, ...b, ...c)
  }
  return {
    runs: runs.map((r) => r.points),
    part: Float32Array.from(own),
    waste: Float32Array.from(cut),
  }
}
