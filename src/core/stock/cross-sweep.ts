/**
 * Sweeps across the rays (stock model SM-6): a move in a setup frame cuts the rays of the two
 * families that lie across its tool axis. In the frame the move is an ordinary 3-axis move (tool
 * axis +w); a ray across it runs along u or v at a fixed height w₀ and a fixed cross coordinate
 * c₀, and what the tool removes from it is where the tool's section at w₀ (a disc of radius
 * ρ(w₀ − tip), the profile's inverse) passes: a capsule for a straight piece, an annulus sector
 * and two end discs for a level arc. Exact for level moves of every profile and for straight
 * moves of a flat end at any slope (the part of the move below w₀); a sloped piece of a shaped
 * tool (at most `Z_STEP`, as `CutGrid`) takes the section of its highest tip (never too deep);
 * helices are chords within `CHORD_TOL`, each taken `CHORD_TOL` narrower (never too deep).
 * Doc: docs/architecture/stock-model.md#the-tri-dexel-sm-6
 *
 * Pure, headless.
 */
import type { Direction } from '../geometry/face'
import type { Move, Vec3 } from '../toolpath/model'
import { CHORD_TOL, Z_STEP } from '../toolpath/simulate'
import { arcExtremes } from '../toolpath/span'
import { arcSweep, expandDrill } from '../toolpath/stats'
import type { ToolProfile } from '../toolpath/tool-profile'
import { faceSetupFrame, type RayAxis, type SetupFrame, type StockBox } from './query'

const EPS = 1e-9
const AXIS: readonly RayAxis[] = ['x', 'y', 'z']

/** The stock axes a family's ray index (i, j) runs over (`RayFamily`: z: x, y; x: y, z; y: z, x). */
export const CROSS_AXES: Readonly<Record<RayAxis, readonly [number, number]>> = {
  z: [0, 1],
  x: [1, 2],
  y: [2, 0],
}

/**
 * An axis-aligned setup frame read axis by axis: frame axis f (0 u, 1 v, 2 w) is stock axis
 * `axis[f]` with sign `sign[f]`, so stock `x[axis[f]] = origin[axis[f]] + sign[f] · f`.
 */
export interface FrameAxes {
  readonly axis: readonly [number, number, number]
  readonly sign: readonly [number, number, number]
  readonly origin: Vec3
}

/** The axes of a face setup frame (`faceSetupFrame`). */
export function frameAxes(frame: SetupFrame): FrameAxes {
  const read = (e: Vec3): [number, number] => {
    const a = e.findIndex((c) => c !== 0)
    return [a, e[a]! > 0 ? 1 : -1]
  }
  const [au, su] = read(frame.u)
  const [av, sv] = read(frame.v)
  const [aw, sw] = read(frame.n)
  return { axis: [au, av, aw], sign: [su, sv, sw], origin: frame.origin }
}

/** The ray axis of a face's tool axis. */
export function directionAxis(d: Direction): RayAxis {
  return d[1] as RayAxis
}

/** The axes of a face direction's setup frame. */
export function faceAxes(d: Direction, stock: StockBox): FrameAxes {
  return frameAxes(faceSetupFrame(d, stock))
}

/** A family of rays a sweep across can cut: `remove` takes stock coordinates along its axis. */
export interface CrossTarget {
  readonly axis: RayAxis
  readonly nu: number
  readonly nv: number
  remove(i: number, j: number, lo: number, hi: number): void
}

/** One straight piece of a feed move (frame coordinates): its section is a capsule. */
interface Line {
  readonly kind: 'line'
  readonly a: Vec3
  readonly b: Vec3
  /** Taken this much narrower (a helix chord's sagitta). */
  readonly shrink: number
}

/** A level arc of at most a half turn (ccw from `lo` to `hi`) at `z`. */
interface Arc {
  readonly kind: 'arc'
  readonly cx: number
  readonly cy: number
  readonly r: number
  readonly lo: number
  readonly hi: number
  readonly z: number
}

export type Piece = Line | Arc

/** A move's feed pieces as `CutGrid` cuts them (drill cycles expanded, rapids none); its end. */
export function feedPieces(
  p: ToolProfile,
  from: Vec3 | undefined,
  m: Move,
  out: Piece[],
): Vec3 | undefined {
  if (m.kind === 'drill') {
    let at: Vec3 = from ?? [m.at[0], m.at[1], m.retract]
    for (const f of expandDrill(m)) at = feedPieces(p, at, f, out) ?? at
    return [m.at[0], m.at[1], m.retract]
  }
  if (m.kind === 'rapid' || from === undefined) return m.to
  if (m.kind === 'line') {
    linePieces(p, from, m.to, 0, out)
    return m.to
  }
  const a = from
  const b = m.to
  const sweep = arcSweep(a, m)
  const [cx, cy] = m.center
  const r = Math.hypot(a[0] - cx, a[1] - cy)
  const a0 = Math.atan2(a[1] - cy, a[0] - cx)
  if (Math.abs(b[2] - a[2]) < EPS) {
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / Math.PI - EPS))
    for (let k = 0; k < n; k++) {
      const s = a0 + (sweep * k) / n
      const e = a0 + (sweep * (k + 1)) / n
      out.push({ kind: 'arc', cx, cy, r, lo: Math.min(s, e), hi: Math.max(s, e), z: a[2] })
    }
    return b
  }
  // a helix: chords within CHORD_TOL, each narrowed by its sagitta
  const maxAngle = r <= CHORD_TOL ? Math.PI : 2 * Math.acos(Math.max(-1, 1 - CHORD_TOL / r))
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / maxAngle))
  const sag = r * (1 - Math.cos(Math.abs(sweep) / n / 2))
  let prev: Vec3 = a
  for (let k = 1; k <= n; k++) {
    const t = k / n
    const q: Vec3 =
      k === n
        ? b
        : [
            cx + r * Math.cos(a0 + sweep * t),
            cy + r * Math.sin(a0 + sweep * t),
            a[2] + (b[2] - a[2]) * t,
          ]
    linePieces(p, prev, q, sag, out)
    prev = q
  }
  return b
}

/** A straight move as pieces: a shaped tool on a slope in pieces of at most `Z_STEP`. */
function linePieces(p: ToolProfile, a: Vec3, b: Vec3, shrink: number, out: Piece[]): void {
  const dz = b[2] - a[2]
  if (p.flat || Math.abs(dz) <= Z_STEP) {
    out.push({ kind: 'line', a, b, shrink })
    return
  }
  const n = Math.ceil(Math.abs(dz) / Z_STEP)
  let prev = a
  for (let k = 1; k <= n; k++) {
    const t = k / n
    const q: Vec3 =
      k === n ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + dz * t]
    out.push({ kind: 'line', a: prev, b: q, shrink })
    prev = q
  }
}

/** The frame bounds of pieces (u, v, lowest tip w); undefined for none. */
export function piecesBounds(
  pieces: readonly Piece[],
): { u0: number; u1: number; v0: number; v1: number; w0: number } | undefined {
  if (pieces.length === 0) return undefined
  let u0 = Infinity
  let u1 = -Infinity
  let v0 = Infinity
  let v1 = -Infinity
  let w0 = Infinity
  const add = (x: number, y: number) => {
    if (x < u0) u0 = x
    if (x > u1) u1 = x
    if (y < v0) v0 = y
    if (y > v1) v1 = y
  }
  for (const q of pieces) {
    if (q.kind === 'line') {
      add(q.a[0], q.a[1])
      add(q.b[0], q.b[1])
      w0 = Math.min(w0, q.a[2], q.b[2])
      continue
    }
    add(q.cx + q.r * Math.cos(q.lo), q.cy + q.r * Math.sin(q.lo))
    add(q.cx + q.r * Math.cos(q.hi), q.cy + q.r * Math.sin(q.hi))
    arcExtremes(q.cx, q.cy, q.r, q.lo, q.hi - q.lo, add)
    w0 = Math.min(w0, q.z)
  }
  return { u0, u1, v0, v1, w0 }
}

/**
 * The radius of a tool's section `h` above its tip (the largest ρ ≤ R with surface(ρ) ≤ h); −1
 * below the tip. The surface rises with ρ, so bisection finds it.
 */
export function sectionRadius(p: ToolProfile, h: number): number {
  if (h < 0) return -1
  const R = p.radius
  if (p.flat || p.surface(R) <= h) return R
  let lo = 0
  let hi = R
  for (let k = 0; k < 48; k++) {
    const mid = (lo + hi) / 2
    if (p.surface(mid) <= h) lo = mid
    else hi = mid
  }
  return lo
}

/**
 * How high material may lie per line of rays across the tool axis (frame w): ray line `kc` (the
 * target's index across both axes) is cut only on rays at heights w₀ ≤ `top[kc − k0]`; lines
 * outside are not cut. `max` is the highest.
 */
export interface LineTops {
  readonly k0: number
  readonly top: Float64Array
  readonly max: number
}

/** The layout of a target family in a frame: which frame axes its rays run along and across. */
export function crossLayout(axis: RayAxis, f: FrameAxes) {
  const b = AXIS.indexOf(axis)
  const fs = f.axis[0] === b ? 0 : 1 // the frame axis the rays run along
  const fc = 1 - fs
  const [pa] = CROSS_AXES[axis]
  // ray index i runs over w (else over the cross axis)
  const wFirst = pa === f.axis[2]
  return { b, fs, fc, wFirst }
}

/**
 * Cuts `pieces` (frame coordinates, a tool of profile `p`) out of `target`, a family whose axis
 * lies across the frame's tool axis, on rays at heights w₀ from the lowest tip up to their line's
 * top (`tops`): above it the caller knows no material lies over the pieces.
 */
export function crossSweep(
  target: CrossTarget,
  f: FrameAxes,
  cell: number,
  p: ToolProfile,
  pieces: readonly Piece[],
  tops: LineTops,
): void {
  const wMax = tops.max
  const { k0: t0, top } = tops
  const { b, fs, fc, wFirst } = crossLayout(target.axis, f)
  const aw = f.axis[2]
  const ac = f.axis[fc]!
  const nw = wFirst ? target.nu : target.nv
  const nc = wFirst ? target.nv : target.nu
  const o = f.origin
  const sw = f.sign[2]
  const sc = f.sign[fc]!
  const ss = f.sign[fs]!
  const os = o[b]!
  // a frame range along frame axis g as ray indices (centres at (k + ½)·cell of the stock axis)
  const span = (g: number, lo: number, hi: number, n: number): [number, number] => {
    const a = f.axis[g]!
    const x0 = o[a]! + f.sign[g]! * lo
    const x1 = o[a]! + f.sign[g]! * hi
    return [
      Math.max(0, Math.ceil(Math.min(x0, x1) / cell - 0.5)),
      Math.min(n - 1, Math.floor(Math.max(x0, x1) / cell - 0.5)),
    ]
  }
  const wAt = (k: number) => sw * ((k + 0.5) * cell - o[aw]!)
  const cAt = (k: number) => sc * ((k + 0.5) * cell - o[ac]!)
  const R = p.radius
  const carve = (kw: number, kc: number, s0: number, s1: number) => {
    if (!(s1 > s0)) return
    const x0 = os + ss * s0
    const x1 = os + ss * s1
    const lo = x0 < x1 ? x0 : x1
    const hi = x0 < x1 ? x1 : x0
    if (wFirst) target.remove(kw, kc, lo, hi)
    else target.remove(kc, kw, lo, hi)
  }
  for (const q of pieces) {
    if (q.kind === 'line') {
      const { a, b: e } = q
      const zLow = Math.min(a[2], e[2])
      const zHigh = Math.max(a[2], e[2])
      const [kw0, kw1] = span(2, zLow, Math.max(zLow, wMax), nw)
      const cLo = Math.min(a[fc]!, e[fc]!) - R
      const cHi = Math.max(a[fc]!, e[fc]!) + R
      const [kc0, kc1] = span(fc, cLo, cHi, nc)
      if (kw1 < kw0 || kc1 < kc0) continue
      const dz = e[2] - a[2]
      const sloped = Math.abs(dz) >= EPS
      const vertical = Math.abs(e[0] - a[0]) < EPS && Math.abs(e[1] - a[1]) < EPS
      for (let kw = kw0; kw <= kw1; kw++) {
        const w0 = wAt(kw)
        // the part of the piece whose section reaches w0, and that section's radius
        let P: Vec3 = a
        let Q: Vec3 = e
        let r: number
        if (vertical) r = sectionRadius(p, w0 - zLow)
        else if (!sloped) r = sectionRadius(p, w0 - a[2])
        else if (p.flat) {
          if (w0 < zLow) continue
          r = R
          if (w0 < zHigh) {
            // only where the tip is at or below w0
            const t = (w0 - a[2]) / dz
            const at: Vec3 = [a[0] + (e[0] - a[0]) * t, a[1] + (e[1] - a[1]) * t, w0]
            if (dz > 0) Q = at
            else P = at
          }
        } else r = sectionRadius(p, w0 - zHigh)
        r -= q.shrink
        if (r < 0) continue
        const reach = r + EPS
        const ps = P[fs]!
        const pc = P[fc]!
        const qs = Q[fs]!
        const qc = Q[fc]!
        const ds = qs - ps
        const dc = qc - pc
        const L2 = ds * ds + dc * dc
        const L = Math.sqrt(L2)
        const [kc0r, kc1r] = span(fc, Math.min(pc, qc) - reach, Math.max(pc, qc) + reach, nc)
        for (let kc = Math.max(kc0, kc0r); kc <= Math.min(kc1, kc1r); kc++) {
          if (!(w0 <= top[kc - t0]!)) continue
          const c0 = cAt(kc)
          let lo = Infinity
          let hi = -Infinity
          // the end discs
          const yp = c0 - pc
          if (yp * yp <= reach * reach) {
            const h = Math.sqrt(reach * reach - yp * yp)
            lo = ps - h
            hi = ps + h
          }
          const yq = c0 - qc
          if (yq * yq <= reach * reach) {
            const h = Math.sqrt(reach * reach - yq * yq)
            if (qs - h < lo) lo = qs - h
            if (qs + h > hi) hi = qs + h
          }
          // the strip between them: projection in [0, 1], distance to the line ≤ r
          if (L2 > EPS * EPS) {
            let s0 = -Infinity
            let s1 = Infinity
            if (Math.abs(ds) > 0) {
              const x0 = ps - (yp * dc) / ds
              const x1 = ps + (L2 - yp * dc) / ds
              s0 = Math.min(x0, x1)
              s1 = Math.max(x0, x1)
            } else if (!(yp * dc >= 0 && yp * dc <= L2)) s1 = s0
            if (Math.abs(dc) > 0) {
              const x0 = ps + (yp * ds - reach * L) / dc
              const x1 = ps + (yp * ds + reach * L) / dc
              s0 = Math.max(s0, Math.min(x0, x1))
              s1 = Math.min(s1, Math.max(x0, x1))
            } else if (!(Math.abs(yp) <= reach)) s1 = s0
            if (s1 > s0) {
              if (s0 < lo) lo = s0
              if (s1 > hi) hi = s1
            }
          }
          carve(kw, kc, lo, hi)
        }
      }
      continue
    }
    // a level arc: the annulus sector between the end rays and the two end discs
    const { cx, cy, z } = q
    const C = [cx, cy]
    const cs = C[fs]!
    const cc = C[fc]!
    const ends = [
      [cx + q.r * Math.cos(q.lo), cy + q.r * Math.sin(q.lo)],
      [cx + q.r * Math.cos(q.hi), cy + q.r * Math.sin(q.hi)],
    ] as const
    const lx = Math.cos(q.lo)
    const ly = Math.sin(q.lo)
    const hx = Math.cos(q.hi)
    const hy = Math.sin(q.hi)
    // cross(lo, X − C) and cross(X − C, hi) per unit of s and at s = cs (X − C = (s − cs)·e_s + (c0 − cc)·e_c)
    const e = (g: number): [number, number] => (g === 0 ? [1, 0] : [0, 1])
    const cross = (a: readonly number[], d: readonly number[]) => a[0]! * d[1]! - a[1]! * d[0]!
    const loS = cross([lx, ly], e(fs))
    const loC = cross([lx, ly], e(fc))
    const hiS = -cross([hx, hy], e(fs))
    const hiC = -cross([hx, hy], e(fc))
    let bu0 = Math.min(ends[0][0], ends[1][0])
    let bu1 = Math.max(ends[0][0], ends[1][0])
    let bv0 = Math.min(ends[0][1], ends[1][1])
    let bv1 = Math.max(ends[0][1], ends[1][1])
    arcExtremes(cx, cy, q.r, q.lo, q.hi - q.lo, (x, y) => {
      bu0 = Math.min(bu0, x)
      bu1 = Math.max(bu1, x)
      bv0 = Math.min(bv0, y)
      bv1 = Math.max(bv1, y)
    })
    const [kw0, kw1] = span(2, z, Math.max(z, wMax), nw)
    for (let kw = kw0; kw <= kw1; kw++) {
      const r = sectionRadius(p, wAt(kw) - z)
      if (r < 0) continue
      const reach = r + EPS
      const cLo = (fc === 0 ? bu0 : bv0) - reach
      const cHi = (fc === 0 ? bu1 : bv1) + reach
      const [kc0, kc1] = span(fc, cLo, cHi, nc)
      for (let kc = kc0; kc <= kc1; kc++) {
        if (!(wAt(kw) <= top[kc - t0]!)) continue
        const c0 = cAt(kc)
        for (const end of ends) {
          const y = c0 - end[fc]!
          if (y * y <= reach * reach) {
            const h = Math.sqrt(reach * reach - y * y)
            carve(kw, kc, end[fs]! - h, end[fs]! + h)
          }
        }
        // the annulus [r_arc − reach, r_arc + reach] along the ray
        const y = c0 - cc
        const y2 = y * y
        const out = q.r + reach
        if (y2 > out * out) continue
        const ho = Math.sqrt(out * out - y2)
        // the wedge (≤ a half turn): cross(lo, X − C) ≥ 0 and cross(X − C, hi) ≥ 0, linear in s
        let s0 = cs - ho
        let s1 = cs + ho
        const clip = (k: number, c: number) => {
          // k·(s − cs) + c ≥ 0
          if (Math.abs(k) < 1e-15) {
            if (c < 0) s1 = s0
            return
          }
          const at = cs - c / k
          if (k > 0) s0 = Math.max(s0, at)
          else s1 = Math.min(s1, at)
        }
        clip(loS, loC * y)
        clip(hiS, hiC * y)
        if (!(s1 > s0)) continue
        const inner = q.r - reach
        if (inner > 0 && y2 < inner * inner) {
          const hin = Math.sqrt(inner * inner - y2)
          carve(kw, kc, s0, Math.min(s1, cs - hin))
          carve(kw, kc, Math.max(s0, cs + hin), s1)
        } else carve(kw, kc, s0, s1)
      }
    }
  }
}
