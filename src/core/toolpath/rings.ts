/**
 * Rings as a covering finish: concentric circles over an area (FP2, DF1357), as true arcs, and the
 * clipping of any ring to the area (`outline-rings.ts` has the rings that follow the outline).
 * Doc: docs/modes/covering-finish.md#rings
 *
 * Pure and headless.
 */
import type { Vec2 } from '../geometry/model'
import type { CoverStroke } from './cover'
import { insideLoops } from './decor-geometry'
import { segLength, segPoint, segSlice, segsLength, type Seg } from './path'

const TAU = 2 * Math.PI
/** How far an arc's ends stay inside the area (mm). */
const TRIM = 1e-3

export const dist = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1])

/** The point of the line a→b closest to `p`. */
export function closest(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
  const l2 = d[0] * d[0] + d[1] * d[1]
  const t = l2 < 1e-18 ? 0 : ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2
  const u = Math.max(0, Math.min(1, t))
  return [a[0] + d[0] * u, a[1] + d[1] * u]
}

/** The fractions (0–1, ascending) at which the piece crosses `loops`. */
function crossings(loops: readonly Vec2[][], s: Seg): number[] {
  const out: number[] = []
  for (const loop of loops)
    for (const [i, a] of loop.entries()) {
      const b = loop[(i + 1) % loop.length]!
      const e: Vec2 = [b[0] - a[0], b[1] - a[1]]
      if (s.kind === 'line') {
        const d: Vec2 = [s.to[0] - s.from[0], s.to[1] - s.from[1]]
        const den = d[0] * e[1] - d[1] * e[0]
        if (Math.abs(den) < 1e-15) continue
        const w: Vec2 = [a[0] - s.from[0], a[1] - s.from[1]]
        const t = (w[0] * d[1] - w[1] * d[0]) / den
        if (t >= 0 && t < 1) out.push((w[0] * e[1] - w[1] * e[0]) / den)
        continue
      }
      const w: Vec2 = [a[0] - s.center[0], a[1] - s.center[1]]
      const A = e[0] * e[0] + e[1] * e[1]
      const B = w[0] * e[0] + w[1] * e[1]
      const D = B * B - A * (w[0] * w[0] + w[1] * w[1] - s.radius * s.radius)
      if (A < 1e-18 || D <= 0) continue
      for (const t of [(-B - Math.sqrt(D)) / A, (-B + Math.sqrt(D)) / A]) {
        if (t < 0 || t >= 1) continue
        const turn = Math.atan2(w[1] + t * e[1], w[0] + t * e[0]) - s.start
        const on = (((s.sweep > 0 ? turn : -turn) % TAU) + TAU) % TAU
        out.push(on / Math.abs(s.sweep))
      }
    }
  return out.filter((u) => u > 0 && u < 1).sort((a, b) => a - b)
}

/** `segs` without `trim` mm at each end; undefined where too little is left. */
function trimmed(segs: readonly Seg[], trim: number): Seg[] | undefined {
  if (segsLength(segs) < 4 * trim) return undefined
  const out = [...segs]
  for (const end of [false, true]) {
    let left = trim
    for (;;) {
      const k = end ? out.length - 1 : 0
      const l = segLength(out[k]!)
      if (l <= left) {
        left -= l
        out.splice(k, 1)
        continue
      }
      out[k] = segSlice(out[k]!, end ? 0 : left / l, end ? 1 - left / l : 1)
      break
    }
  }
  return out
}

/**
 * The closed `ring` where it is inside `loops`: whole, or its pieces in the ring's direction, each
 * the one that starts nearest to where the tool is then (`from` at first).
 */
export function clipRing(
  loops: readonly Vec2[][],
  ring: readonly Seg[],
  from: Vec2 | undefined,
): CoverStroke[] {
  const parts = ring.flatMap((s) => {
    const at = [0, ...crossings(loops, s), 1]
    return at.slice(1).flatMap((u, i) => {
      if ((u - at[i]!) * segLength(s) < 1e-7) return []
      const seg = segSlice(s, at[i]!, u)
      return [{ seg, within: insideLoops(loops, segPoint(seg, 0.5)) }]
    })
  })
  const first = parts.findIndex((p) => !p.within)
  if (first < 0) return parts.length === 0 ? [] : [{ segs: ring, closed: true }]
  const runs: Seg[][] = []
  let open = false
  for (let k = 1; k <= parts.length; k++) {
    const { seg, within } = parts[(first + k) % parts.length]!
    const run = open ? runs.at(-1) : undefined
    open = within
    if (!within) continue
    if (run === undefined) {
      runs.push([seg])
      continue
    }
    // an arc cut where it only touched the outline, or where the ring starts
    const last = run.at(-1)!
    if (
      last.kind === 'arc' &&
      seg.kind === 'arc' &&
      last.radius === seg.radius &&
      dist(last.center, seg.center) < 1e-9
    )
      run[run.length - 1] = { ...last, sweep: last.sweep + seg.sweep }
    else run.push(seg)
  }
  const left = runs.flatMap((r) => {
    const t = trimmed(r, TRIM)
    return t === undefined ? [] : [t]
  })
  const out: CoverStroke[] = []
  let at = from
  while (left.length > 0) {
    const d = (r: readonly Seg[]) => (at === undefined ? 0 : dist(at, segPoint(r[0]!, 0)))
    const next = left.reduce((a, b) => (d(b) < d(a) ? b : a))
    left.splice(left.indexOf(next), 1)
    out.push({ segs: next })
    at = segPoint(next.at(-1)!, 1)
  }
  return out
}

/**
 * Circles about `centre`, `pitch` apart, the first of half of it, out to the farthest point of the
 * area; counter-clockwise unless `cw`. A whole ring starts where the tangent from the end of the
 * whole ring before it meets it.
 */
export function ringSet(
  loops: readonly Vec2[][],
  centre: Vec2,
  pitch: number,
  cw: boolean,
): CoverStroke[] {
  const far = Math.max(0, ...loops.flat().map((p) => dist(centre, p)))
  const turn = cw ? -1 : 1
  const out: CoverStroke[] = []
  let start = 0
  for (let k = 0; (k + 0.5) * pitch < far; k++) {
    const radius = (k + 0.5) * pitch
    if (out.at(-1)?.closed === true) start += turn * Math.acos((radius - pitch) / radius)
    const ring: Seg = { kind: 'arc', center: centre, radius, start, sweep: turn * TAU }
    const last = out.at(-1)?.segs.at(-1)
    out.push(...clipRing(loops, [ring], last === undefined ? undefined : segPoint(last, 1)))
  }
  return out
}
