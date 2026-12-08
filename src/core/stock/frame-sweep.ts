/**
 * The truth in any frame (stock model SM-10a): a sweep from a setup frame that is not a stock
 * face (a tilted setup) and the reads along any direction.
 *
 * The sweep resamples: the moves are cut into a `CutGrid` in the setup frame (the one kernel:
 * every tool, arc, helix and drill cycle) over their footprint; then each ray of every family
 * whose track crosses that footprint is walked through the grid's columns (cell by cell) and loses,
 * per column, the span where it lies above the column's surface (w ≥ h, linear along the ray).
 * Floors parallel to the frame stay exact along a ray; walls of the frame stand within half a
 * cell across. No booleans: a removal is an interval subtraction.
 *
 * The reads walk a line through one family's columns (a ray stands for its cell's square column):
 * `walkMaterial` collects the material spans, `firstMaterial` stops at the first.
 * Doc: docs/architecture/stock-model.md#the-stock-truth-in-any-frame-sm-10a
 *
 * Pure, headless.
 */
import type { Vec3 } from '../geometry/model'
import type { Move } from '../toolpath/model'
import { CutGrid, cutGridSize } from '../toolpath/simulate'
import type { ToolProfile } from '../toolpath/tool-profile'
import { CROSS_AXES } from './cross-sweep'
import { fromFrame, stockInFrame, toFrame } from './frames'
import type { HeightField, Interval, RayAxis, SetupFrame, StockBox } from './query'

const AXIS_INDEX: Readonly<Record<RayAxis, number>> = { x: 0, y: 1, z: 2 }

/** A family the sweep carves: its rays over (p, q) = `CROSS_AXES[axis]`, `size` along the axis. */
export interface FrameTarget {
  readonly axis: RayAxis
  readonly nu: number
  readonly nv: number
  /** The family's extent along its axis (mm). */
  readonly size: number
  /** Removes `[lo, hi]` (stock coordinate along the axis) from ray k = j · nu + i. */
  removeAt(k: number, lo: number, hi: number): void
}

/** A family the reads walk: its rays' intervals (stock coordinate along the axis). */
export interface FrameSource {
  readonly axis: RayAxis
  readonly nu: number
  readonly nv: number
  intervals(i: number, j: number): readonly Interval[]
}

/** What frame sweeps did (for the perf report and tests). */
export interface FrameSweepStats {
  /** Cells of the frame grids transferred. */
  cells: number
  /** Rays walked (their track crossed a cut footprint). */
  rays: number
  /** Spans subtracted. */
  spans: number
}

/** Cells per side of a block of the frame grid (its lowest and highest surface skip the walk). */
const BLOCK = 8
/** Levels of blocks above the cells (8 and 64 cells a side). */
const LEVELS = 2

/**
 * A setup frame's grid over the stock's footprint (SM-10a): moves are cut into it (`cut`, the one
 * kernel) and the cells cut since the last transfer are carried into the families (`flush`).
 * Its heights start above the stock's highest w (nothing removed). A transfer is idempotent: cells
 * cut before lose nothing more.
 */
export class FrameGrid {
  readonly grid: CutGrid
  /** Above the stock's highest w: a cell at it was never cut. */
  readonly wTop: number
  /** The stock's highest w. */
  readonly wMax: number
  /** The pyramid: the cells, blocks of 8, blocks of 64. */
  readonly levels: Level[]
  private dirty = false

  constructor(
    readonly frame: SetupFrame,
    readonly stock: StockBox,
    readonly cell: number,
  ) {
    const fs = stockInFrame(frame, stock)
    this.wMax = fs.hi[2]
    this.wTop = fs.hi[2] + cell
    const len = fs.hi[0] - fs.lo[0]
    const wid = fs.hi[1] - fs.lo[1]
    const [nu, nv] = cutGridSize(len, wid, cell)
    this.grid = new CutGrid(len, wid, cell, {
      h: new Float64Array(nu * nv).fill(this.wTop),
      origin: [fs.lo[0], fs.lo[1]],
    })
    this.levels = [{ n: nu, m: nv, size: cell, min: this.grid.h, max: this.grid.h }]
    for (let k = 1; k <= LEVELS; k++) {
      const below = this.levels[k - 1]!
      const n = Math.ceil(below.n / BLOCK)
      const m = Math.ceil(below.m / BLOCK)
      this.levels.push({
        n,
        m,
        size: below.size * BLOCK,
        min: new Float64Array(n * m).fill(this.wTop),
        max: new Float64Array(n * m).fill(this.wTop),
      })
    }
    this.grid.resetStats()
  }

  /** Cuts feed moves (frame coordinates) into the grid; returns the tip's end. */
  cut(profile: ToolProfile, from: Vec3 | undefined, moves: readonly Move[]): Vec3 | undefined {
    const end = this.grid.cut(profile, from, moves)
    if (this.grid.stats.i1 >= this.grid.stats.i0) this.dirty = true
    return end
  }

  /** Something was cut since the last transfer. */
  get pending(): boolean {
    return this.dirty
  }

  /** Carries the cells cut since the last transfer into `targets`. */
  flush(targets: readonly FrameTarget[], stats?: FrameSweepStats): void {
    if (!this.dirty) return
    this.dirty = false
    const g = this.grid
    const { i0, i1, j0, j1 } = g.stats
    g.resetStats()
    const c = this.cell
    const nu = g.nu
    const nv = g.nv
    const h = g.h
    // the blocks the cut reached, level by level: their lowest and highest surface again
    let r = [i0, i1, j0, j1]
    for (let k = 1; k <= LEVELS; k++) {
      const below = this.levels[k - 1]!
      const L = this.levels[k]!
      r = r.map((x) => Math.floor(x / BLOCK))
      for (let bj = r[2]!; bj <= r[3]!; bj++)
        for (let bi = r[0]!; bi <= r[1]!; bi++) {
          let lo = Infinity
          let hi = -Infinity
          for (let j = bj * BLOCK; j < Math.min(below.m, (bj + 1) * BLOCK); j++)
            for (let i = bi * BLOCK; i < Math.min(below.n, (bi + 1) * BLOCK); i++) {
              const q = j * below.n + i
              if (below.min[q]! < lo) lo = below.min[q]!
              if (below.max[q]! > hi) hi = below.max[q]!
            }
          L.min[bj * L.n + bi] = lo
          L.max[bj * L.n + bi] = hi
        }
    }
    const L1 = this.levels[1]!
    const bi0 = Math.floor(i0 / BLOCK)
    const bi1 = Math.floor(i1 / BLOCK)
    const bj0 = Math.floor(j0 / BLOCK)
    const bj1 = Math.floor(j1 / BLOCK)
    let hMin = Infinity
    for (let bj = bj0; bj <= bj1; bj++)
      for (let bi = bi0; bi <= bi1; bi++) hMin = Math.min(hMin, L1.min[bj * L1.n + bi]!)
    if (stats !== undefined) stats.cells += (i1 - i0 + 1) * (j1 - j0 + 1)
    if (!(hMin < this.wMax)) return
    // the dirty box (whole blocks) and the region a removal there can reach, in the stock frame
    const u0 = g.ou + bi0 * BLOCK * c
    const u1 = g.ou + Math.min(nu, (bi1 + 1) * BLOCK) * c
    const v0 = g.ov + bj0 * BLOCK * c
    const v1 = g.ov + Math.min(nv, (bj1 + 1) * BLOCK) * c
    const frame = this.frame
    const corners: Vec3[] = []
    for (const u of [u0, u1])
      for (const v of [v0, v1])
        for (const w of [hMin, this.wMax]) corners.push(fromFrame(frame, [u, v, w]))
    const walk: Walk = {
      h,
      nu,
      nv,
      ou: g.ou,
      ov: g.ov,
      c,
      u0,
      u1,
      v0,
      v1,
      hMin,
      wTop: this.wTop,
      levels: this.levels,
    }
    for (const t of targets) {
      const a = AXIS_INDEX[t.axis]
      const [p, q] = CROSS_AXES[t.axis]
      let pLo = Infinity
      let pHi = -Infinity
      let qLo = Infinity
      let qHi = -Infinity
      for (const k of corners) {
        pLo = Math.min(pLo, k[p]!)
        pHi = Math.max(pHi, k[p]!)
        qLo = Math.min(qLo, k[q]!)
        qHi = Math.max(qHi, k[q]!)
      }
      const ri0 = Math.max(0, Math.floor(pLo / c - 0.5))
      const ri1 = Math.min(t.nu - 1, Math.ceil(pHi / c - 0.5))
      const rj0 = Math.max(0, Math.floor(qLo / c - 0.5))
      const rj1 = Math.min(t.nv - 1, Math.ceil(qHi / c - 0.5))
      // along the ray: u, v, w change by the frame axes' components on the family's axis
      const du = frame.u[a]!
      const dv = frame.v[a]!
      const dw = frame.n[a]!
      const P: [number, number, number] = [0, 0, 0]
      for (let j = rj0; j <= rj1; j++)
        for (let i = ri0; i <= ri1; i++) {
          P[a] = 0
          P[p] = (i + 0.5) * c
          P[q] = (j + 0.5) * c
          const spans = walkRay(walk, toFrame(frame, P), du, dv, dw, t.size)
          if (spans === 0) continue
          if (stats !== undefined) stats.rays++
          const k = j * t.nu + i
          for (let s = 0; s < spans; s++) {
            t.removeAt(k, SPANS[2 * s]!, SPANS[2 * s + 1]!)
            if (stats !== undefined) stats.spans++
          }
        }
    }
  }
}

/**
 * Sweeps `moves` of a tool of `profile` in `frame` (a rigid frame; the moves are ordinary 3-axis
 * moves there) into the `targets` at once, resampled through a frame grid at `cell` (a
 * `FrameGrid` cut and flushed). Returns the tip's end.
 */
export function sweepInFrame(
  targets: readonly FrameTarget[],
  stock: StockBox,
  cell: number,
  frame: SetupFrame,
  profile: ToolProfile,
  from: Vec3 | undefined,
  moves: readonly Move[],
  stats?: FrameSweepStats,
): Vec3 | undefined {
  const g = new FrameGrid(frame, stock, cell)
  const end = g.cut(profile, from, moves)
  g.flush(targets, stats)
  return end
}

/** Scratch for one ray's removed spans (pairs of t). */
let SPANS = new Float64Array(64)

function pushSpan(n: number, s: number, e: number): number {
  if (n > 0 && s <= SPANS[2 * n - 1]! + 1e-9) {
    if (e > SPANS[2 * n - 1]!) SPANS[2 * n - 1] = e
    return n
  }
  if (2 * n + 2 > SPANS.length) {
    const more = new Float64Array(SPANS.length * 2)
    more.set(SPANS)
    SPANS = more
  }
  SPANS[2 * n] = s
  SPANS[2 * n + 1] = e
  return n + 1
}

/** The grid a ray is walked through: heights, blocks and the box cut since the last transfer. */
interface Walk {
  readonly h: Float64Array | Float32Array
  readonly nu: number
  readonly nv: number
  readonly ou: number
  readonly ov: number
  readonly c: number
  readonly u0: number
  readonly u1: number
  readonly v0: number
  readonly v1: number
  readonly hMin: number
  readonly wTop: number
  /** Level 0 the cells, then blocks of `BLOCK` units of the level below. */
  readonly levels: readonly Level[]
}

/** One level of the frame grid's pyramid: per unit its lowest and highest surface. */
interface Level {
  /** Units along u and v. */
  readonly n: number
  readonly m: number
  /** A unit's side (mm). */
  readonly size: number
  readonly min: Float64Array | Float32Array
  readonly max: Float64Array | Float32Array
}

/**
 * The spans of one ray (t ∈ [0, size], frame point f + t·(du, dv, dw)) above the grid's surface
 * inside the walk's box, joined, in `SPANS`; returns their count. Blocks (of 8 and 64 cells a
 * side) wholly above the ray are skipped, those wholly below it removed at once; the others are
 * walked a level down.
 */
function walkRay(W: Walk, f: Vec3, du: number, dv: number, dw: number, size: number): number {
  let t0 = 0
  let t1 = size
  // clip to the box in u and v
  for (let a = 0; a < 2; a++) {
    const o = f[a]!
    const d = a === 0 ? du : dv
    const lo = a === 0 ? W.u0 : W.v0
    const hi = a === 0 ? W.u1 : W.v1
    if (d === 0) {
      if (o < lo || o > hi) return 0
      continue
    }
    let x = (lo - o) / d
    let y = (hi - o) / d
    if (x > y) [x, y] = [y, x]
    if (x > t0) t0 = x
    if (y < t1) t1 = y
    if (!(t0 < t1)) return 0
  }
  // where w reaches the lowest surface
  const fw = f[2]
  if (dw === 0) {
    if (fw < W.hMin) return 0
  } else {
    const tw = (W.hMin - fw) / dw
    if (dw > 0 && tw > t0) t0 = tw
    if (dw < 0 && tw < t1) t1 = tw
    if (!(t0 < t1)) return 0
  }
  const top = W.levels.length - 1
  const L = W.levels[top]!
  return walkLevel(W, top, f[0], f[1], fw, du, dv, dw, 0, 0, L.n, L.m, t0, t1, 0)
}

/**
 * The units of level `lvl` (0: cells; k: blocks of BLOCK^k cells a side) from unit (i0, j0), `n` ×
 * `m` of them, along the ray for t in [ta, tb]: their spans, appended to `count`.
 */
function walkLevel(
  W: Walk,
  lvl: number,
  fu: number,
  fv: number,
  fw: number,
  du: number,
  dv: number,
  dw: number,
  i0: number,
  j0: number,
  n: number,
  m: number,
  ta: number,
  tb: number,
  count: number,
): number {
  const L = W.levels[lvl]!
  const S = L.size
  const ou = W.ou + i0 * S
  const ov = W.ov + j0 * S
  const wTop = W.wTop
  let i = Math.min(n - 1, Math.max(0, Math.floor((fu + ta * du - ou) / S)))
  let j = Math.min(m - 1, Math.max(0, Math.floor((fv + ta * dv - ov) / S)))
  const si = du > 0 ? 1 : du < 0 ? -1 : 0
  const sj = dv > 0 ? 1 : dv < 0 ? -1 : 0
  let nextU = si > 0 ? (ou + (i + 1) * S - fu) / du : si < 0 ? (ou + i * S - fu) / du : Infinity
  let nextV = sj > 0 ? (ov + (j + 1) * S - fv) / dv : sj < 0 ? (ov + j * S - fv) / dv : Infinity
  const stepU = si !== 0 ? S / Math.abs(du) : Infinity
  const stepV = sj !== 0 ? S / Math.abs(dv) : Infinity
  let out = count
  let t = ta
  for (;;) {
    const te = Math.min(nextU, nextV, tb)
    if (te > t) {
      const k = (j0 + j) * L.n + i0 + i
      if (lvl === 0) {
        const H = L.min[k]!
        if (H < wTop) {
          // where w = fw + t·dw ≥ H
          let s = t
          let e = te
          if (dw > 0) {
            const x = (H - fw) / dw
            if (x > s) s = x
          } else if (dw < 0) {
            const x = (H - fw) / dw
            if (x < e) e = x
          } else if (fw < H) e = s
          if (e > s) out = pushSpan(out, s, e)
        }
      } else {
        const wa = fw + t * dw
        const wb = fw + te * dw
        const lo = L.min[k]!
        const hi = L.max[k]!
        if ((wa > wb ? wa : wb) < lo) {
          // the block lies wholly above the ray
        } else if ((wa < wb ? wa : wb) >= hi && hi < wTop) out = pushSpan(out, t, te)
        else {
          const D = W.levels[lvl - 1]!
          const ci = (i0 + i) * BLOCK
          const cj = (j0 + j) * BLOCK
          out = walkLevel(
            W,
            lvl - 1,
            fu,
            fv,
            fw,
            du,
            dv,
            dw,
            ci,
            cj,
            Math.min(BLOCK, D.n - ci),
            Math.min(BLOCK, D.m - cj),
            t,
            te,
            out,
          )
        }
      }
    }
    if (te >= tb) return out
    if (nextU <= nextV) {
      i += si
      nextU += stepU
    }
    if (nextV <= te) {
      j += sj
      nextV += stepV
    }
    if (i < 0 || i >= n || j < 0 || j >= m) return out
    t = te
  }
}

/** The family of `sources` most aligned with `dir` (largest |dir · axis|; the first on a tie). */
export function alignedSource<S extends FrameSource>(sources: readonly S[], dir: Vec3): S {
  let best = sources[0]!
  let m = -1
  for (const s of sources) {
    const x = Math.abs(dir[AXIS_INDEX[s.axis]]!)
    if (x > m + 1e-12) {
      m = x
      best = s
    }
  }
  return best
}

/** The line origin + t·dir clipped to the stock box: its t range (undefined: misses it). */
function clipToStock(
  origin: Vec3,
  dir: Vec3,
  sizeOf: (a: number) => number,
): [number, number] | undefined {
  let t0 = -Infinity
  let t1 = Infinity
  for (let a = 0; a < 3; a++) {
    const lo = 0
    const hi = sizeOf(a)
    const d = dir[a]!
    if (d === 0) {
      if (origin[a]! < lo || origin[a]! > hi) return undefined
      continue
    }
    let x = (lo - origin[a]!) / d
    let y = (hi - origin[a]!) / d
    if (x > y) [x, y] = [y, x]
    if (x > t0) t0 = x
    if (y < t1) t1 = y
  }
  return t0 < t1 ? [t0, t1] : undefined
}

/**
 * Walks the line origin + t·dir (stock frame, `dir` unit) through the columns of `src`: calls
 * `visit(t0, t1)` for each material span in increasing t (spans of one column joined with the
 * next where they meet); `visit` returns false to stop.
 */
export function walkMaterial(
  src: FrameSource,
  stock: StockBox,
  cell: number,
  origin: Vec3,
  dir: Vec3,
  visit: (t0: number, t1: number) => boolean,
): void {
  const sizes = [stock.length, stock.width, stock.thickness]
  const range = clipToStock(origin, dir, (a) => sizes[a]!)
  if (range === undefined) return
  const a = AXIS_INDEX[src.axis]
  const [p, q] = CROSS_AXES[src.axis]
  const dp = dir[p]!
  const dq = dir[q]!
  const da = dir[a]!
  const op = origin[p]!
  const oq = origin[q]!
  const oa = origin[a]!
  const nu = src.nu
  const nv = src.nv
  const t1 = range[1]
  let t = range[0]
  let gi = Math.min(nu - 1, Math.max(0, Math.floor((op + t * dp) / cell)))
  let gj = Math.min(nv - 1, Math.max(0, Math.floor((oq + t * dq) / cell)))
  const si = dp > 0 ? 1 : dp < 0 ? -1 : 0
  const sj = dq > 0 ? 1 : dq < 0 ? -1 : 0
  let nextU = si > 0 ? ((gi + 1) * cell - op) / dp : si < 0 ? (gi * cell - op) / dp : Infinity
  let nextV = sj > 0 ? ((gj + 1) * cell - oq) / dq : sj < 0 ? (gj * cell - oq) / dq : Infinity
  const stepU = si !== 0 ? cell / Math.abs(dp) : Infinity
  const stepV = sj !== 0 ? cell / Math.abs(dq) : Infinity
  let open = NaN
  let close = NaN
  const emit = (s: number, e: number): boolean => {
    if (!Number.isNaN(open) && s <= close + 1e-9) {
      if (e > close) close = e
      return true
    }
    if (!Number.isNaN(open) && !visit(open, close)) return false
    open = s
    close = e
    return true
  }
  for (;;) {
    const te = Math.min(nextU, nextV, t1)
    if (te > t) {
      for (const [lo, hi] of src.intervals(gi, gj)) {
        let s: number
        let e: number
        if (da === 0) {
          if (oa < lo || oa > hi) continue
          s = t
          e = te
        } else {
          const x = (lo - oa) / da
          const y = (hi - oa) / da
          s = Math.max(t, Math.min(x, y))
          e = Math.min(te, Math.max(x, y))
        }
        if (e > s && !emit(s, e)) return
      }
    }
    if (te >= t1) break
    if (nextU <= nextV) {
      gi += si
      nextU += stepU
    }
    if (nextV <= te) {
      gj += sj
      nextV += stepV
    }
    if (gi < 0 || gi >= nu || gj < 0 || gj >= nv) break
    t = te
  }
  if (!Number.isNaN(open)) visit(open, close)
}

/** The material spans along any line (distances along unit `dir` from `origin`). */
export function materialOnLine(
  src: FrameSource,
  stock: StockBox,
  cell: number,
  origin: Vec3,
  dir: Vec3,
): Interval[] {
  const out: Interval[] = []
  walkMaterial(src, stock, cell, origin, dir, (s, e) => {
    out.push([s, e])
    return true
  })
  return out
}

/** A family's intervals laid flat (one pass), for walks that read many columns. */
interface Flat {
  readonly axis: RayAxis
  readonly nu: number
  readonly nv: number
  /** Ray k's intervals are data[2·start[k] … 2·start[k + 1]). */
  readonly start: Int32Array
  readonly data: Float32Array
}

function flatten(src: FrameSource): Flat {
  const n = src.nu * src.nv
  const start = new Int32Array(n + 1)
  const parts: (readonly Interval[])[] = new Array(n)
  let total = 0
  for (let j = 0; j < src.nv; j++)
    for (let i = 0; i < src.nu; i++) {
      const k = j * src.nu + i
      const ivs = src.intervals(i, j)
      parts[k] = ivs
      start[k] = total
      total += ivs.length
    }
  start[n] = total
  const data = new Float32Array(2 * total)
  for (let k = 0; k < n; k++) {
    let o = 2 * start[k]!
    for (const [a, b] of parts[k]!) {
      data[o++] = a
      data[o++] = b
    }
  }
  return { axis: src.axis, nu: src.nu, nv: src.nv, start, data }
}

/**
 * The first material along origin + t·dir (unit `dir`) through the columns of `flat`, within
 * [t0, t1] (the line clipped to the stock): its t, or NaN.
 */
function firstHit(
  flat: Flat,
  cell: number,
  origin: Vec3,
  dir: Vec3,
  t0: number,
  t1: number,
): number {
  const a = AXIS_INDEX[flat.axis]
  const [p, q] = CROSS_AXES[flat.axis]
  const dp = dir[p]!
  const dq = dir[q]!
  const da = dir[a]!
  const op = origin[p]!
  const oq = origin[q]!
  const oa = origin[a]!
  const { nu, nv, start, data } = flat
  let gi = Math.min(nu - 1, Math.max(0, Math.floor((op + t0 * dp) / cell)))
  let gj = Math.min(nv - 1, Math.max(0, Math.floor((oq + t0 * dq) / cell)))
  const si = dp > 0 ? 1 : dp < 0 ? -1 : 0
  const sj = dq > 0 ? 1 : dq < 0 ? -1 : 0
  let nextU = si > 0 ? ((gi + 1) * cell - op) / dp : si < 0 ? (gi * cell - op) / dp : Infinity
  let nextV = sj > 0 ? ((gj + 1) * cell - oq) / dq : sj < 0 ? (gj * cell - oq) / dq : Infinity
  const stepU = si !== 0 ? cell / Math.abs(dp) : Infinity
  const stepV = sj !== 0 ? cell / Math.abs(dq) : Infinity
  let t = t0
  for (;;) {
    const te = Math.min(nextU, nextV, t1)
    if (te > t) {
      const k = gj * nu + gi
      let best = Infinity
      for (let x = 2 * start[k]!; x < 2 * start[k + 1]!; x += 2) {
        const lo = data[x]!
        const hi = data[x + 1]!
        let s: number
        let e: number
        if (da === 0) {
          if (oa < lo || oa > hi) continue
          s = t
          e = te
        } else {
          const y = (lo - oa) / da
          const z = (hi - oa) / da
          s = Math.max(t, Math.min(y, z))
          e = Math.min(te, Math.max(y, z))
        }
        if (e > s && s < best) best = s
      }
      if (best < Infinity) return best
    }
    if (te >= t1) return NaN
    if (nextU <= nextV) {
      gi += si
      nextU += stepU
    }
    if (nextV <= te) {
      gj += sj
      nextV += stepV
    }
    if (gi < 0 || gi >= nu || gj < 0 || gj >= nv) return NaN
    t = te
  }
}

/**
 * The height field along any rigid frame's `n` (SM-10a): a grid at `cell` over the stock's
 * footprint in (u, v) (`origin` its corner); per cell the first material met along −n from above
 * the stock, through the columns of `src` (the family most aligned with n); a cell over no
 * material reads the stock's lowest w. `upper`: the highest of each cell and its eight
 * neighbours plus one cell.
 */
export function frameHeightField(
  src: FrameSource,
  stock: StockBox,
  cell: number,
  frame: SetupFrame,
  mode: 'sample' | 'upper',
): HeightField {
  const fs = stockInFrame(frame, stock)
  const ou = fs.lo[0]
  const ov = fs.lo[1]
  const nu = Math.max(1, Math.ceil((fs.hi[0] - ou) / cell - 1e-9))
  const nv = Math.max(1, Math.ceil((fs.hi[1] - ov) / cell - 1e-9))
  const top = fs.hi[2] + cell
  const floor = fs.lo[2]
  const down: Vec3 = [-frame.n[0], -frame.n[1], -frame.n[2]]
  const h = new Float32Array(nu * nv)
  const flat = flatten(src)
  const sizes = [stock.length, stock.width, stock.thickness]
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const o = fromFrame(frame, [ou + (i + 0.5) * cell, ov + (j + 0.5) * cell, top])
      const range = clipToStock(o, down, (a) => sizes[a]!)
      const s = range === undefined ? NaN : firstHit(flat, cell, o, down, range[0], range[1])
      h[j * nu + i] = Number.isNaN(s) ? floor : top - s
    }
  if (mode === 'sample') return { frame, cell, nu, nv, origin: [ou, ov], h, raw: false }
  const up = new Float32Array(nu * nv)
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      let m = -Infinity
      for (let b = Math.max(0, j - 1); b <= Math.min(nv - 1, j + 1); b++)
        for (let a = Math.max(0, i - 1); a <= Math.min(nu - 1, i + 1); a++) {
          const x = h[b * nu + a]!
          if (x > m) m = x
        }
      up[j * nu + i] = m + cell
    }
  return { frame, cell, nu, nv, origin: [ou, ov], h: up, raw: false }
}
