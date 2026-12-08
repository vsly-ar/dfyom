/**
 * Tangent leads and blended links (hardening DF220 A2, proposal-arcs.md): quarter-arc lead-in
 * and lead-out of a finishing ring, shared by the v0.1 pocket and profile and the general
 * profile; and the arc–line–arc blend that replaces a straight link between two rings where it
 * stays inside the link's corridor. Pure, headless; the callers say what "inside" means (an
 * analytic contour or a region of the 2D port).
 * Doc: docs/modes/plan-v0.1.md#leads-links-and-u-turns-df220-a2
 */
import { EPSILON, type Vec2 } from '../geometry/model'
import { segLength, segPoint, segReverse, segsLength, walkRing, type Seg } from './path'

/** Lead arc radii tried, as fractions of the lead radius. */
export const LEAD_FRACTIONS = [1, 0.5, 0.25] as const
/** Points sampled along a lead or blend arc to check it stays inside its region. */
export const ARC_SAMPLES = 16
/** Blend radii tried, as fractions of half the straight link's length. */
const BLEND_FRACTIONS = [1, 0.5, 0.25] as const
/** No blend arcs below this radius (mm): `cornerRadius`'s minimum (DF220 A1). */
export const MIN_BLEND_RADIUS = 0.05
/** Pieces of a blend shorter than this are dropped (mm). */
const MIN_PIECE = 1e-6

/**
 * PW13: the finishing ring's lead options as `arcLeads` takes them: the arc radius (0: no arcs,
 * `line` and `none`) and the straight leads' length (0: none, `none`). Absent options are
 * today's: arcs of `R` (the default 0.5 D), else straight leads of the allowance.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw13
 */
export function leadOptions(
  st: { readonly lead?: 'line' | 'none'; readonly leadRadius?: number },
  R: number,
  straight: number,
): { readonly radius: number; readonly straight: number } {
  return {
    radius: st.lead === undefined ? (st.leadRadius ?? R) : 0,
    straight: st.lead === 'none' ? 0 : straight,
  }
}

/** Unit tangent at the start of a piece. */
export function tangentAt(s: Seg): Vec2 {
  if (s.kind === 'line') {
    const len = segLength(s)
    return [(s.to[0] - s.from[0]) / len, (s.to[1] - s.from[1]) / len]
  }
  const d = s.sweep >= 0 ? 1 : -1
  return [-Math.sin(s.start) * d, Math.cos(s.start) * d]
}

/** Unit tangent at the end of a piece. */
export function tangentEnd(s: Seg): Vec2 {
  const t = tangentAt(segReverse(s))
  return [-t[0], -t[1]]
}

/** Whether every sample of `s` (fractions k/n, k = 1..n−1, and its ends) satisfies `inside`. */
export function segInside(s: Seg, inside: (p: Vec2) => boolean, n = ARC_SAMPLES): boolean {
  for (let k = 0; k <= n; k++) if (!inside(segPoint(s, k / n))) return false
  return true
}

export interface Lead {
  /** Where the tool goes down: the start of the lead-in (the ring's start without leads). */
  readonly start: Vec2
  readonly leadIn: Seg[]
  readonly ring: Seg[]
  readonly leadOut: Seg[]
}

/**
 * Lead-in and lead-out of the finishing ring `ring` (closed, from its start P): quarter-circle
 * arcs of `leadRadius` (then ½, ¼) tangent to the ring at P on its offcut side, if both stay in
 * the free region (`free`, sampled at k/16 off P) and both of their outer ends satisfy `ends`
 * (where the tool goes down and comes off: the roughed region); else straight leads of `straight`
 * along the normal (the allowance: from the roughed ring), if the free region holds them; else
 * none. `free` undefined: no free region known, no leads at all.
 */
export function arcLeads(
  ring: Seg[],
  offcutLeft: boolean,
  leadRadius: number,
  free: ((p: Vec2) => boolean) | undefined,
  straight: number,
  ends: (p: Vec2) => boolean = () => true,
): Lead {
  const P = segPoint(ring[0]!, 0)
  const t0 = tangentAt(ring[0]!)
  const t1 = tangentEnd(ring.at(-1)!)
  const side = offcutLeft ? 1 : -1
  const normal = (t: Vec2): Vec2 => [-t[1] * side, t[0] * side]
  const n0 = normal(t0)
  const n1 = normal(t1)
  const inFree = (s: Seg) => {
    for (let k = 1; k <= ARC_SAMPLES; k++) if (!free!(segPoint(s, k / ARC_SAMPLES))) return false
    return true
  }
  if (leadRadius > EPSILON && free !== undefined)
    for (const f of LEAD_FRACTIONS) {
      const r = leadRadius * f
      const sweep = (side * Math.PI) / 2
      const c0: Vec2 = [P[0] + r * n0[0], P[1] + r * n0[1]]
      const S: Vec2 = [c0[0] - r * t0[0], c0[1] - r * t0[1]]
      const leadIn: Seg = {
        kind: 'arc',
        center: c0,
        radius: r,
        start: Math.atan2(S[1] - c0[1], S[0] - c0[0]),
        sweep,
      }
      const c1: Vec2 = [P[0] + r * n1[0], P[1] + r * n1[1]]
      const leadOut: Seg = {
        kind: 'arc',
        center: c1,
        radius: r,
        start: Math.atan2(P[1] - c1[1], P[0] - c1[0]),
        sweep,
      }
      if (inFree(segReverse(leadIn)) && inFree(leadOut) && ends(S) && ends(segPoint(leadOut, 1)))
        return { start: S, leadIn: [leadIn], ring, leadOut: [leadOut] }
    }
  if (straight > EPSILON && free !== undefined) {
    const L: Vec2 = [P[0] + straight * n0[0], P[1] + straight * n0[1]]
    const seg: Seg = { kind: 'line', from: P, to: L }
    if (inFree(seg))
      return { start: L, leadIn: [{ kind: 'line', from: L, to: P }], ring, leadOut: [seg] }
  }
  return { start: P, leadIn: [], ring, leadOut: [] }
}

/** Where the tool is and which way it is heading (a unit tangent). */
export interface Pose {
  readonly at: Vec2
  readonly t: Vec2
}

const perp = (v: Vec2): Vec2 => [-v[1], v[0]]
const TAU = 2 * Math.PI

/** The arc from `a` on the circle (centre `c`, radius `r`) to `b`, turning `d` (+1 ccw, −1 cw). */
function turnArc(
  c: Vec2,
  r: number,
  a: Vec2,
  b: Vec2,
  d: number,
): Extract<Seg, { kind: 'arc' }> | undefined {
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0])
  const a1 = Math.atan2(b[1] - c[1], b[0] - c[0])
  let sweep = (((d * (a1 - a0)) % TAU) + TAU) % TAU
  if (sweep > TAU - 1e-9) sweep = 0
  if (r * sweep < MIN_PIECE) return undefined
  return { kind: 'arc', center: c, radius: r, start: a0, sweep: d * sweep }
}

/**
 * The tangent arc–line–arc paths of radius `r` from pose `a` to pose `b` (Dubins' CSC words: turn
 * left or right, straight, turn left or right), shortest first, each arc sweeping at most 180°.
 */
export function blendPaths(a: Pose, b: Pose, r: number): Seg[][] {
  const out: { segs: Seg[]; length: number }[] = []
  for (const d of [1, -1])
    for (const e of [1, -1]) {
      const ca: Vec2 = [a.at[0] + d * r * perp(a.t)[0], a.at[1] + d * r * perp(a.t)[1]]
      const cb: Vec2 = [b.at[0] + e * r * perp(b.t)[0], b.at[1] + e * r * perp(b.t)[1]]
      const D: Vec2 = [cb[0] - ca[0], cb[1] - ca[1]]
      const dist = Math.hypot(D[0], D[1])
      let u: Vec2
      let L: number
      if (d === e) {
        // outer tangent: the line runs parallel to the centres
        if (dist < 1e-12) {
          u = a.t
          L = 0
        } else {
          u = [D[0] / dist, D[1] / dist]
          L = dist
        }
      } else {
        // inner tangent: |D|² = L² + (2r)²
        if (dist < 2 * r - 1e-12) continue
        L = Math.sqrt(Math.max(0, dist * dist - 4 * r * r))
        const k = 2 * d * r
        u = [(L * D[0] - k * D[1]) / (dist * dist), (k * D[0] + L * D[1]) / (dist * dist)]
      }
      // the point of a circle turning `s` where the heading is u: centre − s·r·perp(u)
      const p = perp(u)
      const t1: Vec2 = [ca[0] - d * r * p[0], ca[1] - d * r * p[1]]
      const t2: Vec2 = [cb[0] - e * r * p[0], cb[1] - e * r * p[1]]
      const first = turnArc(ca, r, a.at, t1, d)
      const last = turnArc(cb, r, t2, b.at, e)
      if (
        (first !== undefined && Math.abs(first.sweep) > Math.PI + 1e-9) ||
        (last !== undefined && Math.abs(last.sweep) > Math.PI + 1e-9)
      )
        continue
      const segs: Seg[] = []
      if (first !== undefined) segs.push(first)
      if (L > MIN_PIECE) segs.push({ kind: 'line', from: t1, to: t2 })
      if (last !== undefined) segs.push(last)
      if (segs.length === 0) continue
      out.push({ segs, length: segsLength(segs) })
    }
  return out.sort((x, y) => x.length - y.length).map((o) => o.segs)
}

/**
 * DF220 A2: the arc–line–arc blend of a straight link from the end of a ring (`from`) to the
 * start of the next ring `ring` (closed): the next ring starts `δ` = 2ρ further along itself, so
 * the link can leave tangent to the ring just cut and arrive tangent to the next; ρ is half the
 * straight link's length (then ½, ¼), at least `MIN_BLEND_RADIUS`. The first path no longer than
 * the straight link plus δ that `inside` accepts (the link's corridor) wins; the ring is then
 * returned from its new start (still one whole lap). Undefined: keep the straight link.
 */
export function blendLink(
  from: Pose,
  ring: readonly Seg[],
  inside: (segs: readonly Seg[]) => boolean,
): { link: Seg[]; ring: Seg[] } | undefined {
  if (ring.length === 0) return undefined
  const B = segPoint(ring[0]!, 0)
  const s = Math.hypot(B[0] - from.at[0], B[1] - from.at[1])
  const lap = segsLength(ring)
  for (const f of BLEND_FRACTIONS) {
    const r = (s / 2) * f
    if (r < MIN_BLEND_RADIUS) break
    const delta = 2 * r
    if (delta > lap / 4) continue
    const next = walkRing(ring, delta).lap
    if (next.length === 0) continue
    const to: Pose = { at: segPoint(next[0]!, 0), t: tangentAt(next[0]!) }
    for (const segs of blendPaths(from, to, r)) {
      if (segsLength(segs) > s + delta + 1e-9) break
      if (inside(segs)) return { link: segs, ring: next }
    }
  }
  return undefined
}
