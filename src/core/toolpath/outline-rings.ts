/**
 * Outline rings as a covering finish (FP3, DF1358): circles about a point inside the outline that
 * morph ring by ring into the outline itself.
 * Doc: docs/modes/covering-finish.md#outline-rings
 *
 * Pure and headless.
 */
import { convexHull } from '../geometry/hull'
import { arcSweep, signedArea, type Element, type Loop, type Region } from '../geometry/2d/model'
import type { Vec2 } from '../geometry/model'
import type { CoverStroke } from './cover'
import { flattenRegion } from './decor-geometry'
import { segLength, segPoint, segReverse, segSlice, segsLength, type Seg } from './path'
import { clipRing, closest, dist } from './rings'

const TAU = 2 * Math.PI
/** How far a ring's points leave its true curve (mm), and the arcs and lines the points. */
const SAMPLE = 0.002
const FIT = 0.008
/** What the levels keep of the stepover for both, on two rings (mm). */
const SPARE = 2 * (SAMPLE + FIT)
/** A move shorter than this is avoided (mm): a light controller runs out of them. */
const SHORT = 0.5
/** The longest turn of one fitted arc, and its largest radius (mm). */
const ARC_TURN = 0.9 * Math.PI
const ARC_RADIUS = 1000
/** The step to the next ring goes on by this many times its width, and by this angle at least. */
const STEP_RUN = 4
const STEP_TURN = 0.1

const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0]
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]]

/** `poly` (convex) without what lies less than `d` left of the line a→b. */
function cut(poly: readonly Vec2[], a: Vec2, b: Vec2, d: number): Vec2[] {
  const l = dist(a, b)
  if (l < 1e-9) return [...poly]
  const side = (p: Vec2) => cross(sub(b, a), sub(p, a)) / l - d
  const out: Vec2[] = []
  for (const [i, p] of poly.entries()) {
    const q = poly[(i + 1) % poly.length]!
    const [s, t] = [side(p), side(q)]
    if (s >= 0) out.push(p)
    if (s >= 0 !== t >= 0) {
      const u = s / (s - t)
      out.push([p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u])
    }
  }
  return out
}

const area2 = (poly: readonly Vec2[]): number =>
  poly.reduce((s, p, i) => s + cross(p, poly[(i + 1) % poly.length]!), 0)

/**
 * The point that sees the whole of a counter-clockwise outline and lies farthest from it, the middle
 * one where several do: the centre of the largest circle inside a convex one. Undefined where no
 * point sees it all from at least `least` mm inside.
 */
export function seeingCentre(outline: readonly Vec2[], least: number): Vec2 | undefined {
  const xs = outline.map((p) => p[0])
  const ys = outline.map((p) => p[1])
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)]
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)]
  const box: Vec2[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ]
  /** Where every edge has the point at least `d` on its left. */
  const seeing = (d: number): Vec2[] => {
    let poly = box
    for (const [i, a] of outline.entries()) {
      poly = cut(poly, a, outline[(i + 1) % outline.length]!, d)
      if (poly.length < 3) return []
    }
    return area2(poly) > 1e-9 ? poly : []
  }
  if (seeing(least).length === 0) return undefined
  let lo = least
  let hi = Math.min(x1 - x0, y1 - y0) / 2 + 1e-6
  while (hi - lo > 1e-4) {
    const mid = (lo + hi) / 2
    if (seeing(mid).length > 0) lo = mid
    else hi = mid
  }
  const poly = seeing(least + (lo - least) * 0.999)
  const s = area2(poly)
  const p0 = poly[0]!
  let [cx, cy] = [0, 0]
  for (const [i, p] of poly.entries()) {
    const q = poly[(i + 1) % poly.length]!
    // about its first corner: the polygon may be a sliver far from the origin
    const [a, b] = [sub(p, p0), sub(q, p0)]
    const w = cross(a, b)
    cx += (a[0] + b[0]) * w
    cy += (a[1] + b[1]) * w
  }
  return [p0[0] + cx / (3 * s), p0[1] + cy / (3 * s)]
}

/** The outlines rings follow: each piece's outer one, counter-clockwise. */
function outlines(region: Region): Loop[] {
  return region.pieces.map(({ outer }) =>
    signedArea(outer) < 0
      ? {
          elements: [...outer.elements]
            .reverse()
            .map((e): Element =>
              e.kind === 'line' ? { ...e, a: e.b, b: e.a } : { ...e, a: e.b, b: e.a, ccw: !e.ccw },
            ),
        }
      : outer,
  )
}

const pointsOf = (loop: Loop): Vec2[] =>
  flattenRegion({ pieces: [{ outer: loop, holes: [] }] })[0] ?? []

/** The least a centre lies inside the outline (mm): rings bunch up between it and the edge. */
const leastRoom = (pitch: number): number => pitch / 2

/** The centre of an outline's rings; none: no point sees it all, or only one close to its edge. */
function centreOf(pts: readonly Vec2[], pitch: number): Vec2 | undefined {
  // a convex outline has one however narrow it is
  const convex = area2(convexHull(pts)) <= area2(pts) * (1 + 1e-9) + 1e-9
  return seeingCentre(pts, convex ? 0 : leastRoom(pitch))
}

/** Whether every piece of the face has a point that sees all of its outline (else: hull rings). */
export const ringsFollow = (region: Region, pitch: number): boolean =>
  outlines(region).every((l) => centreOf(pointsOf(l), pitch) !== undefined)

/**
 * The levels t (0–1] of the rings: on the ray to the farthest point of the outline they are evenly
 * spaced by at most `pitch`, the first at half of it, the last (1) on the outline. Every other ray's
 * gaps are smaller.
 */
export function ringLevels(near: number, far: number, morph: number, pitch: number): number[] {
  const n = Math.max(0, Math.ceil((far - pitch / 2) / pitch - 1e-9))
  const step = n === 0 ? 0 : (far - pitch / 2) / n
  return Array.from({ length: n + 1 }, (_, k) => {
    if (k === n) return 1
    const r = pitch / 2 + k * step
    let [lo, hi] = [0, 1]
    for (let i = 0; i < 50; i++) {
      const t = (lo + hi) / 2
      if (t * (near + t ** morph * (far - near)) < r) lo = t
      else hi = t
    }
    return (lo + hi) / 2
  })
}

const elementPoint = (e: Element, u: number): Vec2 => {
  if (e.kind === 'line') return [e.a[0] + (e.b[0] - e.a[0]) * u, e.a[1] + (e.b[1] - e.a[1]) * u]
  const r = Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1])
  const a = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0]) + arcSweep(e) * u
  return [e.centre[0] + r * Math.cos(a), e.centre[1] + r * Math.sin(a)]
}

const toSegment = (p: Vec2, a: Vec2, b: Vec2): number => dist(p, closest(p, a, b))

/** Points along ring `at` of the outline, so close that the lines between them are the ring. */
function sampled(elements: readonly Element[], at: (outer: Vec2) => Vec2): Vec2[] {
  const out: Vec2[] = []
  const between = (e: Element, u0: number, p0: Vec2, u1: number, p1: Vec2, depth: number) => {
    const um = (u0 + u1) / 2
    const pm = at(elementPoint(e, um))
    const off = [0.25, 0.75].map((f) => at(elementPoint(e, u0 + (u1 - u0) * f)))
    if (depth < 16 && Math.max(...[pm, ...off].map((p) => toSegment(p, p0, p1))) > SAMPLE) {
      between(e, u0, p0, um, pm, depth + 1)
      between(e, um, pm, u1, p1, depth + 1)
    } else out.push(p1)
  }
  for (const e of elements) {
    // an arc in quarters at most: a whole circle's ends are one point
    const n = e.kind === 'line' ? 1 : Math.max(1, Math.ceil(Math.abs(arcSweep(e)) / (Math.PI / 2)))
    for (let k = 0; k < n; k++) {
      const [u0, u1] = [k / n, (k + 1) / n]
      between(e, u0, at(elementPoint(e, u0)), u1, at(elementPoint(e, u1)), 0)
    }
  }
  return out
}

/** The arc from `a` through `m` to `b`; undefined for (nearly) a line or too long a turn. */
function arcThrough(a: Vec2, m: Vec2, b: Vec2): Extract<Seg, { kind: 'arc' }> | undefined {
  const [u, v] = [sub(m, a), sub(b, a)]
  const d = 2 * cross(u, v)
  if (Math.abs(d) < 1e-12) return undefined
  const [uu, vv] = [u[0] * u[0] + u[1] * u[1], v[0] * v[0] + v[1] * v[1]]
  const c: Vec2 = [(v[1] * uu - u[1] * vv) / d, (u[0] * vv - v[0] * uu) / d]
  const radius = Math.hypot(c[0], c[1])
  if (radius > ARC_RADIUS) return undefined
  const center: Vec2 = [a[0] + c[0], a[1] + c[1]]
  const start = Math.atan2(-c[1], -c[0])
  const end = Math.atan2(b[1] - center[1], b[0] - center[0])
  const turn = (((end - start) % TAU) + TAU) % TAU
  const sweep = d > 0 ? turn : turn - TAU
  return Math.abs(sweep) > ARC_TURN ? undefined : { kind: 'arc', center, radius, start, sweep }
}

/** The closed line through `pts` as few lines and arcs, each within `FIT` of it. */
export function fitted(pts: readonly Vec2[], tolerance = FIT): Seg[] {
  const n = pts.length
  const p = (i: number): Vec2 => pts[i % n]!
  /** What must lie on a piece from i to j: the points between and the middle of each line. */
  const holds = (i: number, j: number, off: (q: Vec2) => number): boolean => {
    for (let k = i; k < j; k++) {
      const [a, b] = [p(k), p(k + 1)]
      if (k > i && off(a) > tolerance) return false
      if (off([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]) > tolerance) return false
    }
    return true
  }
  const piece = (i: number, j: number): Seg | undefined => {
    const [a, b] = [p(i), p(j)]
    if (j - i === 1 || holds(i, j, (q) => toSegment(q, a, b)))
      return { kind: 'line', from: a, to: b }
    const arc = arcThrough(a, p(Math.floor((i + j) / 2)), b)
    return arc !== undefined && holds(i, j, (q) => Math.abs(dist(q, arc.center) - arc.radius))
      ? arc
      : undefined
  }
  /** Each piece from its first point, and what it is. */
  const out: { from: number; seg: Seg }[] = []
  for (let i = 0; i < n;) {
    let j = i + 1
    let seg = piece(i, j)!
    for (let next; j < n && (next = piece(i, j + 1)) !== undefined; j++) seg = next
    const before = out.at(-1)
    if (before !== undefined && segLength(seg) < SHORT) {
      // a short rest shares the piece before it, where both halves still hold
      const half = Math.floor((before.from + j) / 2)
      const a = half > before.from ? piece(before.from, half) : undefined
      const b = piece(half, j)
      if (a !== undefined && b !== undefined && Math.min(segLength(a), segLength(b)) > SHORT) {
        out[out.length - 1] = { from: before.from, seg: a }
        out.push({ from: half, seg: b })
        i = j
        continue
      }
    }
    if (segLength(seg) > 1e-6) out.push({ from: i, seg })
    i = j
  }
  return out.map((x) => x.seg)
}

/** The closed ring from `s` mm along it, or from the end of a piece close by. */
function fromPlace(ring: readonly Seg[], s: number): Seg[] {
  let left = ((s % segsLength(ring)) + segsLength(ring)) % segsLength(ring)
  for (const [i, seg] of ring.entries()) {
    const l = segLength(seg)
    if (left >= l - 1e-6) {
      left = Math.max(0, left - l)
      continue
    }
    if (left < SHORT) return [...ring.slice(i), ...ring.slice(0, i)]
    if (l - left < SHORT) return [...ring.slice(i + 1), ...ring.slice(0, i + 1)]
    const u = left / l
    return [segSlice(seg, u, 1), ...ring.slice(i + 1), ...ring.slice(0, i), segSlice(seg, 0, u)]
  }
  return [...ring]
}

/** The point `s` mm along the ring. */
function placeAt(ring: readonly Seg[], s: number): Vec2 {
  let left = s
  for (const seg of ring) {
    if (left <= segLength(seg)) return segPoint(seg, left / segLength(seg))
    left -= segLength(seg)
  }
  return segPoint(ring[0]!, 0)
}

/** How far along the ring (mm) the ray from `c` through `p` meets it. */
function placeOf(ring: readonly Seg[], c: Vec2, p: Vec2): number {
  const ray = sub(p, c)
  /** The angle from the ray, −π to π. */
  const off = (q: Vec2): number => {
    const v = sub(q, c)
    return Math.atan2(cross(ray, v), ray[0] * v[0] + ray[1] * v[1])
  }
  let s = 0
  for (const seg of ring) {
    const [a, b] = [off(segPoint(seg, 0)), off(segPoint(seg, 1))]
    // a joint's two sides differ in the last digit
    if (a <= 1e-9 && b > 1e-9 && b - a < Math.PI) {
      let [lo, hi] = [0, 1]
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2
        if (off(segPoint(seg, mid)) <= 0) lo = mid
        else hi = mid
      }
      return s + lo * segLength(seg)
    }
    s += segLength(seg)
  }
  return 0
}

/** The rings of one outline, inside out; each starts a step on from where the one before ended. */
function follow(outline: Loop, centre: Vec2, pitch: number, morph: number, cw: boolean): Seg[][] {
  const pts = pointsOf(outline)
  const near = Math.min(...pts.map((p, i) => toSegment(centre, p, pts[(i + 1) % pts.length]!)))
  const far = Math.max(...pts.map((p) => dist(centre, p)))
  const levels = ringLevels(near, far, morph, Math.max(pitch - SPARE, pitch / 2))
  // where rings bunch up they stay apart
  const least = Math.min(...levels.map((t, k) => (t - (levels[k - 1] ?? 0)) * near))
  const tolerance = Math.min(FIT, Math.max(1e-4, least / 8))
  let last: Vec2 | undefined
  return levels.map((t) => {
    const w = t ** morph
    const ring = fitted(
      sampled(outline.elements, (q) => {
        const b = dist(centre, q)
        const k = b < 1e-9 ? 0 : t * (((1 - w) * near) / b + w)
        return [centre[0] + (q[0] - centre[0]) * k, centre[1] + (q[1] - centre[1]) * k]
      }),
      tolerance,
    )
    let s = 0
    if (last !== undefined) {
      const over = placeOf(ring, centre, last)
      const at = placeAt(ring, over)
      const run = Math.max(STEP_RUN * dist(last, at), STEP_TURN * dist(centre, at))
      s = over + (cw ? -1 : 1) * Math.min(run, segsLength(ring) / 4)
    }
    const from = fromPlace(ring, s)
    last = segPoint(from[0]!, 0)
    return cw ? from.reverse().map(segReverse) : from
  })
}

const segOf = (e: Element): Seg =>
  e.kind === 'line'
    ? { kind: 'line', from: e.a, to: e.b }
    : {
        kind: 'arc',
        center: e.centre,
        radius: Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1]),
        start: Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0]),
        sweep: arcSweep(e),
      }

/**
 * Rings about each piece of `face`, the last on its outline; no point is more than half a `pitch`
 * from a ring. Where no point sees a whole outline (a U, a C): the rings of its convex hull inside
 * `loops`, then the outline itself. Counter-clockwise unless `cw`.
 */
export function outlineRingSet(
  face: Region,
  loops: readonly Vec2[][],
  pitch: number,
  morph: number,
  cw: boolean,
): CoverStroke[] {
  const out: CoverStroke[] = []
  const add = (ring: readonly Seg[]) => {
    const last = out.at(-1)?.segs.at(-1)
    out.push(...clipRing(loops, ring, last === undefined ? undefined : segPoint(last, 1)))
  }
  for (const outline of outlines(face)) {
    const pts = pointsOf(outline)
    const centre = centreOf(pts, pitch)
    if (centre !== undefined) {
      for (const ring of follow(outline, centre, pitch, morph, cw)) add(ring)
      continue
    }
    const hull = convexHull(pts).map((p): Vec2 => [p[0], p[1]])
    const middle = seeingCentre(hull, 0)
    if (middle !== undefined) {
      const elements = hull.map((a, i): Element => ({
        kind: 'line',
        a,
        b: hull[(i + 1) % hull.length]!,
      }))
      for (const ring of follow({ elements }, middle, pitch, morph, cw)) add(ring)
    }
    const edge = outline.elements.map(segOf)
    add(cw ? edge.reverse().map(segReverse) : edge)
  }
  return out
}
