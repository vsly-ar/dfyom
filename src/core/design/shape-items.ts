/**
 * Shape items to chains of exact elements in the shape frame (step 1 of resolving a shape):
 * primitives analytically, paths by walking their segments, fillets as tangent arcs between
 * neighbours. Béziers and smooth corners (clothoid transitions) are fitted to lines and arcs within
 * the chord tolerance. Pure numbers (mm, degrees); every refusal is an issue with the item's
 * parameter path (`items.<n>.<param>`), collected per item.
 * Doc: docs/architecture/shapes.md#resolving-a-shape, docs/architecture/shapes.md#implementation-k2,
 * docs/modes/design-v0.3.md#shape-definition, docs/modes/shape-curves.md
 */
import type { Issue } from '../../shared/errors/app-error'
import type { Vec2 } from '../geometry/model'
import {
  bezierDegenerate,
  bezierEndTangents,
  controlPolygonLength,
  fitBezier,
} from '../geometry/2d/bezier'
import {
  largestSmoothing,
  SMOOTH_SWEEP_MAX_DEG,
  smoothArcRadius,
  smoothCornerElements,
  smoothCornerExtent,
} from '../geometry/2d/clothoid'
import { closedChainCrossing } from '../geometry/2d/crossings'
import { elementPointAt } from '../geometry/2d/measure'
import {
  arc,
  arcRadius,
  arcSweep,
  elementLength,
  line,
  MIN_ELEMENT_LENGTH,
  POSITION_EPSILON,
  reverseLoop,
  signedArea,
  type ArcElement,
  type Element,
  type Loop,
} from '../geometry/2d/model'
import type { ShapeItem, ShapeSegment } from './shape.dto'

/** Area below which a loop or a resolved region has none (mm², (1e-4 mm)² as the port's lobes). */
export const AREA_EPSILON = MIN_ELEMENT_LENGTH * MIN_ELEMENT_LENGTH
export const POLYGON_SIDES_MIN = 3
export const POLYGON_SIDES_MAX = 64

/** An item's resolved chain: a closed loop (counter-clockwise) or an open path. */
export interface ItemChain {
  readonly loop: Loop
  readonly closed: boolean
}

type Path = readonly (string | number)[]

/** The rule of a path being drawn that has no outline yet (DF320, design-v0.3.md § Shape definition). */
export const PATH_INCOMPLETE = 'pathIncomplete'

/**
 * A path that draws nothing yet (DF320): no segments, or a closed path of one line (a line and
 * its closing line back). It is skipped when its shape resolves; a shape of such paths only does
 * not resolve (`pathIncomplete`), which the commands accept, so a path is built segment by segment.
 */
export function isIncompletePath(item: ShapeItem<unknown>): boolean {
  if (item.kind !== 'path') return false
  const n = item.segments.length
  return n === 0 || (item.closed && n === 1 && item.segments[0]!.kind === 'line')
}
type Issues = Issue[]

const DEG = Math.PI / 180
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]]
const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0]
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1]
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1])

function issue(issues: Issues, path: Path, rule: string, message: string, params?: object) {
  issues.push({
    path: [...path],
    rule,
    message,
    ...(params === undefined ? {} : { params: params as Record<string, unknown> }),
  })
}

function positive(issues: Issues, v: number, path: Path): boolean {
  if (v > 0) return true
  issue(issues, path, 'positive', 'must be greater than 0', { actual: v })
  return false
}

/** Rotates element points about `c` by `deg` counter-clockwise. */
function rotate(elements: Element[], c: Vec2, deg: number): Element[] {
  if (deg === 0) return elements
  const cos = Math.cos(deg * DEG)
  const sin = Math.sin(deg * DEG)
  const r = (p: Vec2): Vec2 => {
    const dx = p[0] - c[0]
    const dy = p[1] - c[1]
    return [c[0] + dx * cos - dy * sin, c[1] + dx * sin + dy * cos]
  }
  return elements.map((e) =>
    e.kind === 'line' ? line(r(e.a), r(e.b)) : arc(r(e.a), r(e.b), r(e.centre), e.ccw),
  )
}

/** A counter-clockwise rounded rectangle (lines of zero length left out). */
function roundedRect(c: Vec2, l: number, w: number, r: number): Element[] {
  const x0 = c[0] - l / 2
  const x1 = c[0] + l / 2
  const y0 = c[1] - w / 2
  const y1 = c[1] + w / 2
  if (r <= 0)
    return [
      line([x0, y0], [x1, y0]),
      line([x1, y0], [x1, y1]),
      line([x1, y1], [x0, y1]),
      line([x0, y1], [x0, y0]),
    ]
  const out: Element[] = []
  const side = (a: Vec2, b: Vec2) => {
    if (dist(a, b) > 0) out.push(line(a, b))
  }
  side([x0 + r, y0], [x1 - r, y0])
  out.push(arc([x1 - r, y0], [x1, y0 + r], [x1 - r, y0 + r], true))
  side([x1, y0 + r], [x1, y1 - r])
  out.push(arc([x1, y1 - r], [x1 - r, y1], [x1 - r, y1 - r], true))
  side([x1 - r, y1], [x0 + r, y1])
  out.push(arc([x0 + r, y1], [x0, y1 - r], [x0 + r, y1 - r], true))
  side([x0, y1 - r], [x0, y0 + r])
  out.push(arc([x0, y0 + r], [x0 + r, y0], [x0 + r, y0 + r], true))
  return out
}

/** An arc split in two halves when it sweeps more than 180° (the port's bulges stay ≤ 1). */
function pushArc(out: Element[], e: ArcElement): void {
  const sweep = arcSweep(e)
  if (Math.abs(sweep) <= Math.PI + 1e-12) {
    out.push(e)
    return
  }
  const mid = elementPointAt(e, 0.5).point
  out.push(arc(e.a, mid, e.centre, e.ccw), arc(mid, e.b, e.centre, e.ccw))
}

// ── fillets ─────────────────────────────────────────────────────────────────────────────────

/** An element's carrier offset to one side: a line (point + direction) or a circle. */
type Carrier =
  | { readonly kind: 'line'; readonly p: Vec2; readonly d: Vec2 }
  | { readonly kind: 'circle'; readonly c: Vec2; readonly r: number }

/** The carrier of `e` offset by `r` to the left (`side` 1) or right (−1); undefined if none. */
function offsetCarrier(e: Element, side: 1 | -1, r: number): Carrier | undefined {
  if (e.kind === 'line') {
    const d = sub(e.b, e.a)
    const len = Math.hypot(d[0], d[1])
    const n: Vec2 = [(-d[1] / len) * side * r, (d[0] / len) * side * r]
    return { kind: 'line', p: [e.a[0] + n[0], e.a[1] + n[1]], d }
  }
  // the left side of a counter-clockwise arc is towards its centre
  const R = arcRadius(e) - side * r * (e.ccw ? 1 : -1)
  return R > POSITION_EPSILON ? { kind: 'circle', c: e.centre, r: R } : undefined
}

function carrierPoints(a: Carrier, b: Carrier): Vec2[] {
  if (a.kind === 'line' && b.kind === 'line') {
    const den = cross(a.d, b.d)
    if (Math.abs(den) < 1e-15) return []
    const s = cross(sub(b.p, a.p), b.d) / den
    return [[a.p[0] + a.d[0] * s, a.p[1] + a.d[1] * s]]
  }
  if (a.kind === 'circle' && b.kind === 'circle') {
    const d = dist(a.c, b.c)
    if (d < 1e-12 || d > a.r + b.r || d < Math.abs(a.r - b.r)) return []
    const x = (a.r * a.r - b.r * b.r + d * d) / (2 * d)
    const h = Math.sqrt(Math.max(0, a.r * a.r - x * x))
    const ex: Vec2 = [(b.c[0] - a.c[0]) / d, (b.c[1] - a.c[1]) / d]
    const m: Vec2 = [a.c[0] + ex[0] * x, a.c[1] + ex[1] * x]
    return [
      [m[0] - ex[1] * h, m[1] + ex[0] * h],
      [m[0] + ex[1] * h, m[1] - ex[0] * h],
    ]
  }
  const l = (a.kind === 'line' ? a : b) as Extract<Carrier, { kind: 'line' }>
  const c = (a.kind === 'circle' ? a : b) as Extract<Carrier, { kind: 'circle' }>
  const f = sub(l.p, c.c)
  const A = dot(l.d, l.d)
  const B = 2 * dot(f, l.d)
  const C = dot(f, f) - c.r * c.r
  const disc = B * B - 4 * A * C
  if (disc < 0) return []
  const s = Math.sqrt(disc)
  return [(-B - s) / (2 * A), (-B + s) / (2 * A)].map((u): Vec2 => [
    l.p[0] + l.d[0] * u,
    l.p[1] + l.d[1] * u,
  ])
}

/** The foot of `p` on an element's carrier and its parameter on the element (undefined: off). */
function footOn(e: Element, p: Vec2): { at: Vec2; t: number } | undefined {
  if (e.kind === 'line') {
    const d = sub(e.b, e.a)
    const len2 = dot(d, d)
    const t = dot(sub(p, e.a), d) / len2
    const tol = POSITION_EPSILON / Math.sqrt(len2)
    if (t < -tol || t > 1 + tol) return undefined
    const tc = Math.min(1, Math.max(0, t))
    return { at: [e.a[0] + d[0] * tc, e.a[1] + d[1] * tc], t: tc }
  }
  const v = sub(p, e.centre)
  const len = Math.hypot(v[0], v[1])
  if (len < 1e-12) return undefined
  const R = arcRadius(e)
  const at: Vec2 = [e.centre[0] + (v[0] / len) * R, e.centre[1] + (v[1] / len) * R]
  if (dist(at, e.a) <= POSITION_EPSILON) return { at: e.a, t: 0 }
  if (dist(at, e.b) <= POSITION_EPSILON) return { at: e.b, t: 1 }
  const sweep = arcSweep(e)
  const start = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
  const ang = Math.atan2(v[1], v[0])
  const TAU = 2 * Math.PI
  const delta =
    sweep >= 0 ? (((ang - start) % TAU) + TAU) % TAU : (((start - ang) % TAU) + TAU) % TAU
  return delta <= Math.abs(sweep) ? { at, t: delta / Math.abs(sweep) } : undefined
}

/** The element from its start to `p` (a point on it), or from `p` to its end. */
const head = (e: Element, p: Vec2): Element =>
  e.kind === 'line' ? line(e.a, p) : arc(e.a, p, e.centre, e.ccw)
const tail = (e: Element, p: Vec2): Element =>
  e.kind === 'line' ? line(p, e.b) : arc(p, e.b, e.centre, e.ccw)

/**
 * The part of `e` before (`head`) or after (`tail`) its foot `f`; undefined when nothing is left,
 * by the foot's parameter too, since an arc from a point to itself would be a full circle.
 */
function kept(part: typeof head, e: Element, f: { at: Vec2; t: number }): Element | undefined {
  if (part === head ? f.t <= 0 : f.t >= 1) return undefined
  const p = part(e, f.at)
  return elementLength(p) > 1e-12 ? p : undefined
}

type FilletResult =
  | {
      readonly ok: true
      readonly a: Element | undefined
      readonly fillet: ArcElement
      readonly b: Element | undefined
    }
  | { readonly ok: false; readonly rule: 'filletTooLarge' | 'filletNoCorner' }

/**
 * Rounds the corner where `a` ends and `b` starts with a tangent arc of radius `r`: the centre is
 * where both carriers offset by `r` towards the turn meet (nearest the corner); the trimmed
 * elements (undefined when used up) and the arc.
 */
function filletCorner(a: Element, b: Element, r: number): FilletResult {
  const ta = elementPointAt(a, 1).tangent
  const tb = elementPointAt(b, 0).tangent
  const turn = cross(ta, tb)
  if (Math.abs(Math.atan2(turn, dot(ta, tb))) <= 1e-9) return { ok: false, rule: 'filletNoCorner' }
  const side: 1 | -1 = turn > 0 ? 1 : -1
  const ca = offsetCarrier(a, side, r)
  const cb = offsetCarrier(b, side, r)
  if (ca === undefined || cb === undefined) return { ok: false, rule: 'filletTooLarge' }
  const v = a.b
  const centres = carrierPoints(ca, cb).sort((p, q) => dist(p, v) - dist(q, v))
  const centre = centres[0]
  if (centre === undefined) return { ok: false, rule: 'filletTooLarge' }
  const fa = footOn(a, centre)
  const fb = footOn(b, centre)
  if (fa === undefined || fb === undefined) return { ok: false, rule: 'filletTooLarge' }
  // a remainder shorter than the smallest element stays: the port merges it (wire.ts)
  const ha = kept(head, a, fa)
  const rest = kept(tail, b, fb)
  return {
    ok: true,
    a: ha,
    fillet: arc(fa.at, fb.at, centre, side > 0),
    b: rest,
  }
}

/** A fillet between two runs: what each keeps (empty when used up) and the fillet's arcs. */
type RunFillet =
  | {
      readonly ok: true
      readonly left: Element[]
      readonly fillet: Element[]
      readonly right: Element[]
    }
  | { readonly ok: false; readonly rule: 'filletTooLarge' | 'filletNoCorner' }

const TOO_LARGE = { ok: false, rule: 'filletTooLarge' } as const

/**
 * Rounds the corner where run `left` ends and run `right` starts (each a segment's resolved
 * elements: one for a line, the fitted arcs of a Curve or a smoothed arc) with a circle of radius
 * `r` tangent to one element of each (shape-curves.md § 4, D-se-5). The elements next to the
 * corner first (`filletCorner`, so lines and plain arcs resolve as before); else every pair, the
 * circle cutting the least length off both runs winning, each tangent point on its element and
 * the arc running the way both elements do there. The runs are trimmed at the tangent points.
 */
function filletRuns(left: readonly Element[], right: readonly Element[], r: number): RunFillet {
  const a = left[left.length - 1]
  const b = right[0]
  if (a === undefined || b === undefined) return TOO_LARGE
  const near = filletCorner(a, b, r)
  if (near.ok)
    return {
      ok: true,
      left: near.a === undefined ? left.slice(0, -1) : [...left.slice(0, -1), near.a],
      fillet: [near.fillet],
      right: near.b === undefined ? right.slice(1) : [near.b, ...right.slice(1)],
    }
  if (near.rule === 'filletNoCorner' || (left.length === 1 && right.length === 1)) return near
  const side: 1 | -1 =
    cross(elementPointAt(a, 1).tangent, elementPointAt(b, 0).tangent) > 0 ? 1 : -1
  // length cut off a run beyond element i (left: after it; right: before it)
  const cutLeft: number[] = []
  for (let i = left.length - 1, acc = 0; i >= 0; i--) {
    cutLeft[i] = acc
    acc += elementLength(left[i]!)
  }
  const cutRight: number[] = []
  for (let j = 0, acc = 0; j < right.length; j++) {
    cutRight[j] = acc
    acc += elementLength(right[j]!)
  }
  type Foot = { at: Vec2; t: number }
  let best: { cost: number; i: number; j: number; fa: Foot; fb: Foot; centre: Vec2 } | undefined
  for (let i = left.length - 1; i >= 0; i--) {
    const ei = left[i]!
    if (best !== undefined && cutLeft[i]! >= best.cost) break
    const ca = offsetCarrier(ei, side, r)
    if (ca === undefined) continue
    for (let j = 0; j < right.length; j++) {
      const ej = right[j]!
      if (best !== undefined && cutLeft[i]! + cutRight[j]! >= best.cost) break
      const cb = offsetCarrier(ej, side, r)
      if (cb === undefined) continue
      for (const centre of carrierPoints(ca, cb)) {
        const fa = footOn(ei, centre)
        const fb = footOn(ej, centre)
        if (fa === undefined || fb === undefined || dist(fa.at, fb.at) <= POSITION_EPSILON) continue
        // the arc leaves the left run and joins the right one in their direction of travel
        const ta = elementPointAt(ei, fa.t).tangent
        const tb = elementPointAt(ej, fb.t).tangent
        const ra = sub(fa.at, centre)
        const rb = sub(fb.at, centre)
        const out: Vec2 = side > 0 ? [-ra[1], ra[0]] : [ra[1], -ra[0]]
        const into: Vec2 = side > 0 ? [-rb[1], rb[0]] : [rb[1], -rb[0]]
        if (dot(out, ta) <= 0 || dot(into, tb) <= 0) continue
        const cost =
          cutLeft[i]! + (1 - fa.t) * elementLength(ei) + cutRight[j]! + fb.t * elementLength(ej)
        if (best === undefined || cost < best.cost) best = { cost, i, j, fa, fb, centre }
      }
    }
  }
  if (best === undefined) return TOO_LARGE
  const ha = kept(head, left[best.i]!, best.fa)
  const tb = kept(tail, right[best.j]!, best.fb)
  const fillet: Element[] = []
  pushArc(fillet, arc(best.fa.at, best.fb.at, best.centre, side > 0))
  return {
    ok: true,
    left: [...left.slice(0, best.i), ...(ha === undefined ? [] : [ha])],
    fillet,
    right: [...(tb === undefined ? [] : [tb]), ...right.slice(best.j + 1)],
  }
}

/**
 * The largest radius `filletRuns` takes between `left` and `right` (bisection to 1e-6 mm; 0 when
 * none from 1 µm): the `max` of a `filletTooLarge` issue.
 */
function largestRunFillet(left: readonly Element[], right: readonly Element[]): number {
  const fits = (r: number) => filletRuns(left, right, r).ok
  const length = [...left, ...right].reduce((s, e) => s + elementLength(e), 0)
  let hi = length / Math.tan(0.5 * DEG)
  let lo = MIN_RADIUS_TRIED
  if (!fits(lo)) return 0
  if (fits(hi)) return hi
  for (let k = 0; k < 80 && hi - lo > MAX_RADIUS_TOLERANCE; k++) {
    const mid = (lo + hi) / 2
    if (fits(mid)) lo = mid
    else hi = mid
  }
  return lo
}

/** A fillet to apply at a junction (`smooth` 0–1, shape curves DF458). */
interface FilletAt {
  readonly junction: number
  readonly radius: number
  readonly smooth?: number | undefined
  readonly index: number
}

/** Hears of each smoothing an item applies: its parameter path, the requested and effective value. */
type SmoothingSink = (
  path: readonly (string | number)[],
  requested: number,
  effective: number,
) => void

/** The effective smoothing of a corner (the requested one lowered to fit the room), for the editor. */
export interface SmoothingUsed {
  /** Parameter path inside the item (`fillets.2.smooth`, `cornerSmooth`, `segments.1.smooth`). */
  readonly path: readonly (string | number)[]
  readonly requested: number
  readonly effective: number
}

const unitOf = (e: Element): Vec2 => {
  const d = sub(e.b, e.a)
  const l = Math.hypot(d[0], d[1])
  return [d[0] / l, d[1] / l]
}

/** Deflection (rad) of the corner from line `a` into line `b`. */
const deflection = (a: Element, b: Element): number => {
  const ua = unitOf(a)
  const ub = unitOf(b)
  return Math.atan2(Math.abs(cross(ua, ub)), dot(ua, ub))
}

/**
 * The growth beyond its circular extent a smooth corner may take on an edge it shares with
 * another, out of the edge's slack `room` (its length less both circular extents): all it asks
 * for when both fit; else half each, a corner asking for less leaving the rest to the other
 * (shape-curves.md § Too little room: shared with the next corner on a short edge).
 */
function fairShare(self: number, other: number, room: number): number {
  if (room <= 0) return 0
  if (self + other <= room || self <= room / 2) return self
  if (other <= room / 2) return room - other
  return room / 2
}

/**
 * Applies fillets at junctions of `runs` (each run a segment's elements in order; `junction` k =
 * where run k − 1 ends and run k starts; k = 0 joins the last run for a closed chain). A fillet
 * may reach past the element next to its corner into the run (a Curve's or smoothed arc's fitted
 * arcs, `filletRuns`). Issues go to `path(i)` of fillet i (`filletTooLarge` with the `max` that
 * fits there). A fillet with `smooth` between two lines becomes a smooth corner of the same radius
 * whose extent grows with the smoothing, lowered to the room its edges leave (the neighbouring
 * corners' extents, a smooth neighbour's growth shared by `fairShare`); `used(i, requested,
 * effective)` hears of it.
 */
function applyFillets(
  runs: readonly (readonly Element[])[],
  closed: boolean,
  fillets: readonly FilletAt[],
  path: (i: number) => Path,
  issues: Issues,
  used?: (index: number, requested: number, effective: number) => void,
): Element[] {
  const n = runs.length
  const cur: Element[][] = runs.map((r) => [...r])
  const corners = new Map<number, readonly Element[]>()
  const byJunction = new Map(fillets.map((f) => [f.junction, f]))
  const done = new Set<number>()
  /** The line run `k` is, if it is one line. */
  const lineOf = (k: number) => {
    const run = cur[k]!
    return run.length === 1 && run[0]!.kind === 'line' ? run[0]! : undefined
  }
  /** A line–line corner's circular extent and smooth growth; undefined next to anything else. */
  const demand = (f: FilletAt): { p0: number; grow: number } | undefined => {
    const a = lineOf((f.junction - 1 + n) % n)
    const b = lineOf(f.junction)
    if (a === undefined || b === undefined) return undefined
    const theta = deflection(a, b)
    const p0 = f.radius * Math.tan(theta / 2)
    const s = f.smooth ?? 0
    return { p0, grow: s > 0 ? smoothCornerExtent(theta, s, f.radius) - p0 : 0 }
  }
  /**
   * The room for corner `f` on its edge, the line run `k`, whose other end is junction `other`
   * (−1: a path end): all of it when that corner is done or has no fillet, else less that
   * corner's extent.
   */
  const room = (f: FilletAt, mine: { p0: number; grow: number }, k: number, other: number) => {
    const length = elementLength(cur[k]![0]!)
    const g = byJunction.get(other)
    if (g === undefined || g === f || done.has(other)) return length
    const d = demand(g)
    if (d === undefined) {
      // a corner with an arc or a curve: its circular fillet's trim on this line
      const r = filletRuns(cur[(other - 1 + n) % n]!, cur[other]!, g.radius)
      if (!r.ok) return length
      const kept = other === k ? r.right : r.left
      return kept.reduce((s, e) => s + elementLength(e), 0)
    }
    return length - d.p0 - fairShare(d.grow, mine.grow, length - mine.p0 - d.p0)
  }
  const tooLarge = (f: FilletAt, max: number) =>
    issue(issues, path(f.index), 'filletTooLarge', 'is too large for the neighbouring segments', {
      radius: f.radius,
      max,
    })
  for (const f of [...fillets].sort((x, y) => x.junction - y.junction)) {
    const ia = (f.junction - 1 + n) % n
    const ib = f.junction
    const left = cur[ia]!
    const right = cur[ib]!
    if (!closed && f.junction === 0) {
      tooLarge(f, 0)
      continue
    }
    const r = filletRuns(left, right, f.radius)
    if (!r.ok) {
      if (r.rule === 'filletNoCorner')
        issue(
          issues,
          path(f.index),
          r.rule,
          'the vertex has no corner to round (the segments are tangent)',
          { radius: f.radius },
        )
      else tooLarge(f, largestRunFillet(left, right))
      continue
    }
    done.add(f.junction)
    const s = f.smooth ?? 0
    const mine = s > 0 ? demand(f) : undefined
    if (mine !== undefined) {
      const a = left[0]!
      const b = right[0]!
      const max = Math.min(
        room(f, mine, ia, closed || ia > 0 ? ia : -1),
        room(f, mine, ib, closed || ib + 1 < n ? (ib + 1) % n : -1),
      )
      const eff = largestSmoothing(deflection(a, b), f.radius, s, max)
      used?.(f.index, s, eff)
      if (eff > 0) {
        const c = smoothCornerElements(a.b, unitOf(a), unitOf(b), f.radius, eff)
        const ha = line(a.a, c.start)
        const tb = line(c.end, b.b)
        cur[ia] = elementLength(ha) > 1e-12 ? [ha] : []
        cur[ib] = elementLength(tb) > 1e-12 ? [tb] : []
        corners.set(ib, c.elements)
        continue
      }
    }
    cur[ia] = r.left
    cur[ib] = r.right
    corners.set(ib, r.fillet)
  }
  const out: Element[] = []
  for (let k = 0; k < n; k++) {
    const fa = corners.get(k)
    if (fa !== undefined) out.push(...fa)
    out.push(...cur[k]!)
  }
  return out
}

// ── paths ───────────────────────────────────────────────────────────────────────────────────

/** Centre of an arc from `p` to `q` with `radius`, clockwise `cw`, over 180° when `large`. */
function arcCentre(p: Vec2, q: Vec2, radius: number, cw: boolean, large: boolean): Vec2 {
  const c = dist(p, q)
  const m: Vec2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
  const h = Math.sqrt(Math.max(0, radius * radius - (c / 2) * (c / 2)))
  const nl: Vec2 = [-(q[1] - p[1]) / c, (q[0] - p[0]) / c]
  // a counter-clockwise arc up to 180° has its centre on the left of the chord
  const s = cw === large ? 1 : -1
  return [m[0] + nl[0] * h * s, m[1] + nl[1] * h * s]
}

/** Unit direction of travel at the end of an element. */
const endTangent = (e: Element): Vec2 => elementPointAt(e, 1).tangent

/**
 * Pushes the arc `e` (from `p` to its end), smoothed when `smooth` > 0 (shape-curves.md § 2,
 * SCQ10): the same ends and end tangents with clothoid transitions, the middle radius shrinking;
 * refused at sweeps of `SMOOTH_SWEEP_MAX_DEG` and more (`smoothSweep`). Returns whether it was built.
 */
function pushSmoothArc(
  out: Element[],
  e: ArcElement,
  smooth: number | undefined,
  path: Path,
  issues: Issues,
): boolean {
  const s = smooth ?? 0
  if (!smoothInRange(s, [...path, 'smooth'], issues)) return false
  if (s === 0) {
    pushArc(out, e)
    return true
  }
  const theta = Math.abs(arcSweep(e))
  if (theta >= SMOOTH_SWEEP_MAX_DEG * DEG) {
    issue(issues, [...path, 'smooth'], 'smoothSweep', 'smoothing needs an arc under 179°', {
      max: SMOOTH_SWEEP_MAX_DEG,
      actual: theta / DEG,
    })
    return false
  }
  const t0 = elementPointAt(e, 0).tangent
  const t1 = elementPointAt(e, 1).tangent
  const extent = arcRadius(e) * Math.tan(theta / 2)
  const v: Vec2 = [e.a[0] + t0[0] * extent, e.a[1] + t0[1] * extent]
  const r = smoothArcRadius(theta, s, extent)
  out.push(...smoothCornerElements(v, t0, t1, r, s, { start: e.a, end: e.b }).elements)
  return true
}

/** A smoothing value is 0..1 (`smoothRange`). */
function smoothInRange(s: number, path: Path, issues: Issues): boolean {
  if (s >= 0 && s <= 1) return true
  issue(issues, path, 'smoothRange', 'smoothing is between 0 and 1', { min: 0, max: 1, actual: s })
  return false
}

/**
 * One segment from `p` (`tangent`: the unit direction the path arrives with, undefined at the
 * start); pushes elements or an issue, returns the unit direction it leaves `to` with, or
 * undefined when it was not built. A `bezier` leaves with its analytic end tangent.
 */
function segmentElements(
  seg: ShapeSegment<number>,
  p: Vec2,
  tangent: Vec2 | undefined,
  out: Element[],
  path: Path,
  issues: Issues,
): Vec2 | undefined {
  const to: Vec2 = [seg.to[0], seg.to[1]]
  if (seg.kind === 'bezier') return bezierElements(seg, p, out, path, issues)
  const chord = dist(p, to)
  if (chord < MIN_ELEMENT_LENGTH) {
    issue(issues, [...path, 'to'], 'segmentTooShort', 'the segment is shorter than 0.0001 mm', {
      min: MIN_ELEMENT_LENGTH,
      actual: chord,
    })
    return undefined
  }
  if (seg.kind === 'line') {
    out.push(line(p, to))
    return [(to[0] - p[0]) / chord, (to[1] - p[1]) / chord]
  }
  if (seg.kind === 'arc') {
    if (!positive(issues, seg.radius, [...path, 'radius'])) return undefined
    // a radius within rounding of half the chord is the half circle
    if (seg.radius < (chord / 2) * (1 - 1e-9)) {
      issue(issues, [...path, 'radius'], 'arcRadius', 'must be at least half the chord', {
        min: chord / 2,
        actual: seg.radius,
      })
      return undefined
    }
    const e = arc(p, to, arcCentre(p, to, seg.radius, seg.cw, seg.large === true), !seg.cw)
    return pushSmoothArc(out, e, seg.smooth, path, issues) ? endTangent(e) : undefined
  }
  // tangentArc: tangent to the direction the path arrives with
  if (tangent === undefined) {
    issue(issues, path, 'tangentArcStart', 'needs a segment before it to be tangent to')
    return undefined
  }
  const t = tangent
  const d = sub(to, p)
  const nl: Vec2 = [-t[1], t[0]]
  const dn = dot(d, nl)
  if (Math.abs(dn) <= 1e-12 * dot(d, d)) {
    if (dot(d, t) > 0) {
      out.push(line(p, to)) // straight ahead: the tangent arc is the line (no corner to smooth)
      return t
    }
    issue(issues, [...path, 'to'], 'tangentArcReverse', 'lies straight behind the previous segment')
    return undefined
  }
  const rs = dot(d, d) / (2 * dn)
  const e = arc(p, to, [p[0] + nl[0] * rs, p[1] + nl[1] * rs], rs > 0)
  return pushSmoothArc(out, e, seg.smooth, path, issues) ? endTangent(e) : undefined
}

/**
 * A `bezier` segment from `p` (shape-curves.md § 1): `segmentTooShort` when its control polygon
 * is shorter than `MIN_ELEMENT_LENGTH` (a teardrop whose end is its start is valid),
 * `bezierDegenerate` when it is straight and turns back; else its fit (memoised per segment).
 */
function bezierElements(
  seg: Extract<ShapeSegment<number>, { kind: 'bezier' }>,
  p: Vec2,
  out: Element[],
  path: Path,
  issues: Issues,
): Vec2 | undefined {
  const cubic = {
    p0: p,
    c1: [seg.c1[0], seg.c1[1]] as Vec2,
    c2: [seg.c2[0], seg.c2[1]] as Vec2,
    p3: [seg.to[0], seg.to[1]] as Vec2,
  }
  const polygon = controlPolygonLength(cubic)
  if (polygon < MIN_ELEMENT_LENGTH) {
    issue(issues, [...path, 'to'], 'segmentTooShort', 'the curve is shorter than 0.0001 mm', {
      min: MIN_ELEMENT_LENGTH,
      actual: polygon,
    })
    return undefined
  }
  if (bezierDegenerate(cubic)) {
    issue(issues, path, 'bezierDegenerate', 'the curve is straight and runs back over itself')
    return undefined
  }
  out.push(...fitBezier(cubic).elements)
  return bezierEndTangents(cubic).end
}

/** Whether vertex `v` of a path touches a segment of `kind` (the closing line is a line). */
function vertexTouches(
  item: Extract<ShapeItem<number>, { kind: 'path' }>,
  v: number,
  test: (seg: ShapeSegment<number>) => boolean,
): boolean {
  const segs = item.segments
  const n = segs.length
  // segment before v (v = 0 on a closed path: the last segment, or the closing line) and after
  const before = v > 0 ? segs[v - 1] : item.closed ? segs[n - 1] : undefined
  const closesAtStart =
    item.closed &&
    dist([segs[n - 1]!.to[0], segs[n - 1]!.to[1]], [item.start[0], item.start[1]]) <=
      POSITION_EPSILON
  const beforeV = v === 0 && !closesAtStart ? undefined : before
  const after = v < n ? segs[v] : undefined
  return (beforeV !== undefined && test(beforeV)) || (after !== undefined && test(after))
}

function pathChain(
  item: Extract<ShapeItem<number>, { kind: 'path' }>,
  base: Path,
  issues: Issues,
  used?: SmoothingSink,
): Element[] | undefined {
  const before = issues.length
  if (item.segments.length === 0) {
    issue(issues, [...base, 'segments'], PATH_INCOMPLETE, 'the path has no segments yet')
    return undefined
  }
  const out: Element[] = []
  /** Element index where segment k starts (k = segments.length: the closing line, if any). */
  const segStart: number[] = []
  let p: Vec2 = [item.start[0], item.start[1]]
  let tangent: Vec2 | undefined
  for (const [k, seg] of item.segments.entries()) {
    segStart.push(out.length)
    tangent = segmentElements(seg, p, tangent, out, [...base, 'segments', k], issues)
    if (tangent === undefined) return undefined
    p = [seg.to[0], seg.to[1]]
  }
  for (const [k, seg] of item.segments.entries())
    if ((seg.kind === 'arc' || seg.kind === 'tangentArc') && (seg.smooth ?? 0) > 0)
      used?.(['segments', k, 'smooth'], seg.smooth!, seg.smooth!)
  const start: Vec2 = [item.start[0], item.start[1]]
  let vertices = item.closed ? item.segments.length : item.segments.length - 1
  if (item.closed) {
    const gap = dist(p, start)
    if (gap > POSITION_EPSILON) {
      if (gap < MIN_ELEMENT_LENGTH) {
        issue(
          issues,
          [...base, 'closed'],
          'segmentTooShort',
          'the closing line is shorter than 0.0001 mm',
          {
            min: MIN_ELEMENT_LENGTH,
            actual: gap,
          },
        )
        return undefined
      }
      segStart.push(out.length)
      out.push(line(p, start))
      vertices++
    } else {
      // closed by its last segment: end exactly at the start
      const last = out[out.length - 1]!
      out[out.length - 1] =
        last.kind === 'line' ? line(last.a, start) : arc(last.a, start, last.centre, last.ccw)
    }
  }
  const fillets = item.fillets ?? []
  const seen = new Set<number>()
  const valid: FilletAt[] = []
  for (const [i, f] of fillets.entries()) {
    const path = [...base, 'fillets', i]
    const first = item.closed ? 0 : 1
    const last = item.closed ? vertices - 1 : vertices
    if (f.vertex < first || f.vertex > last || seen.has(f.vertex)) {
      issue(
        issues,
        [...path, 'vertex'],
        'filletVertex',
        seen.has(f.vertex)
          ? 'the vertex already has a fillet'
          : 'is not an inner vertex of the path',
        { min: first, max: last, actual: f.vertex },
      )
      continue
    }
    seen.add(f.vertex)
    // D-se-5: a corner beside a Curve or a smoothed arc rounds into its resolved run
    const s = f.smooth ?? 0
    if (!smoothInRange(s, [...path, 'smooth'], issues)) continue
    if (s > 0 && vertexTouches(item, f.vertex, (x) => x.kind !== 'line')) {
      issue(
        issues,
        [...path, 'smooth'],
        'smoothNeedsLines',
        'smoothing needs lines on both sides of the corner',
      )
      continue
    }
    if (positive(issues, f.radius, [...path, 'radius']))
      valid.push({
        junction: f.vertex,
        radius: f.radius,
        ...(s > 0 ? { smooth: s } : {}),
        index: i,
      })
  }
  if (issues.length > before) return undefined
  if (valid.length === 0) return out
  // one run per segment (and the closing line): the fillet at vertex v joins runs v − 1 and v
  const runs = segStart.map((k, v) => out.slice(k, segStart[v + 1] ?? out.length))
  const filleted = applyFillets(
    runs,
    item.closed,
    valid,
    (i) => [...base, 'fillets', i, 'radius'],
    issues,
    used && ((i, requested, effective) => used(['fillets', i, 'smooth'], requested, effective)),
  )
  return issues.length > before ? undefined : filleted
}

// ── items ───────────────────────────────────────────────────────────────────────────────────

/** Regular polygon corners, counter-clockwise; at rotation 0 a flat side lies at the bottom. */
function polygonCorners(c: Vec2, sides: number, R: number, deg: number): Vec2[] {
  const out: Vec2[] = []
  for (let k = 0; k < sides; k++) {
    const ang = -Math.PI / 2 + Math.PI / sides + (2 * Math.PI * k) / sides + deg * DEG
    out.push([c[0] + R * Math.cos(ang), c[1] + R * Math.sin(ang)])
  }
  return out
}

/**
 * The chain of item `n` (closed loops counter-clockwise), or undefined with issues at
 * `items.<n>.…`.
 */
/** A Round item's radius against half its narrowest side (float mm of exact values). */
const ROUND_EPS = 1e-9

export function itemChain(
  item: ShapeItem<number>,
  n: number,
  issues: Issues,
  used?: SmoothingSink,
): ItemChain | undefined {
  const base: Path = ['items', n]
  const before = issues.length
  let elements: Element[] | undefined
  let closed = true
  switch (item.kind) {
    case 'rectangle': {
      const l = positive(issues, item.length, [...base, 'length'])
      const w = positive(issues, item.width, [...base, 'width'])
      if (!l || !w) return undefined
      const max = Math.min(item.length, item.width) / 2
      if (!(item.cornerRadius >= 0 && item.cornerRadius <= max)) {
        issue(
          issues,
          [...base, 'cornerRadius'],
          'cornerRadiusRange',
          'must be between 0 and half the narrowest size',
          {
            min: 0,
            max,
            actual: item.cornerRadius,
          },
        )
        return undefined
      }
      // DF120: the commands keep a Round radius derived; this guards hand-edited records
      if (item.round === true && Math.abs(item.cornerRadius - max) > ROUND_EPS) {
        issue(
          issues,
          [...base, 'cornerRadius'],
          'roundRadius',
          'must be half the narrowest size (Round)',
          { expected: max, actual: item.cornerRadius },
        )
        return undefined
      }
      const c: Vec2 = [item.center[0], item.center[1]]
      const s = cornerSmoothing(item, item.cornerRadius, max, Math.PI / 2, base, issues, used)
      if (s === undefined) return undefined
      const [x0, x1] = [c[0] - item.length / 2, c[0] + item.length / 2]
      const [y0, y1] = [c[1] - item.width / 2, c[1] + item.width / 2]
      elements = rotate(
        s > 0
          ? smoothPolygon(
              [
                [x0, y0],
                [x1, y0],
                [x1, y1],
                [x0, y1],
              ],
              item.cornerRadius,
              s,
            )
          : roundedRect(c, item.length, item.width, item.cornerRadius),
        c,
        item.rotation ?? 0,
      )
      break
    }
    case 'circle': {
      if (!positive(issues, item.diameter, [...base, 'diameter'])) return undefined
      const r = item.diameter / 2
      const a: Vec2 = [item.center[0], item.center[1] - r]
      elements = [arc(a, a, [item.center[0], item.center[1]], true)]
      break
    }
    case 'obround': {
      const l = positive(issues, item.length, [...base, 'length'])
      const w = positive(issues, item.width, [...base, 'width'])
      if (!l || !w) return undefined
      if (item.length < item.width) {
        issue(issues, [...base, 'length'], 'obroundLength', 'must be at least the width', {
          min: item.width,
          actual: item.length,
        })
        return undefined
      }
      const c: Vec2 = [item.center[0], item.center[1]]
      const r = item.width / 2
      const h = item.length / 2 - r
      const [x, y] = c
      const out: Element[] = []
      if (h > 0) out.push(line([x - h, y - r], [x + h, y - r]))
      out.push(arc([x + h, y - r], [x + h, y + r], [x + h, y], true))
      if (h > 0) out.push(line([x + h, y + r], [x - h, y + r]))
      out.push(arc([x - h, y + r], [x - h, y - r], [x - h, y], true))
      elements = rotate(out, c, item.rotation ?? 0)
      break
    }
    case 'polygon': {
      const sides = item.sides
      if (!Number.isInteger(sides) || sides < POLYGON_SIDES_MIN || sides > POLYGON_SIDES_MAX) {
        issue(issues, [...base, 'sides'], 'range', 'must be a whole number from 3 to 64', {
          min: POLYGON_SIDES_MIN,
          max: POLYGON_SIDES_MAX,
          actual: sides,
        })
        return undefined
      }
      if (!positive(issues, item.diameter, [...base, 'diameter'])) return undefined
      const r = item.cornerRadius ?? 0
      if (r < 0) {
        issue(issues, [...base, 'cornerRadius'], 'nonNegative', 'must be 0 or more', { actual: r })
        return undefined
      }
      const R =
        item.across === 'flats'
          ? item.diameter / (2 * Math.cos(Math.PI / sides))
          : item.diameter / 2
      const pts = polygonCorners([item.center[0], item.center[1]], sides, R, item.rotation ?? 0)
      const out = pts.map((p, k) => line(p, pts[(k + 1) % sides]!))
      elements =
        r > 0
          ? applyFillets(
              out.map((e) => [e]),
              true,
              out.map((_, k) => ({ junction: k, radius: r, index: 0 })),
              () => [...base, 'cornerRadius'],
              issues,
            )
          : out
      // one issue per corner would repeat itself: keep the first
      const extra = issues.length - before
      if (extra > 1) issues.splice(before + 1, extra - 1)
      if (issues.length > before) return undefined
      // every corner alike: each may take half its sides
      const side = dist(pts[0]!, pts[1]!)
      const s = cornerSmoothing(item, r, side / 2, (2 * Math.PI) / sides, base, issues, used)
      if (s === undefined) return undefined
      if (s > 0) elements = smoothPolygon(pts, r, s)
      break
    }
    case 'path': {
      closed = item.closed
      levelIssues(item, base, issues)
      elements = pathChain(item, base, issues, used)
      break
    }
    case 'offset':
      // a region of its source, resolved by shape.ts (design-llm-first.md § Offset item)
      issue(issues, base, 'offsetNoChain', 'an offset item is not one loop of its own')
      return undefined
  }
  if (elements === undefined || issues.length > before) return undefined
  if (!closed) return { loop: { elements }, closed }
  const crossing = closedChainCrossing(elements)
  if (crossing !== undefined) {
    issue(issues, base, 'shapeSelfIntersects', 'the closed path crosses itself', {
      at: crossing.at,
    })
    return undefined
  }
  const loop: Loop = { elements }
  const area = signedArea(loop)
  if (Math.abs(area) <= AREA_EPSILON) {
    issue(issues, base, 'shapeEmpty', 'the item encloses no area', { area: Math.abs(area) })
    return undefined
  }
  return { loop: area < 0 ? reverseLoop(loop) : loop, closed }
}

// ── smooth rectangle and polygon corners (shape curves DF458) ─────────────────────────────

/**
 * The effective smoothing of a rectangle's or polygon's corners (`cornerSmooth`, every corner of
 * deflection `theta` alike): the requested one lowered so the extent stays within `room` (half
 * the shortest side), 0 without rounded corners. Undefined (with `smoothRange`) out of 0..1.
 */
function cornerSmoothing(
  item: { readonly cornerSmooth?: number | undefined },
  radius: number,
  room: number,
  theta: number,
  base: Path,
  issues: Issues,
  used: SmoothingSink | undefined,
): number | undefined {
  const s = item.cornerSmooth ?? 0
  if (!smoothInRange(s, [...base, 'cornerSmooth'], issues)) return undefined
  if (s === 0 || !(radius > 0)) return 0
  const eff = largestSmoothing(theta, radius, s, room)
  used?.(['cornerSmooth'], s, eff)
  return eff
}

/** A convex counter-clockwise polygon with every corner smoothed (radius `r`, smoothing `s`). */
function smoothPolygon(pts: readonly Vec2[], r: number, s: number): Element[] {
  const n = pts.length
  const dir = (a: Vec2, b: Vec2): Vec2 => {
    const l = dist(a, b)
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
  }
  const corners = pts.map((v, k) =>
    smoothCornerElements(v, dir(pts[(k - 1 + n) % n]!, v), dir(v, pts[(k + 1) % n]!), r, s),
  )
  const out: Element[] = []
  corners.forEach((c, k) => {
    out.push(...c.elements)
    const next = corners[(k + 1) % n]!.start
    if (dist(c.end, next) > 1e-12) out.push(line(c.end, next))
  })
  return out
}

/**
 * The smoothing each corner of an item gets (shape-curves.md § Too little room): per smoothed
 * fillet (`fillets.<i>.smooth`), the corners (`cornerSmooth`) and smoothed arcs
 * (`segments.<k>.smooth`, never lowered), the requested and the effective value. Empty when the
 * item does not resolve or smooths nothing. The Shape Editor's "Smoothing 60 % → 35 % fits".
 */
export function smoothingOf(item: ShapeItem<number>): SmoothingUsed[] {
  const out: SmoothingUsed[] = []
  const issues: Issues = []
  const chain = itemChain(item, 0, issues, (path, requested, effective) =>
    out.push({ path, requested, effective }),
  )
  return chain === undefined || issues.length > 0 ? [] : out
}

// ── largest corner radius ───────────────────────────────────────────────────────────────────

/** Bisection stops when the bracket is this narrow (mm), well below any written radius. */
const MAX_RADIUS_TOLERANCE = 1e-6
/** The smallest radius tried: below it the arc is near the resolver's crossing tolerance (mm). */
const MIN_RADIUS_TRIED = 1e-3

/**
 * The largest corner radius an item takes, so a fix can round a corner as far as it fits instead
 * of being refused (`filletTooLarge`): a path's fillet at inner vertex `vertex` with its other
 * fillets in place, a rectangle's or polygon's `cornerRadius` (all corners). Undefined when the
 * item does not resolve with that corner sharp, the vertex is not an inner vertex, or the
 * neighbours are tangent there (`filletNoCorner`). Found by bisection on the resolver itself, so
 * fitted arcs, neighbouring fillets and self-crossings count as they do when the radius is set.
 * Doc: docs/modes/design-v0.3.md#dfm-checks-for-shapes
 */
export function maxCornerRadius(item: ShapeItem<number>, vertex?: number): number | undefined {
  if (item.kind === 'rectangle') {
    const max = Math.min(item.length, item.width) / 2
    return max > 0 ? max : undefined
  }
  let withRadius: (r: number) => ShapeItem<number>
  if (item.kind === 'polygon') withRadius = (r) => ({ ...item, cornerRadius: r })
  else if (item.kind === 'path') {
    if (vertex === undefined) return undefined
    const others = (item.fillets ?? []).filter((f) => f.vertex !== vertex)
    withRadius = (r) => ({
      ...item,
      fillets: r > 0 ? [...others, { vertex, radius: r }] : others,
    })
  } else return undefined
  const sharp = itemChain(withRadius(0), 0, [])
  if (sharp === undefined) return undefined
  const fits = (r: number): boolean | 'noCorner' => {
    const issues: Issues = []
    if (itemChain(withRadius(r), 0, issues) !== undefined && issues.length === 0) return true
    return issues.some((i) => i.rule === 'filletNoCorner' || i.rule === 'filletVertex')
      ? 'noCorner'
      : false
  }
  // no radius beyond the chain's length over the tangent of a 1° half turn can fit
  const length = sharp.loop.elements.reduce((s, e) => s + elementLength(e), 0)
  let hi = length / Math.tan(0.5 * DEG)
  const first = fits(MIN_RADIUS_TRIED)
  if (first === 'noCorner') return undefined
  if (first === false) return 0
  if (fits(hi) === true) return hi
  let lo = MIN_RADIUS_TRIED
  for (let k = 0; k < 80 && hi - lo > MAX_RADIUS_TOLERANCE; k++) {
    const mid = (lo + hi) / 2
    if (fits(mid) === true) lo = mid
    else hi = mid
  }
  return lo
}

/**
 * `issue` with the `max` of a path's `filletTooLarge` made the one `maxCornerRadius` gives, so the
 * refusal and the editor's "Use R" agree: the local bisection (`largestRunFillet`) sees only the
 * fillets at lower vertices and no self-crossing (hardening DF525). Kept when the corner takes
 * none with the other fillets as requested (one of them too large too). `items`: the shape's
 * items the issue's `items.<n>.fillets.<i>.radius` path names. Only for a refusal a user or
 * agent reads (the commands): it bisects the whole item.
 */
export function agreeFilletMax(items: readonly ShapeItem<number>[], issue: Issue): Issue {
  const p = issue.path
  if (issue.rule !== 'filletTooLarge' || p.length !== 5) return issue
  if (p[0] !== 'items' || p[2] !== 'fillets' || p[4] !== 'radius') return issue
  const item = items[p[1] as number]
  const f = item?.kind === 'path' ? item.fillets?.[p[3] as number] : undefined
  if (item === undefined || f === undefined) return issue
  const max = maxCornerRadius(item, f.vertex)
  return max === undefined ? issue : { ...issue, params: { ...issue.params, max } }
}

// ── engraving levels (engraved-patterns.md E2) ──────────────────────────────────────────────

/**
 * Rules of a path's `levels` (engraved-patterns.md § Levels on shapes): each 0..1 (`levelRange`),
 * one value or one per vertex: `segments.length + 1`, a closed path with a closing line one more
 * (`levelCount`).
 */
function levelIssues(
  item: Extract<ShapeItem<number>, { kind: 'path' }>,
  base: Path,
  issues: Issues,
) {
  const lv = item.levels
  if (lv === undefined) return
  const values = typeof lv === 'number' ? [lv] : lv
  values.forEach((v, k) => {
    if (!(v >= 0 && v <= 1))
      issue(
        issues,
        typeof lv === 'number' ? [...base, 'levels'] : [...base, 'levels', k],
        'levelRange',
        'a level is between 0 and 1',
        { min: 0, max: 1, actual: v },
      )
  })
  if (typeof lv === 'number') return
  const n = item.segments.length + 1
  if (lv.length !== n && !(item.closed && lv.length === n + 1))
    issue(issues, [...base, 'levels'], 'levelCount', 'one level, or one per vertex', {
      expected: n,
      actual: lv.length,
    })
}

/**
 * An open path's level profile by arc-length fraction (0 = start, 1 = end): its vertices' levels
 * at their positions along the path resolved without fillets (fillets barely move the fractions).
 * Undefined without levels or when the path does not resolve.
 */
export function pathLevelProfile(
  item: Extract<ShapeItem<number>, { kind: 'path' }>,
): { u: number[]; level: number[] } | undefined {
  const lv = item.levels
  if (lv === undefined) return undefined
  if (typeof lv === 'number') return { u: [0, 1], level: [lv, lv] }
  const { fillets: _, ...sharp } = item
  const chain = itemChain(sharp, 0, [])
  if (chain === undefined) return undefined
  const vertices: Vec2[] = [item.start, ...item.segments.map((s) => s.to)].map((p): Vec2 => [
    p[0],
    p[1],
  ])
  const s: number[] = [0]
  let acc = 0
  let next = 1
  for (const e of chain.loop.elements) {
    acc += elementLength(e)
    if (next < vertices.length && dist(e.b, vertices[next]!) <= POSITION_EPSILON * 10) {
      s.push(acc)
      next++
    }
  }
  const total = acc
  if (!(total > 0)) return undefined
  // a closing line's end is vertex 0 again
  while (s.length < lv.length) s.push(total)
  const u = s.slice(0, lv.length).map((x) => x / total)
  return { u, level: [...lv] }
}
