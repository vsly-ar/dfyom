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
 * SM-6b: a piece's section is the same at every height above its tip but a few (a flat end: at
 * all), so a line of rays takes one interval over a run of heights at once, and a sweep's cuts
 * gather per line (`CrossBatch`) into one subtraction per ray, bit for bit as cut one by one.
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
  /** `remove` of ray k = j · nu + i. */
  removeAt(k: number, lo: number, hi: number): void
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
  if (m.kind === 'rapid' || m.kind === 'dwell' || from === undefined) return m.to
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

/** Pending columns a line of rays holds (`CrossBatch`). */
const COLUMNS = 8
/** Scratch of `CrossBatch.flush`: the columns' intervals over one ray. */
const raySpans = new Float64Array(2 * COLUMNS)

/**
 * A family's cuts across its rays, gathered over a sweep and applied once at `flush` (SM-6b).
 * A cut removes the open interval between its bounds rounded to float32, and cuts commute
 * (`IntervalPool.subtract`): the union of cuts that overlap or touch removes bit for bit what
 * they remove one by one, a cut inside another removes nothing more, and the order does not
 * matter. So the batch keeps, per line of rays across the sweep's frame, up to `COLUMNS` pending
 * columns (an interval on a run of rays): a column on the same rays that overlaps one widens it,
 * one inside it joins it, one around it takes its place. When the line has no room the oldest
 * goes to its rays. At `flush` each ray of a line takes the union of the line's columns over it,
 * so one subtraction does for the many cuts of a pass that overlap there.
 */
export class CrossBatch {
  /** Per line: its pending columns (`nc`); column q of line kc at kc · COLUMNS + q (rays a..b, interval). */
  private nc = new Uint8Array(0)
  private ca = new Int32Array(0)
  private cb = new Int32Array(0)
  private clo = new Float32Array(0)
  private chi = new Float32Array(0)
  /** The lines with a pending column, in the order they got one. */
  private lines = new Int32Array(0)
  private nl = 0
  /** Ray (kw, kc) of the current sweep is ray kw · dw + kc · dc. */
  private dw = 1
  private dc = 1

  constructor(readonly target: CrossTarget) {}

  /** Starts a sweep in a frame (`crossLayout`): its cuts pend until `flush`. */
  begin(f: FrameAxes): void {
    this.flush()
    const { wFirst } = crossLayout(this.target.axis, f)
    const { nu, nv } = this.target
    this.dw = wFirst ? 1 : nu
    this.dc = wFirst ? nu : 1
    const nLines = wFirst ? nv : nu
    if (this.nc.length < nLines) {
      this.nc = new Uint8Array(nLines)
      this.ca = new Int32Array(nLines * COLUMNS)
      this.cb = new Int32Array(nLines * COLUMNS)
      this.clo = new Float32Array(nLines * COLUMNS)
      this.chi = new Float32Array(nLines * COLUMNS)
      this.lines = new Int32Array(nLines)
    }
  }

  /** Cuts `[lo, hi]` (stock coordinates along the family's axis) from rays kwA..kwB of line kc. */
  column(kc: number, kwA: number, kwB: number, lo: number, hi: number): void {
    lo = Math.fround(lo)
    hi = Math.fround(hi)
    if (!(hi > lo) || kwB < kwA) return
    const { ca, cb, clo, chi } = this
    const base = kc * COLUMNS
    const n = this.nc[kc]!
    if (n === 0) this.lines[this.nl++] = kc
    for (let q = base; q < base + n; q++) {
      const a = ca[q]!
      const b = cb[q]!
      const plo = clo[q]!
      const phi = chi[q]!
      // inside a pending column: nothing more
      if (kwA >= a && kwB <= b && lo >= plo && hi <= phi) return
      // the same rays, overlapping: widened
      if (kwA === a && kwB === b && lo <= phi && hi >= plo) {
        if (lo < plo) clo[q] = lo
        if (hi > phi) chi[q] = hi
        return
      }
      // a pending column inside the new one: replaced
      if (kwA <= a && kwB >= b && lo <= plo && hi >= phi) {
        ca[q] = kwA
        cb[q] = kwB
        clo[q] = lo
        chi[q] = hi
        return
      }
    }
    let q = base + n
    if (n === COLUMNS) {
      // no room: the oldest goes to its rays
      const k0 = kc * this.dc
      const dw = this.dw
      const plo = clo[base]!
      const phi = chi[base]!
      for (let kw = ca[base]!, k = k0 + kw * dw; kw <= cb[base]!; kw++, k += dw)
        this.target.removeAt(k, plo, phi)
      ca.copyWithin(base, base + 1, base + n)
      cb.copyWithin(base, base + 1, base + n)
      clo.copyWithin(base, base + 1, base + n)
      chi.copyWithin(base, base + 1, base + n)
      q--
    } else this.nc[kc] = n + 1
    ca[q] = kwA
    cb[q] = kwB
    clo[q] = lo
    chi[q] = hi
  }

  /** Applies every pending column: each ray the union of its line's columns over it. */
  flush(): void {
    const { ca, cb, clo, chi, target, dw } = this
    const sp = raySpans
    for (let q = 0; q < this.nl; q++) {
      const kc = this.lines[q]!
      const base = kc * COLUMNS
      const n = this.nc[kc]!
      this.nc[kc] = 0
      const k0 = kc * this.dc
      if (n === 1) {
        const lo = clo[base]!
        const hi = chi[base]!
        for (let kw = ca[base]!, k = k0 + kw * dw; kw <= cb[base]!; kw++, k += dw)
          target.removeAt(k, lo, hi)
        continue
      }
      let a = Infinity
      let b = -Infinity
      for (let c = base; c < base + n; c++) {
        if (ca[c]! < a) a = ca[c]!
        if (cb[c]! > b) b = cb[c]!
      }
      for (let kw = a, k = k0 + a * dw; kw <= b; kw++, k += dw) {
        let m = 0
        for (let c = base; c < base + n; c++)
          if (kw >= ca[c]! && kw <= cb[c]!) {
            sp[m++] = clo[c]!
            sp[m++] = chi[c]!
          }
        m = mergeSpans(sp, m)
        for (let t = 0; t < m; t += 2) target.removeAt(k, sp[t]!, sp[t + 1]!)
      }
    }
    this.nl = 0
  }
}

/**
 * Sorts the spans `[s[0], s[1]], [s[2], s[3]], …` (n numbers) and joins those that overlap or
 * touch, dropping empty ones; returns the numbers left.
 */
function mergeSpans(s: Float64Array, n: number): number {
  let m = 0
  for (let q = 0; q < n; q += 2) {
    const a = s[q]!
    const b = s[q + 1]!
    if (!(b > a)) continue
    // insertion by start
    let at = m
    while (at > 0 && s[at - 2]! > a) {
      s[at] = s[at - 2]!
      s[at + 1] = s[at - 1]!
      at -= 2
    }
    s[at] = a
    s[at + 1] = b
    m += 2
  }
  let out = 0
  for (let q = 0; q < m; q += 2) {
    if (out > 0 && s[q]! <= s[out - 1]!) {
      if (s[q + 1]! > s[out - 1]!) s[out - 1] = s[q + 1]!
      continue
    }
    s[out] = s[q]!
    s[out + 1] = s[q + 1]!
    out += 2
  }
  return out
}

/** `below`'s run. */
let runA = 0
let runB = 0

/**
 * The run of rays kwA..kwB whose height `W[kw]` is at most `t` (W monotone in kw): `runA..runB`,
 * runA > runB for none.
 */
function below(W: Float64Array, kwA: number, kwB: number, t: number): void {
  runA = 1
  runB = 0
  if (kwB < kwA) return
  const up = W[kwB]! >= W[kwA]!
  // the first (up: last) index that holds, by bisection over the monotone predicate
  if (up) {
    if (!(W[kwA]! <= t)) return
    let lo = kwA
    let hi = kwB
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1
      if (W[m]! <= t) lo = m
      else hi = m - 1
    }
    runA = kwA
    runB = lo
    return
  }
  if (!(W[kwB]! <= t)) return
  let lo = kwA
  let hi = kwB
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (W[m]! <= t) hi = m
    else lo = m + 1
  }
  runA = lo
  runB = kwB
}

/** Scratch of `crossSweep`: the heights of the rays across the frame (frame w by index along w). */
let wScratch = new Float64Array(0)
/** Scratch of an arc's spans on one ray (frame s, pairs). */
const arcSpans = new Float64Array(8)

/**
 * Cuts `pieces` (frame coordinates, a tool of profile `p`) out of `batch`'s family, whose axis
 * lies across the frame's tool axis, on rays at heights w₀ from the lowest tip up to their line's
 * top (`tops`): above it the caller knows no material lies over the pieces. The rays of one line
 * at the heights where a piece's section is the same (a flat end above its tip: all of them) take
 * the same interval, computed once (SM-6b).
 */
export function crossSweep(
  batch: CrossBatch,
  f: FrameAxes,
  cell: number,
  p: ToolProfile,
  pieces: readonly Piece[],
  tops: LineTops,
): void {
  const target = batch.target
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
  const ow = o[aw]!
  const oc = o[ac]!
  if (wScratch.length < nw) wScratch = new Float64Array(nw)
  const W = wScratch
  for (let k = 0; k < nw; k++) W[k] = sw * ((k + 0.5) * cell - ow)
  // a frame range along frame axis g as ray indices (centres at (k + ½)·cell of the stock axis)
  const spanLo = (g: number, lo: number, hi: number): number => {
    const a = f.axis[g]!
    const x0 = o[a]! + f.sign[g]! * lo
    const x1 = o[a]! + f.sign[g]! * hi
    return Math.max(0, Math.ceil(Math.min(x0, x1) / cell - 0.5))
  }
  const spanHi = (g: number, lo: number, hi: number, n: number): number => {
    const a = f.axis[g]!
    const x0 = o[a]! + f.sign[g]! * lo
    const x1 = o[a]! + f.sign[g]! * hi
    return Math.min(n - 1, Math.floor(Math.max(x0, x1) / cell - 0.5))
  }
  const cAt = (k: number) => sc * ((k + 0.5) * cell - oc)
  // line kc's rays below its top (`below`'s run, set first) take [s0, s1] (frame s along them)
  const carve = (kc: number, s0: number, s1: number) => {
    if (!(s1 > s0)) return
    const x0 = os + ss * s0
    const x1 = os + ss * s1
    const lo = x0 < x1 ? x0 : x1
    const hi = x0 < x1 ? x1 : x0
    batch.column(kc, runA, runB, lo, hi)
  }
  const R = p.radius
  for (const q of pieces) {
    if (q.kind === 'line') {
      const { a, b: e } = q
      const zLow = Math.min(a[2], e[2])
      const zHigh = Math.max(a[2], e[2])
      const zTop = Math.max(zLow, wMax)
      const kw0 = spanLo(2, zLow, zTop)
      const kw1 = spanHi(2, zLow, zTop, nw)
      const cLo = Math.min(a[fc]!, e[fc]!) - R
      const cHi = Math.max(a[fc]!, e[fc]!) + R
      const kc0 = spanLo(fc, cLo, cHi)
      const kc1 = spanHi(fc, cLo, cHi, nc)
      if (kw1 < kw0 || kc1 < kc0) continue
      const dz = e[2] - a[2]
      const sloped = Math.abs(dz) >= EPS
      const vertical = Math.abs(e[0] - a[0]) < EPS && Math.abs(e[1] - a[1]) < EPS
      // the heights in bands of one section (its radius, the part of the piece it reaches)
      const band = (kwA: number, kwB: number, r: number, P: Vec3, Q: Vec3) => {
        const reach = r + EPS
        const ps = P[fs]!
        const pc = P[fc]!
        const qs = Q[fs]!
        const qc = Q[fc]!
        const ds = qs - ps
        const dc = qc - pc
        const L2 = ds * ds + dc * dc
        const L = Math.sqrt(L2)
        const cl = Math.min(pc, qc) - reach
        const ch = Math.max(pc, qc) + reach
        const kcA = Math.max(kc0, spanLo(fc, cl, ch))
        const kcB = Math.min(kc1, spanHi(fc, cl, ch, nc))
        for (let kc = kcA; kc <= kcB; kc++) {
          below(W, kwA, kwB, top[kc - t0]!)
          if (runA > runB) continue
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
          carve(kc, lo, hi)
        }
      }
      let bandA = -1
      let bandR = 0
      for (let kw = kw0; kw <= kw1 + 1; kw++) {
        // the section at kw (none: r < 0), and whether it is the band's
        let r = -1
        let P: Vec3 = a
        let Q: Vec3 = e
        let clipped = false
        if (kw <= kw1) {
          const w0 = W[kw]!
          if (vertical) r = sectionRadius(p, w0 - zLow)
          else if (!sloped) r = sectionRadius(p, w0 - a[2])
          else if (p.flat) {
            if (w0 >= zLow) {
              r = R
              if (w0 < zHigh) {
                // only where the tip is at or below w0
                const t = (w0 - a[2]) / dz
                const at: Vec3 = [a[0] + (e[0] - a[0]) * t, a[1] + (e[1] - a[1]) * t, w0]
                if (dz > 0) Q = at
                else P = at
                clipped = true
              }
            }
          } else r = sectionRadius(p, w0 - zHigh)
          r -= q.shrink
        }
        if (bandA >= 0 && (clipped || !(r >= 0) || r !== bandR)) {
          band(bandA, kw - 1, bandR, a, e)
          bandA = -1
        }
        if (!(r >= 0)) continue
        if (clipped) band(kw, kw, r, P, Q)
        else if (bandA < 0) {
          bandA = kw
          bandR = r
        }
      }
      continue
    }
    // a level arc: the annulus sector between the end rays and the two end discs
    const { cx, cy, z } = q
    const cs = fs === 0 ? cx : cy
    const cc = fs === 0 ? cy : cx
    const e0u = cx + q.r * Math.cos(q.lo)
    const e0v = cy + q.r * Math.sin(q.lo)
    const e1u = cx + q.r * Math.cos(q.hi)
    const e1v = cy + q.r * Math.sin(q.hi)
    const e0s = fs === 0 ? e0u : e0v
    const e0c = fs === 0 ? e0v : e0u
    const e1s = fs === 0 ? e1u : e1v
    const e1c = fs === 0 ? e1v : e1u
    const lx = Math.cos(q.lo)
    const ly = Math.sin(q.lo)
    const hx = Math.cos(q.hi)
    const hy = Math.sin(q.hi)
    // cross(lo, X − C) and cross(X − C, hi) per unit of s and at s = cs (X − C = (s − cs)·e_s + (c0 − cc)·e_c)
    // with e_s, e_c the unit vectors of frame axes fs, fc: cross(d, e_0) = −d_y, cross(d, e_1) = d_x
    const loS = fs === 0 ? -ly : lx
    const loC = fc === 0 ? -ly : lx
    const hiS = -(fs === 0 ? -hy : hx)
    const hiC = -(fc === 0 ? -hy : hx)
    let bu0 = Math.min(e0u, e1u)
    let bu1 = Math.max(e0u, e1u)
    let bv0 = Math.min(e0v, e1v)
    let bv1 = Math.max(e0v, e1v)
    arcExtremes(cx, cy, q.r, q.lo, q.hi - q.lo, (x, y) => {
      bu0 = Math.min(bu0, x)
      bu1 = Math.max(bu1, x)
      bv0 = Math.min(bv0, y)
      bv1 = Math.max(bv1, y)
    })
    const zTop = Math.max(z, wMax)
    const kw0 = spanLo(2, z, zTop)
    const kw1 = spanHi(2, z, zTop, nw)
    const band = (kwA: number, kwB: number, r: number) => {
      const reach = r + EPS
      const cLo = (fc === 0 ? bu0 : bv0) - reach
      const cHi = (fc === 0 ? bu1 : bv1) + reach
      const kcA = spanLo(fc, cLo, cHi)
      const kcB = spanHi(fc, cLo, cHi, nc)
      for (let kc = kcA; kc <= kcB; kc++) {
        below(W, kwA, kwB, top[kc - t0]!)
        if (runA > runB) continue
        const c0 = cAt(kc)
        let n = 0
        let y = c0 - e0c
        if (y * y <= reach * reach) {
          const h = Math.sqrt(reach * reach - y * y)
          arcSpans[n++] = e0s - h
          arcSpans[n++] = e0s + h
        }
        y = c0 - e1c
        if (y * y <= reach * reach) {
          const h = Math.sqrt(reach * reach - y * y)
          arcSpans[n++] = e1s - h
          arcSpans[n++] = e1s + h
        }
        // the annulus [r_arc − reach, r_arc + reach] along the ray
        y = c0 - cc
        const y2 = y * y
        const out = q.r + reach
        if (y2 <= out * out) {
          const ho = Math.sqrt(out * out - y2)
          // the wedge (≤ a half turn): cross(lo, X − C) ≥ 0 and cross(X − C, hi) ≥ 0, linear in s
          let s0 = cs - ho
          let s1 = cs + ho
          // k·(s − cs) + c ≥ 0
          for (let side = 0; side < 2; side++) {
            const k = side === 0 ? loS : hiS
            const c = (side === 0 ? loC : hiC) * y
            if (Math.abs(k) < 1e-15) {
              if (c < 0) s1 = s0
              continue
            }
            const at = cs - c / k
            if (k > 0) s0 = Math.max(s0, at)
            else s1 = Math.min(s1, at)
          }
          if (s1 > s0) {
            const inner = q.r - reach
            if (inner > 0 && y2 < inner * inner) {
              const hin = Math.sqrt(inner * inner - y2)
              arcSpans[n++] = s0
              arcSpans[n++] = Math.min(s1, cs - hin)
              arcSpans[n++] = Math.max(s0, cs + hin)
              arcSpans[n++] = s1
            } else {
              arcSpans[n++] = s0
              arcSpans[n++] = s1
            }
          }
        }
        // as one where they overlap (the union of cuts that meet removes what they do)
        n = mergeSpans(arcSpans, n)
        for (let m = 0; m < n; m += 2) carve(kc, arcSpans[m]!, arcSpans[m + 1]!)
      }
    }
    let bandA = -1
    let bandR = 0
    for (let kw = kw0; kw <= kw1 + 1; kw++) {
      const r = kw <= kw1 ? sectionRadius(p, W[kw]! - z) : -1
      if (bandA >= 0 && r !== bandR) {
        band(bandA, kw - 1, bandR)
        bandA = -1
      }
      if (r >= 0 && bandA < 0) {
        bandA = kw
        bandR = r
      }
    }
  }
}
