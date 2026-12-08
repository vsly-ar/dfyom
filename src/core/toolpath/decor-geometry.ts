/**
 * The decorative generators' shared geometry (PW14, split out for PW15's patterns): the area's
 * loops as polylines, even-odd clipping of lines and polylines, the row layout and the seeded
 * value noise the depth jitter uses. Pure and headless.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14,
 * docs/plans/proposal-plan-workbench.md#implementation-pw15
 */
import { arcSweep, isFullCircle, type Element, type Region } from '../geometry/2d/model'
import type { ToolpathTool, Vec2, Vec3 } from './model'
import { toolProfile } from './tool-profile'

/** Chord tolerance of arcs flattened for clipping (mm). */
const CHORD = 0.01
export const EPS = 1e-9
/** How far a row's ends stay inside the area (mm). */
const TRIM = 1e-3

/** A cut: its points (x, y, z in the face frame), entered at the first and left at the last. */
export type Stroke = Vec3[]

/** The region's loops as closed polylines (arcs as chords within `CHORD`). */
export function flattenRegion(region: Region): Vec2[][] {
  const loops: Vec2[][] = []
  for (const piece of region.pieces)
    for (const loop of [piece.outer, ...piece.holes]) {
      const pts: Vec2[] = []
      for (const e of loop.elements) pts.push(...elementPoints(e))
      if (pts.length >= 3) loops.push(pts)
    }
  return loops
}

/** An element's points from its start (its end is the next element's start). */
function elementPoints(e: Element): Vec2[] {
  if (e.kind === 'line') return [e.a]
  const r = Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1])
  const sweep = isFullCircle(e) ? (e.ccw ? 2 * Math.PI : -2 * Math.PI) : arcSweep(e)
  const step = r <= CHORD ? Math.PI / 2 : 2 * Math.acos(Math.max(-1, 1 - CHORD / r))
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / Math.max(step, 1e-3)))
  const a0 = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
  const out: Vec2[] = []
  for (let k = 0; k < n; k++) {
    const a = a0 + (sweep * k) / n
    out.push([e.centre[0] + r * Math.cos(a), e.centre[1] + r * Math.sin(a)])
  }
  return out
}

/**
 * The parameter intervals [t0, t1] of the line p + t·d inside `loops` (even-odd over every loop:
 * holes and islands included), ascending.
 */
export function clipLine(loops: readonly Vec2[][], p: Vec2, d: Vec2): [number, number][] {
  const ts: number[] = []
  for (const loop of loops)
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i]!
      const b = loop[(i + 1) % loop.length]!
      const e: Vec2 = [b[0] - a[0], b[1] - a[1]]
      const den = d[0] * e[1] - d[1] * e[0]
      if (Math.abs(den) < 1e-15) continue
      const w: Vec2 = [a[0] - p[0], a[1] - p[1]]
      const t = (w[0] * e[1] - w[1] * e[0]) / den
      const u = (w[0] * d[1] - w[1] * d[0]) / den
      // half-open on the edge so a vertex on the line counts once
      if (u >= 0 && u < 1) ts.push(t)
    }
  ts.sort((x, y) => x - y)
  const out: [number, number][] = []
  for (let k = 0; k + 1 < ts.length; k += 2)
    if (ts[k + 1]! - ts[k]! > EPS) out.push([ts[k]!, ts[k + 1]!])
  return out
}

/** Whether `q` lies inside `loops` (even-odd). */
export function insideLoops(loops: readonly Vec2[][], q: Vec2): boolean {
  let inside = false
  for (const loop of loops)
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const a = loop[i]!
      const b = loop[j]!
      if (a[1] > q[1] !== b[1] > q[1]) {
        const x = ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]
        if (q[0] < x) inside = !inside
      }
    }
  return inside
}

/** Whether the segment a→b lies inside `loops` (one clip interval covers it). */
export function segmentInside(loops: readonly Vec2[][], a: Vec2, b: Vec2): boolean {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
  const len = Math.hypot(d[0], d[1])
  if (len < EPS) return true
  return clipLine(loops, a, d).some(([t0, t1]) => t0 <= 1e-6 && t1 >= 1 - 1e-6)
}

/**
 * PW15: the pieces of the polyline `pts` inside `loops` (z interpolated), each at least
 * `minPiece` long; a piece runs on across the polyline's points while it stays inside.
 */
export function clipPolyline(
  loops: readonly Vec2[][],
  pts: readonly Vec3[],
  minPiece = 0,
): Stroke[] {
  const out: Stroke[] = []
  let open: Stroke | undefined
  const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ]
  const close = () => {
    if (open !== undefined && open.length >= 2 && polylineLength(open) >= minPiece) out.push(open)
    open = undefined
  }
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!
    const b = pts[i + 1]!
    const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
    if (Math.hypot(d[0], d[1]) < EPS) continue
    const spans = clipLine(loops, [a[0], a[1]], d)
      .map(([t0, t1]): [number, number] => [Math.max(0, t0), Math.min(1, t1)])
      .filter(([t0, t1]) => t1 - t0 > EPS)
    if (spans.length === 0) {
      close()
      continue
    }
    for (const [t0, t1] of spans) {
      if (open === undefined || t0 > 1e-6) {
        close()
        open = [lerp(a, b, t0)]
      }
      open.push(lerp(a, b, t1))
      if (t1 < 1 - 1e-6) close()
    }
  }
  close()
  return out
}

/**
 * PW15b: `piece` with its depth below `surface` faded to nothing over `ramp` (mm, along it) at
 * each end where `fade` says so (a cosine: the cut tapers out like a ray's start instead of
 * ending in the ball's full-depth print at the boundary); the fading part is sampled at least
 * every `step`. A piece shorter than two ramps fades in and out over half its length each.
 */
export function fadeEnds(
  piece: readonly Vec3[],
  ramp: number,
  surface: number,
  fade: { readonly start: boolean; readonly end: boolean },
  step = 0.25,
): Stroke {
  if ((!fade.start && !fade.end) || ramp <= 0 || piece.length < 2) return [...piece]
  const total = polylineLength(piece)
  const r = Math.min(ramp, total / (fade.start && fade.end ? 2 : 1))
  const weight = (s: number): number => {
    let w = 1
    if (fade.start && s < r) w = Math.min(w, (1 - Math.cos((s / r) * Math.PI)) / 2)
    if (fade.end && total - s < r) w = Math.min(w, (1 - Math.cos(((total - s) / r) * Math.PI)) / 2)
    return Math.max(0, w)
  }
  const fading = (s: number) => (fade.start && s < r) || (fade.end && total - s < r)
  const at = (q: Vec3, s: number): Vec3 => [q[0], q[1], surface - (surface - q[2]) * weight(s)]
  const out: Stroke = [at(piece[0]!, 0)]
  let s = 0
  for (let i = 1; i < piece.length; i++) {
    const a = piece[i - 1]!
    const b = piece[i]!
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    const n = fading(s) || fading(s + len) ? Math.max(1, Math.ceil(len / step)) : 1
    for (let k = 1; k <= n; k++) {
      const t = k / n
      const q: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
      out.push(at(q, s + len * t))
    }
    s += len
  }
  return out
}

/** A polyline's length in the plane (mm). */
export function polylineLength(pts: readonly Vec3[]): number {
  let l = 0
  for (let i = 1; i < pts.length; i++)
    l += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1])
  return l
}

export const dir = (deg: number): Vec2 => [
  Math.cos((deg * Math.PI) / 180),
  Math.sin((deg * Math.PI) / 180),
]

/** The rows across `loops` at `angle`, `pitch` apart, centred on the bounds: per row its spans. */
export function rows(loops: readonly Vec2[][], angle: number, pitch: number): [Vec2, Vec2][][] {
  const u = dir(angle)
  const n: Vec2 = [-u[1], u[0]]
  let lo = Infinity
  let hi = -Infinity
  for (const l of loops)
    for (const q of l) {
      const s = q[0] * n[0] + q[1] * n[1]
      lo = Math.min(lo, s)
      hi = Math.max(hi, s)
    }
  if (!(hi > lo)) return []
  // centred, half a pitch at most from each side: no row runs along the boundary
  const count = Math.max(1, Math.ceil((hi - lo) / pitch - EPS))
  const start = (lo + hi) / 2 - ((count - 1) * pitch) / 2
  const out: [Vec2, Vec2][][] = []
  for (let k = 0; k < count; k++) {
    const s = start + k * pitch
    const p: Vec2 = [n[0] * s, n[1] * s]
    // ends pulled in by `TRIM`: a link along the boundary then lies inside the area
    const spans = clipLine(loops, p, u)
      .filter(([t0, t1]) => t1 - t0 > 2 * TRIM)
      .map(([t0, t1]): [Vec2, Vec2] => [
        [p[0] + u[0] * (t0 + TRIM), p[1] + u[1] * (t0 + TRIM)],
        [p[0] + u[0] * (t1 - TRIM), p[1] + u[1] * (t1 - TRIM)],
      ])
    if (spans.length > 0) out.push(spans)
  }
  return out
}

/**
 * A depth along a row: value noise between `min` and `max` with knots `spacing` apart (smooth,
 * cosine-interpolated), from the sequence `rnd`.
 */
export function noise(rnd: () => number, min: number, max: number, spacing: number) {
  const knots: number[] = []
  const at = (k: number): number => {
    while (knots.length <= k) knots.push(min + (max - min) * rnd())
    return knots[k]!
  }
  return (s: number): number => {
    if (max - min < EPS) return max
    const x = Math.max(0, s) / spacing
    const k = Math.floor(x)
    const f = (1 - Math.cos((x - k) * Math.PI)) / 2
    return at(k) * (1 - f) + at(k + 1) * f
  }
}

/** The bounds of `loops`: [x0, y0, x1, y1]. */
export function loopsBounds(loops: readonly Vec2[][]): [number, number, number, number] {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const l of loops)
    for (const q of l) {
      x0 = Math.min(x0, q[0])
      y0 = Math.min(y0, q[1])
      x1 = Math.max(x1, q[0])
      y1 = Math.max(y1, q[1])
    }
  return [x0, y0, x1, y1]
}

/**
 * The radius a tool cuts at the surface when its tip is `depth` below it: the largest ρ whose
 * profile height is ≤ depth (the tool's radius when the whole end is in).
 */
export function contactRadius(tool: ToolpathTool, depth: number): number {
  const p = toolProfile(tool)
  if (p.flat) return p.radius
  if (depth <= 0) return 0
  if (p.surface(p.radius) <= depth) return p.radius
  let lo = 0
  let hi = p.radius
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2
    if (p.surface(mid) <= depth) lo = mid
    else hi = mid
  }
  return lo
}
