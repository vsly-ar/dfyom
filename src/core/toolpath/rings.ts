/**
 * Rings as a covering finish: concentric circles over an area (FP2, DF1357), as true arcs.
 * Doc: docs/modes/covering-finish.md#rings
 *
 * Pure and headless.
 */
import type { Vec2 } from '../geometry/model'
import type { CoverStroke } from './cover'
import { insideLoops } from './decor-geometry'
import type { Seg } from './path'

const TAU = 2 * Math.PI
/** How far an arc's ends stay inside the area (mm). */
const TRIM = 1e-3

const point = (c: Vec2, r: number, a: number): Vec2 => [
  c[0] + r * Math.cos(a),
  c[1] + r * Math.sin(a),
]
const dist = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1])

/** The angles (0–2π, ascending) at which the circle crosses `loops`. */
function crossings(loops: readonly Vec2[][], c: Vec2, r: number): number[] {
  const out: number[] = []
  for (const loop of loops)
    for (const [i, a] of loop.entries()) {
      const b = loop[(i + 1) % loop.length]!
      const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
      const w: Vec2 = [a[0] - c[0], a[1] - c[1]]
      const A = d[0] * d[0] + d[1] * d[1]
      const B = w[0] * d[0] + w[1] * d[1]
      const D = B * B - A * (w[0] * w[0] + w[1] * w[1] - r * r)
      if (A < 1e-18 || D <= 0) continue
      for (const t of [(-B - Math.sqrt(D)) / A, (-B + Math.sqrt(D)) / A])
        if (t >= 0 && t < 1) out.push(Math.atan2(w[1] + t * d[1], w[0] + t * d[0]))
    }
  return out.map((a) => (a + TAU) % TAU).sort((a, b) => a - b)
}

/** The parts [from, to] of the circle inside `loops`, counter-clockwise; `whole`: all of it. */
function insideArcs(loops: readonly Vec2[][], c: Vec2, r: number): [number, number][] | 'whole' {
  const at = crossings(loops, c, r)
  if (at.length === 0) return insideLoops(loops, point(c, r, 0)) ? 'whole' : []
  const spans = at.map((a, i): [number, number] => [a, at[i + 1] ?? at[0]! + TAU])
  const within = spans.map(([a, b]) => insideLoops(loops, point(c, r, (a + b) / 2)))
  // from a part outside on, so that parts which only touch the outline between them join
  const first = within.indexOf(false)
  if (first < 0) return 'whole'
  const out: [number, number][] = []
  let open = false
  for (let k = 1; k <= spans.length; k++) {
    const i = (first + k) % spans.length
    const [a, b] = spans[i]!
    if (within[i]! && open) out.at(-1)![1] += b - a
    else if (within[i]!) out.push([a, b])
    open = within[i]!
  }
  const trim = TRIM / r
  return out
    .filter(([a, b]) => b - a > 4 * trim)
    .map(([a, b]): [number, number] => [a + trim, b - trim])
}

/**
 * Circles about `centre`, `pitch` apart, the first of half of it, out to the farthest point of the
 * area; counter-clockwise unless `cw`. A whole ring starts where the tangent from the end of the
 * whole ring before it meets it; the arcs of a clipped ring follow each other by the nearest start.
 */
export function ringSet(
  loops: readonly Vec2[][],
  centre: Vec2,
  pitch: number,
  cw: boolean,
): CoverStroke[] {
  const far = Math.max(0, ...loops.flat().map((p) => dist(centre, p)))
  const sign = cw ? -1 : 1
  const out: CoverStroke[] = []
  let at: Vec2 | undefined
  /** The whole ring before: its radius and where it ended. */
  let last: { readonly r: number; readonly a: number } | undefined
  for (let k = 0; (k + 0.5) * pitch < far; k++) {
    const r = (k + 0.5) * pitch
    const arc = (start: number, sweep: number): Seg => ({
      kind: 'arc',
      center: centre,
      radius: r,
      start,
      sweep,
    })
    const parts = insideArcs(loops, centre, r)
    if (parts === 'whole') {
      const a: number = last === undefined ? 0 : last.a + sign * Math.acos(last.r / r)
      out.push({ segs: [arc(a, sign * TAU)], closed: true })
      last = { r, a }
      at = point(centre, r, a)
      continue
    }
    last = undefined
    const left = parts.map(([a, b]) => (cw ? arc(b, a - b) : arc(a, b - a)))
    while (left.length > 0) {
      const from = at
      const d = (s: Seg) =>
        s.kind === 'arc' && from !== undefined ? dist(from, point(centre, r, s.start)) : 0
      const next = left.reduce((a, b) => (d(b) < d(a) ? b : a))
      left.splice(left.indexOf(next), 1)
      out.push({ segs: [next] })
      if (next.kind === 'arc') at = point(centre, r, next.start + next.sweep)
    }
  }
  return out
}
