/**
 * Fits a closed polyline whose vertices lie on a curve (a mesh section: the STL's facets cut by a
 * plane) with lines and tangent arcs within a tolerance, keeping real corners as corners and
 * turning faceted fillets back into arcs (DF60 P1). Pure float64 math, no port.
 * Doc: docs/modes/reference-tools.md#fitting
 *
 * 1. Clean: duplicate and collinear vertices go (a section crosses each facet's diagonal on the
 *    chord between its two edge points, which carries no information).
 * 2. Circle: every vertex within the tolerance of one least-squares circle, and no chord spanning
 *    more than 46° of it (a flat whose ends lie on the circle) → one circle.
 * 3. Corners: a vertex turning more than `cornerAngle` whose neighbours do not turn the same way
 *    by more than half that (an isolated kink), or turning more than `FACET_MAX_TURN` (a single
 *    vertex that sharp is never a facet of a fillet). Same-way turns in a row are a faceted fillet.
 * 4. Tangents: every vertex inside a run gets the tangent of the circle through it and its two
 *    neighbours (the central chord for even chords; with uneven ones the central chord would lean
 *    to the longer chord); next to a chord three times longer that goes on into short chords (a
 *    straight side meeting a fillet's fan) the long chord's direction comes first and the circle
 *    tangent is the alternative a stretch may end on. A run's open ends take the tangent of the
 *    circle through their first three vertices.
 * 5. Runs between corners (or the whole loop, from its longest chord) are fitted greedily from
 *    vertex to vertex: the farthest vertex (doubling, then bisection) that one line (both tangents
 *    within 0.5° of the chord) or one biarc with the two vertex tangents reaches with every
 *    vertex in between within the tolerance. Elements join tangentially inside a run; the only
 *    tangent breaks are the corners. (Spike S8: the cubic detour through the SVG fitter turned
 *    faceted fillets into corners and failed on small radii; see reference-tools.md § Fitting.)
 * 6. Slivers: a stretch holding an element under `MIN_ELEMENT` (0.05 mm) is refitted as one line
 *    or arc over its vertices (or with a neighbour's), within the tolerance, leaving at most a
 *    small tangent break (`mergeSlivers`).
 *
 * The elements stay within the tolerance of the chords between the vertices too, but for the
 * sagitta of a chord that is a facet of an arc (DF1392, `facetSagittas`; reference-tools.md
 * § How far a fit may run). A `drawn` polyline's facets are read by its turns (`drawnFacets`).
 *
 * A **path** (`PolylineFitOptions.path`, a toolpath's polyline: the chords are the path, not
 * samples of a curve) is held both ways (DF260): every element within the tolerance of the
 * polyline's chords, not only every vertex within the tolerance of the elements (a biarc from a
 * long straight chord into a small arc bulged 0.07 mm off the chord between two vertices), and
 * an arc whose sagitta is at most `flatSagitta` is fitted as its chord, measured like any element.
 */
import type { Vec2 } from '../model'
import { arcSweep, type Element } from './model'
import { minOf, pushAll } from '../../../shared/long-arrays'

export interface PolylineFitOptions {
  /** Max distance between the fitted elements and the polyline (mm; `facetSagittas` aside). */
  readonly tolerance: number
  /** A vertex turning more than this (radians) may be a corner. */
  readonly cornerAngle: number
  /**
   * The polyline is a path (open fits only): the elements stay within `tolerance` of its chords
   * too (`pathDeviation`), and arcs whose sagitta is at most `flatSagitta` (mm) are lines.
   */
  readonly path?: { readonly flatSagitta: number }
  /**
   * The polyline is a drawing whose curves are a few chords each (single-line letters, DF1395):
   * its facets are the chords `drawnFacets` names, and straight strokes run into curves tangentially.
   */
  readonly drawn?: boolean
}

export interface PolylineFit {
  /** A closed chain in the polyline's direction (first element starts at a corner, if any). */
  readonly elements: readonly Element[]
  /** Corners kept, in order, with their signed turn (radians, positive = left). */
  readonly corners: readonly { readonly at: Vec2; readonly turn: number }[]
  /**
   * Largest distance between the elements and the polyline, along its whole length, past the
   * sagittas of an arc's facets (mm).
   */
  readonly maxDeviation: number
  /** Set when the whole loop is one circle (elements: two half arcs). */
  readonly circle?: { readonly centre: Vec2; readonly radius: number }
}

/** A single vertex turning more than this is a corner, whatever its neighbours do. */
export const FACET_MAX_TURN = (45 * Math.PI) / 180
/** A circle's chord spans at most this (radians, 46°: eight chords and some slack). */
const CIRCLE_MAX_CHORD = (46 * Math.PI) / 180
/** Vertices this close are one (mm). */
const SAME_POINT = 1e-7
/** A vertex this close to the chord of its neighbours is dropped (mm; float32 coordinates). */
const COLLINEAR = 2e-5
/** Vertices dropped along a chord are this close to it (mm). */
const DROPPED = 1e-4
/** Curvatures below this (1/mm) are lines. */
const LINE_CURVATURE = 1e-7
/** A biarc half sweeping at most this (radians, 1°) becomes a line if the points allow. */
const SNAP_SWEEP = Math.PI / 180
/** An arc sweeps at most this (the deviation test reads distances to the circle). */
const MAX_SWEEP = Math.PI

type P = Vec2

const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]]
const add = (a: P, b: P): P => [a[0] + b[0], a[1] + b[1]]
const mul = (a: P, s: number): P => [a[0] * s, a[1] * s]
const dot = (a: P, b: P): number => a[0] * b[0] + a[1] * b[1]
const cross = (a: P, b: P): number => a[0] * b[1] - a[1] * b[0]
const len = (a: P): number => Math.hypot(a[0], a[1])
const dist = (a: P, b: P): number => Math.hypot(a[0] - b[0], a[1] - b[1])
const unit = (a: P): P => {
  const l = len(a)
  return l === 0 ? [1, 0] : [a[0] / l, a[1] / l]
}
/** Left normal. */
const left = (a: P): P => [-a[1], a[0]]

/** Signed turn at `b` from direction a→b to b→c (radians, positive = left). */
function turnAt(a: P, b: P, c: P): number {
  const u = sub(b, a)
  const v = sub(c, b)
  return Math.atan2(cross(u, v), dot(u, v))
}

/** Distance of `b` from the line a–c, or undefined when it is not between them. */
function offChord(a: P, b: P, c: P): number | undefined {
  const ac = sub(c, a)
  const l = len(ac)
  const along = dot(sub(b, a), ac)
  if (along < 0 || along > l * l) return undefined
  return l === 0 ? dist(a, b) : Math.abs(cross(ac, sub(b, a))) / l
}

/**
 * Whether a vertex may go: within `COLLINEAR` of the chord that replaces it, and every vertex
 * dropped before on that chord within `DROPPED` of it, else a densely sampled curve goes vertex by
 * vertex until a chord is left (DF1392).
 */
function dropper(): (a: P, b: P, c: P) => boolean {
  /** The next chord of a kept vertex: its dropped vertices, and how far they are from it at most. */
  const behind = new Map<P, { at: P[]; off: number }>()
  return (a: P, b: P, c: P): boolean => {
    const off = offChord(a, b, c)
    if (off === undefined || off > COLLINEAR) return false
    const one = behind.get(a)
    const two = behind.get(b)
    let bound = Math.max(one?.off ?? 0, two?.off ?? 0) + off
    const at = one?.at ?? []
    if (bound > DROPPED) {
      bound = off
      for (const list of [one?.at ?? [], two?.at ?? []])
        for (const p of list) bound = Math.max(bound, segmentDistance(p, a, c))
      if (bound > DROPPED) return false
    }
    at.push(b)
    if (two !== undefined) pushAll(at, two.at)
    behind.delete(b)
    behind.set(a, { at, off: bound })
    return true
  }
}

/** Drops repeated and collinear vertices of a closed polyline (no closing repeat). */
export function cleanPolyline(points: readonly P[]): P[] {
  const out: P[] = []
  for (const p of points)
    if (out.length === 0 || dist(out[out.length - 1]!, p) > SAME_POINT) out.push(p)
  while (out.length > 1 && dist(out[0]!, out[out.length - 1]!) <= SAME_POINT) out.pop()
  const drops = dropper()
  // collinear vertices, until none is left (each pass may expose new ones at its seams)
  let changed = true
  while (changed && out.length > 3) {
    changed = false
    for (let i = 0; i < out.length && out.length > 3;) {
      const a = out[(i - 1 + out.length) % out.length]!
      if (drops(a, out[i]!, out[(i + 1) % out.length]!)) {
        out.splice(i, 1)
        changed = true
      } else i++
    }
  }
  return out
}

/** Least-squares circle (Kåsa) through points; undefined when they are collinear. */
function lsCircle(pts: readonly P[]): { centre: P; radius: number } | undefined {
  const n = pts.length
  let mx = 0
  let my = 0
  for (const p of pts) {
    mx += p[0]
    my += p[1]
  }
  mx /= n
  my /= n
  let suu = 0
  let svv = 0
  let suv = 0
  let suuu = 0
  let svvv = 0
  let suvv = 0
  let svuu = 0
  for (const p of pts) {
    const u = p[0] - mx
    const v = p[1] - my
    suu += u * u
    svv += v * v
    suv += u * v
    suuu += u * u * u
    svvv += v * v * v
    suvv += u * v * v
    svuu += v * u * u
  }
  const det = suu * svv - suv * suv
  if (Math.abs(det) < 1e-12 * (suu + svv) ** 2) return undefined
  const b1 = (suuu + suvv) / 2
  const b2 = (svvv + svuu) / 2
  const uc = (b1 * svv - b2 * suv) / det
  const vc = (suu * b2 - suv * b1) / det
  const radius = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n)
  return { centre: [uc + mx, vc + my], radius }
}

/** The arc (or line) from `a` along tangent `t` through `b`. */
function arcThrough(a: P, t: P, b: P): Element {
  const d = sub(b, a)
  const dd = dot(d, d)
  const h = dot(left(t), d)
  const k = dd === 0 ? 0 : (2 * h) / dd
  if (Math.abs(k) < LINE_CURVATURE) return { kind: 'line', a, b }
  return { kind: 'arc', a, b, centre: add(a, mul(left(t), 1 / k)), ccw: k > 0 }
}

/** Unit tangent at the end of an element (direction of travel). */
function endTangent(e: Element): P {
  if (e.kind === 'line') return unit(sub(e.b, e.a))
  const r = sub(e.b, e.centre)
  return unit(e.ccw ? left(r) : mul(left(r), -1))
}

/** What the measures ask of an arc at every vertex: read once per element, not per vertex. */
interface ArcRead {
  readonly sweep: number
  readonly r: number
  /** Angle of its start (radians). */
  readonly a0: number
}
type Read = { readonly e: Element; readonly arc: ArcRead | undefined }

const read = (e: Element): Read => ({
  e,
  arc:
    e.kind === 'line'
      ? undefined
      : {
          sweep: arcSweep(e),
          r: dist(e.a, e.centre),
          a0: Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0]),
        },
})

/**
 * Largest distance of `pts` from the element, or Infinity when a point lies outside its span
 * (behind its start or past its end by more than the tolerance) or the arc sweeps too far.
 */
function deviation({ e, arc }: Read, pts: readonly P[], tol: number): number {
  let worst = 0
  if (e.kind === 'line' || arc === undefined) {
    const d = sub(e.b, e.a)
    const l = len(d)
    if (l === 0) return pts.length === 0 ? 0 : Infinity
    const t = mul(d, 1 / l)
    for (const p of pts) {
      const s = dot(sub(p, e.a), t)
      if (s < -tol || s > l + tol) return Infinity
      worst = Math.max(worst, Math.abs(cross(t, sub(p, e.a))))
    }
    return worst
  }
  const { sweep, r, a0 } = arc
  if (Math.abs(sweep) > MAX_SWEEP) return Infinity
  const slack = tol / r
  for (const p of pts) {
    const ang = Math.atan2(p[1] - e.centre[1], p[0] - e.centre[0])
    let rel = (ang - a0) * Math.sign(sweep)
    rel = ((rel % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
    if (rel > Math.PI + Math.abs(sweep) / 2) rel -= 2 * Math.PI
    if (rel < -slack || rel > Math.abs(sweep) + slack) return Infinity
    worst = Math.max(worst, Math.abs(dist(p, e.centre) - r))
  }
  return worst
}

/**
 * Largest distance of `pts` from the nearest of `els` (for a biarc); past `tol` the first distance
 * found past it.
 */
function deviationMany(els: readonly Read[], pts: readonly P[], tol: number): number {
  let worst = 0
  for (const p of pts) {
    if (worst > tol) return worst
    let best = Infinity
    for (const e of els) best = Math.min(best, deviation(e, [p], tol))
    worst = Math.max(worst, best)
  }
  return worst
}

/** Biarc from (p0, t0) to (p1, t1), joined at the incentre of the tangent triangle (S5). */
function biarc(p0: P, t0: P, p1: P, t1: P): Element[] | undefined {
  const v = sub(p1, p0)
  const vv = dot(v, v)
  if (vv === 0) return undefined
  let j: P | undefined
  const den = cross(t0, t1)
  if (Math.abs(den) > 1e-12) {
    const s = cross(v, t1) / den
    const u = cross(t0, v) / den
    if (s > 0 && u > 0) {
      const vtx = add(p0, mul(t0, s))
      const a = dist(p1, vtx)
      const b = dist(p0, vtx)
      const c = Math.sqrt(vv)
      j = mul(add(add(mul(p0, a), mul(p1, b)), mul(vtx, c)), 1 / (a + b + c))
    }
  }
  if (j === undefined) {
    const t = add(t0, t1)
    const vt = dot(v, t)
    const k = 4 - dot(t, t)
    let d: number
    if (Math.abs(k) < 1e-12) {
      const vt1 = dot(v, t1)
      if (vt1 <= 0) return undefined
      d = vv / (4 * vt1)
    } else d = (-vt + Math.sqrt(vt * vt + k * vv)) / k
    if (!(d > 0) || !Number.isFinite(d)) return undefined
    j = mul(add(add(p0, mul(t0, d)), sub(p1, mul(t1, d))), 0.5)
  }
  const e1 = arcThrough(p0, t0, j)
  const e2 = arcThrough(j, endTangent(e1), p1)
  const end = endTangent(e2)
  if (Math.abs(Math.atan2(cross(end, t1), dot(end, t1))) > 1e-6) return undefined
  return [e1, e2].filter((e) => dist(e.a, e.b) > SAME_POINT)
}

interface RunFit {
  readonly elements: Element[]
  readonly maxDeviation: number
}

/** Distance of `p` from the segment a–b. */
function segmentDistance(p: P, a: P, b: P): number {
  const d = sub(b, a)
  const l2 = dot(d, d)
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), d) / l2))
  return dist(p, add(a, mul(d, t)))
}

/** The point at fraction `f` ∈ [0, 1] of an element. */
function pointAt({ e, arc }: Read, f: number): P {
  if (e.kind === 'line' || arc === undefined) return add(e.a, mul(sub(e.b, e.a), f))
  const { r } = arc
  const ang = arc.a0 + f * arc.sweep
  return [e.centre[0] + r * Math.cos(ang), e.centre[1] + r * Math.sin(ang)]
}

/** The fraction of an arc at angle `ang` (radians), in [0, 2π / |sweep|). */
function arcFraction({ sweep, a0 }: ArcRead, ang: number): number {
  const turn = 2 * Math.PI
  const rel = ((((ang - a0) * Math.sign(sweep)) % turn) + turn) % turn
  return rel / Math.abs(sweep)
}

/** The fraction of the element's point nearest `p`. */
function footOn({ e, arc }: Read, p: P): number {
  if (e.kind === 'line' || arc === undefined) {
    const d = sub(e.b, e.a)
    const l2 = dot(d, d)
    return l2 === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(p, e.a), d) / l2))
  }
  const f = arcFraction(arc, Math.atan2(p[1] - e.centre[1], p[0] - e.centre[0]))
  if (f <= 1) return f
  return dist(p, e.a) <= dist(p, e.b) ? 0 : 1
}

/**
 * Largest distance of the chain `els` from the polyline `q` (its first vertex the chain's start,
 * its last the chain's end), both ways (DF260): each vertex from its nearest point of the chain,
 * and the chain between two vertices' nearest points (taken in order along the chain) from the
 * chord between them. Exact: on a piece of an element the distance to the chord's segment is
 * largest at the piece's ends or where the arc's radius runs along the chord's normal or
 * direction or through one of the chord's ends. Past `tol` the first distance found past it.
 * `slack`: what the chain may run from a chord (by its first vertex) at no cost, a facet's sagitta.
 */
function pathDeviation(
  els: readonly Read[],
  q: readonly P[],
  tol: number,
  slack: (v: number) => number = () => 0,
): number {
  const n = els.length
  if (n === 0 || q.length < 2) return 0
  let worst = 0
  const feet = [0]
  for (let v = 1; v + 1 < q.length; v++) {
    const p = q[v]!
    let best = Infinity
    let at = 0
    for (let k = 0; k < n; k++) {
      const f = footOn(els[k]!, p)
      const d = dist(p, pointAt(els[k]!, f))
      if (d < best) {
        best = d
        at = k + f
      }
    }
    worst = Math.max(worst, best)
    if (worst > tol) return worst
    feet.push(Math.max(at, feet[feet.length - 1]!))
  }
  feet.push(n)
  for (let v = 0; v + 1 < q.length; v++) {
    const free = slack(v)
    const a = q[v]!
    const b = q[v + 1]!
    const t0 = feet[v]!
    const t1 = feet[v + 1]!
    const chord = sub(b, a)
    for (let k = Math.min(n - 1, Math.floor(t0)); k < n && k <= t1; k++) {
      const own = els[k]!
      const { e, arc } = own
      const f0 = Math.max(0, t0 - k)
      const f1 = Math.min(1, t1 - k)
      if (f1 < f0) continue
      const fs = [f0, f1]
      if (e.kind === 'arc' && arc !== undefined)
        for (const w of [left(chord), chord, sub(a, e.centre), sub(b, e.centre)]) {
          if (w[0] === 0 && w[1] === 0) continue
          const base = Math.atan2(w[1], w[0])
          for (const ang of [base, base + Math.PI]) {
            const f = arcFraction(arc, ang)
            if (f > f0 && f < f1) fs.push(f)
          }
        }
      for (const f of fs) worst = Math.max(worst, segmentDistance(pointAt(own, f), a, b) - free)
      if (worst > tol) return worst
    }
  }
  return worst
}

/** The arc as its chord when its sagitta is at most `flat` (mm). */
function flattened(e: Element, flat: number): Element {
  if (e.kind !== 'arc') return e
  const sweep = arcSweep(e)
  return Math.abs(sweep) < Math.PI && dist(e.a, e.centre) * (1 - Math.cos(sweep / 2)) <= flat
    ? { kind: 'line', a: e.a, b: e.b }
    : e
}

/**
 * Measures elements fitted over the run's vertices `q[i..j]`: their largest deviation (every
 * inner vertex within the span of an element, `deviationMany`; a path's chords too,
 * `pathDeviation`) with the elements as they are kept (a path's flat arcs as lines), or
 * undefined past the tolerance.
 */
interface Measure {
  (els: readonly Element[], i: number, j: number): { els: Element[]; dev: number } | undefined
  /** The elements as they are kept. */
  readonly kept: (els: readonly Element[]) => Element[]
}

/** The turn into a fillet is half the turn between its facets, give or take this share of that. */
const HALF_TURN = 0.2
/** A chord this many times shorter than both next to it is a facet's edge crossed at a slant. */
const TINY_CHORD = 10

/** How far an arc of curvature `k` runs from its chord of length `l` at most (mm). */
function sagitta(k: number, l: number): number {
  const r = 1 / k
  const h = l / 2
  return h >= r ? r : r - Math.sqrt(r * r - h * h)
}

/**
 * How far the curve may run from each chord of a run besides the tolerance, by the chord's first
 * vertex (DF1392): the sagitta of a chord that is a facet of an arc, 0 for any other (a straight
 * side). The vertices around must say so: a group of four chords in a row whose five vertices lie
 * on one circle, or of three that a fillet's tangents enclose (the turns into it half those
 * inside it: any symmetric three have their four vertices on one circle, a side between two
 * bevels too). One circle: the curvatures at the group's vertices differ by less than the
 * tolerance over its chords, and what they differ by is taken off. No chord gets more than the longest other chord of its group would:
 * a flat whose ends lie on the circle has no equal there.
 */
function facetSagittas(q: readonly P[], closed: boolean, tol: number): number[] {
  const out = groupSagittas(q, closed, tol)
  // a plane crosses a facet's diagonal close to its edge: that sliver of a chord parts the turn
  // between two facets at random, so they are read again with every such chord as one vertex
  const m = q.length - 1
  const chord = (k: number) => dist(q[k]!, q[k + 1]!)
  const tiny = (k: number) =>
    k > 0 && k + 1 < m && chord(k) * TINY_CHORD < Math.min(chord(k - 1), chord(k + 1))
  const joined: P[] = []
  const from: number[] = []
  for (let k = 0; k <= m; k++) {
    if (k > 0 && tiny(k - 1)) continue
    joined.push(k < m && tiny(k) ? mul(add(q[k]!, q[k + 1]!), 0.5) : q[k]!)
    from.push(k < m && tiny(k) ? k + 1 : k)
  }
  if (joined.length <= m)
    groupSagittas(joined, closed, tol).forEach((s, g) => {
      out[from[g]!] = Math.max(out[from[g]!]!, s)
    })
  return out
}

/** `facetSagittas` by the vertices as they are. */
function groupSagittas(q: readonly P[], closed: boolean, tol: number): number[] {
  const m = q.length - 1
  const chords = Array.from({ length: m }, (_, k) => dist(q[k]!, q[k + 1]!))
  /** Signed turn at vertex `i`, and curvature of the circle through it and its neighbours. */
  const turns: number[] = []
  const curvature: number[] = []
  for (let i = 0; i < m; i++) {
    const a = i === 0 ? (closed ? q[m - 1]! : undefined) : q[i - 1]!
    const b = q[i]!
    const c = q[i + 1]!
    const l = a === undefined ? 0 : dist(a, b) * dist(b, c) * dist(a, c)
    turns.push(a === undefined ? 0 : turnAt(a, b, c))
    curvature.push(a === undefined || l === 0 ? 0 : (2 * cross(sub(b, a), sub(c, b))) / l)
  }
  const out = new Array<number>(m).fill(0)
  for (const size of [3, 4]) {
    if (m < size) break
    for (let g = 0; g < (closed ? m : m - size + 1); g++) {
      let least = Infinity
      let most = 0
      let sign = 0
      for (let n = 1; n < size; n++) {
        const k = curvature[(g + n) % m]!
        sign += Math.sign(k)
        least = Math.min(least, Math.abs(k))
        most = Math.max(most, Math.abs(k))
      }
      if (Math.abs(sign) !== size - 1 || least < LINE_CURVATURE) continue
      let first = 0
      let second = 0
      for (let n = 0; n < size; n++) {
        const l = chords[(g + n) % m]!
        if (l > first) {
          second = first
          first = l
        } else second = Math.max(second, l)
      }
      if (size === 3) {
        const inside = turns[(g + 1) % m]!
        if (!closed && (g === 0 || g + size === m)) continue
        const half = (t: number) => Math.abs(t / inside - 0.5) <= HALF_TURN / 2
        if (!half(turns[g]!) || !half(turns[(g + size) % m]!)) continue
      }
      if (((most - least) * second * second) / 8 > tol) continue
      for (let n = 0; n < size; n++) {
        const k = (g + n) % m
        const l = Math.min(chords[k]!, second)
        const doubt = ((most - least) * l * l) / 8
        out[k] = Math.max(out[k]!, sagitta(least, l) - doubt)
      }
    }
  }
  return out
}

/** A drawn curve's chord is at most this many times longer than the longer one next to it. */
const DRAWN_LONG = 2
/** A drawn polyline turning less than this (radians, 0.5°) goes straight on. */
const DRAWN_STRAIGHT = (0.5 * Math.PI) / 180

/**
 * Which chords of a drawn run are facets of a curve (DF1395): the run turns the same way at both
 * ends of the chord, and it is not much longer than its neighbours. An open run's first and last
 * chord go on the curve of a facet next to them by the same measure. The others are straight
 * strokes: a stem, the arm and the stem of a "Y" (one turn), the middle of an "S".
 */
function drawnFacets(q: readonly P[], closed: boolean): boolean[] {
  const m = q.length - 1
  const chord = (i: number) => dist(q[i]!, q[i + 1]!)
  const turn = (i: number) => turnAt(q[i === 0 ? m - 1 : i - 1]!, q[i]!, q[i === m ? 1 : i + 1]!)
  const isEnd = (i: number) => !closed && (i === 0 || i === m - 1)
  const facets = Array.from({ length: m }, (_, i) => {
    if (isEnd(i)) return false
    const [a, b] = [turn(i), turn(i + 1)]
    if (a * b <= 0 || Math.min(Math.abs(a), Math.abs(b)) < DRAWN_STRAIGHT) return false
    return chord(i) <= DRAWN_LONG * Math.max(chord((i + m - 1) % m), chord((i + 1) % m))
  })
  if (closed || m < 3) return facets
  const goesOn = (end: number, next: number) =>
    facets[next]! && chord(end) <= DRAWN_LONG * chord(next)
  const [first, last] = [goesOn(0, 1), goesOn(m - 1, m - 2)]
  facets[0] = first
  facets[m - 1] = last
  return facets
}

/** A drawn run's tangents: a straight stroke's own direction where it meets a curve. */
function drawnTangents(q: readonly P[], closed: boolean, facets: readonly boolean[]): RunTangents {
  const m = q.length - 1
  const { primary } = runTangents(q, closed)
  const along = (i: number) => unit(sub(q[i + 1]!, q[i]!))
  primary.forEach((_, i) => {
    const before = i > 0 ? i - 1 : closed ? m - 1 : undefined
    const after = i < m ? i : closed ? 0 : undefined
    const straight = [before, after].filter((c) => c !== undefined && !facets[c])
    if (straight.length === 1) primary[i] = along(straight[0]!)
  })
  return { primary, alt: primary.map(() => undefined) }
}

/** What an arc between a drawn facet's tangents runs from it (mm); 0 for a straight stroke. */
function drawnSagittas(q: readonly P[], facets: readonly boolean[], t: readonly P[]): number[] {
  return facets.map((facet, i) => {
    if (!facet) return 0
    const c = sub(q[i + 1]!, q[i]!)
    const lean = Math.max(Math.abs(angleBetween(t[i]!, c)), Math.abs(angleBetween(c, t[i + 1]!)))
    return (len(c) / 2) * Math.tan(lean / 2)
  })
}

/** `slack`: per chord, what the elements may run from it at no cost (undefined for a `path`). */
function measurer(
  q: readonly P[],
  tol: number,
  path: PolylineFitOptions['path'],
  slack: readonly number[] | undefined,
): Measure {
  const kept = (els: readonly Element[]) =>
    path === undefined ? [...els] : els.map((e) => flattened(e, path.flatSagitta))
  const measure = (els: readonly Element[], i: number, j: number) => {
    const use = kept(els)
    const reads = use.map(read)
    let dev = deviationMany(reads, q.slice(i + 1, j), tol)
    if (path !== undefined && dev <= tol)
      dev = Math.max(dev, pathDeviation(reads, q.slice(i, j + 1), tol))
    // one line within the tolerance of the vertices is within it of the chords too
    else if (slack !== undefined && dev <= tol && (use.length > 1 || use[0]?.kind === 'arc'))
      dev = Math.max(
        dev,
        pathDeviation(reads, q.slice(i, j + 1), tol, (v) => slack[i + v]!),
      )
    return dev <= tol ? { els: use, dev } : undefined
  }
  return Object.assign(measure, { kept })
}

/** `a` turned by `angle` (radians, positive = left). */
function rotate(a: P, angle: number): P {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [a[0] * c - a[1] * s, a[0] * s + a[1] * c]
}

/** Tangent candidates per vertex: `primary` first; `alt` where another reading exists. */
/** Tangents an open run must start or end with (unit vectors in the direction of travel). */
export interface RunEnds {
  readonly start?: P
  readonly end?: P
}

interface RunTangents {
  readonly primary: P[]
  readonly alt: (P | undefined)[]
}

/**
 * Unit tangents at the run's vertices: inside, the tangent of the circle through the vertex and
 * its two neighbours (the central chord for evenly sampled arcs); along a long chord next to
 * short ones (a straight side meeting a fillet) the long chord's direction first and the circle's
 * as the alternative (a slanted strip of facets gives the same pattern on a smooth curve, see
 * `fitRun`); at an open run's ends the tangent of the circle through the first (last) three
 * vertices.
 */
function runTangents(q: readonly P[], closed: boolean): RunTangents {
  const m = q.length - 1
  const t: P[] = []
  const alt: (P | undefined)[] = []
  /** Vertex `i + k` (wrapping on a closed run; undefined past an open run's ends). */
  const at = (i: number, k: number): P | undefined => {
    const j = i + k
    if (closed) return q[(((j % m) + m) % m) as number]
    return j < 0 || j > m ? undefined : q[j]
  }
  /**
   * The circle tangent; next to a chord `LONG_CHORD` times longer, when the short side goes on
   * with another short chord (a fillet's fan of chords), the long chord's direction first. Long
   * and short chords taking turns (a strip of facets cut at a slant) keep the circle tangent only.
   */
  const inner = (i: number): void => {
    const a = at(i, -1)!
    const p = at(i, 0)!
    const b = at(i, 1)!
    const la = dist(a, p)
    const lb = dist(p, b)
    const shortOn = (c: P | undefined, d: P, l: number) =>
      c === undefined || dist(c, d) * LONG_CHORD < l
    // the tangent of the circle through a, p, b (the central chord when la = lb; with uneven
    // chords the central chord leans to the longer one by curvature × (la − lb) / 2)
    const circle = rotate(unit(sub(p, a)), (turnAt(a, p, b) * la) / (la + lb))
    let side: P | undefined
    if (la > LONG_CHORD * lb && shortOn(at(i, 2), b, la)) side = unit(sub(p, a))
    else if (lb > LONG_CHORD * la && shortOn(at(i, -2), a, lb)) side = unit(sub(b, p))
    t.push(side ?? circle)
    alt.push(side === undefined ? undefined : circle)
  }
  for (let i = 0; i <= m; i++) {
    if (closed) {
      inner(i === m ? 0 : i)
    } else if (i === 0 || i === m) {
      alt.push(undefined)
      if (m < 2) {
        t.push(unit(sub(q[m]!, q[0]!)))
        continue
      }
      const [p0, p1, p2] = i === 0 ? [q[0]!, q[1]!, q[2]!] : [q[m - 2]!, q[m - 1]!, q[m]!]
      const l1 = dist(p0, p1)
      const l2 = dist(p1, p2)
      const turn = turnAt(p0, p1, p2)
      // the inscribed angle: the chord p0p1 subtends turn · l1 / (l1 + l2) of the arc
      t.push(
        i === 0
          ? rotate(unit(sub(p1, p0)), -(turn * l1) / (l1 + l2) / 2)
          : rotate(unit(sub(p2, p1)), (turn * l2) / (l1 + l2) / 2),
      )
    } else inner(i)
  }
  return { primary: t, alt }
}

/** A chord this many times longer than its neighbour is a straight side (`runTangents`). */
const LONG_CHORD = 3
/** Directions within this (radians) count as one for a line between two vertices. */
const LINE_TANGENT = (0.5 * Math.PI) / 180

/**
 * Fits run vertices `q[0..m]` with biarcs between chosen vertices (their tangents shared, so the
 * chain is tangent-continuous) or lines where the tangents agree with the chord: greedily the
 * longest stretch that holds every vertex in between within `tol`. A closed run has
 * `q[m]` = `q[0]`. A vertex with an alternative tangent (`runTangents`) takes it when the primary
 * one does not reach it, and the next stretch goes on from the tangent used, so a smooth curve
 * cut through a slanted strip of facets is not broken up into a sliver at every short chord.
 */
function fitRun(
  q: readonly P[],
  closed: boolean,
  tol: number,
  maxLeft: number,
  ends: RunEnds = {},
  { path, drawn = false }: Pick<PolylineFitOptions, 'path' | 'drawn'> = {},
): RunFit {
  const m = q.length - 1
  const facets = drawn ? drawnFacets(q, closed) : undefined
  const tans = facets ? drawnTangents(q, closed, facets) : runTangents(q, closed)
  let slack: number[] | undefined
  if (facets) slack = drawnSagittas(q, facets, tans.primary)
  else if (path === undefined) slack = facetSagittas(q, closed, tol)
  const measure = measurer(q, tol, path, slack)
  // given end tangents (an open run continuing a fixed element) come first, the circle's second
  if (!closed && ends.start !== undefined) {
    tans.alt[0] = tans.primary[0]
    tans.primary[0] = ends.start
  }
  if (!closed && ends.end !== undefined) {
    tans.alt[m] = tans.primary[m]
    tans.primary[m] = ends.end
  }
  const out: Element[] = []
  const stretches: Stretch[] = []
  let worst = 0
  let i = 0
  let ti = tans.primary[0]!
  type Try = { els: Element[]; dev: number; tj: P }
  const attempt = (j: number): Try | undefined => {
    const first = attemptWith(j, tans.primary[j]!)
    const other = closed && j === m ? undefined : tans.alt[j]
    return first ?? (other === undefined ? undefined : attemptWith(j, other))
  }
  const attemptWith = (j: number, tj: P): Try | undefined => {
    const r = attemptTangents(j, tj)
    return r === undefined ? undefined : { ...r, tj }
  }
  const attemptTangents = (j: number, tj: P): { els: Element[]; dev: number } | undefined => {
    const chord = unit(sub(q[j]!, q[i]!))
    const along = (t: P) => Math.abs(Math.atan2(cross(t, chord), dot(t, chord))) <= LINE_TANGENT
    if (along(ti) && along(tj)) {
      const ln = measure([{ kind: 'line', a: q[i]!, b: q[j]! }], i, j)
      if (ln !== undefined) return ln
    }
    const bi = biarc(q[i]!, ti, q[j]!, tj)
    if (bi === undefined) return undefined
    // a nearly straight half (a side meeting a fillet) as a line when the points allow: the
    // tangent break is under SNAP_SWEEP / 2, far below a corner
    if (bi.some((e) => e.kind === 'arc' && Math.abs(arcSweep(e)) <= SNAP_SWEEP)) {
      const snapped = bi.map((e): Element =>
        e.kind === 'arc' && Math.abs(arcSweep(e)) <= SNAP_SWEEP
          ? { kind: 'line', a: e.a, b: e.b }
          : e,
      )
      const got = measure(snapped, i, j)
      if (got !== undefined) return got
    }
    return measure(bi, i, j)
  }
  while (i < m) {
    let good = i + 1
    let best = attempt(good)
    if (best === undefined) {
      // no biarc reaches the next vertex with these tangents: a line to it (a small tangent break)
      best = {
        els: [{ kind: 'line', a: q[i]!, b: q[i + 1]! }],
        dev: 0,
        tj: tans.primary[i + 1]!,
      }
    } else {
      let step = 1
      let bad = -1
      while (good < m) {
        const j = Math.min(m, good + step)
        const r = attempt(j)
        if (r === undefined) {
          bad = j
          break
        }
        good = j
        best = r
        step *= 2
      }
      if (bad !== -1)
        while (bad - good > 1) {
          const mid = (good + bad) >> 1
          const r = attempt(mid)
          if (r === undefined) bad = mid
          else {
            good = mid
            best = r
          }
        }
    }
    stretches.push({ i, j: good, els: best.els, dev: best.dev })
    i = good
    ti = best.tj
  }
  mergeSlivers(q, stretches, maxLeft, measure)
  alignFilletStarts(q, stretches, tol, measure)
  for (const st of stretches) {
    pushAll(out, st.els)
    worst = Math.max(worst, st.dev)
  }
  return { elements: out, maxDeviation: worst }
}

/**
 * Moves the start of a fillet back to its tangent point (IM8-1). The greedy fit runs the element
 * before a fillet (a straight side's line, or the large arc of a curve meeting it) on past the
 * tangent point while the fillet's first facets stay within the tolerance of it, and the biarc to
 * the next vertex then turns to the fillet's direction within a few tenths of a millimetre: a
 * short arc of about half the radius, read as the smallest inside radius. Where a stretch's first
 * element is followed (in it and the next stretch) only by arcs turning one way, that element is
 * tried ending at each of the stretch's vertices instead (a line along the chord within
 * `LINE_TANGENT` of the old one, an arc keeping its start tangent), the rest refitted as one
 * biarc to the next stretch's end with its end tangent kept; the candidate whose smallest radius
 * is largest wins when that is larger than the fit's, every vertex within `tol`.
 */
function alignFilletStarts(q: readonly P[], st: Stretch[], tol: number, measure: Measure): void {
  const radiusOf = (els: readonly Element[]) =>
    minOf(els.map((e) => (e.kind === 'arc' ? dist(e.a, e.centre) : Infinity)))
  for (let k = 0; k + 1 < st.length; k++) {
    const a = st[k]!
    const b = st[k + 1]!
    const lead = a.els[0]!
    const rest = [...a.els.slice(1), ...b.els]
    const first = rest[0]
    if (first?.kind !== 'arc' || !rest.every((e) => e.kind === 'arc' && e.ccw === first.ccw))
      continue
    const tIn = startTangent(lead)
    const tOut = endTangent(b.els.at(-1)!)
    let best: { t: number; lead: Element; els: Element[]; dev: number; leadDev: number; r: number }
    best = { t: -1, lead, els: [], dev: 0, leadDev: 0, r: radiusOf([...a.els, ...b.els]) }
    for (let t = a.i + 1; t <= a.j && t < b.j; t++) {
      let e: Element
      if (lead.kind === 'line') {
        e = { kind: 'line', a: q[a.i]!, b: q[t]! }
        if (Math.abs(angleBetween(tIn, startTangent(e))) > LINE_TANGENT) continue
      } else e = arcThrough(q[a.i]!, tIn, q[t]!)
      if (e.kind === 'arc' && Math.abs(arcSweep(e)) > MAX_SWEEP) continue
      const bi = biarc(q[t]!, endTangent(e), q[b.j]!, tOut)
      if (bi === undefined || bi.some((x) => elementLength(x) < MIN_ELEMENT)) continue
      // the radii first: measuring is the long part, and most candidates would not win
      const r = radiusOf([...measure.kept([e]), ...measure.kept(bi)])
      if (!(r > best.r * (1 + 1e-6))) continue
      const leadFit = measure([e], a.i, t)
      if (leadFit === undefined) continue
      const biFit = measure(bi, t, b.j)
      if (biFit === undefined) continue
      const [lead1] = leadFit.els
      best = { t, lead: lead1!, els: biFit.els, dev: biFit.dev, leadDev: leadFit.dev, r }
    }
    if (best.t < 0) continue
    st.splice(
      k,
      2,
      { i: a.i, j: best.t, els: [best.lead], dev: best.leadDev },
      { i: best.t, j: b.j, els: best.els, dev: best.dev },
    )
  }
}

/** Fitted elements over the vertices `q[i..j]`. */
interface Stretch {
  i: number
  j: number
  els: Element[]
  dev: number
}

/** Elements shorter than this (mm) are slivers, merged into their neighbours where the points allow. */
export const MIN_ELEMENT = 0.05
/**
 * A merged sliver may leave a tangent break: a right turn under the sharp-corner limit of the
 * inside-corner check (`CORNER_MIN_TURN`, 5°), so a merge never makes a sharp inside corner where
 * the material is on the left (as `fitSection` orients its loops), and a left turn up to half the
 * corner angle (a turn the corner rule already reads as smooth).
 */
const MERGE_RIGHT = (4.5 * Math.PI) / 180 // under CORNER_MIN_TURN in shape-measure.ts

const elementLength = (e: Element): number =>
  e.kind === 'line' ? dist(e.a, e.b) : Math.abs(arcSweep(e)) * dist(e.a, e.centre)

/** Unit tangent at the start of an element. */
function startTangent(e: Element): P {
  if (e.kind === 'line') return unit(sub(e.b, e.a))
  const r = sub(e.a, e.centre)
  return unit(e.ccw ? left(r) : mul(left(r), -1))
}

/** Signed angle from direction a to b (radians, positive = left). */
const angleBetween = (a: P, b: P): number => Math.atan2(cross(a, b), dot(a, b))

/** The element reversed (same points, opposite travel). */
function reversed(e: Element): Element {
  return e.kind === 'line'
    ? { kind: 'line', a: e.b, b: e.a }
    : { kind: 'arc', a: e.b, b: e.a, centre: e.centre, ccw: !e.ccw }
}

/** The arc (or line) through three points; undefined when they are collinear and b is not between. */
function arcThrough3(a: P, b: P, c: P): Element | undefined {
  const d = 2 * cross(sub(b, a), sub(c, a))
  if (Math.abs(d) < 1e-12) return { kind: 'line', a, b: c }
  const aa = dot(a, a)
  const bb = dot(b, b)
  const cc = dot(c, c)
  const centre: P = [
    (aa * (b[1] - c[1]) + bb * (c[1] - a[1]) + cc * (a[1] - b[1])) / d,
    (aa * (c[0] - b[0]) + bb * (a[0] - c[0]) + cc * (b[0] - a[0])) / d,
  ]
  return { kind: 'arc', a, b: c, centre, ccw: d > 0 }
}

/**
 * Replaces stretches holding a sliver (an element under `MIN_ELEMENT`) by one line or arc over
 * the same vertices (alone, or joined with a neighbouring stretch when the stretch is itself that
 * short), keeping every vertex within `tol` and the tangent breaks it leaves at both ends under
 * the merge limits (`MERGE_RIGHT`, `maxLeft`); of the candidates the one with the smallest break wins. Feature-rich sections
 * (spike S8) otherwise keep short facets between nearly tangent runs as their own elements.
 */
function mergeSlivers(q: readonly P[], st: Stretch[], maxLeft: number, measure: Measure): void {
  const breakOk = (t: number) => (t >= 0 ? t <= maxLeft : -t < MERGE_RIGHT)
  const hasSliver = (s: Stretch) => s.els.some((e) => elementLength(e) < MIN_ELEMENT)
  const candidates = (i: number, j: number, tIn: P | undefined, tOut: P | undefined) => {
    const out: Element[] = [{ kind: 'line', a: q[i]!, b: q[j]! }]
    if (tIn !== undefined) out.push(arcThrough(q[i]!, tIn, q[j]!))
    if (tOut !== undefined) out.push(reversed(arcThrough(q[j]!, mul(tOut, -1), q[i]!)))
    if (j - i >= 2) {
      const mid = arcThrough3(q[i]!, q[(i + j) >> 1]!, q[j]!)
      if (mid !== undefined) out.push(mid)
    }
    return out
  }
  /** Best single element over q[i..j] between the neighbours' end and start tangents. */
  const single = (i: number, j: number, tIn: P | undefined, tOut: P | undefined) => {
    let best: { e: Element; dev: number; brk: number } | undefined
    for (const c of candidates(i, j, tIn, tOut)) {
      if (elementLength(c) < MIN_ELEMENT && dist(q[i]!, q[j]!) >= MIN_ELEMENT) continue
      const got = measure([c], i, j)
      if (got === undefined) continue
      const e = got.els[0]!
      const dev = got.dev
      const b0 = tIn === undefined ? 0 : angleBetween(tIn, startTangent(e))
      const b1 = tOut === undefined ? 0 : angleBetween(endTangent(e), tOut)
      if (!breakOk(b0) || !breakOk(b1)) continue
      const brk = Math.max(Math.abs(b0), Math.abs(b1))
      if (best === undefined || brk < best.brk) best = { e, dev, brk }
    }
    return best
  }
  const tangentIn = (k: number) => (k > 0 ? endTangent(st[k - 1]!.els.at(-1)!) : undefined)
  const tangentOut = (k: number) =>
    k + 1 < st.length ? startTangent(st[k + 1]!.els[0]!) : undefined
  for (let k = 0; k < st.length; k++) {
    const s = st[k]!
    if (!hasSliver(s)) continue
    const alone = single(s.i, s.j, tangentIn(k), tangentOut(k))
    if (alone !== undefined) {
      st[k] = { i: s.i, j: s.j, els: [alone.e], dev: alone.dev }
      continue
    }
    // a short stretch: one element with the next or the previous stretch
    if (k + 1 < st.length) {
      const n = st[k + 1]!
      const both = single(s.i, n.j, tangentIn(k), tangentOut(k + 1))
      if (both !== undefined) {
        st.splice(k, 2, { i: s.i, j: n.j, els: [both.e], dev: both.dev })
        continue
      }
    }
    if (k > 0) {
      const p = st[k - 1]!
      const both = single(p.i, s.j, tangentIn(k - 1), tangentOut(k))
      if (both !== undefined) st.splice(k - 1, 2, { i: p.i, j: s.j, els: [both.e], dev: both.dev })
    }
  }
}

/**
 * The circle a cleaned closed polyline is (step 2 of the file comment): at least 8 vertices, every
 * one within `tolerance` of the least-squares circle, no chord spanning more than 46° of it and
 * no flat longer than its facets by more than the tolerance (DF1392);
 * undefined otherwise. Shared with the hole finder (reference-tools.md § Features (holes)).
 */
export function circleOf(
  pts: readonly P[],
  tolerance: number,
): { circle: { centre: P; radius: number }; deviation: number } | undefined {
  const n = pts.length
  if (n < 8 || ccwArea(pts) === 0) return undefined
  const c = lsCircle(pts)
  if (c === undefined) return undefined
  let dev = 0
  for (const p of pts) dev = Math.max(dev, Math.abs(dist(p, c.centre) - c.radius))
  if (dev > tolerance) return undefined
  // no chord spans more than a faceted circle's (8 chords at least): a straight side whose
  // ends lie on the circle (a D-shaped hole's flat) has no vertex along it to tell. A smaller flat
  // is a chord longer than the facets that make up the most of the outline: it runs farther from
  // the circle than they do, by more than the tolerance (DF1392)
  const maxChord = 2 * c.radius * Math.sin(CIRCLE_MAX_CHORD / 2)
  const chords = pts.map((p, i) => dist(p, pts[(i + 1) % n]!)).sort((a, b) => a - b)
  if (chords[n - 1]! > maxChord) return undefined
  let rest = chords.reduce((a, l) => a + l, 0) / 2
  const facet = chords.find((l) => (rest -= l) <= 0) ?? chords[n - 1]!
  const flat = sagitta(1 / c.radius, chords[n - 1]!) - sagitta(1 / c.radius, facet)
  if (flat > tolerance) return undefined
  dev = Math.max(dev, flat)
  return { circle: c, deviation: dev }
}

/** Fits a closed polyline (see the file comment). At least three distinct vertices. */
export function fitClosedPolyline(points: readonly P[], o: PolylineFitOptions): PolylineFit {
  const pts = cleanPolyline(points)
  const n = pts.length
  if (n < 3) return { elements: [], corners: [], maxDeviation: 0 }
  const tol = o.tolerance
  // a circle?
  const found = circleOf(pts, tol)
  if (found !== undefined) {
    const { circle: c, deviation } = found
    const ccw = ccwArea(pts) > 0
    const a: P = [c.centre[0] + c.radius, c.centre[1]]
    const b: P = [c.centre[0] - c.radius, c.centre[1]]
    return {
      elements: [
        { kind: 'arc', a, b, centre: c.centre, ccw },
        { kind: 'arc', a: b, b: a, centre: c.centre, ccw },
      ],
      corners: [],
      maxDeviation: deviation,
      circle: c,
    }
  }
  const turns = pts.map((p, i) => turnAt(pts[(i - 1 + n) % n]!, p, pts[(i + 1) % n]!))
  const big = (i: number) => Math.abs(turns[(i + n) % n]!) > o.cornerAngle
  const sameWay = (i: number, j: number) =>
    Math.sign(turns[(i + n) % n]!) === Math.sign(turns[(j + n) % n]!) &&
    Math.abs(turns[(j + n) % n]!) > o.cornerAngle / 2
  const corners: number[] = []
  for (let i = 0; i < n; i++) {
    if (!big(i)) continue
    if (Math.abs(turns[i]!) > Math.max(FACET_MAX_TURN, o.cornerAngle)) corners.push(i)
    else if (!sameWay(i, i - 1) && !sameWay(i, i + 1)) corners.push(i)
  }
  const elements: Element[] = []
  let maxDeviation = 0
  if (corners.length === 0) {
    // start at the longest chord (on a flat stretch where there is one)
    let start = 0
    let longest = -1
    for (let i = 0; i < n; i++) {
      const l = dist(pts[i]!, pts[(i + 1) % n]!)
      if (l > longest) {
        longest = l
        start = i
      }
    }
    const q = Array.from({ length: n + 1 }, (_, k) => pts[(start + k) % n]!)
    const r = fitRun(q, true, tol, o.cornerAngle / 2, {}, o)
    pushAll(elements, r.elements)
    maxDeviation = r.maxDeviation
  } else {
    for (let k = 0; k < corners.length; k++) {
      const from = corners[k]!
      const to = corners[(k + 1) % corners.length]!
      const count = (to - from + n) % n || n
      const q = Array.from({ length: count + 1 }, (_, s) => pts[(from + s) % n]!)
      const r = fitRun(q, false, tol, o.cornerAngle / 2, {}, o)
      pushAll(elements, r.elements)
      maxDeviation = Math.max(maxDeviation, r.maxDeviation)
    }
  }
  return {
    elements,
    corners: corners.map((i) => ({ at: pts[i]!, turn: turns[i]! })),
    maxDeviation,
  }
}

/** Twice the signed area of a polygon (counter-clockwise positive). */
function ccwArea(pts: readonly P[]): number {
  let s = 0
  for (let i = 0; i < pts.length; i++) s += cross(pts[i]!, pts[(i + 1) % pts.length]!)
  return s
}

/**
 * Fits an open polyline the same way (the open-chain variant for dense CAD polylines, DXF import
 * IM2, docs/modes/import.md#curves-chaining-and-arc-fitting): its two end vertices stay exactly
 * where they are, interior corners by the closed fit's rule, each run between them by `fitRun`.
 * At least two distinct vertices; the elements go from the first vertex to the last. `ends`: the
 * tangents to start and end with (the fixed elements the run continues tangentially).
 */
export function fitOpenPolyline(
  points: readonly P[],
  o: PolylineFitOptions,
  ends: RunEnds = {},
): PolylineFit {
  const pts: P[] = []
  for (const p of points)
    if (pts.length === 0 || dist(pts[pts.length - 1]!, p) > SAME_POINT) pts.push(p)
  // interior collinear vertices (the ends stay)
  const drops = dropper()
  for (let i = 1; i + 1 < pts.length;)
    if (drops(pts[i - 1]!, pts[i]!, pts[i + 1]!)) pts.splice(i, 1)
    else i++
  const n = pts.length
  if (n < 2) return { elements: [], corners: [], maxDeviation: 0 }
  const turns = pts.map((p, i) =>
    i === 0 || i === n - 1 ? 0 : turnAt(pts[i - 1]!, p, pts[i + 1]!),
  )
  const sameWay = (i: number, j: number) =>
    j > 0 &&
    j < n - 1 &&
    Math.sign(turns[i]!) === Math.sign(turns[j]!) &&
    Math.abs(turns[j]!) > o.cornerAngle / 2
  const cuts = [0]
  for (let i = 1; i < n - 1; i++) {
    const t = Math.abs(turns[i]!)
    if (t <= o.cornerAngle) continue
    if (t > Math.max(FACET_MAX_TURN, o.cornerAngle) || (!sameWay(i, i - 1) && !sameWay(i, i + 1)))
      cuts.push(i)
  }
  cuts.push(n - 1)
  const elements: Element[] = []
  let maxDeviation = 0
  for (let k = 0; k + 1 < cuts.length; k++) {
    const q = pts.slice(cuts[k]!, cuts[k + 1]! + 1)
    if (q.length === 2) {
      elements.push({ kind: 'line', a: q[0]!, b: q[1]! })
      continue
    }
    const r = fitRun(
      q,
      false,
      o.tolerance,
      o.cornerAngle / 2,
      {
        ...(k === 0 && ends.start !== undefined ? { start: ends.start } : {}),
        ...(k + 2 === cuts.length && ends.end !== undefined ? { end: ends.end } : {}),
      },
      o,
    )
    pushAll(elements, r.elements)
    maxDeviation = Math.max(maxDeviation, r.maxDeviation)
  }
  return {
    elements,
    corners: cuts.slice(1, -1).map((i) => ({ at: pts[i]!, turn: turns[i]! })),
    maxDeviation,
  }
}
