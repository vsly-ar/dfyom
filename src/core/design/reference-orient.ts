/**
 * Orientation of an imported STEP body (v0.6 IM7): as in the file, "lay flat" (the largest flat
 * B-rep face down) or one of the six axis directions up, then a Z turn in 90° steps. Pure: the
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
 * The largest flat face of a mesh: B-rep faces (`faces`: first, last triangle per face) whose
 * triangles share one normal, grouped by plane (a face split in several B-rep faces counts once).
 * Ties go to the face whose normal points most down in the file. Undefined without a flat face.
 */
export function largestFlatFace(
  positions: Float32Array,
  indices: Uint32Array,
  faces: Uint32Array,
): FlatFace | undefined {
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
  let best: FlatFace | undefined
  for (const p of planes.values()) {
    if (
      best === undefined ||
      p.area > best.area * (1 + 1e-6) ||
      (p.area >= best.area * (1 - 1e-6) && p.normal[2] < best.normal[2])
    )
      best = p
  }
  return best
}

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

/**
 * The rotation for `orientation` and `turnZ`. Lay flat without `turnZ` turns a quarter when that
 * makes the body longer along X than along Y (the stock's length).
 */
export function orient(
  orientation: Orientation,
  turnZ: ZTurn | undefined,
  body: {
    readonly positions: Float32Array
    readonly indices: Uint32Array
    readonly faces: Uint32Array
    readonly bounds: {
      min: { x: number; y: number; z: number }
      max: { x: number; y: number; z: number }
    }
  },
): Oriented {
  let down: Vec = [0, 0, -1]
  let noFlatFace = false
  if (orientation === 'layFlat') {
    const flat = largestFlatFace(body.positions, body.indices, body.faces)
    if (flat === undefined) noFlatFace = true
    else down = flat.normal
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
