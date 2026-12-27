/**
 * The flat tilted faces of a reference mesh seen from a stock face (DIR8, UXD-03): connected
 * triangles in one plane, neither level nor upright, each with its region on the face (the
 * projection, fitted), its tilt and, when a user plane can say it, the plane's hinge and angle.
 * A face that cannot be cut as a sloped floor carries the reason (`PlaneRefusal`): above all a
 * facet of a curved surface, which is as flat as any other triangle and is told by its neighbours.
 * Pure; the worker task `reference.planes` runs it on the mesh it keeps.
 * Doc: docs/modes/reference-tools.md#4-slopes
 *
 * Positions are the STL's as read (9 float32 per triangle, source units); `matrix` maps them to
 * the face frame (mm) with the face at w = 0 and the stock below it (w < 0).
 */
import { z } from 'zod'
import { Ok, type AppResult } from '../../shared/result'
import { PLANE_HINGES, type PlaneHinge } from '../geometry/plane'
import { noSteps, type Steps } from '../workers/steps'
import { STEP_TRIANGLES, type SectionChain } from './mesh-section'
import {
  fitSection,
  FittedLoopSchema,
  type FittedLoop,
  type SectionFitOptions,
} from './reference-section'

/**
 * Why a flat face is no sloped floor from this face. `curved`: one facet of a curved surface;
 * `steep`: over `STEEP_MAX`; `askew`: it falls towards no edge of the stock; `covered`: material
 * stands over it; `open`: the mesh has a hole beside it, so its neighbours are not known;
 * `level`, `upright`, `away`: no slope seen from here (only for a face asked for).
 */
export const PLANE_REFUSALS = [
  'curved',
  'steep',
  'askew',
  'covered',
  'open',
  'level',
  'upright',
  'away',
] as const
export type PlaneRefusal = (typeof PLANE_REFUSALS)[number]

export interface MeshPlane {
  /** Unit normal out of the material, face frame. */
  readonly normal: readonly [number, number, number]
  /** A point of the plane, face frame (mm): the face's area centre. */
  readonly at: readonly [number, number, number]
  /** Between the plane and the face (degrees). */
  readonly tilt: number
  /** Below the face (mm): its highest and lowest point. */
  readonly top: number
  readonly bottom: number
  /** Of its projection on the face (mm²). */
  readonly area: number
  /** The projection's loops: outer ones counter-clockwise, holes clockwise. */
  readonly loops: readonly FittedLoop[]
  /** The same loops as the mesh has them (its own vertices), for exact areas and volumes. */
  readonly rings: readonly (readonly (readonly [number, number])[])[]
  /** Per loop: a hole where the model lies lower all over (a pocket or a hole cut into the slope). */
  readonly lower: readonly boolean[]
  /** The user plane it is parallel to; absent when refused. */
  readonly plane?: { readonly hinge: PlaneHinge; readonly angle: number }
  readonly refusal?: PlaneRefusal
  /** A face of the same tilt goes on round a corner at one of its ends (a chamfer's run). */
  readonly runsOn?: true
  /** Its foot runs into a hollow curve, as a ball-ended tool leaves it. */
  readonly roundFoot?: true
}

export interface PlaneOptions {
  /** Faces whose projection is smaller are left out (mm²). */
  readonly minArea: number
  /** At most this many (largest projections win). */
  readonly limit: number
  readonly fit: SectionFitOptions
  /** Only the face this triangle lies in, whatever it is (the one the user picked). */
  readonly triangle?: number | undefined
}

const V3 = z.tuple([z.number(), z.number(), z.number()]).readonly()
export const MeshPlanesSchema: z.ZodType<readonly MeshPlane[]> = z
  .array(
    z.object({
      normal: V3,
      at: V3,
      tilt: z.number(),
      top: z.number(),
      bottom: z.number(),
      area: z.number(),
      loops: z.array(FittedLoopSchema).readonly(),
      rings: z.array(z.array(z.tuple([z.number(), z.number()]).readonly()).readonly()).readonly(),
      lower: z.array(z.boolean()).readonly(),
      plane: z.object({ hinge: z.enum(PLANE_HINGES), angle: z.number() }).optional(),
      refusal: z.enum(PLANE_REFUSALS).optional(),
      runsOn: z.literal(true).optional(),
      roundFoot: z.literal(true).optional(),
    }),
  )
  .readonly() as unknown as z.ZodType<readonly MeshPlane[]>

/** Steeper than this (degrees from the face) is a drafted wall, not a floor to cut from here. */
export const STEEP_MAX = 80
/** Within this of level or upright (degrees), as `meshLevels` reads a level. */
const FLAT_DEG = 0.5
/** Vertices this near a plane are in it (mm). */
const IN_PLANE = 0.005
/** Triangles of one plane agree this well (degrees); a sliver's own normal is not asked. */
const SAME_NORMAL_DEG = 1
/** A triangle lower than this (mm) is a sliver. */
const SLIVER = 0.02
/** How far the plane as stored may lie from the face's vertices (mm). */
export const PLANE_FIT = 0.02
/** A round angle is taken when it moves no vertex by more than this (mm). */
const ROUND_FIT = 0.002
/** Neighbouring facets of one curve turn at most this much (degrees): 12 and more per circle. */
const CURVE_TURN = 31
/** …and are this alike in width; a level or upright one as good as equal. */
const CURVE_ALIKE = 3
const CURVE_EQUAL = 1.15
/** A shared edge counts as a neighbour from this part of the shorter face's length on. */
const SHARED_MIN = 0.3
/** Unmatched edges up to this part of the outline are bad triangles, not a hole in the mesh. */
const OPEN_MAX = 0.02
/** Visibility: sample grid (mm), its largest size, what lies above, how much of a face may. */
const CELL = 0.25
const MAX_CELLS = 4_000_000
const SEEN_EPS = 0.01
const COVERED_MAX = 0.01
const WELD = 1e-4

const DEG = 180 / Math.PI
type P3 = readonly [number, number, number]

/** Vertices welded on a `WELD` grid. */
function weld(uvw: Float64Array): { ids: Int32Array; at: number[] } {
  const known = new Map<string, number>()
  const ids = new Int32Array(uvw.length / 3)
  const at: number[] = []
  for (let i = 0; i < ids.length; i++) {
    const [u, v, w] = [uvw[3 * i]!, uvw[3 * i + 1]!, uvw[3 * i + 2]!]
    const key = `${Math.round(u / WELD)},${Math.round(v / WELD)},${Math.round(w / WELD)}`
    let id = known.get(key)
    if (id === undefined) {
      id = at.length / 3
      known.set(key, id)
      at.push(u, v, w)
    }
    ids[i] = id
  }
  return { ids, at }
}

/** The tilted flat faces of a mesh (see the file comment), largest projection first. */
export function meshPlanes(
  positions: Float32Array,
  matrix: readonly number[],
  o: PlaneOptions,
  steps: Steps = noSteps,
): AppResult<readonly MeshPlane[]> {
  const m = matrix
  const n = Math.floor(positions.length / 9)
  const label = 'Reference slopes'
  const progress = (t: number, part: number) =>
    t % STEP_TRIANGLES === 0 ? steps.step({ done: part * n + t, total: 4 * n, label }) : undefined

  const uvw = new Float64Array(n * 9)
  for (let i = 0; i < n * 3; i++) {
    const [x, y, zz] = [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!]
    uvw[3 * i] = m[0]! * x + m[4]! * y + m[8]! * zz + m[12]!
    uvw[3 * i + 1] = m[1]! * x + m[5]! * y + m[9]! * zz + m[13]!
    uvw[3 * i + 2] = m[2]! * x + m[6]! * y + m[10]! * zz + m[14]!
  }
  const { ids, at } = weld(uvw)
  const p = (v: number): P3 => [at[3 * v]!, at[3 * v + 1]!, at[3 * v + 2]!]

  // each triangle's normal (length twice its area) and height, and the triangles at each edge
  const normals = new Float64Array(3 * n)
  const twice = new Float64Array(n)
  const sliver = new Uint8Array(n)
  const count = at.length / 3
  const edges = new Map<number, number[]>()
  const edgeKey = (a: number, b: number) => (a < b ? a * count + b : b * count + a)
  for (let t = 0; t < n; t++) {
    const s = progress(t, 0)
    if (s?.isErr()) return s
    const [a, b, c] = [ids[3 * t]!, ids[3 * t + 1]!, ids[3 * t + 2]!]
    if (a === b || b === c || c === a) continue
    const [pa, pb, pc] = [p(a), p(b), p(c)]
    const e1 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]] as const
    const e2 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]] as const
    const nn = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ] as const
    normals.set(nn, 3 * t)
    twice[t] = Math.hypot(...nn)
    const longest = Math.max(
      Math.hypot(...e1),
      Math.hypot(...e2),
      Math.hypot(pc[0] - pb[0], pc[1] - pb[1], pc[2] - pb[2]),
    )
    if (twice[t]! < SLIVER * longest) sliver[t] = 1
    for (const [x, y] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const k = edgeKey(x, y)
      const l = edges.get(k)
      if (l === undefined) edges.set(k, [t])
      else l.push(t)
    }
  }

  // grow planes from the largest triangles
  const group = new Int32Array(n).fill(-1)
  const members: number[][] = []
  const order = Array.from({ length: n }, (_, t) => t)
    .filter((t) => twice[t]! > 0)
    .sort((a, b) => twice[b]! - twice[a]!)
  const sameCos = Math.cos(SAME_NORMAL_DEG / DEG)
  let done = 0
  for (const seed of order) {
    const s = progress(done++, 1)
    if (s?.isErr()) return s
    if (group[seed]! >= 0) continue
    const g = members.length
    const nn = [0, 1, 2].map((k) => normals[3 * seed + k]! / twice[seed]!) as [
      number,
      number,
      number,
    ]
    const p0 = p(ids[3 * seed]!)
    const off = nn[0] * p0[0] + nn[1] * p0[1] + nn[2] * p0[2]
    const near = (v: number) =>
      Math.abs(nn[0] * at[3 * v]! + nn[1] * at[3 * v + 1]! + nn[2] * at[3 * v + 2]! - off) <=
      IN_PLANE
    const own = [seed]
    group[seed] = g
    for (let i = 0; i < own.length; i++) {
      const t = own[i]!
      for (let k = 0; k < 3; k++) {
        const key = edgeKey(ids[3 * t + k]!, ids[3 * t + ((k + 1) % 3)]!)
        for (const x of edges.get(key) ?? []) {
          if (group[x]! >= 0) continue
          const cos =
            (normals[3 * x]! * nn[0] + normals[3 * x + 1]! * nn[1] + normals[3 * x + 2]! * nn[2]) /
            twice[x]!
          if (sliver[x] ? cos < 0 : cos < sameCos) continue
          if (!near(ids[3 * x]!) || !near(ids[3 * x + 1]!) || !near(ids[3 * x + 2]!)) continue
          group[x] = g
          own.push(x)
        }
      }
    }
    members.push(own)
  }

  // each plane's normal (the area-weighted mean, exact for a flat face) and outline
  interface Outline {
    readonly edges: readonly (readonly [number, number])[]
    readonly beside: ReadonlyMap<number, readonly (readonly [number, number])[]>
    readonly open: number
    readonly length: number
  }
  const unit = members.map((own): P3 => {
    const sum: [number, number, number] = [0, 0, 0]
    for (const t of own) for (let k = 0; k < 3; k++) sum[k]! += normals[3 * t + k]!
    const l = Math.hypot(...sum) || 1
    return [sum[0] / l, sum[1] / l, sum[2] / l]
  })
  const tiltOf = (g: number) => Math.acos(Math.max(-1, Math.min(1, unit[g]![2]))) * DEG
  const lengthOf = (e: readonly [number, number]) => {
    const [a, b] = [p(e[0]), p(e[1])]
    return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
  }
  const outlines = new Map<number, Outline>()
  const outlineOf = (g: number): Outline => {
    const known = outlines.get(g)
    if (known !== undefined) return known
    const all: [number, number][] = []
    const beside = new Map<number, [number, number][]>()
    let open = 0
    let length = 0
    for (const t of members[g]!)
      for (let k = 0; k < 3; k++) {
        const e: [number, number] = [ids[3 * t + k]!, ids[3 * t + ((k + 1) % 3)]!]
        const others = edges.get(edgeKey(e[0], e[1]))!.filter((x) => x !== t)
        if (others.some((x) => group[x] === g)) continue
        all.push(e)
        length += lengthOf(e)
        if (others.length === 0) open += lengthOf(e)
        for (const x of others) {
          const l = beside.get(group[x]!)
          if (l === undefined) beside.set(group[x]!, [e])
          else l.push(e)
        }
      }
    const out = { edges: all, beside, open, length }
    outlines.set(g, out)
    return out
  }

  /** How far group `g` reaches along and across an edge direction, in its plane. */
  const extent = (g: number, dir: P3): { along: number; across: number } => {
    const q = unit[g]!
    const side = [
      q[1] * dir[2] - q[2] * dir[1],
      q[2] * dir[0] - q[0] * dir[2],
      q[0] * dir[1] - q[1] * dir[0],
    ] as const
    const lo = [Infinity, Infinity]
    const hi = [-Infinity, -Infinity]
    for (const [v] of outlineOf(g).edges)
      for (const [i, d] of [dir, side].entries()) {
        const x = d[0] * at[3 * v]! + d[1] * at[3 * v + 1]! + d[2] * at[3 * v + 2]!
        lo[i] = Math.min(lo[i]!, x)
        hi[i] = Math.max(hi[i]!, x)
      }
    return { along: hi[0]! - lo[0]!, across: hi[1]! - lo[1]! }
  }
  const plain = (g: number) => {
    const t = tiltOf(g)
    return t < FLAT_DEG || t > 180 - FLAT_DEG || Math.abs(t - 90) < FLAT_DEG
  }
  interface Link {
    readonly to: number
    readonly convex: boolean
  }
  const links = new Map<number, Link[]>()
  /** The faces a curve through `g` would go on in: a small turn, alike in width. */
  const curveLinks = (g: number): Link[] => {
    const known = links.get(g)
    if (known !== undefined) return known
    const out: Link[] = []
    for (const [h, shared] of outlineOf(g).beside) {
      const dot = unit[g]!.reduce((s, x, k) => s + x * unit[h]![k]!, 0)
      if (Math.acos(Math.max(-1, Math.min(1, dot))) * DEG > CURVE_TURN) continue
      const longest = shared.reduce((a, b) => (lengthOf(b) > lengthOf(a) ? b : a))
      const l = lengthOf(longest)
      const [a, b] = [p(longest[0]), p(longest[1])]
      const dir: P3 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l, (b[2] - a[2]) / l]
      const [x, y] = [extent(g, dir), extent(h, dir)]
      const common = shared.reduce((s, e) => s + lengthOf(e), 0)
      if (common < SHARED_MIN * Math.min(x.along, y.along)) continue
      const ratio = Math.max(x.across, y.across) / Math.max(1e-9, Math.min(x.across, y.across))
      if (ratio > (plain(g) || plain(h) ? CURVE_EQUAL : CURVE_ALIKE)) continue
      // convex: the neighbour's far side lies below this plane
      let far = 0
      for (const [v] of outlineOf(h).edges) {
        const d = unit[g]!.reduce((s, q, k) => s + q * (at[3 * v + k]! - a[k]!), 0)
        if (Math.abs(d) > Math.abs(far)) far = d
      }
      out.push({ to: h, convex: far < 0 })
    }
    links.set(g, out)
    return out
  }
  /** Three faces in a row bending the same way are a curve; `g` may be any of them. */
  const isCurved = (g: number): boolean => {
    const own = curveLinks(g)
    for (const convex of [true, false]) {
      const next = own.filter((l) => l.convex === convex)
      if (next.length >= 2) return true
      for (const { to } of next)
        if (curveLinks(to).some((l) => l.to !== g && l.convex === convex)) return true
    }
    return false
  }

  // the candidates
  const wanted = o.triangle === undefined ? undefined : (group[o.triangle] ?? -1)
  if (wanted === -1) return Ok([])
  const projected = (g: number) => {
    let a = 0
    for (const t of members[g]!) a += normals[3 * t + 2]! / 2
    return a
  }
  const kept = members
    .map((_, g) => ({ g, area: Math.abs(projected(g)), tilt: tiltOf(g) }))
    .filter(({ g, area, tilt }) =>
      wanted === undefined
        ? tilt >= FLAT_DEG && tilt <= 90 - FLAT_DEG && area >= o.minArea
        : g === wanted,
    )
    .sort((a, b) => b.area - a.area)
    .slice(0, o.limit)
  if (kept.length === 0) return Ok([])

  // the highest material over each cell of a grid
  let [u0, v0, u1, v1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (let i = 0; i < uvw.length; i += 3) {
    u0 = Math.min(u0, uvw[i]!)
    u1 = Math.max(u1, uvw[i]!)
    v0 = Math.min(v0, uvw[i + 1]!)
    v1 = Math.max(v1, uvw[i + 1]!)
  }
  let cell = CELL
  while (((u1 - u0) / cell + 1) * ((v1 - v0) / cell + 1) > MAX_CELLS) cell *= 2
  const nu = Math.max(1, Math.ceil((u1 - u0) / cell))
  const nv = Math.max(1, Math.ceil((v1 - v0) / cell))
  const highest = new Float32Array(nu * nv).fill(-Infinity)
  const raster = (t: number, f: (c: number, w: number) => void) => {
    const q = 9 * t
    const [ax, ay, bx, by] = [uvw[q]!, uvw[q + 1]!, uvw[q + 3]!, uvw[q + 4]!]
    const [cx, cy] = [uvw[q + 6]!, uvw[q + 7]!]
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    if (Math.abs(det) < 1e-12) return
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - u0) / cell - 0.5))
    const i1 = Math.min(nu - 1, Math.floor((Math.max(ax, bx, cx) - u0) / cell - 0.5))
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - v0) / cell - 0.5))
    const j1 = Math.min(nv - 1, Math.floor((Math.max(ay, by, cy) - v0) / cell - 0.5))
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const [x, y] = [u0 + (i + 0.5) * cell, v0 + (j + 0.5) * cell]
        const l1 = ((bx - x) * (cy - y) - (cx - x) * (by - y)) / det
        const l2 = ((cx - x) * (ay - y) - (ax - x) * (cy - y)) / det
        const l3 = 1 - l1 - l2
        if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue
        f(j * nu + i, l1 * uvw[q + 2]! + l2 * uvw[q + 5]! + l3 * uvw[q + 8]!)
      }
  }
  for (let t = 0; t < n; t++) {
    const s = progress(t, 2)
    if (s?.isErr()) return s
    raster(t, (c, w) => {
      if (w > highest[c]!) highest[c] = w
    })
  }

  const out: MeshPlane[] = []
  for (const { g, tilt } of kept) {
    const q = unit[g]!
    const outline = outlineOf(g)
    const verts = new Set(outline.edges.flat())
    // the plane through the outline's mean
    let off = 0
    for (const v of verts) off += q[0] * at[3 * v]! + q[1] * at[3 * v + 1]! + q[2] * at[3 * v + 2]!
    off /= Math.max(1, verts.size)
    let [top, bottom] = [Infinity, -Infinity]
    for (const v of verts) {
      top = Math.min(top, -at[3 * v + 2]!)
      bottom = Math.max(bottom, -at[3 * v + 2]!)
    }
    let area = 0
    const centre: [number, number, number] = [0, 0, 0]
    for (const t of members[g]!) {
      area += twice[t]!
      for (let k = 0; k < 9; k++) centre[k % 3]! += (uvw[9 * t + k]! * twice[t]!) / 3
    }
    const seen = q[2] > Math.cos((90 - FLAT_DEG) / DEG)
    const chains = seen ? chainsOf(outline.edges, at) : []
    const loops = fitSection(chains, o.fit)
    /** The plane's height over a point of the face. */
    const height = (u: number, v: number) => (off - q[0] * u - q[1] * v) / q[2]
    const above = (c: number) =>
      highest[c]! - height(u0 + ((c % nu) + 0.5) * cell, v0 + (Math.floor(c / nu) + 0.5) * cell)

    const plane = seen ? planeOf(q, off, verts, at) : undefined
    let covered = false
    if (seen) {
      let [hidden, total] = [0, 0]
      for (const t of members[g]!)
        raster(t, (c) => {
          total++
          if (above(c) > SEEN_EPS) hidden++
        })
      covered = hidden > COVERED_MAX * total
    }
    const refusal: PlaneRefusal | undefined =
      tilt < FLAT_DEG
        ? 'level'
        : Math.abs(tilt - 90) < FLAT_DEG
          ? 'upright'
          : !seen
            ? 'away'
            : outline.open > OPEN_MAX * outline.length
              ? 'open'
              : isCurved(g)
                ? 'curved'
                : tilt > STEEP_MAX
                  ? 'steep'
                  : covered
                    ? 'covered'
                    : plane === undefined
                      ? 'askew'
                      : undefined
    const runsOn = [...outline.beside.keys()].some(
      (h) => Math.abs(tiltOf(h) - tilt) <= 1 && !plain(h),
    )
    const middle = -centre[2] / area
    const roundFoot = [...outline.beside].some(([h, shared]) => {
      const dot = q[0] * unit[h]![0] + q[1] * unit[h]![1] + q[2] * unit[h]![2]
      if (dot < Math.cos(CURVE_TURN / DEG) || tiltOf(h) >= tilt || plain(h)) return false
      const longest = shared.reduce((a, b) => (lengthOf(b) > lengthOf(a) ? b : a))
      const low = longest.every((v) => -at[3 * v + 2]! > middle)
      return low && lengthOf(longest) >= SHARED_MIN * (outline.length / 4) && isCurved(h)
    })
    out.push({
      normal: [q[0], q[1], q[2]],
      at: [centre[0] / area, centre[1] / area, centre[2] / area],
      tilt,
      top,
      bottom,
      area: loops.reduce((s, l) => s + (l.role === 'outer' ? l.area : -l.area), 0),
      loops,
      rings: chains.map(({ points }) =>
        Array.from({ length: points.length / 2 }, (_, i) => [points[2 * i]!, points[2 * i + 1]!]),
      ),
      lower: loops.map((l) => {
        if (l.role !== 'hole') return false
        const ring = l.loop.elements.map((e) => e.a)
        let cells = 0
        const [i0, i1] = [l.bounds.min[0], l.bounds.max[0]].map((x) => Math.floor((x - u0) / cell))
        const [j0, j1] = [l.bounds.min[1], l.bounds.max[1]].map((x) => Math.floor((x - v0) / cell))
        for (let j = Math.max(0, j0!); j <= Math.min(nv - 1, j1!); j++)
          for (let i = Math.max(0, i0!); i <= Math.min(nu - 1, i1!); i++) {
            const x: [number, number] = [u0 + (i + 0.5) * cell, v0 + (j + 0.5) * cell]
            const within =
              l.circle === undefined
                ? inPolygon(ring, x)
                : Math.hypot(x[0] - l.circle.centre[0], x[1] - l.circle.centre[1]) <
                  l.circle.diameter / 2
            if (!within) continue
            cells++
            if (above(j * nu + i) > SEEN_EPS) return false
          }
        return cells > 0
      }),
      ...(refusal === undefined ? { plane: plane! } : { refusal }),
      ...(runsOn ? { runsOn: true as const } : {}),
      ...(roundFoot ? { roundFoot: true as const } : {}),
    })
  }
  return Ok(out)
}

function inPolygon(
  ring: readonly (readonly [number, number])[],
  [x, y]: readonly [number, number],
) {
  let c = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i]!, ring[j]!]
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c
  }
  return c
}

/**
 * The user plane parallel to a face: it falls towards the stock edge its normal leans to. The
 * angle is the roundest one that leaves every vertex within `ROUND_FIT` of the exact plane; none
 * when the face falls at an angle to the edges (over `PLANE_FIT` at a vertex).
 */
function planeOf(
  q: P3,
  off: number,
  verts: ReadonlySet<number>,
  at: readonly number[],
): MeshPlane['plane'] {
  const alongU = Math.abs(q[0]) >= Math.abs(q[1])
  const lean = alongU ? q[0] : q[1]
  // it falls towards the side its normal leans to, away from the hinge
  const hinge: PlaneHinge = alongU ? (lean > 0 ? 'uMin' : 'uMax') : lean > 0 ? 'vMin' : 'vMax'
  const axis = alongU ? 0 : 1
  const exact = Math.atan2(Math.abs(lean), q[2]) * DEG
  /** Largest distance of a vertex from the plane of this angle that fits them best. */
  const miss = (angle: number): number => {
    const g = -Math.sign(lean) * Math.tan(angle / DEG)
    let [lo, hi] = [Infinity, -Infinity]
    for (const v of verts) {
      const d = (off - q[0] * at[3 * v]! - q[1] * at[3 * v + 1]!) / q[2] - g * at[3 * v + axis]!
      lo = Math.min(lo, d)
      hi = Math.max(hi, d)
    }
    return ((hi - lo) / 2) * Math.cos(angle / DEG)
  }
  const least = miss(exact)
  if (least > PLANE_FIT) return undefined
  for (const digits of [1, 10, 100, 1000, 10_000]) {
    const angle = Math.round(exact * digits) / digits
    if (angle > 0 && angle < 90 && miss(angle) <= least + ROUND_FIT) return { hinge, angle }
  }
  return { hinge, angle: Math.round(exact * 1e6) / 1e6 }
}

/** Directed outline edges (the face on their left) as closed chains of the face's (u, v). */
function chainsOf(
  edges: readonly (readonly [number, number])[],
  at: readonly number[],
): SectionChain[] {
  const from = new Map<number, number[]>()
  for (const [a, b] of edges) {
    const l = from.get(a)
    if (l === undefined) from.set(a, [b])
    else l.push(b)
  }
  const dir = (a: number, b: number) =>
    Math.atan2(at[3 * b + 1]! - at[3 * a + 1]!, at[3 * b]! - at[3 * a]!)
  const chains: SectionChain[] = []
  for (const [first] of edges) {
    while ((from.get(first)?.length ?? 0) > 0) {
      const ring = [first]
      let prev = first
      let cur = from.get(first)!.pop()!
      while (cur !== first) {
        ring.push(cur)
        const next = from.get(cur)
        if (next === undefined || next.length === 0) break
        // where the outline touches itself: on along the same part of the face (clockwise from
        // the way back)
        const back = dir(cur, prev)
        let best = 0
        let turn = Infinity
        for (const [i, x] of next.entries()) {
          let a = back - dir(cur, x)
          while (a <= 1e-9) a += 2 * Math.PI
          if (a < turn) [best, turn] = [i, a]
        }
        prev = cur
        cur = next.splice(best, 1)[0]!
      }
      const points = new Float64Array(2 * ring.length)
      ring.forEach((v, i) => points.set([at[3 * v]!, at[3 * v + 1]!], 2 * i))
      chains.push({ points, closed: cur === first })
    }
  }
  return chains
}

/**
 * The triangles of the flat face that `triangle` lies in, as the window draws the face under the
 * pointer: in one plane with it and joined to it by shared points. `tolerance` in the units of
 * `positions` (9 numbers per triangle).
 */
export function faceTriangles(
  positions: ArrayLike<number>,
  triangle: number,
  tolerance: number,
): number[] {
  const count = positions.length / 9
  if (triangle < 0 || triangle >= count) return []
  const p = (t: number, v: number, k: number) => positions[t * 9 + v * 3 + k]!
  const across = (t: number): [number, number, number] => {
    const [ax, ay, az] = [0, 1, 2].map((k) => p(t, 1, k) - p(t, 0, k)) as [number, number, number]
    const [bx, by, bz] = [0, 1, 2].map((k) => p(t, 2, k) - p(t, 0, k)) as [number, number, number]
    return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]
  }
  const n = across(triangle)
  const size = Math.hypot(...n)
  if (size === 0) return [triangle]
  const [nx, ny, nz] = [n[0] / size, n[1] / size, n[2] / size]
  const d = nx * p(triangle, 0, 0) + ny * p(triangle, 0, 1) + nz * p(triangle, 0, 2)
  const flat: number[] = []
  for (let t = 0; t < count; t++) {
    let inPlane = true
    for (let v = 0; v < 3 && inPlane; v++)
      inPlane = Math.abs(nx * p(t, v, 0) + ny * p(t, v, 1) + nz * p(t, v, 2) - d) <= tolerance
    if (!inPlane) continue
    const m = across(t)
    if (m[0] * nx + m[1] * ny + m[2] * nz > 0) flat.push(t)
  }
  // joined by points, among the few in the plane
  const at = new Map<string, number[]>()
  const key = (t: number, v: number) =>
    [0, 1, 2].map((k) => Math.round(p(t, v, k) / tolerance)).join()
  for (const t of flat)
    for (let v = 0; v < 3; v++) {
      const k = key(t, v)
      const l = at.get(k)
      if (l === undefined) at.set(k, [t])
      else l.push(t)
    }
  const seen = new Set([triangle])
  const next = [triangle]
  for (let t = next.pop(); t !== undefined; t = next.pop())
    for (let v = 0; v < 3; v++)
      for (const o of at.get(key(t, v)) ?? [])
        if (!seen.has(o)) {
          seen.add(o)
          next.push(o)
        }
  return [...seen]
}
