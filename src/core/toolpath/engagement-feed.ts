/**
 * Feed by engagement (hardening DF165): every cutting move of a rated pass feeds at
 * `k = sin φr / sin φ` of its pass's feed, φ the radial engagement measured on the known material
 * (the stock's footprint swept by the operation's own fed moves, a superset of the truth), φr the
 * engagement the pass's feed was rated at. Lighter stretches feed faster (at most ×1.5 and the
 * machine's X/Y max feed), heavier ones of a lightly rated pass slower; a slot keeps its feed.
 * Doc: docs/architecture/feeds-speeds.md#feed-by-engagement-hardening-df165
 *
 * Pure, headless.
 */
import type { StockGeometry } from '../geometry/model'
import type { ArcMove, LineMove, Move, Pass, ToolpathTool, Vec2, Vec3 } from './model'
import { arcSweep } from './stats'
import { engagementFeedFlag } from '../plan/flags'

/** A feed is raised at most this much (AC3's `FEED_RAISE_MAX`). */
export const FEED_RAISE_MAX = 1.5
/** Margin (degrees) on the measured engagement before a raise (AC3's `MOVE_GUARD_DEG`). */
export const MOVE_GUARD_DEG = 4
/** Cell size per tool diameter, and its bounds (mm). */
const CELL_PER_D = 1 / 30
const CELL_MIN = 0.03
const CELL_MAX = 0.25
/** Coarser than D / this: the grid cannot see the engagement; the operation is left alone. */
const CELL_COARSEST_PER_D = 1 / 12
/** At most this many cells in the grid. */
export const GRID_CELLS_MAX = 4_000_000
/** Material counts above the cut's Z by more than this (mm). */
const Z_TOL = 0.005
/** A raise only on passes rated at this engagement or more (degrees). */
export const RAISE_FROM_DEG = 45
/** A slowdown factor above this counts as 1 (DF241's dead band). */
const SLOW_DEAD_BAND = 0.95
/** Factors are rounded down to this step (AC3's). */
const FACTOR_STEP = 0.05

const RAD = Math.PI / 180
/** cos and sin of 0…90° in 1° steps (the probe's angles). */
const COS = Array.from({ length: 91 }, (_, a) => Math.cos(a * RAD))
const SIN = Array.from({ length: 91 }, (_, a) => Math.sin(a * RAD))

/** How one pass's cutting moves are scaled: its rated engagement (degrees). */
export interface PassRating {
  readonly rated: number
}

export interface EngagementFeedOptions {
  readonly tool: ToolpathTool
  /** The stock in the face frame ([0, length] × [0, width], top at Z 0); absent: material everywhere. */
  readonly stock?: StockGeometry
  /** The machine's X/Y feed limit (mm/min): no raised feed above it. */
  readonly maxFeed?: number
  /**
   * Tiling: the toolpath is cut to this range of the tool centre afterwards (`clipRange`, in this
   * frame), so it removes nothing from beyond it.
   */
  readonly within?: AxisRange
}

/** A range of the tool centre along one axis (0 = X, 1 = Y). */
export interface AxisRange {
  readonly axis: 0 | 1
  readonly lo: number
  readonly hi: number
}

/** The part of segment a–b inside `r`; undefined: none. */
function inRange(a: Vec2, b: Vec2, r: AxisRange | undefined): readonly [Vec2, Vec2] | undefined {
  if (r === undefined) return [a, b]
  const d = b[r.axis] - a[r.axis]
  if (Math.abs(d) < 1e-12) return a[r.axis] >= r.lo && a[r.axis] <= r.hi ? [a, b] : undefined
  const s = (r.lo - a[r.axis]) / d
  const t = (r.hi - a[r.axis]) / d
  const t0 = Math.max(0, Math.min(s, t))
  const t1 = Math.min(1, Math.max(s, t))
  if (!(t0 <= t1)) return undefined
  const at = (u: number): Vec2 => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]
  return [t0 === 0 ? a : at(t0), t1 === 1 ? b : at(t1)]
}

/** Whether the rule can apply to this tool: flat and bull-nose end mills. */
export function engagementFeedTool(tool: Pick<ToolpathTool, 'type'>): boolean {
  return tool.type === 'flatEndMill' || tool.type === 'bullNoseEndMill'
}

/** The operation kinds the rule covers (their offset clearing, rings, rows and contours). */
const KINDS: ReadonlySet<string> = new Set(['facing', 'pocket', 'profile'])

/**
 * Whether feed by engagement applies to a plan operation's cutting pass: facing, pockets and
 * profiles cleared by offset (not adaptive), a flat or bull-nose end mill, the feed rate from the
 * calculator or a preset and not locked. Shared by the request (host) and the Feeds tab.
 */
export function engagementFeedApplies(o: {
  readonly kind: string
  readonly clearing?: string | undefined
  readonly toolType: string | undefined
  readonly feedSource: string | undefined
  readonly locked: boolean
}): boolean {
  return (
    engagementFeedFlag.on &&
    KINDS.has(o.kind) &&
    o.clearing !== 'adaptive' &&
    o.toolType !== undefined &&
    engagementFeedTool({ type: o.toolType as ToolpathTool['type'] }) &&
    (o.feedSource === 'calculator' || o.feedSource === 'preset') &&
    !o.locked
  )
}

/** The engagement angle (degrees) of a radial engagement `ae` on a tool of diameter `d`. */
export function engagementDeg(ae: number, d: number): number {
  if (!(d > 0) || ae >= d / 2) return 90
  if (!(ae > 0)) return 0
  return Math.acos(1 - (2 * ae) / d) / RAD
}

/**
 * The feed factor of a stretch with engagement bounds `hi` (for a raise) and `lo` (for a
 * slowdown) on a pass rated at `rated` (degrees): the rule's bounds, rounded down to 0.05.
 */
export function engagementFactor(hi: number, lo: number, rated: number): number {
  const sin = (d: number) => Math.sin(Math.min(90, Math.max(0, d)) * RAD)
  const sr = sin(rated)
  let k = 1
  if (rated >= RAISE_FROM_DEG && hi + MOVE_GUARD_DEG < rated) {
    const at = sin(hi + MOVE_GUARD_DEG)
    k = at > 0 ? Math.min(FEED_RAISE_MAX, sr / at) : FEED_RAISE_MAX
  } else if (lo > rated + 0.5) {
    const s = sr / sin(lo)
    k = s > SLOW_DEAD_BAND ? 1 : s
  }
  const stepped = Math.floor(k / FACTOR_STEP + 1e-9) * FACTOR_STEP
  return Math.max(FACTOR_STEP, Number(stepped.toFixed(6)))
}

/** The material grid: per cell the lowest Z cut there (+∞ uncut stock, −∞ no material). */
class Grid {
  readonly h: Float32Array
  constructor(
    readonly x0: number,
    readonly y0: number,
    readonly c: number,
    readonly nx: number,
    readonly ny: number,
    stock: StockGeometry | undefined,
  ) {
    this.h = new Float32Array(nx * ny)
    for (let j = 0; j < ny; j++) {
      const y = y0 + (j + 0.5) * c
      for (let i = 0; i < nx; i++) {
        const x = x0 + (i + 0.5) * c
        const inside =
          stock === undefined || (x >= 0 && x <= stock.length && y >= 0 && y <= stock.width)
        this.h[j * nx + i] = inside ? Infinity : -Infinity
      }
    }
  }

  /** Material above `z` at (x, y); outside the grid: none. */
  material(x: number, y: number, z: number): boolean {
    const i = Math.floor((x - this.x0) / this.c)
    const j = Math.floor((y - this.y0) / this.c)
    if (i < 0 || j < 0 || i >= this.nx || j >= this.ny) return false
    return this.h[j * this.nx + i]! > z + Z_TOL
  }

  /**
   * Cut to `z` every cell whose centre lies within `r` of the segment a–b: per row, the capsule's
   * span (the two end discs' and the band's, a convex shape's one interval).
   */
  capsule(a: Vec2, b: Vec2, r: number, z: number): void {
    if (!(r > 0)) return
    const { c, x0, y0, nx, ny } = this
    const j0 = Math.max(0, Math.ceil((Math.min(a[1], b[1]) - r - y0) / c - 0.5))
    const j1 = Math.min(ny - 1, Math.floor((Math.max(a[1], b[1]) + r - y0) / c - 0.5))
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const L = Math.hypot(dx, dy)
    const ux = L > 0 ? dx / L : 1
    const uy = L > 0 ? dy / L : 0
    const r2 = r * r
    const zf = Math.fround(z)
    for (let j = j0; j <= j1; j++) {
      const y = y0 + (j + 0.5) * c
      let lo = Infinity
      let hi = -Infinity
      // the end discs
      for (const p of [a, b]) {
        const e = y - p[1]
        if (e * e <= r2) {
          const w = Math.sqrt(r2 - e * e)
          lo = Math.min(lo, p[0] - w)
          hi = Math.max(hi, p[0] + w)
        }
      }
      // the band: 0 ≤ (q − a)·u ≤ L and |(q − a)×u| ≤ r, both linear in x
      if (L > 0) {
        let bl = -Infinity
        let bh = Infinity
        const ey = y - a[1]
        // t(x) = (x − ax)·ux + ey·uy ∈ [0, L]
        if (Math.abs(ux) > 1e-12) {
          const t0 = (0 - ey * uy) / ux + a[0]
          const t1 = (L - ey * uy) / ux + a[0]
          bl = Math.max(bl, Math.min(t0, t1))
          bh = Math.min(bh, Math.max(t0, t1))
        } else if (ey * uy < 0 || ey * uy > L) bh = -Infinity
        // s(x) = (x − ax)·uy − ey·ux ∈ [−r, r]
        if (Math.abs(uy) > 1e-12) {
          const s0 = (-r + ey * ux) / uy + a[0]
          const s1 = (r + ey * ux) / uy + a[0]
          bl = Math.max(bl, Math.min(s0, s1))
          bh = Math.min(bh, Math.max(s0, s1))
        } else if (Math.abs(ey * ux) > r) bh = -Infinity
        if (bl <= bh) {
          lo = Math.min(lo, bl)
          hi = Math.max(hi, bh)
        }
      }
      if (!(lo <= hi)) continue
      const i0 = Math.max(0, Math.ceil((lo - x0) / c - 0.5))
      const i1 = Math.min(nx - 1, Math.floor((hi - x0) / c - 0.5))
      const row = j * nx
      for (let i = i0; i <= i1; i++) if (this.h[row + i]! > zf) this.h[row + i] = zf
    }
  }
}

/** A fed move's XY path: a point at arclength fraction u, its tangent, and its length. */
interface Path {
  readonly length: number
  /** The arc's radius; 0 for a line. */
  readonly radius: number
  point(u: number): Vec2
  /** The unit direction of travel at u. */
  dir(u: number): Vec2
  /** The sub-move from u0 to u1, as a move of the same kind (`to` at u1, Z constant). */
  slice(u1: number, z: number, feed: number): Move
}

function pathOf(from: Vec3, m: LineMove | ArcMove): Path {
  if (m.kind === 'line') {
    const dx = m.to[0] - from[0]
    const dy = m.to[1] - from[1]
    const len = Math.hypot(dx, dy)
    const d: Vec2 = len > 0 ? [dx / len, dy / len] : [1, 0]
    return {
      length: len,
      radius: 0,
      point: (u) => [from[0] + dx * u, from[1] + dy * u],
      dir: () => d,
      slice: (u1, z, feed) => ({ ...m, to: [from[0] + dx * u1, from[1] + dy * u1, z], feed }),
    }
  }
  const r = Math.hypot(from[0] - m.center[0], from[1] - m.center[1])
  const a0 = Math.atan2(from[1] - m.center[1], from[0] - m.center[0])
  const sweep = arcSweep(from, m)
  const at = (u: number): Vec2 => [
    m.center[0] + r * Math.cos(a0 + sweep * u),
    m.center[1] + r * Math.sin(a0 + sweep * u),
  ]
  const s = sweep < 0 ? -1 : 1
  return {
    length: r * Math.abs(sweep),
    radius: r,
    point: at,
    dir: (u) => {
      const a = a0 + sweep * u
      return [-Math.sin(a) * s, Math.cos(a) * s]
    },
    slice: (u1, z, feed) => {
      const p = u1 >= 1 ? ([m.to[0], m.to[1]] as Vec2) : at(u1)
      return { ...m, to: [p[0], p[1], z], feed }
    },
  }
}

/**
 * The toolpath's passes with every rated pass's cutting moves scaled by their measured engagement
 * (`ratings[i]` for `passes[i]`; undefined: its moves only cut the material). Passes come back
 * unchanged when no pass is rated, the tool is not an end mill, or the grid would be too coarse.
 */
export function engagementFeeds(
  passes: readonly Pass[],
  ratings: readonly (PassRating | undefined)[],
  o: EngagementFeedOptions,
): Pass[] {
  if (!engagementFeedTool(o.tool) || !ratings.some((r) => r !== undefined)) return [...passes]
  const D = o.tool.diameter
  const R = D / 2
  if (!(R > 0)) return [...passes]
  // the moves' box, grown by the tool and the probe
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of passes)
    for (const m of p.moves) {
      const q = m.kind === 'drill' ? m.at : m.to
      if (q[0] < minX) minX = q[0]
      if (q[0] > maxX) maxX = q[0]
      if (q[1] < minY) minY = q[1]
      if (q[1] > maxY) maxY = q[1]
      if (m.kind === 'arc') {
        const rr = Math.hypot(q[0] - m.center[0], q[1] - m.center[1])
        minX = Math.min(minX, m.center[0] - rr)
        maxX = Math.max(maxX, m.center[0] + rr)
        minY = Math.min(minY, m.center[1] - rr)
        maxY = Math.max(maxY, m.center[1] + rr)
      }
    }
  if (!Number.isFinite(minX)) return [...passes]
  let c = Math.min(CELL_MAX, Math.max(CELL_MIN, D * CELL_PER_D))
  const pad = R + 4 * CELL_MAX
  const w = maxX - minX + 2 * pad
  const hgt = maxY - minY + 2 * pad
  c = Math.max(c, Math.sqrt((w * hgt) / GRID_CELLS_MAX))
  if (c > D * CELL_COARSEST_PER_D) return [...passes]
  const nx = Math.ceil(w / c)
  const ny = Math.ceil(hgt / c)
  const grid = new Grid(minX - pad, minY - pad, c, nx, ny, o.stock)
  const probe = R + c
  const step = 3 * c
  const minPiece = Math.max(1, R)

  const cut = (a: Vec2, b: Vec2, r: number, z: number) => {
    const part = inRange(a, b, o.within)
    if (part !== undefined) grid.capsule(part[0], part[1], r, z)
  }
  /** Stamp the stretch u0–u1 of a path at z (arcs in chords of sagitta ≤ c/2). */
  const stamp = (path: Path, m: LineMove | ArcMove, u0: number, u1: number, z: number) => {
    if (m.kind === 'line') {
      cut(path.point(u0), path.point(u1), R, z)
      return
    }
    const r = path.radius
    const len = path.length * (u1 - u0)
    // chord angle with sagitta r(1 − cos(δ/2)) ≤ c/2
    const maxDelta = r > c / 2 ? 2 * Math.acos(1 - c / 2 / r) : Math.PI
    const n = Math.max(1, Math.ceil(len / Math.max(r * maxDelta, 1e-9)))
    for (let k = 0; k < n; k++) {
      const ua = u0 + ((u1 - u0) * k) / n
      const ub = u0 + ((u1 - u0) * (k + 1)) / n
      const delta = r > 0 ? (path.length * (ub - ua)) / r : 0
      const sag = r * (1 - Math.cos(delta / 2))
      cut(path.point(ua), path.point(ub), R - sag, z)
    }
  }
  /** The engagement bounds (degrees) at point p heading d at level z: [hi, lo]. */
  const measure = (p: Vec2, d: Vec2, z: number): [number, number] => {
    for (let a = 0; a <= 90; a++) {
      const cs = COS[a]!
      for (let k = a === 0 ? 1 : 0; k < 2; k++) {
        const sn = k === 0 ? -SIN[a]! : SIN[a]!
        // d rotated by ±a
        const ux = d[0] * cs - d[1] * sn
        const uy = d[0] * sn + d[1] * cs
        if (!grid.material(p[0] + probe * ux, p[1] + probe * uy, z)) continue
        if (a === 0) return [90, 90]
        // the wall's lateral distance; one cell and one probe step of error each way
        const wHi = probe * SIN[a - 1]! - c
        const wLo = probe * SIN[a]! + c
        const phi = (w: number) => (w <= 0 ? 90 : w >= R ? 0 : 90 - Math.asin(w / R) / RAD)
        return [phi(wHi), phi(wLo)]
      }
    }
    return [0, 0]
  }

  const out: Pass[] = []
  let pos: Vec3 | undefined
  for (const [pi, pass] of passes.entries()) {
    const rating = ratings[pi]
    const moves: Move[] = []
    let changed = false
    for (const m of pass.moves) {
      const from = pos
      if (m.kind === 'rapid') {
        pos = m.to
        moves.push(m)
        continue
      }
      if (m.kind === 'drill') {
        pos = [m.at[0], m.at[1], m.retract]
        moves.push(m)
        continue
      }
      pos = m.to
      if (from === undefined || m.kind === 'dwell') {
        moves.push(m)
        continue
      }
      const path = pathOf(from, m)
      const flat = Math.abs(from[2] - m.to[2]) <= 1e-9
      const zTop = Math.max(from[2], m.to[2])
      const scaled = rating !== undefined && m.role === 'cut' && flat && m.engagement === undefined
      if (!scaled || !(path.length > 1e-6)) {
        // only cuts the material (at its highest Z: never more than it removes)
        stamp(path, m, 0, 1, zTop)
        moves.push(m)
        continue
      }
      // stations along the move, all read before the move is stamped: a straight move's earlier
      // positions never cut the half circle ahead; on an arc they may, so the material read is
      // then more than the real one (a raise is never more than it allows)
      const z = m.to[2]
      const ns = Math.max(1, Math.ceil(path.length / step))
      const us: number[] = []
      const hi: number[] = []
      const lo: number[] = []
      for (let k = 0; k <= ns; k++) {
        const u = k / ns
        const [h, l] = measure(path.point(u), path.dir(u), z)
        us.push(u)
        hi.push(h)
        lo.push(l)
      }
      stamp(path, m, 0, 1, z)
      // a factor per stretch between stations (the larger engagement of its ends)
      const pieces: { u0: number; u1: number; k: number }[] = []
      for (let i = 0; i + 1 < us.length; i++) {
        const k = engagementFactor(
          Math.max(hi[i]!, hi[i + 1]!),
          Math.max(lo[i]!, lo[i + 1]!),
          rating.rated,
        )
        const last = pieces.at(-1)
        if (last !== undefined && last.k === k) last.u1 = us[i + 1]!
        else pieces.push({ u0: us[i]!, u1: us[i + 1]!, k })
      }
      mergeShort(pieces, minPiece / path.length)
      if (pieces.length === 1 && pieces[0]!.k === 1) {
        moves.push(m)
        continue
      }
      changed = true
      const cap = Math.max(m.feed, o.maxFeed ?? Infinity)
      for (const [i, p] of pieces.entries()) {
        const feed = p.k === 1 ? m.feed : Math.min(m.feed * p.k, p.k > 1 ? cap : m.feed)
        moves.push(i === pieces.length - 1 ? { ...m, feed } : path.slice(p.u1, z, feed))
      }
    }
    out.push(changed ? { ...pass, moves } : pass)
  }
  return out
}

/**
 * No piece shorter than `min` (a fraction of the move) unless the move is one piece: a short
 * piece no slower than a neighbour joins its slowest such neighbour (at that factor); a short piece
 * slower than both grows to `min` into its neighbours, keeping its factor (a heavier stretch is
 * never fed faster). Neighbours of equal factor join.
 */
export function mergeShort(pieces: { u0: number; u1: number; k: number }[], min: number): void {
  const join = () => {
    for (let i = pieces.length - 1; i > 0; i--)
      if (pieces[i]!.k === pieces[i - 1]!.k) {
        pieces[i - 1]!.u1 = pieces[i]!.u1
        pieces.splice(i, 1)
      }
  }
  join()
  for (let guard = 0; guard < 10_000; guard++) {
    if (pieces.length <= 1) return
    let at = -1
    let shortest = Infinity
    pieces.forEach((p, i) => {
      const l = p.u1 - p.u0
      if (l < min - 1e-12 && l < shortest) {
        shortest = l
        at = i
      }
    })
    if (at < 0) return
    const p = pieces[at]!
    const prev = pieces[at - 1]
    const next = pieces[at + 1]
    const lower = [prev, next].filter(
      (q): q is { u0: number; u1: number; k: number } => q !== undefined && q.k <= p.k,
    )
    if (lower.length > 0) {
      // into the slowest neighbour no faster than it
      const q = lower.reduce((a, b) => (b.k < a.k ? b : a))
      q.u0 = Math.min(q.u0, p.u0)
      q.u1 = Math.max(q.u1, p.u1)
      pieces.splice(at, 1)
    } else {
      // slower than both: grow into them, half each way where they have room
      const need = min - (p.u1 - p.u0)
      const roomL = prev === undefined ? 0 : prev.u1 - prev.u0
      const roomR = next === undefined ? 0 : next.u1 - next.u0
      let l = Math.min(roomL, need / 2)
      let r = Math.min(roomR, need - l)
      l = Math.min(roomL, need - r)
      r = Math.min(roomR, need - l)
      p.u0 -= l
      p.u1 += r
      if (prev !== undefined) prev.u1 = p.u0
      if (next !== undefined) next.u0 = p.u1
      for (let i = pieces.length - 1; i >= 0; i--)
        if (pieces[i]!.u1 - pieces[i]!.u0 <= 1e-12) pieces.splice(i, 1)
    }
    join()
  }
}
