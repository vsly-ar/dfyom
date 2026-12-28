/**
 * Compare of the design against its reference (DF60 P4, RT-F): the evaluated part and the placed
 * reference mesh, both in the part frame. A closed reference goes through 3D booleans
 * (`missing = reference − part`, `extra = part − reference`, split into connected pieces, each
 * with its volume, bounds, the largest distance of its vertices to the other surface and the
 * part surfaces it touches); an open one, or one the solid library refuses, through height maps
 * from the faces the design's operations use. Runs in the geometry worker (`reference.compare`);
 * the command (`design.reference.compare`) names the surfaces and operations and ranks the
 * regions. Pure and headless.
 * Doc: docs/modes/reference-tools.md#3-compare
 */
import { z } from 'zod'
import { collect, Err, fail, Ok, type AppResult } from '../../shared/result'
import type { Steps } from '../workers/steps'
import {
  DIRECTIONS,
  faceFrame,
  localStock,
  STOCK_FACE,
  type Direction,
  type StockSize,
} from '../geometry/face'
import {
  applyPlacement,
  EPSILON_VOLUME,
  unapplyPlacement,
  type OperationGeometry,
  type Vec2,
  type Vec3,
} from '../geometry/model'
import type { Solid, SolidKernel, SolidPort } from '../geometry/solid-port'
import { arcRadius, regionLoops } from '../geometry/2d/model'
import { volumesInBoxes } from './mesh-boxes'
import { closestOnTriangle, MeshBvh } from './mesh-distance'

/** Default threshold: pieces whose `maxDev` is under it are noise (facet chords, rounding), mm. */
export const COMPARE_THRESHOLD_MM = 0.1
/** Default regions in the result. */
export const COMPARE_LIMIT = 10
/** Regions the worker returns at most (the command cuts to `limit`). */
export const COMPARE_PIECES_MAX = 64
/** STL vertices closer than this are one (mm). */
export const COMPARE_WELD_MM = 1e-4
/** Height-map cell (mm), deviation.md's default. */
export const COMPARE_CELL_MM = 0.5
/** Surfaces kept per piece (the command names fewer). */
const SURFACES_MAX = 8

/** The part as the evaluation meshed it (part frame, mm). */
export interface CompareMesh {
  readonly positions: Float32Array
  readonly indices: Uint32Array
  /** Index into the evaluation's `surfaces` per triangle. */
  readonly triangleSurface: Uint32Array
}

export interface CompareOptions {
  readonly threshold: number
  /** For the height maps: the stock and the directions to look from. */
  readonly stock: StockSize
  readonly directions: readonly Direction[]
  readonly cell?: number
}

/** A piece of missing or extra material (part frame, mm). */
export interface ComparePiece {
  readonly kind: 'missing' | 'extra'
  readonly volume: number
  readonly maxDev: number
  /** Where `maxDev` is. */
  readonly at: Vec3
  readonly bounds: readonly [Vec3, Vec3]
  /** Part surfaces it touches, largest area first (index into the evaluation's `surfaces`). */
  readonly surfaces: readonly { readonly index: number; readonly area: number }[]
  /** Its area on the part's surfaces (mm²). */
  readonly partArea: number
  /** Only the flats of the model's mesh against the part's curve (`isFacet`). */
  readonly facet?: true | undefined
}

export interface CompareRaw {
  readonly method: 'boolean' | 'heightmap'
  readonly stats: {
    readonly missingVolume: number
    readonly extraVolume: number
    readonly maxMissing: number
    readonly maxExtra: number
    readonly referenceVolume: number
    readonly partVolume: number
  }
  /** Over the threshold, largest maxDev × volume first; at most `COMPARE_PIECES_MAX`. */
  readonly pieces: readonly ComparePiece[]
  readonly more?: number | undefined
  readonly below: { readonly count: number; readonly volume: number }
  /**
   * Waste, not compared: what lies past a through profile's slot or is loose, and never meets the
   * reference (a frame, the slug of a cut-out), with the tabs that hold it.
   */
  readonly offcuts?: { readonly count: number; readonly volume: number } | undefined
  /** Parts cut out of the same sheet that this reference has no material in: not compared. */
  readonly otherParts?: { readonly count: number; readonly volume: number } | undefined
  /** Why the height maps were used (an open mesh, or the library's refusal). */
  readonly fallback?: string | undefined
  /** `sharedSurface`: absent when the model has no surface that could tell. */
  readonly shared?: number | undefined
}

const vec3 = z.tuple([z.number(), z.number(), z.number()])
export const CompareRawSchema: z.ZodType<CompareRaw> = z.object({
  method: z.enum(['boolean', 'heightmap']),
  stats: z.object({
    missingVolume: z.number(),
    extraVolume: z.number(),
    maxMissing: z.number(),
    maxExtra: z.number(),
    referenceVolume: z.number(),
    partVolume: z.number(),
  }),
  pieces: z.array(
    z.object({
      kind: z.enum(['missing', 'extra']),
      volume: z.number(),
      maxDev: z.number(),
      at: vec3,
      bounds: z.tuple([vec3, vec3]),
      surfaces: z.array(z.object({ index: z.number().int(), area: z.number() })),
      partArea: z.number(),
      facet: z.literal(true).optional(),
    }),
  ),
  more: z.number().int().optional(),
  below: z.object({ count: z.number().int(), volume: z.number() }),
  offcuts: z.object({ count: z.number().int(), volume: z.number() }).optional(),
  otherParts: z.object({ count: z.number().int(), volume: z.number() }).optional(),
  fallback: z.string().optional(),
  shared: z.number().optional(),
})

// ── welding ───────────────────────────────────────────────────────────────────────────────

/** An indexed mesh (float64 positions) with per-triangle labels. */
export interface IndexedMesh {
  readonly positions: Float64Array
  readonly triangles: Uint32Array
  readonly faces: Uint32Array
}

/**
 * Vertices within `eps` (on a grid of that size) joined; triangles that collapse dropped.
 * `corner(t, k)` gives corner k of triangle t; `label(t)` its face label.
 */
export function weld(
  count: number,
  corner: (t: number, k: number, out: number[]) => void,
  label: (t: number) => number,
  eps: number,
): IndexedMesh {
  const ids = new Map<string, number>()
  const pos: number[] = []
  const tris: number[] = []
  const faces: number[] = []
  const p = [0, 0, 0]
  const tri = [0, 0, 0]
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      corner(t, k, p)
      const key = `${Math.round(p[0]! / eps)},${Math.round(p[1]! / eps)},${Math.round(p[2]! / eps)}`
      let id = ids.get(key)
      if (id === undefined) {
        id = pos.length / 3
        ids.set(key, id)
        pos.push(p[0]!, p[1]!, p[2]!)
      }
      tri[k] = id
    }
    if (tri[0] === tri[1] || tri[1] === tri[2] || tri[0] === tri[2]) continue
    tris.push(tri[0]!, tri[1]!, tri[2]!)
    faces.push(label(t))
  }
  return {
    positions: Float64Array.from(pos),
    triangles: Uint32Array.from(tris),
    faces: Uint32Array.from(faces),
  }
}

/** A reference triangle soup (part frame) welded within `COMPARE_WELD_MM`. */
export function weldSoup(soup: Float32Array | Float64Array): IndexedMesh {
  return weld(
    soup.length / 9,
    (t, k, out) => {
      out[0] = soup[9 * t + 3 * k]!
      out[1] = soup[9 * t + 3 * k + 1]!
      out[2] = soup[9 * t + 3 * k + 2]!
    },
    () => 0,
    COMPARE_WELD_MM,
  )
}

/** The evaluated part (vertices split at surface boundaries) welded back into one solid. */
export function weldPart(part: CompareMesh): IndexedMesh {
  const { positions: p, indices: ix } = part
  return weld(
    ix.length / 3,
    (t, k, out) => {
      const v = ix[3 * t + k]!
      out[0] = p[3 * v]!
      out[1] = p[3 * v + 1]!
      out[2] = p[3 * v + 2]!
    },
    (t) => part.triangleSurface[t]!,
    1e-6,
  )
}

/**
 * Closed and consistently oriented: every directed edge has its opposite, once (the welded
 * reference; an open or non-manifold mesh goes to the height maps).
 */
export function isClosed(m: IndexedMesh): boolean {
  const edges = new Map<number, number>()
  const n = m.positions.length / 3
  const ix = m.triangles
  if (ix.length === 0) return false
  for (let t = 0; t < ix.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = ix[t + k]!
      const b = ix[t + ((k + 1) % 3)]!
      const key = a * n + b
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  for (const [key, c] of edges) {
    if (c !== 1) return false
    const a = Math.floor(key / n)
    const b = key - a * n
    if (edges.get(b * n + a) !== 1) return false
  }
  return true
}

/** Column-major 4 × 4 applied to a soup (source units → part frame mm). */
export function transformSoup(soup: Float32Array, m: readonly number[]): Float64Array {
  const out = new Float64Array(soup.length)
  for (let i = 0; i < soup.length; i += 3) {
    const x = soup[i]!,
      y = soup[i + 1]!,
      z = soup[i + 2]!
    out[i] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!
    out[i + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!
    out[i + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!
  }
  return out
}

// ── regions of a boolean result ──────────────────────────────────────────────────────────

interface MeshOut {
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly triangleOriginal: Uint32Array
  readonly triangleFace: Uint32Array
}

/** Union-find over `n` items (path halving). */
function unionFind(n: number): { find(a: number): number; join(a: number, b: number): void } {
  const parent = new Int32Array(n)
  for (let i = 0; i < n; i++) parent[i] = i
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]!]!
      a = parent[a]!
    }
    return a
  }
  return {
    find,
    join: (a, b) => {
      const x = find(a)
      const y = find(b)
      if (x !== y) parent[y] = x
    },
  }
}

/** Connected pieces of a mesh: per triangle its piece, and the piece count. */
export function components(indices: Uint32Array, vertices: number): { of: Int32Array; n: number } {
  const uf = unionFind(vertices)
  for (let t = 0; t < indices.length; t += 3) {
    uf.join(indices[t]!, indices[t + 1]!)
    uf.join(indices[t]!, indices[t + 2]!)
  }
  const label = new Int32Array(vertices).fill(-1)
  const of = new Int32Array(indices.length / 3)
  let n = 0
  for (let t = 0; t < of.length; t++) {
    const r = uf.find(indices[3 * t]!)
    if (label[r] === -1) label[r] = n++
    of[t] = label[r]!
  }
  return { of, n }
}

/**
 * The solid pieces of a closed, outward mesh: its connected shells, each inner (void) shell —
 * negative signed volume — joined to the smallest outer shell whose box holds it. A shell without
 * volume (`EPSILON_VOLUME`) is a leftover of the boolean and no void, whatever its sign: a piece of
 * its own, never part of another's surface (DF1394). A part that wholly contains the reference
 * leaves `part − reference` as a block with a void: one piece, not an outer shell that "never meets
 * the reference" and a void of the reference's volume (DF60 P5).
 */
export function solidPieces(p: Float32Array, ix: Uint32Array): { of: Int32Array; n: number } {
  const raw = components(ix, p.length / 3)
  const volume = new Float64Array(raw.n)
  const box: Box[] = Array.from({ length: raw.n }, emptyBox)
  for (let t = 0; t < raw.of.length; t++) {
    const k = raw.of[t]!
    const a = 3 * ix[3 * t]!,
      b = 3 * ix[3 * t + 1]!,
      c = 3 * ix[3 * t + 2]!
    volume[k] =
      volume[k]! +
      (p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) -
        p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) +
        p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!)) /
        6
    for (const v of [a, b, c]) grow(box[k]!, p, v / 3)
  }
  const holds = (o: Box, i: Box) =>
    [0, 1, 2].every((k) => o[0][k]! <= i[0][k]! && o[1][k]! >= i[1][k]!)
  const size = (b: Box) => (b[1][0] - b[0][0]) * (b[1][1] - b[0][1]) * (b[1][2] - b[0][2])
  const group = new Int32Array(raw.n).fill(-1)
  let n = 0
  for (let k = 0; k < raw.n; k++) if (volume[k]! >= -EPSILON_VOLUME) group[k] = n++
  for (let k = 0; k < raw.n; k++) {
    if (group[k] !== -1) continue
    let best = -1
    for (let o = 0; o < raw.n; o++)
      if (
        volume[o]! > EPSILON_VOLUME &&
        holds(box[o]!, box[k]!) &&
        (best < 0 || size(box[o]!) < size(box[best]!))
      )
        best = o
    group[k] = best >= 0 ? group[best]! : n++
  }
  const of = new Int32Array(raw.of.length)
  for (let t = 0; t < of.length; t++) of[t] = group[raw.of[t]!]!
  return { of, n }
}

type Box = [[number, number, number], [number, number, number]]

const emptyBox = (): Box => [
  [Infinity, Infinity, Infinity],
  [-Infinity, -Infinity, -Infinity],
]

function grow(b: Box, p: Float32Array, v: number): void {
  for (let k = 0; k < 3; k++) {
    const x = p[3 * v + k]!
    if (x < b[0][k]!) b[0][k] = x
    if (x > b[1][k]!) b[1][k] = x
  }
}

const diagonal = (b: Box) => Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2])

const inside = (b: Box, x: number, y: number, z: number, by: number) =>
  x >= b[0][0] - by &&
  x <= b[1][0] + by &&
  y >= b[0][1] - by &&
  y <= b[1][1] + by &&
  z >= b[0][2] - by &&
  z <= b[1][2] + by

/** Samples per triangle edge at most (a large face is sampled coarser; 1-Lipschitz error ≤ h). */
const SAMPLES_MAX = 8
/** The same for a piece too thick to be noise that showed no deviation (`regionsOf`). */
const SAMPLES_FINE = 64
/** On the other side: it only has to show that a wall is there. */
const SAMPLES_WALL = 3

/** Deviating samples of a piece: position, distance, and the triangle grid cell they came from. */
interface Samples {
  readonly xyz: number[]
  readonly dev: number[]
  /** Triangle, grid row and column per sample (grid neighbours are linked). */
  readonly cell: number[]
  /** Grid cells along the triangle's edges, per sample. */
  readonly grid: number[]
  /** The longest step of that grid, per sample (mm). */
  readonly step: number[]
}

/**
 * The samples of triangle `t` farther than `stop` from `other`, on a barycentric grid of about
 * `h` (its corners included): a large flat face is farthest inside, not at a corner. A query
 * stops as soon as the sample is within `stop`, so only deviating samples cost a full search;
 * `local` (the piece's faces on the other surface, part of it) rules most samples out first, and
 * before it the edges the triangle shares with them (`shared`), without a query. `corners` keeps
 * what a vertex of the mesh said (0: within `stop`, NaN: not asked) for the triangles round it.
 */
function deviatingSamples(
  p: Float32Array,
  ix: Uint32Array,
  t: number,
  other: MeshBvh,
  local: () => MeshBvh | undefined,
  shared: number,
  corners: Float64Array,
  h: number,
  stop: number,
  out: Samples,
  hints: { local: number; other: number },
  most = SAMPLES_MAX,
): void {
  const a = 3 * ix[3 * t]!,
    b = 3 * ix[3 * t + 1]!,
    c = 3 * ix[3 * t + 2]!
  const edge = Math.max(
    Math.hypot(p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!),
    Math.hypot(p[c]! - p[b]!, p[c + 1]! - p[b + 1]!, p[c + 2]! - p[b + 2]!),
    Math.hypot(p[a]! - p[c]!, p[a + 1]! - p[c + 1]!, p[a + 2]! - p[c + 2]!),
  )
  const n = Math.min(most, Math.max(1, Math.ceil(edge / h)))
  if (n > 1 && besideOne(p, a, b, c, other, corners, stop, hints)) return
  /** The distance of a point, 0 within `stop`. */
  const far = (x: number, y: number, z: number): number => {
    const faces = local()
    if (faces !== undefined) {
      const near = faces.within(x, y, z, stop, hints.local)
      if (near >= 0) {
        hints.local = near
        return 0
      }
    }
    const o = other.closest(x, y, z, stop, hints.other)
    hints.other = o.triangle
    return o.distance <= stop ? 0 : o.distance
  }
  for (let i = 0; i <= n; i++)
    for (let j = 0; i + j <= n; j++) {
      const u = i / n,
        v = j / n,
        w = 1 - u - v
      const x = w * p[a]! + u * p[b]! + v * p[c]!
      const y = w * p[a + 1]! + u * p[b + 1]! + v * p[c + 1]!
      const z = w * p[a + 2]! + u * p[b + 2]! + v * p[c + 2]!
      if (
        ((shared & 1) !== 0 && nearEdge(p, a, b, x, y, z, stop)) ||
        ((shared & 2) !== 0 && nearEdge(p, b, c, x, y, z, stop)) ||
        ((shared & 4) !== 0 && nearEdge(p, c, a, x, y, z, stop))
      )
        continue
      const corner = i === n ? b / 3 : j === n ? c / 3 : i + j === 0 ? a / 3 : -1
      let d = corner < 0 ? NaN : corners[corner]!
      if (Number.isNaN(d)) {
        d = far(x, y, z)
        if (corner >= 0) corners[corner] = d
      }
      if (d === 0) continue
      out.xyz.push(x, y, z)
      out.dev.push(d)
      out.cell.push(t, i, j)
      out.grid.push(n)
      out.step.push(edge / n)
    }
}

/**
 * Whether one triangle of `other` is within `stop` of all three corners of a triangle. Then it is of
 * all between them (the distance to a convex set is convex), and no sample there deviates: most of
 * the skins and slivers of a boolean lie so (DF1409).
 */
function besideOne(
  p: Float32Array,
  a: number,
  b: number,
  c: number,
  other: MeshBvh,
  corners: Float64Array,
  stop: number,
  hints: { other: number },
): boolean {
  if (corners[a / 3]! > 0 || corners[b / 3]! > 0 || corners[c / 3]! > 0) return false
  // a hair less: at the threshold itself the queries decide
  const by = stop * (1 - 1e-6)
  for (const q of [a, b, c]) {
    const near = other.within(p[q]!, p[q + 1]!, p[q + 2]!, by, hints.other)
    if (near < 0) return false
    hints.other = near
    if ([a, b, c].every((o) => other.isWithin(near, p[o]!, p[o + 1]!, p[o + 2]!, by))) return true
  }
  return false
}

/** Whether the edge between the coordinates at `a` and `b` is surely within `stop` of a point. */
function nearEdge(
  p: Float32Array,
  a: number,
  b: number,
  x: number,
  y: number,
  z: number,
  stop: number,
): boolean {
  const ux = p[b]! - p[a]!,
    uy = p[b + 1]! - p[a + 1]!,
    uz = p[b + 2]! - p[a + 2]!
  const vx = x - p[a]!,
    vy = y - p[a + 1]!,
    vz = z - p[a + 2]!
  const l2 = ux * ux + uy * uy + uz * uz
  const f = l2 > 0 ? Math.min(1, Math.max(0, (ux * vx + uy * vy + uz * vz) / l2)) : 0
  const dx = vx - f * ux,
    dy = vy - f * uy,
    dz = vz - f * uz
  // a hair less: at the threshold itself the query decides
  return dx * dx + dy * dy + dz * dz <= stop * stop * (1 - 1e-6)
}

/** The triangles at each vertex: those of `v` are `at[from[v]]` up to `at[from[v + 1]]`. */
interface Fans {
  readonly from: Int32Array
  readonly at: Int32Array
}
function fansOf(ix: Uint32Array, vertices: number): Fans {
  const from = new Int32Array(vertices + 1)
  for (const v of ix) from[v + 1]!++
  for (let v = 0; v < vertices; v++) from[v + 1]! += from[v]!
  const next = from.slice()
  const at = new Int32Array(ix.length)
  for (let i = 0; i < ix.length; i++) at[next[ix[i]!]!++] = Math.floor(i / 3)
  return { from, at }
}

/** Which edges of `t` (bits: ab, bc, ca) it shares with a triangle of the other side of `side`. */
function sharedEdges(ix: Uint32Array, fans: Fans, side: Uint8Array, t: number): number {
  let bits = 0
  for (let e = 0; e < 3; e++) {
    const a = ix[3 * t + e]!
    const b = ix[3 * t + ((e + 1) % 3)]!
    for (let i = fans.from[a]!; i < fans.from[a + 1]!; i++) {
      const u = fans.at[i]!
      if (side[u] === side[t]) continue
      if (ix[3 * u] === b || ix[3 * u + 1] === b || ix[3 * u + 2] === b) {
        bits |= 1 << e
        break
      }
    }
  }
  return bits
}

/** The distance of a point to the surface it is measured from: exact when over the threshold. */
type Deviation = (x: number, y: number, z: number) => number

/**
 * The two sides of a piece: its own surface, measured from the other one, and the other surface,
 * measured from the whole surface the piece's own is part of.
 */
interface Sides {
  /** Whether the triangle is of the own side. */
  readonly own: (t: number) => boolean
  readonly at: (own: boolean) => Deviation
  /** Whether a point deviates, for who needs no distance. */
  readonly over: (own: boolean, x: number, y: number, z: number) => boolean
  /** Whether everything between two points surely deviates (`MeshBvh.clear`). */
  readonly clear: (own: boolean, a: Vec3, b: Vec3) => boolean
}

/**
 * Whether everything between two deviating points deviates too. A point that deviates by d has none
 * within d − `threshold` that does not, so only what that leaves open is looked at.
 */
function deviatesBetween(
  a: Vec3,
  da: number,
  b: Vec3,
  db: number,
  at: Deviation,
  threshold: number,
): boolean {
  const gap = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  if (gap <= Math.max(threshold, da + db - 2 * threshold)) return true
  const m: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
  const dm = at(...m)
  return (
    dm > threshold &&
    deviatesBetween(a, da, m, dm, at, threshold) &&
    deviatesBetween(m, dm, b, db, at, threshold)
  )
}

/**
 * `deviatesBetween` for two points of one side. Near the threshold it takes tens of queries for a
 * few mm, so what one look at the whole way can tell is not asked point by point (DF1409).
 */
const joined = (
  sides: Sides,
  own: boolean,
  a: Vec3,
  da: number,
  b: Vec3,
  db: number,
  threshold: number,
): boolean => sides.clear(own, a, b) || deviatesBetween(a, da, b, db, sides.at(own), threshold)

const sampleAt = (s: Samples, k: number): Vec3 => [
  s.xyz[3 * k]!,
  s.xyz[3 * k + 1]!,
  s.xyz[3 * k + 2]!,
]

/** The steps to a sample's grid neighbours on its triangle (row, column), in turn round it. */
const GRID_STEPS = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
] as const

type FindSample = (t: number, i: number, j: number) => number | undefined

/** Finds a sample by its triangle and grid place (numeric keys: string ones took a third, P5). */
function sampleIndex(s: Samples): FindSample {
  const G = SAMPLES_FINE + 2
  const key = (t: number, i: number, j: number) => (t * G + i) * G + j
  const byCell = new Map<number, number>()
  for (let k = 0; k < s.dev.length; k++)
    byCell.set(key(s.cell[3 * k]!, s.cell[3 * k + 1]!, s.cell[3 * k + 2]!), k)
  return (t, i, j) => (i < 0 || j < 0 ? undefined : byCell.get(key(t, i, j)))
}

/**
 * Joins what the hash of `sampleClusters` is too short for: a wall and an own sample further apart
 * whose balls meet do so within the piece's material, so they belong together at any distance.
 */
function joinFarWalls(s: Samples, uf: ReturnType<typeof unionFind>, sides: Sides): void {
  const groups = new Map<number, { own: number[]; walls: number[]; box: Box; most: number }>()
  for (let k = 0; k < s.dev.length; k++) {
    const r = uf.find(k)
    let g = groups.get(r)
    if (g === undefined) groups.set(r, (g = { own: [], walls: [], box: emptyBox(), most: 0 }))
    if (!sides.own(s.cell[3 * k]!)) g.walls.push(k)
    else {
      g.own.push(k)
      g.most = Math.max(g.most, s.dev[k]!)
      include(g.box, sampleAt(s, k))
    }
  }
  const meets = (walls: readonly number[], g: { own: number[]; box: Box; most: number }): boolean =>
    walls.some((k) => {
      const [x, y, z] = sampleAt(s, k)
      const d = s.dev[k]!
      if (!inside(g.box, x, y, z, d + g.most)) return false
      return g.own.some(
        (o) =>
          (x - s.xyz[3 * o]!) ** 2 + (y - s.xyz[3 * o + 1]!) ** 2 + (z - s.xyz[3 * o + 2]!) ** 2 <
          (d + s.dev[o]!) ** 2,
      )
    })
  for (const [a, from] of groups)
    for (const [b, to] of groups)
      if (uf.find(a) !== uf.find(b) && to.own.length > 0 && meets(from.walls, to)) uf.join(a, b)
}

/**
 * Deviating samples joined into regions (DF1398). Two belong together when
 *
 * - they are closer than the sum of their deviations: the surface a sample is measured from keeps
 *   out of the ball of its deviation, and the balls meet (the two sides of a slab, the ends of a
 *   hole left out and its wall); or
 * - they are neighbours on one side of the piece (on one triangle's grid, or on two triangles that
 *   meet, within a step of both grids and `link`), and all between them deviates.
 *
 * So a long triangle that spans a notch and a rebate does not join them, and spots that are only
 * near each other, or hang together by a film, stay apart.
 */
function sampleClusters(
  s: Samples,
  find: FindSample,
  ix: Uint32Array,
  link: number,
  sides: Sides,
  threshold: number,
): number[][] {
  const count = s.dev.length
  const uf = unionFind(count)
  const meet = (t: number, u: number): boolean => {
    for (let a = 3 * t; a < 3 * t + 3; a++)
      for (let b = 3 * u; b < 3 * u + 3; b++) if (ix[a] === ix[b]) return true
    return false
  }
  // Every triangle at a corner has its sample there, and those belong together: one place each,
  // with its largest deviation and step
  const xyz = s.xyz
  const place = new Int32Array(count)
  const at: number[][] = []
  const dev: number[] = []
  const step: number[] = []
  const byHash = new Map<number, number[]>()
  for (let k = 0; k < count; k++) {
    const x = xyz[3 * k]!,
      y = xyz[3 * k + 1]!,
      z = xyz[3 * k + 2]!
    const name = x + 1e3 * y + 1e6 * z
    const list = byHash.get(name)
    let q = list?.find((i) => {
      const o = 3 * at[i]![0]!
      return xyz[o] === x && xyz[o + 1] === y && xyz[o + 2] === z
    })
    if (q === undefined) {
      q = at.length
      at.push([k])
      dev.push(s.dev[k]!)
      step.push(s.step[k]!)
      if (list === undefined) byHash.set(name, [q])
      else list.push(q)
    } else {
      uf.join(at[q]![0]!, k)
      at[q]!.push(k)
      dev[q] = Math.max(dev[q]!, s.dev[k]!)
      step[q] = Math.max(step[q]!, s.step[k]!)
    }
    place[k] = q
  }
  const own = Uint8Array.from({ length: count }, (_, k) => (sides.own(s.cell[3 * k]!) ? 1 : 0))
  // one look per pair of places
  const seen = new Set<number>()
  /** Neighbours whose way is to be looked at: pairs, and their distance. */
  let pairs: { a: number; b: number; d: number }[] = []
  /** Joins the pairs between which all deviates. */
  const look = (): void => {
    // the short ways first: most of the long ones are then between samples already joined
    pairs.sort((x, y) => x.d - y.d)
    for (const { a, b } of pairs) {
      if (uf.find(a) === uf.find(b)) continue
      const [i, j] = [Math.min(place[a]!, place[b]!), Math.max(place[a]!, place[b]!)]
      // two walls and two own samples at the same places are two ways
      const way = 2 * (i * count + j) + own[a]!
      if (seen.has(way)) continue
      seen.add(way)
      const [x, y] = [sampleAt(s, a), sampleAt(s, b)]
      if (joined(sides, own[a] === 1, x, s.dev[a]!, y, s.dev[b]!, threshold)) uf.join(a, b)
    }
    pairs = []
  }
  for (let k = 0; k < count; k++)
    for (const [di, dj] of GRID_STEPS.slice(0, 3)) {
      const o = find(s.cell[3 * k]!, s.cell[3 * k + 1]! + di, s.cell[3 * k + 2]! + dj)
      if (o === undefined) continue
      const ex = xyz[3 * k]! - xyz[3 * o]!,
        ey = xyz[3 * k + 1]! - xyz[3 * o + 1]!,
        ez = xyz[3 * k + 2]! - xyz[3 * o + 2]!
      const balls = s.dev[k]! + s.dev[o]!
      const d2 = ex * ex + ey * ey + ez * ez
      if (d2 <= link * link && d2 < balls * balls) uf.join(k, o)
      else pairs.push({ a: k, b: o, d: s.step[k]! })
    }
  // the grids first: with the corners triangles share they join most of a surface
  look()
  /** Pushes what the places `q` and `r`, `d` apart, have as neighbours on two triangles: once a side. */
  const neighbours = (q: number, r: number, d: number): void => {
    for (const side of [0, 1])
      search: for (const k of at[q]!) {
        if (own[k] !== side) continue
        for (const o of at[r]!)
          if (
            own[o] === side &&
            s.cell[3 * k] !== s.cell[3 * o] &&
            d <= s.step[k]! + s.step[o]! &&
            meet(s.cell[3 * k]!, s.cell[3 * o]!)
          ) {
            pairs.push({ a: k, b: o, d })
            break search
          }
      }
  }
  // a spatial hash on a `link` grid; cells wrap at 2^17 per axis, which only adds candidates
  // (every candidate's distance is checked). A cell has its places by what is joined so far: most
  // of a large piece is by now, and is passed over as a whole
  const M = 0x1ffff
  const key = (a: number, b: number, c: number) => (a & M) * 2 ** 34 + (b & M) * 2 ** 17 + (c & M)
  /** Per cell its places by what is joined so far, and the cells round it, itself included. */
  interface HashCell {
    readonly groups: Map<number, number[]>
    readonly round: HashCell[]
  }
  const hash = new Map<number, HashCell>()
  const link2 = link * link
  for (let q = 0; q < at.length; q++) {
    const k = at[q]![0]!
    const x = xyz[3 * k]!,
      y = xyz[3 * k + 1]!,
      z = xyz[3 * k + 2]!
    const mine = dev[q]!
    const gx = Math.floor(x / link),
      gy = Math.floor(y / link),
      gz = Math.floor(z / link)
    const name = key(gx, gy, gz)
    let cell = hash.get(name)
    if (cell === undefined) {
      cell = { groups: new Map(), round: [] }
      hash.set(name, cell)
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++) {
            const next = hash.get(key(gx + dx, gy + dy, gz + dz))
            if (next === undefined) continue
            cell.round.push(next)
            if (next !== cell) next.round.push(cell)
          }
    }
    for (const { groups } of cell.round)
      for (const list of groups.values()) {
        const other = at[list[0]!]![0]!
        if (uf.find(k) === uf.find(other)) continue
        for (const r of list) {
          const o = at[r]![0]!
          const ex = x - xyz[3 * o]!,
            ey = y - xyz[3 * o + 1]!,
            ez = z - xyz[3 * o + 2]!
          const d2 = ex * ex + ey * ey + ez * ez
          if (d2 > link2) continue
          const balls = mine + dev[r]!
          if (d2 < balls * balls) {
            uf.join(k, o)
            break
          }
          if (d2 <= (step[q]! + step[r]!) ** 2 && uf.find(k) !== uf.find(o))
            neighbours(q, r, Math.sqrt(d2))
        }
      }
    const root = uf.find(k)
    const list = cell.groups.get(root)
    if (list === undefined) cell.groups.set(root, [q])
    else list.push(q)
  }
  look()
  joinFarWalls(s, uf, sides)
  const groups = new Map<number, number[]>()
  for (let k = 0; k < count; k++) {
    const r = uf.find(k)
    const g = groups.get(r)
    if (g === undefined) groups.set(r, [k])
    else g.push(k)
  }
  return [...groups.values()]
}

/** Deviating samples of a piece that belong together. */
interface Cluster {
  /** The farthest point of the own side. */
  readonly worst: Farthest
  /** What deviates; the own side grown by its largest deviation. */
  readonly bounds: Box
  /** Boxes that hold its material, but for a core. */
  readonly cover: readonly Box[]
}
interface Farthest {
  readonly dev: number
  readonly at: Vec3
}

/** A box of a cover and the largest deviation in it, by which it is grown. */
interface CoverBox {
  box: Box
  dev: number
}

/** Boxes per cell of a cover, at most. */
const COVER_MAX = 6

/** Adds `one` to the boxes of a cell: to one that hardly grows by it, else as its own. */
function addCover(cell: CoverBox[], one: Box, dev: number, threshold: number): void {
  for (const { box: c, dev: d } of cell)
    if (
      d >= dev &&
      one[0][0] >= c[0][0] &&
      one[0][1] >= c[0][1] &&
      one[0][2] >= c[0][2] &&
      one[1][0] <= c[1][0] &&
      one[1][1] <= c[1][1] &&
      one[1][2] <= c[1][2]
    )
      return
  /** The size of `one` and `c` together, grown. */
  const joined = (c: CoverBox): number => {
    const by = 2 * (Math.max(c.dev, dev) + threshold)
    let size = 1
    for (let k = 0; k < 3; k++)
      size *= Math.max(c.box[1][k]!, one[1][k]!) - Math.min(c.box[0][k]!, one[0][k]!) + by
    return size
  }
  const size = (b: Box, by: number) =>
    (b[1][0] - b[0][0] + by) * (b[1][1] - b[0][1] + by) * (b[1][2] - b[0][2] + by)
  let best: CoverBox | undefined
  let more = Infinity
  for (const c of cell) {
    const x = joined(c) - size(c.box, 2 * (c.dev + threshold))
    if (x < more) {
      best = c
      more = x
    }
  }
  if (
    best !== undefined &&
    (more <= size(one, 2 * (dev + threshold)) || cell.length >= COVER_MAX)
  ) {
    include(best.box, one[0])
    include(best.box, one[1])
    best.dev = Math.max(best.dev, dev)
  } else cell.push({ box: [[...one[0]], [...one[1]]], dev })
}

/** Boxes of a cover, at most: a union of a thousand takes seconds. */
const COVER_TOTAL = 100

/** The cell of a point on a grid of `size` as a number; 2^16 cells per axis. */
const cellOf = (at: Vec3, size: number): number =>
  at.reduce((name, x) => name * 0x10000 + (Math.floor(x / size) & 0xffff), 0)

/** The boxes merged over larger and larger cells until there are few enough. */
function fewer(boxes: CoverBox[], size: number, threshold: number): CoverBox[] {
  if (boxes.length <= COVER_TOTAL) return boxes
  const cells = new Map<number, CoverBox[]>()
  for (const { box, dev } of boxes) {
    const name = cellOf(box[0], 2 * size)
    const cell = cells.get(name) ?? []
    cells.set(name, cell)
    addCover(cell, box, dev, threshold)
  }
  return fewer([...cells.values()].flat(), 2 * size, threshold)
}

/**
 * Where a cluster deviates: round each sample as far as its grid neighbours, or, towards one that
 * does not deviate, up to where the deviation passes the threshold. The material lies within the
 * deviation of the own side; `cover` holds it in boxes of `link` or more. The other side (the
 * wall of a hole left out) bounds the material itself.
 */
function clusterOf(
  s: Samples,
  find: FindSample,
  members: readonly number[],
  worst: Farthest,
  p: Float32Array,
  ix: Uint32Array,
  sides: Sides,
  threshold: number,
  link: number,
): Cluster {
  const mine = new Uint8Array(s.dev.length)
  for (const k of members) mine[k] = 1
  const boxes = [emptyBox(), emptyBox()] as const
  const cells = [new Map<number, CoverBox[]>(), new Map<number, CoverBox[]>()] as const
  // boxes finer than they are grown by tell nothing more
  const size = Math.max(link, worst.dev)
  // What the middle of a grid edge or triangle said, by the sample that names it (0: not asked):
  // each is met from every corner. Three edges and two triangles per sample
  const asked = new Uint8Array(5 * s.dev.length)
  // From a sample towards each grid neighbour, in the order of `GRID_STEPS`: as far as it surely
  // deviates and as far as it may (three coordinates each), and the neighbour when it is in the
  // cluster and the way there deviates (else NONE; OFF: no such neighbour on the triangle)
  const [NONE, OFF] = [-1, -2]
  const sureAt = new Float64Array(18)
  const endAt = new Float64Array(18)
  const to = new Int32Array(6)
  const xyz = s.xyz
  const one = emptyBox()
  for (const k of members) {
    const t = s.cell[3 * k]!,
      i = s.cell[3 * k + 1]!,
      j = s.cell[3 * k + 2]!,
      n = s.grid[k]!
    const own = sides.own(t)
    const box = boxes[own ? 0 : 1]
    const hx = xyz[3 * k]!,
      hy = xyz[3 * k + 1]!,
      hz = xyz[3 * k + 2]!
    const sure = s.dev[k]! - threshold
    /** Whether a point deviates; for sure within a sample's own deviation. */
    const over = (x: number, y: number, z: number, within: number): boolean =>
      Math.hypot(x - hx, y - hy, z - hz) < within || sides.over(own, x, y, z)
    const name = cellOf([hx, hy, hz], size)
    const side = cells[own ? 0 : 1]
    let cell = side.get(name)
    if (cell === undefined) side.set(name, (cell = []))
    const dev = own ? s.dev[k]! : 0
    includeAt(box, hx, hy, hz)
    for (let e = 0; e < 6; e++) {
      const [di, dj] = GRID_STEPS[e]!
      if (i + di < 0 || j + dj < 0 || i + di + j + dj > n) {
        to[e] = OFF
        continue
      }
      const o = find(t, i + di, j + dj)
      let fx: number, fy: number, fz: number
      if (o !== undefined) {
        fx = xyz[3 * o]!
        fy = xyz[3 * o + 1]!
        fz = xyz[3 * o + 2]!
      } else {
        const u = (i + di) / n,
          v = (j + dj) / n,
          w = 1 - u - v
        const [a, b, c] = [3 * ix[3 * t]!, 3 * ix[3 * t + 1]!, 3 * ix[3 * t + 2]!]
        fx = w * p[a]! + u * p[b]! + v * p[c]!
        fy = w * p[a + 1]! + u * p[b + 1]! + v * p[c + 1]!
        fz = w * p[a + 2]! + u * p[b + 2]! + v * p[c + 2]!
      }
      to[e] = NONE
      if (o !== undefined && mine[o] === 1) {
        const slot = e < 3 ? 5 * k + e : 5 * o + e - 3
        if (asked[slot] === 0) {
          const within = Math.max(sure, s.dev[o]! - threshold)
          asked[slot] = over((hx + fx) / 2, (hy + fy) / 2, (hz + fz) / 2, within) ? 1 : 2
        }
        if (asked[slot] === 1) to[e] = o
      }
      let nx = fx,
        ny = fy,
        nz = fz
      if (to[e] === NONE) {
        nx = hx
        ny = hy
        nz = hz
        const close = own ? Math.max(threshold, s.dev[k]!) : threshold
        while (Math.hypot(nx - fx, ny - fy, nz - fz) > close) {
          const mx = (nx + fx) / 2,
            my = (ny + fy) / 2,
            mz = (nz + fz) / 2
          if (over(mx, my, mz, sure)) {
            nx = mx
            ny = my
            nz = mz
          } else {
            fx = mx
            fy = my
            fz = mz
          }
        }
      }
      sureAt[3 * e] = nx
      sureAt[3 * e + 1] = ny
      sureAt[3 * e + 2] = nz
      endAt[3 * e] = fx
      endAt[3 * e + 1] = fy
      endAt[3 * e + 2] = fz
    }
    /** Whether what lies between the arms `e` and `f` deviates. */
    const face = (e: number, f: number): boolean => {
      const x = (hx + endAt[3 * e]! + endAt[3 * f]!) / 3
      const y = (hy + endAt[3 * e + 1]! + endAt[3 * f + 1]!) / 3
      const z = (hz + endAt[3 * e + 2]! + endAt[3 * f + 2]!) / 3
      for (const a of [e, f])
        if (
          to[a]! >= 0 &&
          Math.hypot(x - endAt[3 * a]!, y - endAt[3 * a + 1]!, z - endAt[3 * a + 2]!) <
            s.dev[to[a]!]! - threshold
        )
          return true
      return over(x, y, z, sure)
    }
    for (let e = 0; e < 6; e++) {
      if (to[e] === OFF) continue
      includeAt(box, sureAt[3 * e]!, sureAt[3 * e + 1]!, sureAt[3 * e + 2]!)
      const f = (e + 1) % 6
      // a triangle of the grid within the cluster is named by one of its corners, on its side
      const whole = to[e]! >= 0 && to[f]! >= 0
      let deviates: boolean
      if (whole) {
        const slot = 5 * (e % 3 === 0 ? k : e % 3 === 1 ? to[e]! : to[f]!) + 3 + (e % 2)
        if (asked[slot] === 0) asked[slot] = face(e, f) ? 1 : 2
        deviates = asked[slot] === 1
        // once, not from each corner
        if (deviates && (k > to[e]! || k > to[f]!)) continue
      } else deviates = to[f] !== OFF && face(e, f)
      one[0][0] = one[1][0] = hx
      one[0][1] = one[1][1] = hy
      one[0][2] = one[1][2] = hz
      includeAt(one, endAt[3 * e]!, endAt[3 * e + 1]!, endAt[3 * e + 2]!)
      // two arms along the edges of a face say nothing of the face between them
      if (deviates) includeAt(one, endAt[3 * f]!, endAt[3 * f + 1]!, endAt[3 * f + 2]!)
      addCover(cell, one, dev, threshold)
    }
  }
  const bounds = grownBox(boxes[1], threshold)
  if (Number.isFinite(boxes[0][0][0]))
    grownBox(boxes[0], worst.dev + threshold).forEach((x) => include(bounds, x))
  include(bounds, worst.at)
  return {
    worst,
    bounds,
    cover: fewer(
      cells.flatMap((c) => [...c.values()].flat()),
      size,
      threshold,
    ).map(({ box: b, dev }) => grownBox(b, dev + threshold)),
  }
}

/** Corners times samples that `coversWhole` looks at, at most: more costs what it saves. */
const COVER_LOOKS = 5e6

/**
 * Whether `clusterOf` would surely cover the whole piece, from the samples alone: its box lies in
 * their bounds, and each corner in the material round one of them. Most plugs are so, and their
 * cover took longer than all else about them (DF1409).
 */
function coversWhole(
  s: Samples,
  { members, worst }: { readonly members: readonly number[]; readonly worst: Farthest },
  sides: Sides,
  p: Float32Array,
  ix: Uint32Array,
  tris: readonly number[],
  whole: Box,
  threshold: number,
): boolean {
  const boxes = [emptyBox(), emptyBox()] as const
  /** How far round each the cover reaches: a box may have the deviation of a grid neighbour. */
  const reach = new Float64Array(s.dev.length)
  for (const k of members) {
    const own = sides.own(s.cell[3 * k]!)
    include(boxes[own ? 0 : 1], sampleAt(s, k))
    reach[k] = threshold + (own ? Math.max(0, s.dev[k]! - s.step[k]!) : 0)
  }
  const bounds = grownBox(boxes[1], threshold)
  grownBox(boxes[0], worst.dev + threshold).forEach((x) => include(bounds, x))
  if (!whole.every((x) => inside(bounds, ...x, 0))) return false
  const order = [...members].sort((a, b) => reach[b]! - reach[a]!)
  let looks = COVER_LOOKS
  let last = order[0]!
  const holds = (k: number, q: number): boolean =>
    Math.abs(p[q]! - s.xyz[3 * k]!) <= reach[k]! &&
    Math.abs(p[q + 1]! - s.xyz[3 * k + 1]!) <= reach[k]! &&
    Math.abs(p[q + 2]! - s.xyz[3 * k + 2]!) <= reach[k]!
  const seen = new Set<number>()
  for (const t of tris)
    for (let c = 0; c < 3; c++) {
      const q = 3 * ix[3 * t + c]!
      if (seen.has(q)) continue
      seen.add(q)
      if (holds(last, q)) continue
      const i = order.findIndex((k) => holds(k, q))
      looks -= i < 0 ? order.length : i
      if (i < 0 || looks < 0) return false
      last = order[i]!
    }
  return true
}

/**
 * The clusters with their farthest point on the own side. One that has samples of the other side
 * only looks for it (`farthestNear`), and is noise when there is none. It goes to the cluster with
 * a sample in the ball of that point's deviation (the mouth of the hole whose wall it is), or a
 * grid step away with all between them deviating.
 */
function withFarthest(
  s: Samples,
  groups: readonly number[][],
  sides: Sides,
  own: () => MeshBvh | undefined,
  p: Float32Array,
  ix: Uint32Array,
  threshold: number,
): { members: number[]; worst: Farthest }[] {
  const isOwn = (k: number): boolean => sides.own(s.cell[3 * k]!)
  const out: { members: number[]; worst: Farthest }[] = []
  const walls: { members: number[]; worst: Farthest }[] = []
  for (const members of groups) {
    const mine = members.filter(isOwn)
    if (mine.length > 0) {
      out.push({ members, worst: worstOf(s, mine) })
      continue
    }
    const faces = own()
    const worst =
      faces === undefined
        ? undefined
        : farthestNear(s, members, faces, p, ix, sides.at(true), threshold)
    if (worst !== undefined) walls.push({ members, worst })
  }
  const mouths = out.map(({ members }) => members.filter(isOwn))
  for (const wall of walls) {
    const { at, dev } = wall.worst
    const gap = (x: Vec3): number => Math.hypot(x[0] - at[0], x[1] - at[1], x[2] - at[2])
    const reached = (k: number): boolean => {
      const [x, d] = [sampleAt(s, k), s.dev[k]!]
      return (
        gap(x) < Math.max(dev, d) ||
        (gap(x) <= s.step[k]! && joined(sides, true, at, dev, x, d, threshold))
      )
    }
    const to = out.find(
      (c, i) => gap(c.worst.at) < Math.max(dev, c.worst.dev) || mouths[i]?.some(reached) === true,
    )
    if (to === undefined) out.push(wall)
    else {
      to.members = [...to.members, ...wall.members]
      if (dev > to.worst.dev) to.worst = wall.worst
    }
  }
  return out
}

/** How much of a piece may be film without a look at where, as a fraction of its volume. */
const FILM_IGNORED = 0.05

/**
 * Whether a piece deviates as it stands, as most do (a plug, a floor), from the samples of its own
 * side: their box, grown by the deviation, holds the whole piece, and the own surface that does not
 * deviate is too small for a film that matters. When it is one group too, a cover only costs time.
 */
function holdsNoFilm(
  s: Samples,
  p: Float32Array,
  ix: Uint32Array,
  tris: readonly number[],
  v: number,
  whole: Box,
  threshold: number,
): boolean {
  if (s.dev.length === 0) return false
  const b = emptyBox()
  let most = 0
  /** Per triangle the part of its grid that deviates. */
  const part = new Map<number, number>()
  for (let k = 0; k < s.dev.length; k++) {
    include(b, sampleAt(s, k))
    most = Math.max(most, s.dev[k]!)
    const n = s.grid[k]!
    const t = s.cell[3 * k]!
    part.set(t, (part.get(t) ?? 0) + 2 / ((n + 1) * (n + 2)))
  }
  const bounds = grownBox(b, most + threshold)
  if (!whole.every((x) => inside(bounds, ...x, 0))) return false
  const idle = tris.reduce((a, t) => a + areaOf(p, ix, [t]) * (1 - (part.get(t) ?? 0)), 0)
  return idle * threshold <= FILM_IGNORED * v
}

/** The farthest of the samples `members`. */
function worstOf(s: Samples, members: readonly number[]): Farthest {
  const k = members.reduce((a, b) => (s.dev[b]! > s.dev[a]! ? b : a))
  return { dev: s.dev[k]!, at: sampleAt(s, k) }
}

/** Samples of a cluster that `farthestNear` starts from, at most. */
const PROBES_MAX = 16

/**
 * The farthest point of the own surface near `members`, samples of the other side only: the own
 * side's grid stepped over it (a small hole left out in a large face). The middle of a hole or
 * slot lies between two points of its wall; from the best of those it climbs. Points deep in a hole
 * may all be nearer to another face than to its mouth, so when they find nothing, the points of the
 * wall at its mouth are tried too. None when nothing there is over the threshold.
 */
function farthestNear(
  s: Samples,
  members: readonly number[],
  own: MeshBvh,
  p: Float32Array,
  ix: Uint32Array,
  at: Deviation,
  threshold: number,
): Farthest | undefined {
  const q = new Float64Array(3)
  const on = (x: number, y: number, z: number): Farthest => {
    own.pointOn(own.closest(x, y, z).triangle, x, y, z, q)
    const here: Vec3 = [q[0]!, q[1]!, q[2]!]
    return { dev: at(...here), at: here }
  }
  const climb = (all: readonly Vec3[]): Farthest | undefined => {
    const every = Math.max(1, Math.ceil(all.length / PROBES_MAX))
    const from = all.filter((_, i) => i % every === 0)
    if (from.length === 0) return undefined
    let best = on(...from[0]!)
    let step = threshold
    from.forEach((a, i) => {
      for (const b of from.slice(i)) {
        const x = on((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2)
        if (x.dev > best.dev) best = x
        step = Math.max(step, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 4)
      }
    })
    while (step > threshold / 4) {
      let next = best
      for (let c = 0; c < 3; c++)
        for (const by of [-step, step]) {
          const to: [number, number, number] = [...best.at]
          to[c] = to[c]! + by
          const x = on(...to)
          if (x.dev > next.dev + 1e-6) next = x
        }
      if (next === best) step /= 2
      else best = next
    }
    return best.dev > threshold ? best : undefined
  }
  const found = climb(members.map((k) => sampleAt(s, k)))
  if (found !== undefined) return found
  const corners = new Set(members.flatMap((k) => [0, 1, 2].map((c) => ix[3 * s.cell[3 * k]! + c]!)))
  const mouth = [...corners]
    .map((v): Vec3 => [p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!])
    .filter((x) => own.within(...x, threshold, -1) >= 0)
  return climb(mouth)
}

const include = (b: Box, q: Vec3): void => {
  for (let c = 0; c < 3; c++) {
    b[0][c] = Math.min(b[0][c]!, q[c]!)
    b[1][c] = Math.max(b[1][c]!, q[c]!)
  }
}

function includeAt(b: Box, x: number, y: number, z: number): void {
  if (x < b[0][0]) b[0][0] = x
  if (y < b[0][1]) b[0][1] = y
  if (z < b[0][2]) b[0][2] = z
  if (x > b[1][0]) b[1][0] = x
  if (y > b[1][1]) b[1][1] = y
  if (z > b[1][2]) b[1][2] = z
}

const grownBox = (b: Box, by: number): Box => [
  [b[0][0] - by, b[0][1] - by, b[0][2] - by],
  [b[1][0] + by, b[1][1] + by, b[1][2] + by],
]

const within = (b: Box, outer: Box): Box => [
  [Math.max(b[0][0], outer[0][0]), Math.max(b[0][1], outer[0][1]), Math.max(b[0][2], outer[0][2])],
  [Math.min(b[1][0], outer[1][0]), Math.min(b[1][1], outer[1][1]), Math.min(b[1][2], outer[1][2])],
]

/** The distance between two boxes (0 when they touch). */
const boxGap = (a: Box, b: Box): number =>
  Math.hypot(...[0, 1, 2].map((c) => Math.max(0, a[0][c]! - b[1][c]!, b[0][c]! - a[1][c]!)))

/** The triangles `tris` as a mesh of their own, joined as they are. */
function submesh(
  p: Float32Array,
  ix: Uint32Array,
  tris: readonly number[],
  label: (t: number) => number,
): IndexedMesh {
  const ids = new Map<number, number>()
  const positions: number[] = []
  const triangles = new Uint32Array(3 * tris.length)
  tris.forEach((t, i) => {
    for (let c = 0; c < 3; c++) {
      const v = ix[3 * t + c]!
      let id = ids.get(v)
      if (id === undefined) {
        ids.set(v, (id = ids.size))
        positions.push(p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!)
      }
      triangles[3 * i + c] = id
    }
  })
  return {
    positions: Float64Array.from(positions),
    triangles,
    faces: Uint32Array.from(tris, label),
  }
}

/** A piece as a solid, and which of its triangles are of the piece's own side. */
interface PieceSolid {
  readonly solid: Solid
  readonly isOwn: (original: number, face: number) => boolean
}

/** How far a solid made of a piece's triangles may be off its volume, as a fraction of it. */
const SAME_VOLUME = 1e-5
/** The same for one cut out of the result (mm³): nothing changes it, but it may have lost a void. */
const CUT_VOLUME = 0.02

/**
 * The piece of triangles `tris` (volume `v`, box `whole`) of the boolean result `solid` as a solid.
 * Its triangles do when they keep the volume; the library's clean-up of thin places can change it
 * (a film of 2.5 mm³ became 17.5 mm³). Then it is cut out of the result and taken from the
 * connected solids there: to take all of them apart costs their number times the size of the
 * whole mesh, so only those in its box. One with a void is not among them, and stays as it was.
 * `other`: the way that is not the first choice comes first (`leftOf`).
 */
function pieceSolidOf(
  s: SolidPort,
  m: MeshOut,
  solid: Solid,
  tris: readonly number[],
  v: number,
  whole: Box,
  isOwnTriangle: (t: number) => boolean,
  isOwnOriginal: (original: number) => boolean,
  other: boolean,
): AppResult<PieceSolid> {
  const { positions: p, indices: ix } = m
  const build = (): AppResult<PieceSolid> =>
    s.reserveOriginalId().andThen((own) =>
      s
        .fromMesh(
          submesh(p, ix, tris, (t) => (isOwnTriangle(t) ? 1 : 0)),
          own,
        )
        .map((x) => ({
          solid: x,
          isOwn: (original: number, face: number) => original === own && face === 1,
        })),
    )
  let nearest: { readonly piece: PieceSolid; readonly off: number } | undefined
  /** Whether a solid has the piece's volume; the nearest to it is kept for when none has. */
  const fits = (piece: PieceSolid, by: number): boolean => {
    const volume = s.volume(piece.solid)
    if (volume.isErr()) return false
    const off = Math.abs(volume.unwrap() - v)
    if (nearest === undefined || off < nearest.off) nearest = { piece, off }
    return off <= by
  }
  const built = (): boolean => {
    const x = build()
    return x.isOk() && fits(x.unwrap(), SAME_VOLUME * v)
  }
  // most of the result is as soon cut out of it as built
  const most = 2 * tris.length > ix.length / 3 !== other
  if (!most && built()) return Ok(nearest!.piece)
  const cut = s
    .reserveOriginalId()
    .andThen((x) => s.fromMesh(boxMesh(grownBox(whole, 1)), x))
    .andThen((box) => s.intersect(solid, box))
  const parts = cut.andThen((x) => s.decompose(x))
  if (parts.isOk()) {
    for (const part of parts.unwrap()) {
      const mesh = s.toMesh(part)
      if (mesh.isErr()) continue
      const { positions, indices } = mesh.unwrap()
      const b = emptyBox()
      for (const i of indices) grow(b, positions, i)
      if (b.join() !== whole.join()) continue
      if (fits({ solid: part, isOwn: isOwnOriginal }, CUT_VOLUME)) return Ok(nearest!.piece)
      if (most && built()) return Ok(nearest!.piece)
      // the kernel takes a hollow piece apart into its outside, filled, and its voids: what the
      // cut has within that outside, without other pieces that lie in the voids
      const others = parts.unwrap().filter((o) => o !== part && s.volume(o).unwrapOr(0) > 0)
      const hollow = s
        .intersect(cut.unwrap(), part)
        .andThen((x) =>
          others.length === 0 ? Ok(x) : s.union(others).andThen((o) => s.subtract(x, o)),
        )
      if (hollow.isOk() && fits({ solid: hollow.unwrap(), isOwn: isOwnOriginal }, CUT_VOLUME))
        return Ok(nearest!.piece)
      break
    }
  }
  if (most && nearest === undefined) built()
  if (nearest !== undefined) return Ok(nearest.piece)
  return parts.isErr() ? Err(parts.unwrapErr()) : build()
}

/** A region of a piece: its farthest point, the box of its material and the volume of it. */
interface Region {
  readonly worst: Farthest
  readonly bounds: Box
  readonly volume: number
}

/**
 * The regions of the piece of triangles `tris` (volume `v`, box `whole`), and the volume of the
 * films that hang on them. Each cluster has the piece's material in its cover, none is counted
 * twice. What is left is a film when it is no thicker than the threshold over its own surface
 * (`PieceSolid.isOwn`); otherwise it is the core of what deviates (a hole left out deviates at its ends
 * only) and makes one region of the clusters it touches.
 */
function pieceRegions(
  s: SolidPort,
  m: MeshOut,
  tris: readonly number[],
  solid: (other: boolean) => AppResult<PieceSolid>,
  v: number,
  whole: Box,
  clusters: readonly Cluster[],
  threshold: number,
): AppResult<{ readonly regions: Region[]; readonly film: number }> {
  const { positions: p, indices: ix } = m
  const [only] = clusters
  if (
    clusters.length === 1 &&
    tris.every((t) =>
      [0, 1, 2].every((c) => {
        const q = 3 * ix[3 * t + c]!
        return only!.cover.some((b) => inside(b, p[q]!, p[q + 1]!, p[q + 2]!, 0))
      }),
    )
  )
    return Ok({
      regions: [{ worst: only!.worst, bounds: within(only!.bounds, whole), volume: v }],
      film: 0,
    })
  const found = clusters.map((c) => ({
    worst: c.worst,
    bounds: within(c.bounds, whole),
    volume: 0,
  }))
  // the small ones first: a spot in the middle of a wide region keeps its own material
  const order = clusters
    .map((_, i) => i)
    .sort((a, b) => diagonal(clusters[a]!.bounds) - diagonal(clusters[b]!.bounds))
  const covers = order.map((i) => outermost(clusters[i]!.cover))
  // from the triangles, not by booleans: the kernel's were off by up to a quarter of a region
  let before = v
  volumesInBoxes(p, ix, tris, covers).forEach((x, k) => {
    found[order[k]!]!.volume = Math.max(0, x)
    before -= Math.max(0, x)
  })
  if (before <= EPSILON_VOLUME) return Ok({ regions: found, film: Math.max(0, before) })
  const left = leftOf(s, solid, covers.flat(), v - before)
  if (left.isErr()) return Err(left.unwrapErr())
  const { mesh, isOwn } = left.unwrap()
  const { positions: q, indices: jx, triangleOriginal, triangleFace } = mesh
  const { of, n } = solidPieces(q, jx)
  const parts = Array.from({ length: n }, () => ({
    tris: [] as number[],
    own: [] as number[],
    box: emptyBox(),
  }))
  of.forEach((k, t) => {
    const part = parts[k]!
    part.tris.push(t)
    if (isOwn(triangleOriginal[t]!, triangleFace[t]!)) part.own.push(t)
    for (let c = 0; c < 3; c++) grow(part.box, q, jx[3 * t + c]!)
  })
  const uf = unionFind(clusters.length)
  const cores: { readonly of: number; readonly box: Box; readonly volume: number }[] = []
  for (const part of parts) {
    const w = Math.abs(volumeOf(q, jx, part.tris))
    if (w <= threshold * areaOf(q, jx, part.own) + EPSILON_VOLUME) {
      continue
    }
    // the cut left its corners on the boxes of the covers it touches
    const touched = clusters.flatMap(({ cover }, i) => {
      const near = cover.filter((b) => boxGap(b, part.box) <= CUT_TOLERANCE)
      const meets = part.tris.some((t) =>
        [0, 1, 2].some((c) => {
          const o = 3 * jx[3 * t + c]!
          return near.some((b) => inside(b, q[o]!, q[o + 1]!, q[o + 2]!, CUT_TOLERANCE))
        }),
      )
      return meets ? [i] : []
    })
    // none only by rounding: then the nearest
    const first =
      touched[0] ??
      clusters.reduce(
        (a, c, i) => (boxGap(c.bounds, part.box) < boxGap(clusters[a]!.bounds, part.box) ? i : a),
        0,
      )
    for (const i of touched) uf.join(first, i)
    cores.push({ of: first, box: part.box, volume: w })
  }
  const regions = new Map<number, { worst: Farthest; bounds: Box; volume: number }>()
  found.forEach((f, i) => {
    const r = regions.get(uf.find(i))
    if (r === undefined) regions.set(uf.find(i), f)
    else {
      if (f.worst.dev > r.worst.dev) r.worst = f.worst
      f.bounds.forEach((x) => include(r.bounds, x))
      r.volume += f.volume
    }
  })
  for (const core of cores) {
    const r = regions.get(uf.find(core.of))!
    core.box.forEach((x) => include(r.bounds, x))
    r.volume += core.volume
  }
  const core = cores.reduce((x, c) => x + c.volume, 0)
  return Ok({ regions: [...regions.values()], film: Math.max(0, before - core) })
}

/** How far the volume that a cut takes may be off (mm³, and as a part of what is left). */
const LEFT_VOLUME = [0.02, 1e-4] as const

/**
 * What the boxes leave of a piece, as a mesh. They hold the volume `held` of it, and the kernel does not
 * always take that much: some solids lose or keep a part of a cut, whichever way they are turned
 * and however the boxes are changed. The same piece made the other way (`pieceSolidOf`) is cut
 * right then; when none fits, the nearer one is taken.
 */
function leftOf(
  s: SolidPort,
  solid: (other: boolean) => AppResult<PieceSolid>,
  boxes: readonly Box[],
  held: number,
): AppResult<Pick<PieceSolid, 'isOwn'> & { readonly mesh: MeshOut }> {
  const cover = collect(
    boxes.map((b) => s.reserveOriginalId().andThen((id) => s.fromMesh(boxMesh(b), id))),
  ).andThen((x) => s.union(x))
  if (cover.isErr()) return Err(cover.unwrapErr())
  const cut = (other: boolean) =>
    solid(other).andThen(({ solid: piece, isOwn }) =>
      s.volume(piece).andThen((whole) =>
        s.subtract(piece, cover.unwrap()).andThen((rest) =>
          s.volume(rest).map((v) => ({
            rest,
            isOwn,
            off: Math.abs(whole - v - held),
            fits: Math.abs(whole - v - held) <= LEFT_VOLUME[0] + LEFT_VOLUME[1] * v,
          })),
        ),
      ),
    )
  const first = cut(false)
  const second = first.isOk() && first.unwrap().fits ? first : cut(true)
  const best =
    first.isErr() || (second.isOk() && second.unwrap().off < first.unwrap().off) ? second : first
  return best.andThen(({ rest, isOwn }) => s.toMesh(rest).map((mesh) => ({ mesh, isOwn })))
}

/** The boxes that no other holds. */
const outermost = (boxes: readonly Box[]): Box[] =>
  boxes.filter(
    (b, i) =>
      !boxes.some(
        (o, j) =>
          i !== j &&
          b.every((x) => inside(o, ...x, 0)) &&
          (j < i || !o.every((x) => inside(b, ...x, 0))),
      ),
  )

/** How far a corner of a cut may lie from the box that cut it (mm; meshes are single precision). */
const CUT_TOLERANCE = 1e-3

/**
 * The signed volume within the triangles `tris` (divergence theorem), about one of their corners:
 * shells that touch may share their closing triangles, which far from the origin would count.
 */
function volumeOf(p: Float32Array, ix: Uint32Array, tris: readonly number[]): number {
  if (tris.length === 0) return 0
  const o = 3 * ix[3 * tris[0]!]!
  let v = 0
  for (const t of tris) {
    const [a, b, c] = [0, 1, 2].map((k) => {
      const q = 3 * ix[3 * t + k]!
      return [p[q]! - p[o]!, p[q + 1]! - p[o + 1]!, p[q + 2]! - p[o + 2]!] as const
    }) as [Vec3, Vec3, Vec3]
    v +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) -
      a[1] * (b[0] * c[2] - b[2] * c[0]) +
      a[2] * (b[0] * c[1] - b[1] * c[0])
  }
  return v / 6
}

/** The area of the triangles `tris` (mm²). */
function areaOf(p: Float32Array, ix: Uint32Array, tris: readonly number[]): number {
  let area = 0
  for (const t of tris) {
    const [a, b, c] = [3 * ix[3 * t]!, 3 * ix[3 * t + 1]!, 3 * ix[3 * t + 2]!]
    const u = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!] as const
    const v = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!] as const
    area +=
      Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) /
      2
  }
  return area
}

interface KindRegions {
  readonly pieces: ComparePiece[]
  readonly below: { count: number; volume: number }
  /** The largest deviation found (exact when over the threshold). */
  readonly max: number
  readonly volume: number
  readonly offcuts: { count: number; volume: number }
  /** The pieces with regions (deviating samples), by component index. */
  readonly shown: number[]
}

/**
 * The regions of one kind's boolean result `m`. `own` is the original id of the deviating side
 * (the reference's for missing, the part's for extra), `partId` the part's (its triangles carry
 * surface indices), `other` the surface distances are measured to. A piece is split into
 * regions where its deviating samples (over the threshold) are apart: a thin facet sliver
 * along a wall must not join a notch and a rebate into one region. Each region has the volume of
 * its own material (`pieceRegions`); the films between them count as noise (DF1398). `clipIds`:
 * the faces where the sheet was cut apart (DF90): no contact with the other surface, measured as
 * the deviating side's. `beyond`: `m` is what lies past the slots, waste unless it meets the
 * reference; elsewhere only a piece loose on all sides is (DF1384: one that hangs on the cut-away
 * waste is not, and is reported).
 */
function regionsOf(
  kind: 'missing' | 'extra',
  m: MeshOut,
  own: number,
  partId: number,
  other: MeshBvh,
  mine: MeshBvh,
  threshold: number,
  steps: Steps,
  s: SolidPort,
  solid: Solid,
  clipIds?: ReadonlySet<number>,
  beyond = false,
): AppResult<KindRegions> {
  const { positions: p, indices: ix } = m
  const { of, n } = solidPieces(p, ix)
  const volume = new Float64Array(n)
  const box: Box[] = []
  const ownTris: number[][] = []
  const partTris: number[][] = []
  /** Per piece its triangles on the other surface (neither own nor, for extra, the part's). */
  const otherTris: number[][] = []
  const pieceTris: number[][] = []
  const touchesOther = new Uint8Array(n)
  const touchesClip = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    box.push(emptyBox())
    ownTris.push([])
    partTris.push([])
    otherTris.push([])
    pieceTris.push([])
  }
  for (let t = 0; t < of.length; t++) {
    const k = of[t]!
    pieceTris[k]!.push(t)
    const i0 = ix[3 * t]!,
      i1 = ix[3 * t + 1]!,
      i2 = ix[3 * t + 2]!
    const ax = p[3 * i0]!,
      ay = p[3 * i0 + 1]!,
      az = p[3 * i0 + 2]!
    const bx = p[3 * i1]!,
      by = p[3 * i1 + 1]!,
      bz = p[3 * i1 + 2]!
    const cx = p[3 * i2]!,
      cy = p[3 * i2 + 1]!,
      cz = p[3 * i2 + 2]!
    // signed volume of the tetrahedron with the origin (divergence theorem)
    volume[k] =
      volume[k]! +
      (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
    grow(box[k]!, p, i0)
    grow(box[k]!, p, i1)
    grow(box[k]!, p, i2)
    const orig = m.triangleOriginal[t]!
    if (clipIds?.has(orig) === true) {
      // the part's material goes on behind the cut: as far from the reference as it is there
      touchesClip[k] = 1
      ownTris[k]!.push(t)
      continue
    }
    if (orig === partId) partTris[k]!.push(t)
    else touchesOther[k] = 1
    if (orig === own) ownTris[k]!.push(t)
    else otherTris[k]!.push(t)
  }
  const out = {
    pieces: [] as ComparePiece[],
    below: { count: 0, volume: 0 },
    volume: 0,
    offcuts: { count: 0, volume: 0 },
    shown: [] as number[],
  }
  let max = 0
  const fans = fansOf(ix, p.length / 3)
  /** Per triangle: of its piece's own side. */
  const side = new Uint8Array(of.length)
  for (const tris of ownTris) for (const t of tris) side[t] = 1
  const corners = {
    own: new Float64Array(p.length / 3).fill(NaN),
    wall: new Float64Array(p.length / 3).fill(NaN),
  }
  for (let k = 0; k < n; k++) {
    const v = Math.abs(volume[k]!)
    // extra material that never meets the reference: a loose piece of the part (a frame cut
    // free by a through profile), not a deviation
    if (kind === 'extra' && touchesOther[k] === 0 && (beyond || touchesClip[k] === 0)) {
      out.offcuts.count++
      out.offcuts.volume += v
      continue
    }
    const diag = diagonal(box[k]!)
    // a piece cannot be further from the other surface than its own size: noise without a query
    if (v <= EPSILON_VOLUME || diag < threshold) {
      out.below.count++
      out.below.volume += v
      continue
    }
    if (k % 16 === 0) {
      const step = steps.step({ done: k, total: n, label: `Measuring ${kind} material` })
      if (step.isErr()) return Err(step.unwrapErr())
    }
    const h = Math.max(diag / 32, threshold)
    const tris = ownTris[k]!
    const near = otherTris[k]!
    const bvhOf = (list: readonly number[]): MeshBvh | undefined => {
      const sub = new Uint32Array(list.length * 3)
      list.forEach((t, i) => sub.set(ix.subarray(3 * t, 3 * t + 3), 3 * i))
      return list.length === 0 ? undefined : new MeshBvh(p, sub)
    }
    const [local, ownLocal] = [near, tris].map((list) => {
      let made: { readonly bvh: MeshBvh | undefined } | undefined
      return () => (made ??= { bvh: bvhOf(list) }).bvh
    }) as [() => MeshBvh | undefined, () => MeshBvh | undefined]
    const shared = (t: number) => sharedEdges(ix, fans, side, t)
    const samples: Samples = { xyz: [], dev: [], cell: [], grid: [], step: [] }
    const hints = { local: -1, other: -1 }
    for (const t of tris)
      deviatingSamples(p, ix, t, other, local, shared(t), corners.own, h, threshold, samples, hints)
    // DF1384: the coarse grid has only the rim of a thin deep hole's ends, where nothing deviates.
    // A skin's volume is at most its own area × the threshold; more than that is looked at closely
    if (samples.dev.length === 0 && v > threshold * areaOf(p, ix, tris))
      for (const t of tris)
        deviatingSamples(
          p,
          ix,
          t,
          other,
          local,
          shared(t),
          corners.own,
          threshold,
          threshold,
          samples,
          hints,
          SAMPLES_FINE,
        )
    const back = { local: -1, other: -1 }
    const toOther: Deviation = (x, y, z) => {
      const o = other.closest(x, y, z, threshold, hints.other)
      hints.other = o.triangle
      return o.distance
    }
    const toMine: Deviation = (x, y, z) => {
      const o = mine.closest(x, y, z, threshold, back.other)
      back.other = o.triangle
      return o.distance
    }
    const nearest = { own: -1, wall: -1 }
    const sides: Sides = {
      own: (t) => side[t] === 1,
      at: (o) => (o ? toOther : toMine),
      over: (o, x, y, z) => {
        const by = o ? 'own' : 'wall'
        const near = (o ? other : mine).within(x, y, z, threshold, nearest[by])
        if (near >= 0) nearest[by] = near
        return near < 0
      },
      clear: (o, a, b) => (o ? other : mine).clear(a, b, threshold),
    }
    const groupsOf = (find: FindSample) => sampleClusters(samples, find, ix, h, sides, threshold)
    let clusters: Cluster[] = []
    if (holdsNoFilm(samples, p, ix, tris, v, box[k]!, threshold)) {
      const groups = groupsOf(sampleIndex(samples))
      if (groups.length === 1)
        clusters = [{ worst: worstOf(samples, groups[0]!), bounds: box[k]!, cover: [box[k]!] }]
    }
    if (clusters.length === 0) {
      // DF1398: the wall of a hole left out lies deep in the piece, also where the own side's grid
      // steps over the hole or a film hides it from the rule above
      for (const t of near)
        deviatingSamples(
          p,
          ix,
          t,
          mine,
          ownLocal,
          shared(t),
          corners.wall,
          h,
          threshold,
          samples,
          back,
          SAMPLES_WALL,
        )
      const find = sampleIndex(samples)
      const found = withFarthest(samples, groupsOf(find), sides, ownLocal, p, ix, threshold)
      const [only] = found
      clusters =
        found.length === 1 &&
        coversWhole(samples, only!, sides, p, ix, pieceTris[k]!, box[k]!, threshold)
          ? [{ worst: only!.worst, bounds: box[k]!, cover: [box[k]!] }]
          : found.map(({ members, worst }) =>
              clusterOf(samples, find, members, worst, p, ix, sides, threshold, h),
            )
    }
    if (clusters.length === 0) {
      out.below.count++
      out.below.volume += v
      continue
    }
    // the stats count what is over the threshold; `below` the rest (DF90: a missing volume
    // of 17.5 mm³ beside a maxMissing of 0)
    out.shown.push(k)
    const pieceSolid = (s: SolidPort) => (other: boolean) =>
      pieceSolidOf(
        s,
        m,
        solid,
        pieceTris[k]!,
        v,
        box[k]!,
        (t) => side[t] === 1,
        (original) => original === own || clipIds?.has(original) === true,
        other,
      )
    const found = s.scope((x) =>
      pieceRegions(x, m, pieceTris[k]!, pieceSolid(x), v, box[k]!, clusters, threshold),
    )
    if (found.isErr()) return Err(found.unwrapErr())
    const { regions, film } = found.unwrap()
    for (const r of regions) out.volume += r.volume
    if (film > EPSILON_VOLUME) {
      out.below.count++
      out.below.volume += film
    }
    for (const { worst, bounds: b, volume: regionVolume } of regions) {
      const dev = worst.dev
      if (dev > max) max = dev
      // the part surfaces bounding the region
      const surfaces = new Map<number, number>()
      let partArea = 0
      for (const t of partTris[k]!) {
        const i0 = 3 * ix[3 * t]!,
          i1 = 3 * ix[3 * t + 1]!,
          i2 = 3 * ix[3 * t + 2]!
        const cx = (p[i0]! + p[i1]! + p[i2]!) / 3
        const cy = (p[i0 + 1]! + p[i1 + 1]! + p[i2 + 1]!) / 3
        const cz = (p[i0 + 2]! + p[i1 + 2]! + p[i2 + 2]!) / 3
        if (!inside(b, cx, cy, cz, 1e-6)) continue
        const ux = p[i1]! - p[i0]!,
          uy = p[i1 + 1]! - p[i0 + 1]!,
          uz = p[i1 + 2]! - p[i0 + 2]!
        const vx = p[i2]! - p[i0]!,
          vy = p[i2 + 1]! - p[i0 + 1]!,
          vz = p[i2 + 2]! - p[i0 + 2]!
        const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
        partArea += area
        const f = m.triangleFace[t]!
        surfaces.set(f, (surfaces.get(f) ?? 0) + area)
      }
      out.pieces.push({
        kind,
        volume: regionVolume,
        maxDev: dev,
        at: [...worst.at],
        bounds: b,
        surfaces: [...surfaces]
          .sort((x, y) => y[1] - x[1])
          .slice(0, SURFACES_MAX)
          .map(([index, area]) => ({ index, area })),
        partArea,
      })
    }
  }
  return Ok({ ...out, max })
}

/** The triangles of the pieces `shown` of a boolean result as a soup (9 floats each). */
function pieceSoup(m: MeshOut, shown: readonly number[]): Float32Array {
  if (shown.length === 0) return new Float32Array(0)
  const { positions: p, indices: ix } = m
  const { of } = solidPieces(p, ix)
  const keep = new Set(shown)
  const out: number[] = []
  for (let t = 0; t < of.length; t++) {
    if (!keep.has(of[t]!)) continue
    for (let k = 0; k < 3; k++) {
      const v = 3 * ix[3 * t + k]!
      out.push(p[v]!, p[v + 1]!, p[v + 2]!)
    }
  }
  return Float32Array.from(out)
}

const score = (x: ComparePiece) => x.maxDev * x.volume

function ranked(pieces: ComparePiece[]): { pieces: ComparePiece[]; more?: number } {
  pieces.sort((a, b) => score(b) - score(a))
  return pieces.length > COMPARE_PIECES_MAX
    ? { pieces: pieces.slice(0, COMPARE_PIECES_MAX), more: pieces.length - COMPARE_PIECES_MAX }
    : { pieces }
}

/** Volume of a closed indexed mesh (divergence theorem). */
export function meshVolume(m: IndexedMesh): number {
  let v = 0
  const p = m.positions
  const ix = m.triangles
  for (let t = 0; t < ix.length; t += 3) {
    const a = 3 * ix[t]!,
      b = 3 * ix[t + 1]!,
      c = 3 * ix[t + 2]!
    v +=
      p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) -
      p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) +
      p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!)
  }
  return v / 6
}

/** A reference with its triangles turned over (an inside-out export). */
export function flipped(m: IndexedMesh): IndexedMesh {
  const t = Uint32Array.from(m.triangles)
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i + 1]!
    t[i + 1] = t[i + 2]!
    t[i + 2] = a
  }
  return { ...m, triangles: t }
}

/** A closed box mesh (outward), for the volume of a region's material. */
function boxMesh(b: Box): IndexedMesh {
  const positions = new Float64Array(24)
  for (let i = 0; i < 8; i++) {
    positions[3 * i] = b[i & 1 ? 1 : 0][0]
    positions[3 * i + 1] = b[i & 2 ? 1 : 0][1]
    positions[3 * i + 2] = b[i & 4 ? 1 : 0][2]
  }
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ]
  const triangles = new Uint32Array(quads.flatMap(([a, b2, c, d]) => [a!, b2!, c!, a!, c!, d!]))
  return { positions, triangles, faces: new Uint32Array(12) }
}

/**
 * The placed reference ready for compares (DF60 P5 performance): the soup in the part frame (for
 * the height maps), welded, turned outward when it is closed and inside out, with its volume and
 * a BVH of its surface (for `maxDev` and the overlay's signed distances). The worker keeps it per
 * file and placement, so a compare after a design edit does not weld or index it again.
 */
export interface PreparedReference {
  readonly placed: Float64Array
  readonly mesh: IndexedMesh
  readonly closed: boolean
  readonly volume: number
  readonly bvh: MeshBvh
}

/** Places `soup` (source units) with `matrix` and prepares it (see `PreparedReference`). */
export function prepareReference(soup: Float32Array, matrix: readonly number[]): PreparedReference {
  const placed = transformSoup(soup, matrix)
  const welded = weldSoup(placed)
  const closed = isClosed(welded)
  const v = closed ? meshVolume(welded) : 0
  // an inside-out export (negative volume) would subtract the wrong side
  const mesh = v < 0 ? flipped(welded) : welded
  return {
    placed,
    mesh,
    closed,
    volume: Math.abs(v),
    bvh: new MeshBvh(mesh.positions, mesh.triangles),
  }
}

/** Options of `compareBoolean`. */
export interface BooleanOptions {
  /**
   * Keeps the reference solid in the kernel under this key across runs (`SolidPort.kept`; the
   * file and placement must identify it), so a re-run does not build it again.
   */
  readonly keepAs?: string | undefined
  /** Receives the missing pieces over the threshold as a soup (part frame), for the overlay. */
  readonly onMissing?: ((soup: Float32Array) => void) | undefined
  /** The outlines of the through profiles: what tells waste and other parts from this one. */
  readonly waste?: WasteLoops | undefined
  /** Compares only this height range (part frame Z): a board not quite the model's thickness. */
  readonly heights?: readonly [number, number] | undefined
}

type Rings = readonly (readonly (readonly [number, number])[])[]

/**
 * The outlines the part's through profiles cut, in the part frame's XY (DF90, DF1384): what tells
 * the waste of a sheet from the part, also where tabs or a skin hold them together. One entry per
 * outline.
 */
export interface WasteLoops {
  readonly loops: readonly {
    /** The wall the profile leaves on the part, a hair away from the part. */
    readonly wall: Rings
    /** The far side of its slot (none where the slot takes the whole opening). */
    readonly far: Rings
    /** The part lies inside the wall (an outside profile), else outside it (an opening). */
    readonly outside: boolean
    /** The slot's height range (part frame Z): above it the profile cuts nothing. */
    readonly slot: readonly [number, number]
  }[]
}

const RINGS = z.array(z.array(z.tuple([z.number(), z.number()])))
export const WasteLoopsSchema = z.object({
  loops: z.array(
    z.object({
      wall: RINGS,
      far: RINGS,
      outside: z.boolean(),
      slot: z.tuple([z.number(), z.number()]),
    }),
  ),
})

/** A prism of `rings` from `z0` to `z1` (outward, counter-clockwise from outside). */
function ringPrism(
  rings: readonly (readonly (readonly [number, number])[])[],
  cap: Uint32Array,
  z0: number,
  z1: number,
): IndexedMesh {
  const n = rings.reduce((a, r) => a + r.length, 0)
  const positions = new Float64Array(6 * n)
  let i = 0
  for (const r of rings)
    for (const [x, y] of r) {
      positions.set([x, y, z0], 3 * i)
      positions.set([x, y, z1], 3 * (n + i))
      i++
    }
  const tri: number[] = []
  for (let t = 0; t < cap.length; t += 3) {
    tri.push(n + cap[t]!, n + cap[t + 1]!, n + cap[t + 2]!)
    tri.push(cap[t]!, cap[t + 2]!, cap[t + 1]!)
  }
  let first = 0
  for (const r of rings) {
    for (let k = 0; k < r.length; k++) {
      const a = first + k
      const b = first + ((k + 1) % r.length)
      tri.push(a, b, n + b, a, n + b, n + a)
    }
    first += r.length
  }
  const triangles = new Uint32Array(tri)
  return { positions, triangles, faces: new Uint32Array(triangles.length / 3) }
}

/** What the sheet's material is, as far as the through profiles tell (part frame). */
interface Sheet {
  /**
   * What is compared: the parts the reference has material in (without a profile that cuts a part
   * free, everything round the openings) and what the slots leave out of their height range.
   */
  readonly mine?: Solid | undefined
  /** Beyond the slots: frames and slugs. Waste, unless the reference reaches into it. */
  readonly beyond?: Solid | undefined
  /** The slots: tabs and skins are all that is left there. */
  readonly slots?: Solid | undefined
  /** Parts cut out of the same sheet that the reference has no material in, one solid each. */
  readonly others: readonly Solid[]
  /** The faces the solids above cut (no contact with the reference). */
  readonly ids: ReadonlySet<number>
}

/** Cells along each side of the grid of `staysOff`. */
const OFF_CELLS = 256

/**
 * Whether the reference surely has nothing beyond the slots (`Sheet.beyond`): no triangle's box,
 * seen from above, meets a cell of a grid over both that the far side of a slot crosses or that
 * lies beyond it. False only says that it may.
 */
function staysOff(loops: WasteLoops['loops'], part: IndexedMesh, reference: IndexedMesh): boolean {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const { positions: p } of [part, reference])
    for (let v = 0; v < p.length; v += 3) {
      b[0] = Math.min(b[0], p[v]!)
      b[1] = Math.min(b[1], p[v + 1]!)
      b[2] = Math.max(b[2], p[v]!)
      b[3] = Math.max(b[3], p[v + 1]!)
    }
  const N = OFF_CELLS
  const [w, h] = [(b[2] - b[0]) / N || 1, (b[3] - b[1]) / N || 1]
  const cell = (x: number, low: number, size: number): number =>
    Math.min(N - 1, Math.max(0, Math.floor((x - low) / size)))
  // 1: beyond. From the largest loop to the smallest, as `sheetOf` reads them
  const beyond = new Uint8Array(N * N).fill(loops.some((l) => l.outside) ? 1 : 0)
  const crossed = new Uint8Array(N * N)
  for (const l of [...loops].sort((p, q) => ringArea(q.wall) - ringArea(p.wall))) {
    for (let j = 0; j < N; j++) {
      const y = b[1] + (j + 0.5) * h
      const cuts: number[] = []
      for (const r of l.far)
        for (let k = 0; k < r.length; k++) {
          const [ax, ay] = r[k]!
          const [bx, by] = r[(k + 1) % r.length]!
          if (ay > y !== by > y) cuts.push(ax + ((y - ay) / (by - ay)) * (bx - ax))
        }
      cuts.sort((p, q) => p - q)
      for (let i = 0, c = 0; i < N; i++) {
        while (c < cuts.length && cuts[c]! < b[0] + (i + 0.5) * w) c++
        if (c % 2 === 1) beyond[j * N + i] = l.outside ? 0 : 1
      }
    }
    for (const r of l.far)
      for (let k = 0; k < r.length; k++) {
        const [ax, ay] = r[k]!
        const [bx, by] = r[(k + 1) % r.length]!
        // in steps of at most a cell, each with the box of its ends
        const n = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax) / w, Math.abs(by - ay) / h)))
        for (let q = 0; q < n; q++) {
          const [x0, x1] = [ax + ((bx - ax) * q) / n, ax + ((bx - ax) * (q + 1)) / n]
          const [y0, y1] = [ay + ((by - ay) * q) / n, ay + ((by - ay) * (q + 1)) / n]
          for (let j = cell(Math.min(y0, y1), b[1], h); j <= cell(Math.max(y0, y1), b[1], h); j++)
            for (let i = cell(Math.min(x0, x1), b[0], w); i <= cell(Math.max(x0, x1), b[0], w); i++)
              crossed[j * N + i] = 1
        }
      }
  }
  /** Such cells left of and below each cell corner. */
  const sum = new Int32Array((N + 1) * (N + 1))
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++)
      sum[(j + 1) * (N + 1) + i + 1] =
        (beyond[j * N + i]! | crossed[j * N + i]!) +
        sum[j * (N + 1) + i + 1]! +
        sum[(j + 1) * (N + 1) + i]! -
        sum[j * (N + 1) + i]!
  const { positions: p, triangles: ix } = reference
  for (let t = 0; t < ix.length; t += 3) {
    const [q, r, s] = [3 * ix[t]!, 3 * ix[t + 1]!, 3 * ix[t + 2]!]
    const i0 = cell(Math.min(p[q]!, p[r]!, p[s]!), b[0], w)
    const i1 = cell(Math.max(p[q]!, p[r]!, p[s]!), b[0], w) + 1
    const j0 = cell(Math.min(p[q + 1]!, p[r + 1]!, p[s + 1]!), b[1], h)
    const j1 = cell(Math.max(p[q + 1]!, p[r + 1]!, p[s + 1]!), b[1], h) + 1
    if (
      sum[j1 * (N + 1) + i1]! -
        sum[j0 * (N + 1) + i1]! -
        sum[j1 * (N + 1) + i0]! +
        sum[j0 * (N + 1) + i0]! >
      0
    )
      return false
  }
  return true
}

/** A part of the sheet: what lies within `wall`, but not within the rings of `less`. */
interface SheetPart {
  readonly solid: Solid
  readonly wall: Rings
  readonly less: readonly Rings[]
}

/** The ball round a probe has more than `EPSILON_VOLUME` (4.2e-3 mm³). */
const PROBE_RADIUS = 0.1
/** Faces of the reference that `probesOf` looks under, and how deep (mm). */
const PROBE_FACES = 8
const PROBE_DEPTHS = [0.2, 1, 3]

/** Points in the reference with a ball of `PROBE_RADIUS` round them in it, under its largest faces. */
function probesOf({ mesh, bvh }: PreparedReference): Vec3[] {
  const { positions: p, triangles: ix } = mesh
  /** Twice the area vector of triangle `t`, and its centre. */
  const face = (t: number): [Vec3, Vec3] => {
    const [a, b, c] = [3 * ix[3 * t]!, 3 * ix[3 * t + 1]!, 3 * ix[3 * t + 2]!]
    const [ux, uy, uz] = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!]
    const [vx, vy, vz] = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!]
    return [
      [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx],
      [
        (p[a]! + p[b]! + p[c]!) / 3,
        (p[a + 1]! + p[b + 1]! + p[c + 1]!) / 3,
        (p[a + 2]! + p[b + 2]! + p[c + 2]!) / 3,
      ],
    ]
  }
  const largest: { n: Vec3; at: Vec3; size: number }[] = []
  for (let t = 0; t < ix.length / 3; t++) {
    const [n, at] = face(t)
    const size = Math.hypot(...n)
    if (largest.length === PROBE_FACES && size <= largest[PROBE_FACES - 1]!.size) continue
    largest.push({ n, at, size })
    largest.sort((x, y) => y.size - x.size)
    largest.length = Math.min(largest.length, PROBE_FACES)
  }
  return largest.flatMap(({ n, at, size }) =>
    PROBE_DEPTHS.map((d): Vec3 => {
      const by = d / size
      return [at[0] - n[0] * by, at[1] - n[1] * by, at[2] - n[2] * by]
    }).filter((x) => bvh.signedDistance(...x) < -PROBE_RADIUS),
  )
}

/** Whether the ball round `probe` lies in the part, which reaches from `z0` to `z1`. */
function holdsProbe({ wall, less }: SheetPart, [x, y, z]: Vec3, z0: number, z1: number): boolean {
  /** The distance to the rings, negative within them (even-odd). */
  const distance = (rings: Rings): number => {
    let within = false
    let best = Infinity
    for (const r of rings)
      for (let k = 0; k < r.length; k++) {
        const [ax, ay] = r[k]!
        const [bx, by] = r[(k + 1) % r.length]!
        if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) within = !within
        const [ux, uy] = [bx - ax, by - ay]
        const l2 = ux * ux + uy * uy
        const f = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ux + (y - ay) * uy) / l2)) : 0
        best = Math.min(best, Math.hypot(x - ax - f * ux, y - ay - f * uy))
      }
    return within ? -best : best
  }
  return (
    z - PROBE_RADIUS > z0 &&
    z + PROBE_RADIUS < z1 &&
    distance(wall) < -PROBE_RADIUS &&
    less.every((r) => distance(r) > PROBE_RADIUS)
  )
}

const ringArea = (rings: Rings): number => {
  let a = 0
  for (const r of rings)
    for (let k = 0; k < r.length; k++) {
      const [x0, y0] = r[k]!
      const [x1, y1] = r[(k + 1) % r.length]!
      a += (x0 * y1 - x1 * y0) / 2
    }
  return Math.abs(a)
}

/**
 * Reads the sheet over the box `b` from the profiles' loops (DF1384): the loops from the largest
 * to the smallest, so the innermost one round a place decides (a part nested in a cut-out's slug
 * is a part, its own openings are waste again). `ref` tells the parts it belongs to from others.
 * Every place is in exactly one of the solids, so each is cut out by itself, in one step: material
 * cut away along the same wall twice leaves slivers there, a slot's width from the part (DF1394).
 */
function sheetOf(
  s: SolidPort,
  loops: WasteLoops['loops'],
  b: Box,
  ref: Solid,
  reference: PreparedReference,
): AppResult<Sheet | undefined> {
  if (loops.length === 0) return Ok(undefined)
  const ids = new Set<number>()
  const make = (mesh: IndexedMesh) =>
    s.reserveOriginalId().andThen((id) => {
      ids.add(id)
      return s.fromMesh(mesh, id)
    })
  const prism = (rings: Rings, z0: number, z1: number): AppResult<Solid | undefined> => {
    if (rings.length === 0 || z1 <= z0) return Ok(undefined)
    return s
      .triangulate(rings.map((r) => r.map(([x, y]) => [x, y] as Vec2)))
      .andThen((cap) => make(ringPrism(rings, cap, z0, z1)))
  }
  const minus = (a: Solid | undefined, c: Solid | undefined): AppResult<Solid | undefined> =>
    a === undefined || c === undefined ? Ok(a) : s.subtract(a, c)
  const plus = (a: Solid | undefined, c: Solid | undefined): AppResult<Solid | undefined> =>
    a === undefined || c === undefined ? Ok(a ?? c) : s.union([a, c])

  const [z0, z1] = [b[0][2], b[1][2]]
  const nested = [...loops].sort((p, q) => ringArea(q.wall) - ringArea(p.wall))
  const box = make(boxMesh(b))
  if (box.isErr()) return Err(box.unwrapErr())
  // a frame lies round the outlines only where a profile cuts one free, else the part itself
  const framed = nested.some((l) => l.outside)
  let beyond: Solid | undefined = framed ? box.unwrap() : undefined
  let ground: Solid | undefined = framed ? undefined : box.unwrap()
  let slots: Solid | undefined
  /** Over and under the slots, where their profiles cut nothing. */
  let uncut: Solid | undefined
  /** The parts so far, each without what the smaller loops take from it. */
  let parts: SheetPart[] = []
  for (const l of nested) {
    const wall = prism(l.wall, z0, z1)
    const far = prism(l.far, z0, z1)
    if (wall.isErr()) return Err(wall.unwrapErr())
    if (far.isErr()) return Err(far.unwrapErr())
    const [outer, inner] = l.outside ? [far.unwrap(), wall.unwrap()] : [wall.unwrap(), far.unwrap()]
    const [round, hole] = l.outside ? [l.far, l.wall] : [l.wall, l.far]
    // the slot over its own heights (`b` is 1 mm larger than the part)
    const low = l.slot[0] <= z0 + 1 + 1e-6 ? z0 : l.slot[0]
    const high = l.slot[1] >= z1 - 1 - 1e-6 ? z1 : l.slot[1]
    const ring = (from: number, to: number) =>
      prism(l.outside ? l.far : l.wall, from, to).andThen((o) => minus(o, inner))
    // only its volume is asked for: a prism with a hole does, and cutting the one side out of the
    // other took the library up to 0.5 s, as their caps lie in one plane (DF1409). What the part
    // is cut by (`uncut`) stays as it is: other triangles there move the samples
    const slot = prism(
      round.length === 0 ? [] : [...round, ...hole.map((x) => [...x].reverse())],
      low,
      high,
    )
    const band = slot.andThen((o) => minus(slots, outer).andThen((rest) => plus(rest, o)))
    if (band.isErr()) return Err(band.unwrapErr())
    slots = band.unwrap()
    let off = minus(uncut, outer)
    for (const [from, to] of [
      [z0, low],
      [high, z1],
    ] as const)
      off = off.andThen((o) => ring(from, to).andThen((x) => plus(o, x)))
    if (off.isErr()) return Err(off.unwrapErr())
    uncut = off.unwrap()
    const around = minus(ground, outer)
    if (around.isErr()) return Err(around.unwrapErr())
    ground = around.unwrap()
    const rest = minus(beyond, outer).andThen((r) => (l.outside ? Ok(r) : plus(r, inner)))
    if (rest.isErr()) return Err(rest.unwrapErr())
    beyond = rest.unwrap()
    const left: SheetPart[] = []
    for (const p of parts) {
      const cut = minus(p.solid, outer)
      if (cut.isErr()) return Err(cut.unwrapErr())
      left.push({ ...p, solid: cut.unwrap()!, less: [...p.less, round] })
    }
    if (l.outside && inner !== undefined) left.push({ solid: inner, wall: l.wall, less: [] })
    parts = left
  }
  const others: Solid[] = []
  let mine = plus(ground, uncut)
  const probes = parts.length === 0 ? [] : probesOf(reference)
  for (const p of parts) {
    if (!probes.some((x) => holdsProbe(p, x, z0, z1))) {
      const shared = s.scope((k) => k.intersect(p.solid, ref).andThen((x) => k.volume(x)))
      if (shared.isErr()) return Err(shared.unwrapErr())
      if (shared.unwrap() <= EPSILON_VOLUME) {
        others.push(p.solid)
        continue
      }
    }
    mine = mine.andThen((m) => plus(m, p.solid))
  }
  return mine.map((m) => ({ mine: m, beyond, slots, others, ids }))
}

/** The height range `heights` over both meshes and a bit more. */
function slabOf(
  part: IndexedMesh,
  { placed }: PreparedReference,
  heights: readonly [number, number],
): Box {
  const box = emptyBox()
  for (const p of [part.positions, placed])
    for (let v = 0; v < p.length; v += 3)
      for (let c = 0; c < 2; c++) {
        box[0][c] = Math.min(box[0][c]!, p[v + c]! - 1)
        box[1][c] = Math.max(box[1][c]!, p[v + c]! + 1)
      }
  box[0][2] = heights[0]
  box[1][2] = heights[1]
  return box
}

/** A board so much thicker or thinner than the model is the same board (mm). */
const BOARD_GIVE = 1

/**
 * The heights the match looks at: a real board is a little thicker or thinner than the model, and
 * that layer above or below is no difference. Undefined without one.
 */
export function boardHeights(
  { placed }: PreparedReference,
  stock: StockSize,
): [number, number] | undefined {
  let lo = Infinity
  let hi = -Infinity
  for (let i = 2; i < placed.length; i += 3) {
    lo = Math.min(lo, placed[i]!)
    hi = Math.max(hi, placed[i]!)
  }
  const near = (a: number, b: number) => Math.abs(a - b) > 1e-3 && Math.abs(a - b) <= BOARD_GIVE
  const top = near(hi, 0)
  const bottom = near(lo, -stock.thickness)
  if (!top && !bottom) return undefined
  const far = 1 + Math.max(Math.abs(lo), Math.abs(hi), stock.thickness)
  return [bottom ? Math.max(lo, -stock.thickness) : -far, top ? Math.min(hi, 0) : far]
}

/**
 * The boolean method: Err (`geometry.evaluation`) when the solid library refuses a mesh (the
 * caller falls back to the height maps). `reference` is the prepared, closed reference.
 */
export function compareBoolean(
  kernel: SolidKernel,
  reference: PreparedReference,
  part: CompareMesh,
  threshold: number,
  steps: Steps,
  options: BooleanOptions = {},
): AppResult<CompareRaw> {
  const welded = weldPart(part)
  const partBvh = new MeshBvh(welded.positions, welded.triangles)
  const refBvh = reference.bvh
  return kernel.withSolids((s) => {
    const make = () =>
      s
        .reserveOriginalId()
        .andThen((originalId) =>
          s.fromMesh(reference.mesh, originalId).map((solid) => ({ solid, originalId })),
        )
    const kept = options.keepAs === undefined ? make() : s.kept(options.keepAs, make)
    if (kept.isErr()) return Err(kept.unwrapErr())
    const refId = kept.unwrap().originalId
    const partId = s.reserveOriginalId()
    if (partId.isErr()) return Err(partId.unwrapErr())
    const slab =
      options.heights === undefined
        ? undefined
        : s
            .reserveOriginalId()
            .andThen((id) => s.fromMesh(boxMesh(slabOf(welded, reference, options.heights!)), id))
    if (slab?.isErr() === true) return Err(slab.unwrapErr())
    const within = (x: Solid) => (slab === undefined ? Ok(x) : s.intersect(x, slab.unwrap()))
    const inHeights = within(kept.unwrap().solid)
    if (inHeights.isErr()) return Err(inHeights.unwrapErr())
    const ref = inHeights.unwrap()
    const whole = s.fromMesh(welded, partId.unwrap()).andThen(within)
    if (whole.isErr()) return Err(whole.unwrapErr())
    const step = steps.step({ done: 1, total: 3, label: 'Comparing with the reference' })
    if (step.isErr()) return Err(step.unwrapErr())
    // DF90, DF1384: the extra material apart into the part's own, the slots' (tabs), what lies
    // beyond them (waste, unless the reference reaches there) and other parts of the sheet
    let sheet: Sheet | undefined
    if (options.waste !== undefined && options.waste.loops.length > 0) {
      const b = emptyBox()
      const wp = welded.positions
      for (let v = 0; v < wp.length; v += 3)
        for (let c = 0; c < 3; c++) {
          b[0][c] = Math.min(b[0][c]!, wp[v + c]!)
          b[1][c] = Math.max(b[1][c]!, wp[v + c]!)
        }
      for (let c = 0; c < 3; c++) {
        b[0][c] = b[0][c]! - 1
        b[1][c] = b[1][c]! + 1
      }
      const w = sheetOf(s, options.waste.loops, b, ref, reference)
      if (w.isErr()) return Err(w.unwrapErr())
      sheet = w.unwrap()
    }
    // each stage in its own scope: the next one starts with its memory free (DF1409)
    const regions = (s: SolidPort, kind: 'missing' | 'extra', solid: Solid, beyond = false) =>
      s
        .toMesh(solid)
        .andThen((mesh) =>
          regionsOf(
            kind,
            mesh,
            kind === 'missing' ? refId : partId.unwrap(),
            partId.unwrap(),
            kind === 'missing' ? partBvh : refBvh,
            kind === 'missing' ? refBvh : partBvh,
            threshold,
            steps,
            s,
            solid,
            kind === 'extra' ? sheet?.ids : undefined,
            beyond,
          ).map((r) => ({ mesh, r })),
        )
    const gone = s.scope((k) =>
      k.subtract(ref, whole.unwrap()).andThen((x) => regions(k, 'missing', x)),
    )
    if (gone.isErr()) return Err(gone.unwrapErr())
    const mm = gone.unwrap().r
    options.onMissing?.(pieceSoup(gone.unwrap().mesh, mm.shown))
    const left = s.subtract(whole.unwrap(), ref)
    if (left.isErr()) return Err(left.unwrapErr())
    const all = left.unwrap()
    /** Undefined: no part of the sheet is this reference's. */
    let own: Solid | undefined = all
    const extra: KindRegions[] = []
    let tabs = 0
    const otherParts = { count: 0, volume: 0 }
    if (sheet !== undefined) {
      const { mine, beyond, slots, others } = sheet
      for (const p of others) {
        const v = s.scope((k) => k.intersect(all, p).andThen((x) => k.volume(x)))
        if (v.isErr()) return Err(v.unwrapErr())
        if (v.unwrap() <= EPSILON_VOLUME) continue
        otherParts.count++
        otherParts.volume += v.unwrap()
      }
      if (slots !== undefined) {
        // mostly the design has nothing there: that is soon seen, while the extra material has ten
        // times its triangles
        const v = s.scope((k) => {
          const held = k.intersect(whole.unwrap(), slots).andThen((x) => k.volume(x))
          return held.isOk() && held.unwrap() <= EPSILON_VOLUME
            ? Ok(0)
            : k.intersect(all, slots).andThen((x) => k.volume(x))
        })
        if (v.isErr()) return Err(v.unwrapErr())
        tabs = v.unwrap()
      }
      if (beyond !== undefined) {
        // where the reference surely does not reach, all of the sheet is extra as it is
        const off = staysOff(options.waste?.loops ?? [], welded, reference.mesh)
        const r = s.scope((k) =>
          k
            .intersect(off ? whole.unwrap() : all, beyond)
            .andThen((x) => regions(k, 'extra', x, true)),
        )
        if (r.isErr()) return Err(r.unwrapErr())
        extra.push(r.unwrap().r)
      }
      const rest: AppResult<Solid | undefined> =
        mine === undefined ? Ok(undefined) : s.intersect(all, mine)
      if (rest.isErr()) return Err(rest.unwrapErr())
      own = rest.unwrap()
    }
    if (own !== undefined) {
      const inPart = regions(s, 'extra', own)
      if (inPart.isErr()) return Err(inPart.unwrapErr())
      extra.push(inPart.unwrap().r)
    }
    const rv = s.volume(ref)
    if (rv.isErr()) return Err(rv.unwrapErr())
    // PF9: a solid of no volume matches nothing: the height maps try, or say so
    if (!(rv.unwrap() > EPSILON_VOLUME))
      return fail('geometry.evaluation', 'the reference encloses no volume')
    const pv = s.volume(whole.unwrap())
    if (pv.isErr()) return Err(pv.unwrapErr())
    const sum = (f: (r: KindRegions) => number) => extra.reduce((v, r) => v + f(r), 0)
    // the tabs go with the waste they hold
    const waste = tabs > EPSILON_VOLUME ? tabs : 0
    const offcuts = {
      count: Math.max(
        sum((r) => r.offcuts.count),
        waste > 0 ? 1 : 0,
      ),
      volume: sum((r) => r.offcuts.volume) + waste,
    }
    const { pieces, more } = ranked([...mm.pieces, ...extra.flatMap((r) => r.pieces)])
    return Ok({
      method: 'boolean' as const,
      stats: {
        missingVolume: mm.volume,
        extraVolume: sum((r) => r.volume),
        maxMissing: mm.max,
        maxExtra: Math.max(0, ...extra.map((r) => r.max)),
        referenceVolume: rv.unwrap(),
        partVolume: pv.unwrap() - offcuts.volume - otherParts.volume,
      },
      pieces,
      ...(more === undefined ? {} : { more }),
      below: {
        count: mm.below.count + sum((r) => r.below.count),
        volume: mm.below.volume + sum((r) => r.below.volume),
      },
      ...(offcuts.count > 0 ? { offcuts } : {}),
      ...(otherParts.count > 0 ? { otherParts } : {}),
    })
  })
}

/** Points of the model's surface looked at by `sharedSurface`. */
const SHARED_SAMPLES = 3000

/**
 * The share (0 to 1) of the model's surface that lies on the part's, within `threshold`, over the
 * surface that can tell: inside the stock, and not on the model's top and bottom planes, which lie
 * on the stock's faces whatever the part is. Undefined without any.
 * Doc: docs/modes/reference-model.md#which-model-counts
 */
export function sharedSurface(
  placed: Float64Array,
  bvh: MeshBvh,
  stock: StockSize,
  threshold: number,
): number | undefined {
  const n = placed.length / 9
  let lo = Infinity
  let hi = -Infinity
  for (let i = 2; i < placed.length; i += 3) {
    lo = Math.min(lo, placed[i]!)
    hi = Math.max(hi, placed[i]!)
  }
  const box: Box = [
    [threshold, threshold, Math.max(lo, -stock.thickness) + threshold],
    [stock.length - threshold, stock.width - threshold, Math.min(hi, 0) - threshold],
  ]
  const area = new Float64Array(n)
  let whole = 0
  for (let t = 0; t < n; t++) {
    const at = (k: number, c: number) => placed[9 * t + 3 * k + c]!
    const [x1, y1, z1] = [0, 1, 2].map((c) => at(1, c) - at(0, c)) as [number, number, number]
    const [x2, y2, z2] = [0, 1, 2].map((c) => at(2, c) - at(0, c)) as [number, number, number]
    whole += Math.hypot(y1 * z2 - z1 * y2, z1 * x2 - x1 * z2, x1 * y2 - y1 * x2) / 2
    area[t] = whole
  }
  if (!(whole > 0)) return undefined
  let looked = 0
  let on = 0
  let t = 0
  for (let k = 0; k < SHARED_SAMPLES; k++) {
    const want = ((k + 0.5) / SHARED_SAMPLES) * whole
    while (t < n - 1 && area[t]! < want) t++
    // evenly spread over the triangle, the same at every run (a low-discrepancy sequence)
    let a = (k * 0.7548776662466927) % 1
    let b = (k * 0.5698402909980532) % 1
    if (a + b > 1) [a, b] = [1 - a, 1 - b]
    const at = [0, 1, 2].map((c) => {
      const o = placed[9 * t + c]!
      return o + a * (placed[9 * t + 3 + c]! - o) + b * (placed[9 * t + 6 + c]! - o)
    }) as unknown as Vec3
    if (at.some((v, c) => v < box[0][c]! || v > box[1][c]!)) continue
    looked++
    if (bvh.within(at[0], at[1], at[2], threshold) >= 0) on++
  }
  return looked === 0 ? undefined : on / looked
}

/** Flats deeper than this are no meshing of a curve but a shape of the model (mm). */
const FACET_MAX = 1
/** Faces turned less than this are the same wall (cos of 40°). */
const SAME_WALL = 0.766
/** How far a flat's corners may lie past its piece, of the piece's size. */
const SHORT_OF = 0.15
/** Triangles beside a piece looked at in both meshes: a coarse curve has few. */
const FACET_TRIANGLES = 4000

/** A mesh's triangles that meet a box: nine coordinates each, and their unit normals. */
function trianglesIn(
  p: ArrayLike<number>,
  ix: ArrayLike<number>,
  [min, max]: readonly [Vec3, Vec3],
  by: number,
): { corners: Float64Array; normals: Vec3[] } {
  const corners: number[] = []
  const normals: Vec3[] = []
  for (let t = 0; t < ix.length; t += 3) {
    const v = [ix[t]!, ix[t + 1]!, ix[t + 2]!]
    if (
      [0, 1, 2].some(
        (c) =>
          v.every((i) => p[3 * i + c]! < min[c]! - by) ||
          v.every((i) => p[3 * i + c]! > max[c]! + by),
      )
    )
      continue
    const q = v.flatMap((i) => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!])
    const [ux, uy, uz] = [q[3]! - q[0]!, q[4]! - q[1]!, q[5]! - q[2]!]
    const [wx, wy, wz] = [q[6]! - q[0]!, q[7]! - q[1]!, q[8]! - q[2]!]
    const n: Vec3 = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx]
    const l = Math.hypot(...n)
    if (!(l > 0)) continue
    corners.push(...q)
    normals.push([n[0] / l, n[1] / l, n[2] / l])
  }
  return { corners: Float64Array.from(corners), normals }
}

/**
 * Whether a piece is only the flats of the model's mesh against the part's curve: every corner of
 * the model's faces beside it lies on a face of the part turned the same way, so the curve through
 * them is the part's. A real difference moves them, or lies on a face without corners.
 */
function isFacet(
  piece: ComparePiece,
  model: IndexedMesh,
  part: CompareMesh,
  near: number,
): boolean {
  if (piece.maxDev > FACET_MAX) return false
  const [min, max] = piece.bounds
  // the piece ends short of the flat's own corners, where it is thinner than the part's flattening
  const by = near + SHORT_OF * Math.max(...[0, 1, 2].map((c) => max[c]! - min[c]!))
  const a = trianglesIn(model.positions, model.triangles, piece.bounds, by)
  const b = trianglesIn(part.positions, part.indices, piece.bounds, by + near)
  if (a.normals.length > FACET_TRIANGLES || b.normals.length > FACET_TRIANGLES) return false
  const q = new Float64Array(3)
  let corners = 0
  for (const [t, n] of a.normals.entries())
    for (let k = 0; k < 3; k++) {
      const [x, y, z] = a.corners.subarray(9 * t + 3 * k) as unknown as Vec3
      const inside = [x, y, z].every((v, c) => v >= min[c]! - by && v <= max[c]! + by)
      if (!inside) continue
      corners++
      const on = b.normals.some((m, u) => {
        if (m[0] * n[0] + m[1] * n[1] + m[2] * n[2] < SAME_WALL) return false
        closestOnTriangle(b.corners, u, x, y, z, q)
        return Math.hypot(q[0]! - x, q[1]! - y, q[2]! - z) <= near
      })
      if (!on) return false
    }
  return corners > 0
}

/**
 * `raw` with what the match check needs: how much of the model's surface the part has, and which
 * pieces are only the flats of a coarse mesh.
 * Doc: docs/modes/reference-model.md#match-with-the-model
 */
export function withMatch(
  raw: CompareRaw,
  reference: PreparedReference,
  part: CompareMesh,
  stock: StockSize,
  threshold: number,
): CompareRaw {
  const bvh = new MeshBvh(part.positions, part.indices)
  const shared = sharedSurface(reference.placed, bvh, stock, threshold)
  return {
    ...raw,
    pieces: raw.pieces.map((p) =>
      isFacet(p, reference.mesh, part, threshold) ? { ...p, facet: true } : p,
    ),
    ...(shared === undefined ? {} : { shared }),
  }
}

// ── height maps ───────────────────────────────────────────────────────────────────────────

/** Highest surface per cell seen from the face (w, face frame: 0 = the face, negative inside). */
export interface HeightMap {
  readonly nu: number
  readonly nv: number
  readonly h: Float64Array
  /** Triangle per cell (−1: none). */
  readonly tri: Int32Array
}

/**
 * The highest of `count` triangles per cell centre ((i + ½)·cell, (j + ½)·cell) after `toFace`
 * (u, v, w); `empty` where none covers the centre. Also the simulated stock's design columns
 * (DF227 SM7, `reference-compare-sim.ts`).
 */
export function heightMap(
  count: number,
  corner: (t: number, k: number, out: number[]) => void,
  toFace: (p: Vec3) => Vec3,
  nu: number,
  nv: number,
  cell: number,
  empty: number,
): HeightMap {
  const h = new Float64Array(nu * nv).fill(empty)
  const tri = new Int32Array(nu * nv).fill(-1)
  const q = [0, 0, 0]
  const a: Vec3[] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      corner(t, k, q)
      a[k] = toFace([q[0]!, q[1]!, q[2]!])
    }
    const [p0, p1, p2] = a as [Vec3, Vec3, Vec3]
    const den = (p1[1] - p2[1]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[1] - p2[1])
    if (Math.abs(den) < 1e-12) continue // vertical: seen edge-on
    const i0 = Math.max(0, Math.ceil(Math.min(p0[0], p1[0], p2[0]) / cell - 0.5))
    const i1 = Math.min(nu - 1, Math.floor(Math.max(p0[0], p1[0], p2[0]) / cell - 0.5))
    const j0 = Math.max(0, Math.ceil(Math.min(p0[1], p1[1], p2[1]) / cell - 0.5))
    const j1 = Math.min(nv - 1, Math.floor(Math.max(p0[1], p1[1], p2[1]) / cell - 0.5))
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * cell
        const y = (j + 0.5) * cell
        const l0 = ((p1[1] - p2[1]) * (x - p2[0]) + (p2[0] - p1[0]) * (y - p2[1])) / den
        const l1 = ((p2[1] - p0[1]) * (x - p2[0]) + (p0[0] - p2[0]) * (y - p2[1])) / den
        const l2 = 1 - l0 - l1
        if (l0 < -1e-9 || l1 < -1e-9 || l2 < -1e-9) continue
        const w = l0 * p0[2] + l1 * p1[2] + l2 * p2[2]
        const c = j * nu + i
        if (w > h[c]!) {
          h[c] = w
          tri[c] = t
        }
      }
  }
  return { nu, nv, h, tri }
}

/**
 * The height-map method (deviation.md § Height map method, design source): per direction the
 * first surface of the reference and of the part seen from the stock face on a `cell` grid;
 * cells where the reference has material (grown by 1 mm), off the edge band along its vertical
 * walls, deviate by part − reference height (positive = extra). Connected cells of one sign
 * beyond the threshold are a region.
 */
export function compareHeightmap(
  reference: Float64Array,
  part: CompareMesh,
  opts: CompareOptions,
  steps: Steps,
  fallback: string,
): AppResult<CompareRaw> {
  const cell = opts.cell ?? COMPARE_CELL_MM
  const pieces: ComparePiece[] = []
  const below = { count: 0, volume: 0 }
  const stats = {
    missingVolume: 0,
    extraVolume: 0,
    maxMissing: 0,
    maxExtra: 0,
    referenceVolume: 0,
    partVolume: 0,
  }
  const dirs = opts.directions.length > 0 ? [...new Set(opts.directions)] : (['+z'] as const)
  let measured = false
  for (const [di, direction] of dirs.entries()) {
    const step = steps.step({ done: di, total: dirs.length, label: 'Comparing height maps' })
    if (step.isErr()) return Err(step.unwrapErr())
    const frame = faceFrame(direction, opts.stock)
    const local = localStock(direction, opts.stock)
    const nu = Math.max(1, Math.ceil(local.length / cell))
    const nv = Math.max(1, Math.ceil(local.width / cell))
    const empty = -local.thickness
    const toFace = (p: Vec3) => unapplyPlacement(frame, p)
    const ref = heightMap(
      reference.length / 9,
      (t, k, out) => {
        out[0] = reference[9 * t + 3 * k]!
        out[1] = reference[9 * t + 3 * k + 1]!
        out[2] = reference[9 * t + 3 * k + 2]!
      },
      toFace,
      nu,
      nv,
      cell,
      empty,
    )
    const pp = part.positions
    const px = part.indices
    const prt = heightMap(
      px.length / 3,
      (t, k, out) => {
        const v = px[3 * t + k]!
        out[0] = pp[3 * v]!
        out[1] = pp[3 * v + 1]!
        out[2] = pp[3 * v + 2]!
      },
      toFace,
      nu,
      nv,
      cell,
      empty,
    )
    const n = nu * nv
    // domain: reference material in the column, grown by 1 mm
    const grow = Math.ceil(1 / cell)
    const inRef = new Uint8Array(n)
    for (let c = 0; c < n; c++) if (ref.tri[c]! >= 0) inRef[c] = 1
    if (inRef.includes(1)) measured = true
    const domain = new Uint8Array(n)
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        if (inRef[j * nu + i] === 0) continue
        for (let dj = -grow; dj <= grow; dj++)
          for (let dk = -grow; dk <= grow; dk++) {
            const jj = j + dj,
              ii = i + dk
            if (jj >= 0 && jj < nv && ii >= 0 && ii < nu) domain[jj * nu + ii] = 1
          }
      }
    const area = cell * cell
    const dev = new Float64Array(n)
    const sign = new Int8Array(n)
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const c = j * nu + i
        if (di === 0) {
          stats.referenceVolume += (ref.h[c]! - empty) * area
          stats.partVolume += (prt.h[c]! - empty) * area
        }
        if (domain[c] === 0) continue
        // edge band: next to a vertical reference wall, where any height map aliases
        let edge = false
        for (const [ii, jj] of [
          [i - 1, j],
          [i + 1, j],
          [i, j - 1],
          [i, j + 1],
        ] as const)
          if (
            ii >= 0 &&
            ii < nu &&
            jj >= 0 &&
            jj < nv &&
            Math.abs(ref.h[jj * nu + ii]! - ref.h[c]!) > opts.threshold
          )
            edge = true
        if (edge) continue
        const d = prt.h[c]! - ref.h[c]!
        dev[c] = d
        if (d < 0) {
          stats.missingVolume += -d * area
          stats.maxMissing = Math.max(stats.maxMissing, -d)
        } else {
          stats.extraVolume += d * area
          stats.maxExtra = Math.max(stats.maxExtra, d)
        }
        if (Math.abs(d) >= opts.threshold) sign[c] = d > 0 ? 1 : -1
        else if (Math.abs(d) > 1e-9) {
          below.count++
          below.volume += Math.abs(d) * area
        }
      }
    // regions: 4-connected cells of one sign
    const seen = new Uint8Array(n)
    for (let s0 = 0; s0 < n; s0++) {
      if (sign[s0] === 0 || seen[s0] === 1) continue
      const sg = sign[s0]!
      const queue = [s0]
      seen[s0] = 1
      let volume = 0
      let maxDev = 0
      let atCell = s0
      let i0 = Infinity,
        i1 = -Infinity,
        j0 = Infinity,
        j1 = -Infinity,
        w0 = Infinity,
        w1 = -Infinity
      const surf = new Map<number, number>()
      while (queue.length > 0) {
        const c = queue.pop()!
        const i = c % nu
        const j = (c - i) / nu
        const d = Math.abs(dev[c]!)
        volume += d * area
        if (d > maxDev) {
          maxDev = d
          atCell = c
        }
        i0 = Math.min(i0, i)
        i1 = Math.max(i1, i)
        j0 = Math.min(j0, j)
        j1 = Math.max(j1, j)
        w0 = Math.min(w0, prt.h[c]!, ref.h[c]!)
        w1 = Math.max(w1, prt.h[c]!, ref.h[c]!)
        const t = prt.tri[c]!
        if (t >= 0) {
          const f = part.triangleSurface[t]!
          surf.set(f, (surf.get(f) ?? 0) + area)
        }
        for (const [ii, jj] of [
          [i - 1, j],
          [i + 1, j],
          [i, j - 1],
          [i, j + 1],
        ] as const) {
          if (ii < 0 || ii >= nu || jj < 0 || jj >= nv) continue
          const cc = jj * nu + ii
          if (seen[cc] === 0 && sign[cc] === sg) {
            seen[cc] = 1
            queue.push(cc)
          }
        }
      }
      const ai = atCell % nu
      const aj = (atCell - ai) / nu
      const at = applyPlacement(frame, [(ai + 0.5) * cell, (aj + 0.5) * cell, prt.h[atCell]!])
      const c0 = applyPlacement(frame, [i0 * cell, j0 * cell, w0])
      const c1 = applyPlacement(frame, [(i1 + 1) * cell, (j1 + 1) * cell, w1])
      let partArea = 0
      for (const a of surf.values()) partArea += a
      pieces.push({
        kind: sg > 0 ? 'extra' : 'missing',
        volume,
        maxDev,
        at,
        bounds: [
          [Math.min(c0[0], c1[0]), Math.min(c0[1], c1[1]), Math.min(c0[2], c1[2])],
          [Math.max(c0[0], c1[0]), Math.max(c0[1], c1[1]), Math.max(c0[2], c1[2])],
        ],
        surfaces: [...surf]
          .sort((x, y) => y[1] - x[1])
          .slice(0, SURFACES_MAX)
          .map(([index, a]) => ({ index, area: a })),
        partArea,
      })
    }
  }
  // PF9: nothing measured is not a match
  if (!measured)
    return fail(
      'reference.unmeasured',
      `the reference could not be measured (${fallback}; none of its surfaces lies within the stock seen from ${dirs.map((d) => STOCK_FACE[d]).join(', ')}): repair the model or export it again as a closed solid`,
    )
  const { pieces: top, more } = ranked(pieces)
  return Ok({
    method: 'heightmap',
    stats,
    pieces: top,
    ...(more === undefined ? {} : { more }),
    below,
    fallback,
  })
}

/**
 * The reference map of one direction for the simulated-cut compare (deviation.md § Height map
 * method, V3): cell (i, j) centred at ((i + ½)·cell, (j + ½)·cell) of the face frame, as the cut
 * map (`simulateHeightmap`) lays out its grid; `h` is the highest reference surface seen from the
 * face (0 = the face, negative inside), NaN where the column misses the reference.
 */
export interface ReferenceMap {
  readonly direction: Direction
  readonly cell: number
  readonly nu: number
  readonly nv: number
  readonly h: Float32Array
}

/** Cells along one axis of a face, as `CutGrid` counts them (a whole number of cells exactly). */
export const gridCells = (size: number, cell: number) => Math.max(1, Math.ceil(size / cell - 1e-9))

/** The reference maps of `directions` from the placed reference soup (part frame, mm). */
export function referenceHeightmaps(
  placed: Float64Array,
  stock: StockSize,
  directions: readonly Direction[],
  cell: number,
  steps: Steps,
): AppResult<ReferenceMap[]> {
  const out: ReferenceMap[] = []
  for (const [di, direction] of directions.entries()) {
    const step = steps.step({ done: di, total: directions.length, label: 'Mapping the reference' })
    if (step.isErr()) return Err(step.unwrapErr())
    const frame = faceFrame(direction, stock)
    const local = localStock(direction, stock)
    const nu = gridCells(local.length, cell)
    const nv = gridCells(local.width, cell)
    const m = heightMap(
      placed.length / 9,
      (t, k, q) => {
        q[0] = placed[9 * t + 3 * k]!
        q[1] = placed[9 * t + 3 * k + 1]!
        q[2] = placed[9 * t + 3 * k + 2]!
      },
      (p) => unapplyPlacement(frame, p),
      nu,
      nv,
      cell,
      -Infinity,
    )
    const h = new Float32Array(nu * nv)
    for (let c = 0; c < h.length; c++) h[c] = m.tri[c]! >= 0 ? m.h[c]! : NaN
    out.push({ direction, cell, nu, nv, h })
  }
  return Ok(out)
}

/** The directions of the faces the design's operations use (`+z` when there are none). */
export function operationDirections(ops: readonly OperationGeometry[]): Direction[] {
  const used = new Set<Direction>(ops.map((o) => o.direction ?? '+z'))
  if (used.size === 0) used.add('+z')
  return DIRECTIONS.filter((d) => used.has(d))
}

// ── attribution helpers (host side) ─────────────────────────────────────────────────────────

/**
 * The radius of each design corner surface (`<op>.corner[i]` of a rounded rectangle or a
 * shape's arc, `<op>.floorFillet`), for the `cornerRadius` cause.
 */
export function cornerRadii(ops: readonly OperationGeometry[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const op of ops) {
    if (op.kind === 'pocket' && op.floorRadius > 0) out.set(`${op.id}.floorFillet`, op.floorRadius)
    if (op.kind !== 'pocket' && op.kind !== 'profile') continue
    const c = op.shape.contour
    if (c.kind === 'rectangle') {
      if (c.cornerRadius > 0)
        for (let i = 0; i < 8; i++) out.set(`${op.id}.corner[${i}]`, c.cornerRadius)
    } else if (c.kind === 'region') {
      let i = 0
      for (const loop of regionLoops(c.region))
        for (const e of loop.elements) {
          if (e.kind === 'arc') out.set(`${op.id}.corner[${i}]`, arcRadius(e))
          i++
        }
    }
  }
  return out
}

/** Share of a piece's part area on corner surfaces that makes it an intended fillet. */
export const CORNER_SHARE = 0.8

/**
 * `cornerRadius`: the piece lies on the design's corner surfaces (at least `CORNER_SHARE` of its
 * area on the part) and deviates no more than their radius: the fillet the design chose where
 * the reference is sharper.
 */
export function isCornerFillet(
  piece: ComparePiece,
  surfaceId: (index: number) => string | undefined,
  radii: ReadonlyMap<string, number>,
): boolean {
  if (piece.partArea <= 0) return false
  let onCorners = 0
  let radius = 0
  for (const s of piece.surfaces) {
    const id = surfaceId(s.index)
    const r = id === undefined ? undefined : radii.get(id)
    if (r === undefined) continue
    onCorners += s.area
    radius = Math.max(radius, r)
  }
  return onCorners >= CORNER_SHARE * piece.partArea && piece.maxDev <= radius
}
