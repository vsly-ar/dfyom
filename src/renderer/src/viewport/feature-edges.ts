/**
 * The feature edges of a mesh, as segments (6 floats each): what three's `EdgesGeometry` gives,
 * value for value and in its order, from the indexed mesh. three writes and compares two strings
 * for every edge of every triangle, 150 ms for a plan with 41 copies (DF1501); here each vertex
 * gets one number. Pure.
 * Doc: docs/conventions/ui.md#selecting-in-a-large-plan-df1501
 */
import type { ViewportMesh } from './mesh'

/** Vertices that agree to this many steps per mm are one, as in three. */
const PRECISION = 1e4

/** Per vertex the number of the first vertex at the same place. */
function places(p: ArrayLike<number>): Uint32Array {
  const n = Math.floor(p.length / 3)
  const out = new Uint32Array(n)
  const r = new Float64Array(3 * n)
  // (+ 0: no −0)
  for (let i = 0; i < 3 * n; i++) r[i] = Math.round(p[i]! * PRECISION) + 0
  let size = 16
  while (size < 2 * n) size *= 2
  // open addressing; 0: free, else the vertex + 1
  const table = new Uint32Array(size)
  for (let v = 0; v < n; v++) {
    const x = r[3 * v]!
    const y = r[3 * v + 1]!
    const z = r[3 * v + 2]!
    let h = Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791)
    h = (h ^ (h >>> 15)) & (size - 1)
    for (;;) {
      const at = table[h]!
      if (at === 0) {
        table[h] = v + 1
        out[v] = v
        break
      }
      const o = 3 * (at - 1)
      if (r[o] === x && r[o + 1] === y && r[o + 2] === z) {
        out[v] = at - 1
        break
      }
      h = (h + 1) & (size - 1)
    }
  }
  return out
}

const placesOf = new WeakMap<ViewportMesh, Uint32Array>()

/**
 * The edges where the faces beside them turn by at least `creaseDeg`, and the open ones; with
 * `keep` of the triangles of those surfaces (their index in `mesh.surfaces`) alone.
 */
export function creaseEdges(
  mesh: ViewportMesh,
  creaseDeg: number,
  keep?: ReadonlySet<number>,
): Float32Array {
  const { positions: p, indices, triangleSurface } = mesh
  let place = placesOf.get(mesh)
  if (place === undefined) placesOf.set(mesh, (place = places(p)))
  const vertices = place.length
  const limit = Math.cos((Math.PI / 180) * creaseDeg)
  const out: number[] = []
  const push = (v: number, w: number) =>
    out.push(p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!, p[3 * w]!, p[3 * w + 1]!, p[3 * w + 2]!)
  /** Directed edge → its slot below; a slot is used up (`from` −1) once its other side came. */
  const slots = new Map<number, number>()
  const from: number[] = []
  const to: number[] = []
  const normals: number[] = []
  const n = Math.floor(indices.length / 3)
  const v = [0, 0, 0]
  for (let t = 0; t < n; t++) {
    if (keep !== undefined && !keep.has(triangleSurface[t]!)) continue
    for (let k = 0; k < 3; k++) v[k] = indices[3 * t + k]!
    const a = 3 * v[0]!
    const b = 3 * v[1]!
    const c = 3 * v[2]!
    const h = [place[v[0]!]!, place[v[1]!]!, place[v[2]!]!]
    if (h[0] === h[1] || h[1] === h[2] || h[2] === h[0]) continue
    const ux = p[c]! - p[b]!
    const uy = p[c + 1]! - p[b + 1]!
    const uz = p[c + 2]! - p[b + 2]!
    const wx = p[a]! - p[b]!
    const wy = p[a + 1]! - p[b + 1]!
    const wz = p[a + 2]! - p[b + 2]!
    let nx = uy * wz - uz * wy
    let ny = uz * wx - ux * wz
    let nz = ux * wy - uy * wx
    const len = nx * nx + ny * ny + nz * nz
    const s = len > 0 ? 1 / Math.sqrt(len) : 0
    nx *= s
    ny *= s
    nz *= s
    for (let k = 0; k < 3; k++) {
      const next = (k + 1) % 3
      const other = slots.get(h[next]! * vertices + h[k]!)
      if (other !== undefined && from[other]! >= 0) {
        const o = 3 * other
        if (nx * normals[o]! + ny * normals[o + 1]! + nz * normals[o + 2]! <= limit)
          push(v[k]!, v[next]!)
        from[other] = -1
        continue
      }
      const key = h[k]! * vertices + h[next]!
      if (slots.has(key)) continue
      slots.set(key, from.length)
      from.push(v[k]!)
      to.push(v[next]!)
      normals.push(nx, ny, nz)
    }
  }
  for (let i = 0; i < from.length; i++) if (from[i]! >= 0) push(from[i]!, to[i]!)
  return Float32Array.from(out)
}
