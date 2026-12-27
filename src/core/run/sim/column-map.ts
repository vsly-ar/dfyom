/**
 * The simulated stock's column map (hardening DF227 SM3): per grid cell of the stock footprint a
 * material top and bottom, swept one executed segment at a time with the stock model's Z-dexel
 * kernel (`ZDexel` in stock frames, SM-5: the deviation cut map's exact `CutGrid` per side), from
 * above (top setups) or from below (bottom setups), rapids included; the changed 64 × 64-cell
 * tiles are kept for the view.
 * Doc: docs/modes/run-simulation.md#the-column-map, #the-sweep, #resolution-and-limits
 *
 * Pure and headless. Stock frame: origin at the stock's lower-left-bottom corner, mm; cell (i, j)
 * is centred at ((i + ½)·cell, (j + ½)·cell).
 */
import { ZDexel } from '../../stock/z-dexel'
import {
  type CutGrid,
  cutGridSize,
  SIMULATE_CELL_MIN,
  SIMULATE_CELLS_MAX,
} from '../../toolpath/simulate'
import type { ToolProfile } from '../../toolpath/tool-profile'
import type { Vec3 } from '../../toolpath/model'

/** Cells per tile side: the unit the view updates (docs/modes/run-simulation.md#where-it-runs). */
export const SIM_TILE = 64

/** The quality presets: the cell and the cell budget (SMQ4). Balanced is the default. */
export const SIM_PRESETS = {
  fast: { cell: 0.5, cells: 250_000 },
  balanced: { cell: 0.25, cells: 1_000_000 },
  fine: { cell: 0.1, cells: SIMULATE_CELLS_MAX },
} as const
export type SimPreset = keyof typeof SIM_PRESETS

/** Shortest piece a long move is swept in (mm; `ColumnMap.sweep`). */
const PIECE_MIN = 2

/**
 * A probe's contact tolerance against the column heights (mm, DF227 SM5): above `Float32Array`'s
 * rounding of a height (≈ 1e-5 mm at 150 mm), so a tool resting where it cut still touches.
 */
export const PROBE_EPS = 2e-5

/** The sweep's reach tolerance (`CutGrid`'s, mm): a probe reaches the cells the sweep would cut. */
const REACH_EPS = 1e-9

/** Distance from `v` to the interval [lo, hi] (0 inside). */
const outside = (v: number, lo: number, hi: number) => (v < lo ? lo - v : v > hi ? v - hi : 0)

/** Cell finding bits (`ColumnMap.flags`). */
export const MARK_RAPID = 1
export const MARK_SPINDLE_OFF = 2

/**
 * DF227 SM8: a start state's column heights ("As cut so far"): `top` and `under` per cell, as
 * `ColumnMap.top` / `under` (docs/modes/run-simulation.md#implementation-sm8).
 */
export interface SimStart {
  readonly top: Float32Array<ArrayBuffer>
  readonly under: Float32Array<ArrayBuffer>
}

export interface StockBox {
  readonly length: number
  readonly width: number
  readonly thickness: number
  /** DF1532: the box holds a round bar along X (geometry/stock-shape.ts); absent: it is full. */
  readonly shape?: 'roundBar'
}

/**
 * The cell of a preset for a stock footprint: the larger of the preset's cell and
 * √(footprint / budget), so a big board stays within the budget (and `SIMULATE_CELLS_MAX`).
 */
export function simulationCell(stock: StockBox, preset: SimPreset = 'balanced'): number {
  const p = SIM_PRESETS[preset]
  const budget = Math.min(p.cells, SIMULATE_CELLS_MAX)
  // a whisker over the root, so the rounded-up cell counts stay within the budget
  const byBudget = Math.sqrt((stock.length * stock.width) / budget) * 1.001
  let cell = Math.max(p.cell, SIMULATE_CELL_MIN, byBudget)
  while (Math.ceil(stock.length / cell) * Math.ceil(stock.width / cell) > budget) cell *= 1.01
  return cell
}

/** What one segment's sweep did. */
export interface SweepResult {
  /** Cells material was removed from. */
  readonly removed: number
  /** The deepest removal in one cell (mm). */
  readonly depth: number
  /** The removed volume (mm³). */
  readonly volume: number
  /** The tool's reach (its bounding box) overlapped the footprint. */
  readonly overlap: boolean
  /**
   * How far the segment's end (its tip, in the sweep's direction) lies past the stock's far face
   * (mm; ≤ 0: not past; −∞ without overlap). The end: a retract from a deep point is not past.
   */
  readonly pastFar: number
  /** The tip's lowest Z in the sweep's own frame (from below: z′ = −z), mm. */
  readonly tipLow: number
}

export class ColumnMap {
  readonly nu: number
  readonly nv: number
  /** Material top per cell (mm, stock frame); starts at the thickness. */
  readonly top: Float32Array<ArrayBuffer>
  /** −material bottom per cell (the bottom mirrored, as the from-below sweep sees it); starts at 0. */
  readonly under: Float32Array<ArrayBuffer>
  /** The tool (its number, 0 = raw) that last cut each cell. */
  readonly tool: Uint8Array
  /** Finding bits per cell (`MARK_RAPID`, `MARK_SPINDLE_OFF`). */
  readonly flags: Uint8Array
  readonly tilesU: number
  readonly tilesV: number
  /** Removed volume so far (mm³). */
  removedVolume = 0
  /** Counts every change (a sweep that removed material, a reset). */
  revision = 0
  /**
   * The stock model's Z family over these arrays (SM-5, stock frames): the `StockQuery` of the
   * simulated stock, and the kernel its sweeps run in.
   */
  readonly model: ZDexel
  private readonly above: CutGrid
  private readonly below: CutGrid
  private readonly dirty: Uint8Array
  private readonly dirtyList: number[] = []

  constructor(
    readonly stock: StockBox,
    readonly cell: number,
  ) {
    ;[this.nu, this.nv] = cutGridSize(stock.length, stock.width, cell)
    const n = this.nu * this.nv
    this.top = new Float32Array(n)
    this.under = new Float32Array(n)
    this.tool = new Uint8Array(n)
    this.flags = new Uint8Array(n)
    this.model = new ZDexel(stock, cell, {
      frames: 'stock',
      surfaces: { above: this.top, below: this.under },
      by: this.tool,
      marks: this.flags,
    })
    this.above = this.model.above
    this.below = this.model.below
    this.tilesU = Math.ceil(this.nu / SIM_TILE)
    this.tilesV = Math.ceil(this.nv / SIM_TILE)
    this.dirty = new Uint8Array(this.tilesU * this.tilesV)
    this.reset()
  }

  /**
   * SM-9: the surface a sweep from above (`top`) or from below (`under`, z′ = −z) lowers, in its
   * own frame, bounded by the other one (`opposite`): what the holder check reads.
   */
  surface(fromBelow: boolean): CutGrid {
    return fromBelow ? this.below : this.above
  }

  /** The material bottom of cell `k` (mm, stock frame); the column is empty when `top ≤ bot`. */
  bot(k: number): number {
    return -this.under[k]! || 0
  }

  /**
   * Back to raw stock, or (DF227 SM8) to `start`'s heights (the stock as cut so far, the same
   * grid): every tile dirty, no tool recorded, no volume removed yet.
   */
  reset(start?: SimStart): void {
    if (start === undefined) {
      this.top.fill(this.stock.thickness)
      this.under.fill(0)
      this.model.layRaw()
    } else {
      this.top.set(start.top)
      this.under.set(start.under)
    }
    this.tool.fill(0)
    this.flags.fill(0)
    this.removedVolume = 0
    this.markAll()
  }

  /**
   * A change to every cell (a reset; STQ10: a tilted setup's cut carried back, `truthToColumns`):
   * the revision counts it and every tile goes to the windows.
   */
  markAll(): void {
    this.revision++
    this.dirtyList.length = 0
    for (let t = 0; t < this.dirty.length; t++) {
      this.dirty[t] = 1
      this.dirtyList.push(t)
    }
  }

  /** The reach (bounding box) of a tool of radius `R` along a → b (stock frame) overlaps the footprint. */
  reaches(a: Vec3, b: Vec3, R: number): boolean {
    return (
      Math.max(a[0], b[0]) + R > 0 &&
      Math.min(a[0], b[0]) - R < this.nu * this.cell &&
      Math.max(a[1], b[1]) + R > 0 &&
      Math.min(a[1], b[1]) - R < this.nv * this.cell
    )
  }

  /**
   * Sweeps the tool `profile` along the straight segment a → b (tool tip, stock frame) from above
   * (the tool's body above its tip: a top setup) or from below (a bottom setup), marking cut cells
   * with `tool` and the finding bits `mark`.
   */
  sweep(
    a: Vec3,
    b: Vec3,
    fromBelow: boolean,
    profile: ToolProfile,
    tool: number,
    mark: number,
  ): SweepResult {
    const grid = fromBelow ? this.below : this.above
    // in the grid's own frame the tool comes from above: from below, z′ = −z
    const az = fromBelow ? -a[2] : a[2]
    const bz = fromBelow ? -b[2] : b[2]
    // the up face (z′ 0 from below) and the far face (z′ = −thickness, the top mirrored)
    const face = fromBelow ? 0 : this.stock.thickness
    const far = face - this.stock.thickness
    const R = profile.radius
    const overlap = this.reaches(a, b, R)
    const low = Math.min(az, bz)
    const pastFar = overlap ? far - bz : Number.NEGATIVE_INFINITY
    // nothing to cut: beside the stock, or above its up face (the material never rises above it)
    if (!overlap || low >= face)
      return { removed: 0, depth: 0, volume: 0, overlap, pastFar, tipLow: low }
    grid.owner = tool
    grid.mark = mark
    grid.resetStats()
    // a long move in pieces, so each piece's cell box stays near the tool's own (a diagonal move
    // would scan its whole bounding box); the pieces sweep the same capsule
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    const n = Math.max(1, Math.ceil(len / Math.max(4 * R, PIECE_MIN)))
    let prev: Vec3 = [a[0], a[1], az]
    for (let k = 1; k <= n; k++) {
      const t = k / n
      const q: Vec3 =
        k === n
          ? [b[0], b[1], bz]
          : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, az + (bz - az) * t]
      grid.segment(profile, prev, q)
      prev = q
    }
    const s = grid.stats
    const volume = s.height * this.cell * this.cell
    if (s.removed > 0) {
      this.removedVolume += volume
      this.revision++
      this.markTiles(s.i0, s.i1, s.j0, s.j1)
    }
    return { removed: s.removed, depth: s.depth, volume, overlap, pastFar, tipLow: low }
  }

  /**
   * DF227 SM5: calls `visit(k, d2)` for each non-empty column within `r` of the axis at (x, y),
   * `d2` the squared distance to the column; stops when `visit` returns true. A column is its
   * cell's centre, as the sweep cuts by centres (a tool never touches what it just cut away, and a
   * cut wall reads up to one cell further), stretched to the footprint's edge in the border cells
   * (a raw stock edge is exact).
   */
  private columnsNear(
    x: number,
    y: number,
    r: number,
    visit: (k: number, d2: number) => boolean,
  ): boolean {
    const { cell: c, nu, nv } = this
    const { length: L, width: W } = this.stock
    if (x + r < 0 || x - r > L || y + r < 0 || y - r > W) return false
    const reach2 = (r + REACH_EPS) * (r + REACH_EPS)
    const i0 = Math.max(0, Math.floor((x - r) / c))
    const i1 = Math.min(nu - 1, Math.floor((x + r) / c))
    const j0 = Math.max(0, Math.floor((y - r) / c))
    const j1 = Math.min(nv - 1, Math.floor((y + r) / c))
    /**
     * A column's extent along one axis: its centre; in a border cell of this axis from the centre
     * to the edge; in a border cell of the other axis the whole cell (the edge runs unbroken).
     */
    const extent = (v: number, k: number, n: number, edge: number, across: boolean) => {
      const lo = k * c
      const hi = Math.min(lo + c, edge)
      if (across) return outside(v, lo, hi)
      const mid = lo + c / 2
      return outside(v, k === 0 ? 0 : mid, k === n - 1 ? edge : mid)
    }
    for (let j = j0; j <= j1; j++) {
      const borderY = j === 0 || j === nv - 1
      for (let i = i0; i <= i1; i++) {
        const borderX = i === 0 || i === nu - 1
        const dx = extent(x, i, nu, L, borderY)
        const dy = extent(y, j, nv, W, borderX)
        const d2 = dx * dx + dy * dy
        if (d2 > reach2) continue
        const k = j * nu + i
        // an emptied column (a through cut) has nothing to touch
        if (this.top[k]! + this.under[k]! <= 0) continue
        if (visit(k, d2)) return true
      }
    }
    return false
  }

  /**
   * DF227 SM5: whether a tool of `profile` with its tip at `s` (stock frame) touches material: from
   * above, a column within its radius reaches up to the tool's surface over it (`tip + surface(d)`,
   * d the distance to the column); from below (a bottom setup) mirrored, as the sweep.
   */
  touches(s: Vec3, profile: ToolProfile, fromBelow: boolean): boolean {
    const z = fromBelow ? -s[2] : s[2]
    // the material never rises above the up face
    if (z > (fromBelow ? 0 : this.stock.thickness) + PROBE_EPS) return false
    const h = fromBelow ? this.under : this.top
    const { flat, surface, radius } = profile
    return this.columnsNear(s[0], s[1], radius, (k, d2) => {
      const bottom = flat ? z : z + surface(Math.min(radius, Math.sqrt(d2)))
      return bottom <= h[k]! + PROBE_EPS
    })
  }

  /**
   * DF227 SM5: the highest material under a disc of radius `r` at (x, y) in the sweep's own frame
   * (from below: z′ = −z, the bottom mirrored), mm; undefined when none lies under it (beside the
   * stock, over a through hole).
   */
  highestUnder(x: number, y: number, r: number, fromBelow: boolean): number | undefined {
    const h = fromBelow ? this.under : this.top
    let best = Number.NEGATIVE_INFINITY
    this.columnsNear(x, y, r, (k) => {
      if (h[k]! > best) best = h[k]!
      return false
    })
    return best === Number.NEGATIVE_INFINITY ? undefined : best
  }

  /** The tiles changed since the last call (row-major tile indices), and forgets them. */
  takeDirtyTiles(): number[] {
    const out = this.dirtyList.slice()
    for (const t of out) this.dirty[t] = 0
    this.dirtyList.length = 0
    return out
  }

  /** Some tile changed since the last `takeDirtyTiles`. */
  hasDirtyTiles(): boolean {
    return this.dirtyList.length > 0
  }

  /** Marks tiles (row-major indices) changed again: the view still owes them (DF227 SM4). */
  markDirty(tiles: readonly number[]): void {
    for (const t of tiles)
      if (t >= 0 && t < this.dirty.length && this.dirty[t] === 0) {
        this.dirty[t] = 1
        this.dirtyList.push(t)
      }
  }

  private markTiles(i0: number, i1: number, j0: number, j1: number): void {
    const u0 = Math.floor(i0 / SIM_TILE)
    const u1 = Math.floor(i1 / SIM_TILE)
    const v0 = Math.floor(j0 / SIM_TILE)
    const v1 = Math.floor(j1 / SIM_TILE)
    for (let v = v0; v <= v1; v++)
      for (let u = u0; u <= u1; u++) {
        const t = v * this.tilesU + u
        if (this.dirty[t] === 0) {
          this.dirty[t] = 1
          this.dirtyList.push(t)
        }
      }
  }
}
