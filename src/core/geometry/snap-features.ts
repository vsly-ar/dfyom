// Snap targets read off a mesh's feature edges (hardening DF552, UX audit 3 M8): the centres of
// the full circles among them (a hole's rim, a counterbore's step, a boss) and the midpoints of
// their straight runs (an edge split into several segments counts as one). The 3D measure tool
// offers them beside the hit triangle's vertices, so a hole pitch reads centre to centre (80 mm),
// not rim to rim (71.43 mm). Pure and headless: segments in, points out, any frame.
// Doc: docs/conventions/ui.md#snap-and-measure
import type { Vec3 } from './model'
import { pushAll } from '../../shared/long-arrays'

/** A full circle of feature edges: its centre, radius and plane normal (unit). */
export interface EdgeCircle {
  readonly centre: Vec3
  readonly radius: number
  readonly normal: Vec3
}

export interface EdgeSnapFeatures {
  readonly circles: readonly EdgeCircle[]
  /** Midpoints of the straight runs of edges (each run at least `minRun` long). */
  readonly midpoints: readonly Vec3[]
}

export interface EdgeSnapOptions {
  /** Points closer than this (frame units, per coordinate) are one. Default 1e-3. */
  readonly weld?: number
  /** A loop needs at least this many sides to count as a circle. Default 8. */
  readonly minSides?: number
  /**
   * How far a loop's points may lie off the fitted circle (and its plane), as a fraction of the
   * radius, at least `weld`. Default 0.02.
   */
  readonly roundness?: number
  /** Consecutive segments turning less than this (degrees) are one straight run. Default 1. */
  readonly straightDeg?: number
  /** Straight runs shorter than this (frame units) give no midpoint. Default 1. */
  readonly minRun?: number
  /** At most this many segments are read (a large mesh gives none past it). Default 200 000. */
  readonly maxSegments?: number
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2])
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

/**
 * The feature edges `segments` (`[x0, y0, z0, x1, y1, z1, …]`) chained at shared ends: each
 * chain runs between ends that are not shared by exactly two segments, or round a closed loop.
 */
function chains(
  segments: ArrayLike<number>,
  weld: number,
): { points: Vec3[]; loops: { ids: number[]; closed: boolean }[] } {
  const ids = new Map<string, number>()
  const points: Vec3[] = []
  const idOf = (o: number): number => {
    const x = segments[o]!
    const y = segments[o + 1]!
    const z = segments[o + 2]!
    const key = `${Math.round(x / weld)},${Math.round(y / weld)},${Math.round(z / weld)}`
    let id = ids.get(key)
    if (id === undefined) {
      id = points.length
      ids.set(key, id)
      points.push([x, y, z])
    }
    return id
  }
  const edges: [number, number][] = []
  const seen = new Set<number>()
  const adj: number[][] = []
  const n = Math.floor(segments.length / 6)
  for (let s = 0; s < n; s++) {
    const a = idOf(6 * s)
    const b = idOf(6 * s + 3)
    if (a === b) continue
    const key = a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a
    if (seen.has(key)) continue
    seen.add(key)
    const e = edges.length
    edges.push([a, b])
    ;(adj[a] ??= []).push(e)
    ;(adj[b] ??= []).push(e)
  }
  const used = new Uint8Array(edges.length)
  const other = (e: number, v: number): number => (edges[e]![0] === v ? edges[e]![1] : edges[e]![0])
  const walk = (start: number, first: number): number[] => {
    const out = [start]
    let v = start
    let e = first
    for (;;) {
      used[e] = 1
      v = other(e, v)
      out.push(v)
      if (v === start || adj[v]!.length !== 2) return out
      const next = adj[v]!.find((x) => used[x] === 0)
      if (next === undefined) return out
      e = next
    }
  }
  const loops: { ids: number[]; closed: boolean }[] = []
  // open chains from their ends (and from forks)
  for (let v = 0; v < points.length; v++) {
    const at = adj[v]
    if (at === undefined || at.length === 2) continue
    for (const e of at) if (used[e] === 0) loops.push({ ids: walk(v, e), closed: false })
  }
  // what is left are closed loops of two-segment points
  for (let e = 0; e < edges.length; e++) {
    if (used[e] === 1) continue
    const ring = walk(edges[e]![0], e)
    loops.push({ ids: ring, closed: ring[0] === ring.at(-1) })
  }
  return { points, loops }
}

/** Newell's normal of a closed polygon (unit), or undefined when it has no area. */
function newell(ps: readonly Vec3[]): Vec3 | undefined {
  let x = 0
  let y = 0
  let z = 0
  for (let i = 0; i < ps.length; i++) {
    const a = ps[i]!
    const b = ps[(i + 1) % ps.length]!
    x += (a[1] - b[1]) * (a[2] + b[2])
    y += (a[2] - b[2]) * (a[0] + b[0])
    z += (a[0] - b[0]) * (a[1] + b[1])
  }
  const l = Math.hypot(x, y, z)
  return l === 0 ? undefined : [x / l, y / l, z / l]
}

/**
 * The circle through a closed loop (least squares in its plane, Kåsa's fit), or undefined when
 * the loop is not round and flat within `tol` of its radius.
 */
export function fitCircle(
  ps: readonly Vec3[],
  roundness: number,
  weld: number,
): EdgeCircle | undefined {
  const normal = newell(ps)
  if (normal === undefined) return undefined
  const sum = [0, 0, 0]
  for (const p of ps) for (let i = 0; i < 3; i++) sum[i]! += p[i]! / ps.length
  const c0: Vec3 = [sum[0]!, sum[1]!, sum[2]!]
  // a basis of the plane
  const seed: Vec3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const u0 = cross(normal, seed)
  const l0 = len(u0)
  const u: Vec3 = [u0[0] / l0, u0[1] / l0, u0[2] / l0]
  const v = cross(normal, u)
  let sxx = 0
  let sxy = 0
  let syy = 0
  let sx = 0
  let sy = 0
  let sxz = 0
  let syz = 0
  let sz = 0
  const flat = ps.map((p) => {
    const d = sub(p, c0)
    return [dot(d, u), dot(d, v)] as const
  })
  for (const [x, y] of flat) {
    const z = x * x + y * y
    sxx += x * x
    sxy += x * y
    syy += y * y
    sx += x
    sy += y
    sxz += x * z
    syz += y * z
    sz += z
  }
  const n = ps.length
  // [sxx sxy sx; sxy syy sy; sx sy n] · [D E F] = −[sxz syz sz]
  const m = [
    [sxx, sxy, sx, -sxz],
    [sxy, syy, sy, -syz],
    [sx, sy, n, -sz],
  ]
  for (let c = 0; c < 3; c++) {
    let p = c
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r
    if (Math.abs(m[p]![c]!) < 1e-12) return undefined
    ;[m[c], m[p]] = [m[p]!, m[c]!]
    for (let r = 0; r < 3; r++) {
      if (r === c) continue
      const f = m[r]![c]! / m[c]![c]!
      for (let k = c; k < 4; k++) m[r]![k]! -= f * m[c]![k]!
    }
  }
  const D = m[0]![3]! / m[0]![0]!
  const E = m[1]![3]! / m[1]![1]!
  const F = m[2]![3]! / m[2]![2]!
  const cx = -D / 2
  const cy = -E / 2
  const r2 = cx * cx + cy * cy - F
  if (!(r2 > 0)) return undefined
  const radius = Math.sqrt(r2)
  const tol = Math.max(weld, roundness * radius)
  for (const [x, y] of flat)
    if (Math.abs(Math.hypot(x - cx, y - cy) - radius) > tol) return undefined
  const centre: Vec3 = [
    c0[0] + cx * u[0] + cy * v[0],
    c0[1] + cx * u[1] + cy * v[1],
    c0[2] + cx * u[2] + cy * v[2],
  ]
  for (const p of ps) if (Math.abs(dot(sub(p, centre), normal)) > tol) return undefined
  // the points must go round the centre, not bunch on one arc of it
  let turned = 0
  for (let i = 0; i < flat.length; i++) {
    const a = flat[i]!
    const b = flat[(i + 1) % flat.length]!
    let d = Math.atan2(b[1] - cy, b[0] - cx) - Math.atan2(a[1] - cy, a[0] - cx)
    while (d > Math.PI) d -= 2 * Math.PI
    while (d < -Math.PI) d += 2 * Math.PI
    turned += d
  }
  if (Math.abs(Math.abs(turned) - 2 * Math.PI) > 0.1) return undefined
  return { centre, radius, normal }
}

/** Midpoints of the straight runs of a chain of points (closed: the last point is the first). */
function runMidpoints(
  ps: readonly Vec3[],
  closed: boolean,
  cosStraight: number,
  minRun: number,
): Vec3[] {
  const pts = closed ? ps.slice(0, -1) : ps
  const k = pts.length
  if (k < 2) return []
  const dir = (i: number): Vec3 => {
    const d = sub(pts[(i + 1) % k]!, pts[i]!)
    const l = len(d)
    return l === 0 ? [0, 0, 0] : [d[0] / l, d[1] / l, d[2] / l]
  }
  const segs = closed ? k : k - 1
  // a corner: where the next segment turns; a closed loop starts its runs at one
  const corner = (i: number): boolean => dot(dir((i - 1 + k) % k), dir(i)) < cosStraight
  let start = 0
  if (closed) {
    start = -1
    for (let i = 0; i < k; i++)
      if (corner(i)) {
        start = i
        break
      }
    if (start < 0) return [] // round or one straight ring: no runs
  }
  const out: Vec3[] = []
  let from = start
  for (let s = 1; s <= segs; s++) {
    const i = (start + s) % k
    const end = s === segs || corner(i)
    if (!end) continue
    const a = pts[from]!
    const b = pts[closed ? i : start + s]!
    if (len(sub(b, a)) >= minRun)
      out.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2])
    from = closed ? i : start + s
  }
  return out
}

/**
 * The snap targets of a mesh's feature edges (`segments`, 6 numbers per segment): the full
 * circles' centres and the straight runs' midpoints. Loops that are circles give no midpoints.
 */
export function edgeSnapFeatures(
  segments: ArrayLike<number>,
  opts: EdgeSnapOptions = {},
): EdgeSnapFeatures {
  const weld = opts.weld ?? 1e-3
  if (segments.length / 6 > (opts.maxSegments ?? 200_000)) return { circles: [], midpoints: [] }
  const minSides = opts.minSides ?? 8
  const roundness = opts.roundness ?? 0.02
  const cosStraight = Math.cos(((opts.straightDeg ?? 1) * Math.PI) / 180)
  const minRun = opts.minRun ?? 1
  const { points, loops } = chains(segments, weld)
  const circles: EdgeCircle[] = []
  const midpoints: Vec3[] = []
  for (const loop of loops) {
    const ps = loop.ids.map((i) => points[i]!)
    if (loop.closed && ps.length - 1 >= minSides) {
      const c = fitCircle(ps.slice(0, -1), roundness, weld)
      if (c !== undefined) {
        circles.push(c)
        continue
      }
    }
    pushAll(midpoints, runMidpoints(ps, loop.closed, cosStraight, minRun))
  }
  return { circles, midpoints }
}
