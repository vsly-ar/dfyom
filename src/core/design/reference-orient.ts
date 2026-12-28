/**
 * Orientation of an imported STEP body or STL (v0.6 IM7, DF1615): as in the file, "lay flat" (the largest flat
 * B-rep face down unless another leaves clearly more walls vertical; a face parallel to the
 * file's XY plane keeps the file's Z up) or one of the six axis
 * directions up, then a Z turn in 90° steps. Pure: the
 * result is the reference's `rotation` (deg; x, then y, then z about the part axes, as
 * `rotationMatrix`). Doc: docs/modes/import.md#bodies-parts-and-orientation
 */

export const ORIENTATIONS = ['file', 'layFlat', '+x', '-x', '+y', '-y', '+z', '-z'] as const
export type Orientation = (typeof ORIENTATIONS)[number]
export const Z_TURNS = [0, 90, 180, 270] as const
export type ZTurn = (typeof Z_TURNS)[number]

type Vec = readonly [number, number, number]
export interface Degrees {
  readonly x: number
  readonly y: number
  readonly z: number
}

/** The body direction an axis choice turns up (+Z of the part). */
const UP: Readonly<Record<Exclude<Orientation, 'file' | 'layFlat'>, Vec>> = {
  '+x': [1, 0, 0],
  '-x': [-1, 0, 0],
  '+y': [0, 1, 0],
  '-y': [0, -1, 0],
  '+z': [0, 0, 1],
  '-z': [0, 0, -1],
}

export interface FlatFace {
  /** Outward unit normal in the file's frame. */
  readonly normal: Vec
  /** mm². */
  readonly area: number
}

const NORMAL_TOLERANCE = 1e-3

/**
 * The flat faces of a mesh: B-rep faces (`faces`: first, last triangle per face) whose triangles
 * share one normal, grouped by plane (a face split in several B-rep faces counts once).
 */
export function flatFaces(
  positions: Float32Array,
  indices: Uint32Array,
  faces: Uint32Array,
): FlatFace[] {
  const planes = new Map<string, { normal: Vec; area: number }>()
  for (let f = 0; f + 1 < faces.length; f += 2) {
    const first = faces[f]!
    const last = faces[f + 1]!
    let nx = 0
    let ny = 0
    let nz = 0
    let area = 0
    const units: Vec[] = []
    let offset = 0
    for (let t = first; t <= last && 3 * t + 2 < indices.length; t++) {
      const a = 3 * indices[3 * t]!
      const b = 3 * indices[3 * t + 1]!
      const c = 3 * indices[3 * t + 2]!
      const ux = positions[b]! - positions[a]!
      const uy = positions[b + 1]! - positions[a + 1]!
      const uz = positions[b + 2]! - positions[a + 2]!
      const vx = positions[c]! - positions[a]!
      const vy = positions[c + 1]! - positions[a + 1]!
      const vz = positions[c + 2]! - positions[a + 2]!
      const cx = uy * vz - uz * vy
      const cy = uz * vx - ux * vz
      const cz = ux * vy - uy * vx
      const len = Math.hypot(cx, cy, cz)
      if (len === 0) continue
      units.push([cx / len, cy / len, cz / len])
      nx += cx
      ny += cy
      nz += cz
      area += len / 2
      offset = positions[a]! * cx + positions[a + 1]! * cy + positions[a + 2]! * cz
      offset /= len
    }
    const len = Math.hypot(nx, ny, nz)
    if (area === 0 || len === 0) continue
    const n: Vec = [nx / len, ny / len, nz / len]
    if (units.some((u) => 1 - (u[0] * n[0] + u[1] * n[1] + u[2] * n[2]) > NORMAL_TOLERANCE))
      continue
    const key = [...n, offset].map((v, i) => (i < 3 ? v.toFixed(3) : v.toFixed(2))).join(',')
    const p = planes.get(key)
    if (p === undefined) planes.set(key, { normal: n, area })
    else p.area += area
  }
  return [...planes.values()]
}

/** `a` before `b`: larger, or as large and pointing more down in the file. */
const larger = (a: FlatFace, b: FlatFace) =>
  a.area > b.area * (1 + 1e-6) || (a.area >= b.area * (1 - 1e-6) && a.normal[2] < b.normal[2])

/** The largest flat face; ties go to the one pointing most down. Undefined without one. */
export function largestFlatFace(
  positions: Float32Array,
  indices: Uint32Array,
  faces: Uint32Array,
): FlatFace | undefined {
  return flatFaces(positions, indices, faces).reduce<FlatFace | undefined>(
    (m, p) => (m === undefined || larger(p, m) ? p : m),
    undefined,
  )
}

/** Candidates for lay flat: the largest flat faces. */
const LAY_FLAT_CANDIDATES = 16
const PRISMATIC = 1e-3
/**
 * How much more of the surface (fraction) must be vertical or flat for a smaller face to win: a
 * divider with bevelled ends still lies on its side (the bevels are a few % of it), a corner block
 * stands on its triangle (its sloped side is half of it).
 */
const LAY_FLAT_GAIN = 0.1

/**
 * The face "lay flat" puts down: the largest flat face (ties: the one pointing down in the file),
 * unless another leaves at least `LAY_FLAT_GAIN` more of the surface vertical or flat (2.5D: a
 * wedge lies on its triangle, not on its slope).
 */
export function layFlatFace(
  positions: Float32Array,
  indices: Uint32Array,
  faces: Uint32Array,
): FlatFace | undefined {
  const candidates = flatFaces(positions, indices, faces)
    .sort((a, b) => (larger(a, b) ? -1 : larger(b, a) ? 1 : 0))
    .slice(0, LAY_FLAT_CANDIDATES)
  if (candidates.length === 0) return undefined
  // the triangles' unit normals and areas, once
  const n = indices.length / 3
  const tri = new Float64Array(4 * n)
  let total = 0
  for (let t = 0; t < n; t++) {
    const a = 3 * indices[3 * t]!
    const b = 3 * indices[3 * t + 1]!
    const c = 3 * indices[3 * t + 2]!
    const ux = positions[b]! - positions[a]!
    const uy = positions[b + 1]! - positions[a + 1]!
    const uz = positions[b + 2]! - positions[a + 2]!
    const vx = positions[c]! - positions[a]!
    const vy = positions[c + 1]! - positions[a + 1]!
    const vz = positions[c + 2]! - positions[a + 2]!
    const cx = uy * vz - uz * vy
    const cy = uz * vx - ux * vz
    const cz = ux * vy - uy * vx
    const len = Math.hypot(cx, cy, cz)
    if (len === 0) continue
    tri.set([cx / len, cy / len, cz / len, len / 2], 4 * t)
    total += len / 2
  }
  const score = (f: FlatFace) => {
    let ok = 0
    for (let t = 0; t < n; t++) {
      const d = Math.abs(
        tri[4 * t]! * f.normal[0] + tri[4 * t + 1]! * f.normal[1] + tri[4 * t + 2]! * f.normal[2],
      )
      if (d < PRISMATIC || d > 1 - PRISMATIC) ok += tri[4 * t + 3]!
    }
    return total === 0 ? 0 : ok / total
  }
  let best = candidates[0]!
  let bestScore = score(best)
  for (const c of candidates.slice(1)) {
    const s = score(c)
    if (s > bestScore + LAY_FLAT_GAIN) [best, bestScore] = [c, s]
  }
  return best
}

/** A mesh's flat face counts from this share of the surface: a facet of a carving is none. */
const MESH_FACE_SHARE = 0.03

/**
 * `layFlatFace` of a mesh without B-rep faces (an STL, 9 numbers a triangle): each triangle is a
 * face, those of one plane count as one. Undefined when no plane has 3 % of the surface.
 */
export function layFlatOfMesh(soup: Float32Array): Vec | undefined {
  const n = Math.floor(soup.length / 9)
  const indices = Uint32Array.from({ length: 3 * n }, (_, i) => i)
  const faces = Uint32Array.from({ length: 2 * n }, (_, i) => i >> 1)
  const flat = layFlatFace(soup, indices, faces)
  if (flat === undefined) return undefined
  let total = 0
  for (let t = 0; t < 9 * n; t += 9) {
    const [ux, uy, uz, vx, vy, vz] = [3, 4, 5, 6, 7, 8].map(
      (k) => soup[t + k]! - soup[t + (k % 3)]!,
    ) as [number, number, number, number, number, number]
    total += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
  }
  return flat.area < MESH_FACE_SHARE * total ? undefined : flat.normal
}

/** A model this many times higher than it is laid flat stands on its edge (DF1615). */
const STANDS_RATIO = 2

/** Whether a model `height` high stands on its edge: laid flat it is at most half as high. */
export const standsOnEdge = (height: number, flatHeight: number): boolean =>
  flatHeight > 0 && height >= STANDS_RATIO * flatHeight

/** An angle (deg) rounded to 0.0001°, never -0; within 1e-6 of a whole degree it is exact. */
const tidy = (deg: number) => {
  const whole = Math.round(deg)
  const v = Math.abs(deg - whole) < 1e-6 ? whole : Number(deg.toFixed(4))
  return v === 0 ? 0 : v === -180 ? 180 : v
}

/** The x then y rotation (deg) that turns the direction `down` to −Z. */
function downRotation(down: Vec): { x: number; y: number } {
  const [nx, ny, nz] = down
  // about X: bring `down` into the XZ plane with its Z part ≤ 0 (no turn when it is ±X)
  const a = Math.abs(ny) < 1e-12 && Math.abs(nz) < 1e-12 ? 0 : Math.atan2(-ny, -nz)
  const w = ny * Math.sin(a) + nz * Math.cos(a)
  // about Y: (nx, w) to (0, −1)
  const b = Math.atan2(nx, -w)
  return { x: tidy((a * 180) / Math.PI), y: tidy((b * 180) / Math.PI) }
}

/** Rz · Ry · Rx applied to `v` (deg). */
function rotate(v: Vec, r: Degrees): Vec {
  const rad = (d: number) => (d * Math.PI) / 180
  const [cx, sx] = [Math.cos(rad(r.x)), Math.sin(rad(r.x))]
  const [cy, sy] = [Math.cos(rad(r.y)), Math.sin(rad(r.y))]
  const [cz, sz] = [Math.cos(rad(r.z)), Math.sin(rad(r.z))]
  const x1 = v[0]
  const y1 = cx * v[1] - sx * v[2]
  const z1 = sx * v[1] + cx * v[2]
  const x2 = cy * x1 + sy * z1
  const z2 = -sy * x1 + cy * z1
  return [cz * x2 - sz * y1, sz * x2 + cz * y1, z2]
}

/** The extent (mm) of `bounds`' corners rotated by `r`. */
function extentOf(
  bounds: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
  r: Degrees,
): Vec {
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const x of [bounds.min.x, bounds.max.x])
    for (const y of [bounds.min.y, bounds.max.y])
      for (const z of [bounds.min.z, bounds.max.z]) {
        const p = rotate([x, y, z], r)
        for (let i = 0; i < 3; i++) {
          lo[i] = Math.min(lo[i]!, p[i]!)
          hi[i] = Math.max(hi[i]!, p[i]!)
        }
      }
  return [hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!]
}

export interface Oriented {
  readonly rotation: Degrees
  /** Lay flat without a flat face: left as in the file. */
  readonly noFlatFace?: true
}

/** A body to orient: its mesh with B-rep faces, or the face lay flat puts down, known already. */
export type OrientBody = {
  readonly bounds: {
    min: { x: number; y: number; z: number }
    max: { x: number; y: number; z: number }
  }
} & (
  | {
      readonly positions: Float32Array
      readonly indices: Uint32Array
      readonly faces: Uint32Array
    }
  | { readonly flat: Vec | undefined }
)

/**
 * The rotation for `orientation` and `turnZ`. Lay flat without `turnZ` turns a quarter when that
 * makes the body longer along X than along Y (the stock's length).
 */
export function orient(
  orientation: Orientation,
  turnZ: ZTurn | undefined,
  body: OrientBody,
): Oriented {
  let down: Vec = [0, 0, -1]
  let noFlatFace = false
  if (orientation === 'layFlat') {
    const flat =
      'flat' in body ? body.flat : layFlatFace(body.positions, body.indices, body.faces)?.normal
    if (flat === undefined) noFlatFace = true
    // a face parallel to the file's XY plane keeps the file's own up (the designer's top stays
    // on top: a tray whose cavity floor outweighs its bottom is not turned over); only a face
    // across it turns the body
    else if (Math.abs(flat[2]) < 1 - NORMAL_TOLERANCE) down = flat
  } else if (orientation !== 'file') {
    const up = UP[orientation]
    down = [-up[0], -up[1], -up[2]]
  }
  const xy = downRotation(down)
  let z: number = turnZ ?? 0
  if (turnZ === undefined && orientation === 'layFlat') {
    const e = extentOf(body.bounds, { ...xy, z: 0 })
    if (e[1] > e[0] + 1e-6) z = 90
  }
  const rotation = { x: xy.x, y: xy.y, z: tidy(z > 180 ? z - 360 : z) }
  return noFlatFace ? { rotation, noFlatFace: true } : { rotation }
}

/**
 * DF194: a body's size (mm) laid flat (`orient('layFlat')`, X the longer side): what the stock
 * of a new part holds, as `preview` and `asParts` report it next to the file's size.
 */
export function flatSize(body: OrientBody): Vec {
  return extentOf(body.bounds, orient('layFlat', undefined, body).rotation)
}

/** UX audit 3 H2: a body's size laid flat before the automatic quarter turn (`turnZ` 0). */
export function flatBaseSize(body: OrientBody): Vec {
  return extentOf(body.bounds, orient('layFlat', 0, body).rotation)
}

/**
 * UX audit 3 H2: a body's size (mm) on the stock for the model dialog's choices, from the sizes
 * `preview` lists (`size` as in the file, `flatSize` and `flatBase` laid flat): what its stock
 * read-out and "Size to model" use before anything is imported. `undefined` for lay flat
 * without the flat sizes (an STL).
 */
export function orientedSize(
  row: {
    readonly size: readonly number[]
    readonly flatSize?: readonly number[] | undefined
    readonly flatBase?: readonly number[] | undefined
  },
  orientation: Orientation,
  turnZ: ZTurn | undefined,
): Vec | undefined {
  const [sx = 0, sy = 0, sz = 0] = row.size
  if (orientation === 'layFlat') {
    if (turnZ === undefined) return row.flatSize as Vec | undefined
    const b = row.flatBase
    if (b === undefined) return undefined
    return turnZ % 180 === 0 ? [b[0]!, b[1]!, b[2]!] : [b[1]!, b[0]!, b[2]!]
  }
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: sx, y: sy, z: sz } }
  return extentOf(bounds, orient(orientation, turnZ, { flat: undefined, bounds }).rotation)
}
