/**
 * RE7: the real edges of a chamfer and what is around them, for its toolpath: the finished part's
 * triangles near the edges in the face frame of the chamfer, the ones of offcuts and slugs apart.
 * Doc: docs/modes/edge-chamfers.md#the-tip-floor
 */
import { faceFrame, type Direction } from '../../geometry/face'
import { unapplyPlacement, type StockGeometry, type Vec2, type Vec3 } from '../../geometry/model'
import { isLoopChamfer, type OperationGeometry } from '../../geometry/model'
import type { LabelledPart, PartEdge } from '../../geometry/part-edges'
import { EdgeTopIndex } from '../../geometry/edge-top'
import { surfaceParts } from '../../geometry/surface-shape'
import { runShapes } from '../../geometry/run-bevels'
import { faceWaste } from '../../geometry/waste'
import type { ChamferEdges } from '../edge-reach'
import { maxOf, minOf } from '../../../shared/long-arrays'

/** A triangle is waste when this much inside its corners is (its share towards the middle). */
const INSIDE = 0.01
/** The mesh of the part's own bevel ends less than this outside its outline (mm); a slot is wider. */
const OWN_BEVEL = 0.1

/**
 * The edges `runs` with the triangles of `part` that a tool reaching `reach` mm from them can meet.
 * `stock`: the part's, not the setup's. `own`: the chamfer: where its bevel is wider than the slot
 * the evaluated part has it on the offcut too, which is whole when the tool comes.
 */
export function chamferEdges(
  runs: readonly PartEdge[],
  part: LabelledPart,
  operations: readonly OperationGeometry[],
  direction: Direction,
  stock: StockGeometry,
  reach: number,
  own?: string,
): ChamferEdges {
  const frame = faceFrame(direction, stock)
  const { positions, indices, triangleSurface, surfaces } = part
  const local = new Float64Array(positions.length)
  for (let i = 0; i < positions.length; i += 3)
    local.set(unapplyPlacement(frame, [positions[i]!, positions[i + 1]!, positions[i + 2]!]), i)
  const boxes = runs.map((r) => {
    const of = (k: 0 | 1) => r.points.map((p) => p[k])
    return [
      minOf(of(0)) - reach,
      minOf(of(1)) - reach,
      maxOf(of(0)) + reach,
      maxOf(of(1)) + reach,
    ] as const
  })
  const shapes = runShapes({ operations, stock })
  const names = surfaces.map(surfaceParts)
  const waste = faceWaste(operations, direction, stock)
  const faces = runs.map((r) => ({ gradient: shapes.face(r).gradient, element: r.element }))
  const rims = new EdgeTopIndex({ chains: runs.map((r) => r.points) })
  /** `p` lifted from the bevel to the face it is cut into. */
  const uncut = (p: Vec3): Vec3 => {
    const near = rims.place([p[0], p[1]])
    if (near === undefined) return p
    // the face is flat: its height from any place of its edge
    const q = runs[near.chain]!.points[0]!
    const [gx, gy] = faces[near.chain]!.gradient
    const z = q[2] + gx * (p[0] - q[0]) + gy * (p[1] - q[1])
    return [p[0], p[1], Math.max(p[2], z)]
  }
  // DF1168: a fillet's tool is lifted off the faces it breaks, the round itself and other edges'
  const byId = new Map(operations.map((o) => [o.id, o]))
  const self = own === undefined ? undefined : byId.get(own)
  const fillet = self?.kind === 'chamfer' && isLoopChamfer(self) && self.radius !== undefined
  const broken = [...new Set(runs.map((r) => r.face))]
  const bit = (face: string): number => 1 << (broken.indexOf(face) % 32)
  const all = runs.reduce((m, r) => m | bit(r.face), 0)
  const tagOf = surfaces.map((id, i) =>
    broken.includes(id) ? bit(id) : byId.get(names[i]!.owner)?.kind === 'chamfer' ? all : 0,
  )
  const tags: number[] = []
  const kept: number[] = []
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
    const { owner, role } = names[triangleSurface[t]!]!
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
    if (!isWaste) {
      kept.push(...a, ...b, ...c)
      tags.push(tagOf[triangleSurface[t]!]!)
    } else
      cut.push(
        ...(owner === own && waste?.covers(m, OWN_BEVEL) ? [a, b, c].map(uncut) : [a, b, c]).flat(),
      )
  }
  return {
    runs: runs.map((r) => r.points),
    faces,
    part: Float32Array.from(kept),
    waste: Float32Array.from(cut),
    ...(!fillet && runs.some((r) => r.beside !== undefined)
      ? { beside: runs.map((r) => r.beside ?? []) }
      : {}),
    ...(fillet ? { own: { of: Uint32Array.from(tags), runs: runs.map((r) => bit(r.face)) } } : {}),
  }
}
