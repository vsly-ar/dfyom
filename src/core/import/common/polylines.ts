/**
 * Polyline arc fitting of an imported chain (IM2, IQ6; SVG `<polyline>`/`<polygon>` since DF220
 * A6): the faceted curves of a CAD export (runs of consecutive lines shorter than 5 mm) are
 * refitted with lines and tangent arcs within the fit tolerance by the reference section fitter
 * (`fitOpenPolyline` between the run's fixed end vertices; `fitClosedPolyline` for a loop of
 * facets only), corners kept where the fitter's rule (a turn over 15°) says so. Arcs and lines of
 * 5 mm or more stay as drawn.
 * Doc: docs/modes/import.md#curves-chaining-and-arc-fitting
 */
import type { Vec2 } from '../../geometry/model'
import { fitClosedPolyline, fitOpenPolyline } from '../../geometry/2d/fit-polyline'
import { arcSweep, elementLength, type ArcElement, type Element } from '../../geometry/2d/model'
import { maxOf, pushAll } from '../../../shared/long-arrays'

/** A line shorter than this (mm) is a facet of a curve. */
export const FACET_MAX_LENGTH = 5
/** Default corner angle (radians, 15°). */
export const CORNER_ANGLE = (15 * Math.PI) / 180

export interface PolylineFitStats {
  /** Runs refitted. */
  runs: number
  /** Lines in the refitted runs, and the elements that replaced them. */
  segmentsIn: number
  elementsOut: number
  maxDeviation: number
}

export const emptyPolylineStats = (): PolylineFitStats => ({
  runs: 0,
  segmentsIn: 0,
  elementsOut: 0,
  maxDeviation: 0,
})

const len = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1])
const unit = (a: Vec2, b: Vec2): Vec2 => {
  const l = len(a, b)
  return l === 0 ? [1, 0] : [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
}

/** Unit direction of travel at an element's start. */
function startDirection(e: Element): Vec2 {
  if (e.kind === 'line') return unit(e.a, e.b)
  const r = unit(e.centre, e.a)
  return e.ccw ? [-r[1], r[0]] : [r[1], -r[0]]
}

/** Unit direction of travel at an element's end. */
function endDirection(e: Element): Vec2 {
  if (e.kind === 'line') return unit(e.a, e.b)
  const r = unit(e.centre, e.b)
  return e.ccw ? [-r[1], r[0]] : [r[1], -r[0]]
}

export interface FitChainOptions {
  readonly tolerance: number
  readonly cornerAngle?: number
  /** Fit every line run (a sampled spline), not only those with a short segment. */
  readonly always?: boolean
}

/** Refits the faceted runs of a chain; returns the new elements (the chain's own when unchanged). */
export function fitChainPolylines(
  elements: readonly Element[],
  closed: boolean,
  o: FitChainOptions,
  stats: PolylineFitStats,
): readonly Element[] {
  const fit = { tolerance: o.tolerance, cornerAngle: o.cornerAngle ?? CORNER_ANGLE }
  /** A facet: a line shorter than 5 mm (any line of a sampled spline). */
  const facet = (e: Element) =>
    e.kind === 'line' && (o.always === true || len(e.a, e.b) < FACET_MAX_LENGTH)
  const count = (segs: number, out: readonly Element[], dev: number) => {
    stats.runs++
    stats.segmentsIn += segs
    stats.elementsOut += out.length
    stats.maxDeviation = Math.max(stats.maxDeviation, dev)
  }
  if (closed && elements.length >= 3 && elements.every(facet)) {
    const r = fitClosedPolyline(
      elements.map((e) => e.a),
      fit,
    )
    if (r.elements.length === 0) return elements
    const merged = mergeShortArcs(r.elements, true, o.tolerance - r.maxDeviation)
    count(elements.length, merged.elements, r.maxDeviation + merged.moved)
    return mergeCollinear(merged.elements, true)
  }
  // runs of facets between the elements that stay (arcs, long lines); a closed chain is
  // rotated to start at one that stays, so no run wraps around
  let list = [...elements]
  if (closed) {
    const first = list.findIndex((e) => !facet(e))
    list = [...list.slice(first), ...list.slice(0, first)]
  }
  const out: Element[] = []
  let changed = false
  let worst = 0
  for (let i = 0; i < list.length;) {
    if (!facet(list[i]!)) {
      out.push(list[i]!)
      i++
      continue
    }
    let j = i
    while (j < list.length && facet(list[j]!)) j++
    const run = list.slice(i, j)
    i = j
    if (run.length < 2) {
      pushAll(out, run)
      continue
    }
    // continue a fixed neighbour tangentially when the run meets it without a corner
    const before =
      j - run.length > 0 ? list[j - run.length - 1] : closed ? list[list.length - 1] : undefined
    const after = j < list.length ? list[j] : closed ? list[0] : undefined
    const start = before === undefined ? undefined : endDirection(before)
    const end = after === undefined ? undefined : startDirection(after)
    const first = unit(run[0]!.a, run[0]!.b)
    const last = unit(run[run.length - 1]!.a, run[run.length - 1]!.b)
    const smooth = (t: Vec2 | undefined, d: Vec2) =>
      t !== undefined &&
      Math.abs(Math.atan2(t[0] * d[1] - t[1] * d[0], t[0] * d[0] + t[1] * d[1])) < fit.cornerAngle
    const r = fitOpenPolyline([...run.map((e) => e.a), run[run.length - 1]!.b], fit, {
      ...(smooth(start, first) ? { start: start! } : {}),
      ...(smooth(end, last) ? { end: end! } : {}),
    })
    if (r.elements.length === 0) {
      pushAll(out, run)
      continue
    }
    count(run.length, r.elements, r.maxDeviation)
    worst = Math.max(worst, r.maxDeviation)
    pushAll(out, r.elements)
    changed = true
  }
  if (!changed) return mergeCollinear(elements, closed)
  const merged = mergeShortArcs(out, closed, o.tolerance - worst)
  stats.maxDeviation = Math.max(stats.maxDeviation, worst + merged.moved)
  return mergeCollinear(merged.elements, closed)
}

/** Consecutive lines on one line (within 1 nm) become one (a polyline's start in mid-side). */
function mergeCollinear(elements: readonly Element[], closed: boolean): readonly Element[] {
  const on = (e: Element, f: Element) =>
    e.kind === 'line' &&
    f.kind === 'line' &&
    Math.abs((e.b[0] - e.a[0]) * (f.b[1] - e.a[1]) - (e.b[1] - e.a[1]) * (f.b[0] - e.a[0])) <=
      1e-6 * len(e.a, f.b) &&
    (e.b[0] - e.a[0]) * (f.b[0] - f.a[0]) + (e.b[1] - e.a[1]) * (f.b[1] - f.a[1]) > 0
  const out: Element[] = []
  for (const e of elements) {
    const prev = out[out.length - 1]
    if (prev !== undefined && on(prev, e)) out[out.length - 1] = { kind: 'line', a: prev.a, b: e.b }
    else out.push(e)
  }
  if (closed && out.length > 3 && on(out[out.length - 1]!, out[0]!)) {
    const last = out.pop()!
    out[0] = { kind: 'line', a: last.a, b: out[0]!.b }
  }
  return out.length === elements.length ? elements : out
}

/** An arc this short (mm) and flat (radians, 5°) beside an arc turning the same way may merge. */
const SHORT_ARC = 1
const FLAT_ARC = (5 * Math.PI) / 180

/**
 * The arc from `a` to `b` on (nearly) the circle of `like`: its centre is the point of the chord's
 * perpendicular bisector nearest to `like`'s centre, so both ends lie exactly on it.
 */
function arcLike(a: Vec2, b: Vec2, like: ArcElement): ArcElement {
  const mx = (a[0] + b[0]) / 2
  const my = (a[1] + b[1]) / 2
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l = Math.hypot(dx, dy)
  const nx = -dy / l
  const ny = dx / l
  const t = (like.centre[0] - mx) * nx + (like.centre[1] - my) * ny
  return { kind: 'arc', a, b, centre: [mx + nx * t, my + ny * t], ccw: like.ccw }
}

/** Points along an arc (ends included). */
function arcPoints(e: ArcElement, n: number): Vec2[] {
  const r = Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1])
  const t0 = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
  const sw = arcSweep(e)
  return Array.from({ length: n + 1 }, (_, k): Vec2 => {
    const t = t0 + (sw * k) / n
    return [e.centre[0] + r * Math.cos(t), e.centre[1] + r * Math.sin(t)]
  })
}

/**
 * Merges a short, flat arc into its neighbouring arc when one arc through both stays within the
 * tolerance the fit left (`room`; `moved` is what it took, so the chain stays within the tolerance
 * of the polyline, DF1392): the section fitter can leave such a sliver where a long straight chord meets
 * a fillet's fan (a 1.5° piece of half the fillet's radius), which would read as a smaller inside
 * radius than the drawing has.
 */
function mergeShortArcs(
  elements: readonly Element[],
  closed: boolean,
  room: number,
): { elements: Element[]; moved: number } {
  const list = [...elements]
  let moved = 0
  const movedBy = new Map<Element, number>()
  const short = (e: Element): e is ArcElement =>
    e.kind === 'arc' && elementLength(e) < SHORT_ARC && Math.abs(arcSweep(e)) < FLAT_ARC
  /** Takes `c` for `parts` when it stays close enough; one merge may follow another. */
  const fits = (c: ArcElement, parts: readonly ArcElement[]) => {
    if (
      Math.abs(arcSweep(c)) > Math.PI ||
      Math.sign(arcSweep(c)) !== Math.sign(arcSweep(parts[0]!))
    )
      return false
    const r = len(c.a, c.centre)
    const off = maxOf(
      parts.flatMap((p) => arcPoints(p, 8).map((q) => Math.abs(len(q, c.centre) - r))),
    )
    const all = off + maxOf(parts.map((p) => movedBy.get(p) ?? 0))
    if (all > room) return false
    movedBy.set(c, all)
    moved = Math.max(moved, all)
    return true
  }
  for (let i = 0; i < list.length && list.length > 2;) {
    const e = list[i]!
    if (!short(e)) {
      i++
      continue
    }
    const ni = closed ? (i + 1) % list.length : i + 1
    const pi = closed ? (i - 1 + list.length) % list.length : i - 1
    const n = list[ni]
    const p = pi >= 0 ? list[pi] : undefined
    let done = false
    if (n !== undefined && n.kind === 'arc' && n.ccw === e.ccw && ni !== i) {
      const c = arcLike(e.a, n.b, n)
      if (fits(c, [e, n])) {
        list[i] = c
        list.splice(ni, 1)
        done = true
      }
    }
    if (!done && p !== undefined && p.kind === 'arc' && p.ccw === e.ccw && pi !== i) {
      const c = arcLike(p.a, e.b, p)
      if (fits(c, [p, e])) {
        list[pi] = c
        list.splice(i, 1)
        done = true
      }
    }
    if (!done) i++
  }
  return { elements: list, moved }
}
