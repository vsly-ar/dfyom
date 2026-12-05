/**
 * The simulated stock's column map (hardening DF227 SM3): per grid cell of the stock footprint a
 * material top and bottom, swept one executed segment at a time with the deviation cut map's
 * exact kernel (`CutGrid`), from above (top setups) or from below (bottom setups), rapids
 * included; the changed 64 × 64-cell tiles are kept for the view.
 * Doc: docs/modes/run-simulation.md#the-column-map, #the-sweep, #resolution-and-limits
 *
 * Pure and headless. Stock frame: origin at the stock's lower-left-bottom corner, mm; cell (i, j)
 * is centred at ((i + ½)·cell, (j + ½)·cell).
 */
import {
  CutGrid,
  cutGridSize,
  SIMULATE_CELL_MIN,
  SIMULATE_CELLS_MAX,
  type ToolProfile,
} from '../../toolpath/simulate'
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

/** Cell finding bits (`ColumnMap.flags`). */
export const MARK_RAPID = 1
export const MARK_SPINDLE_OFF = 2

export interface StockBox {
  readonly length: number
  readonly width: number
  readonly thickness: number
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
  readonly top: Float32Array
  /** −material bottom per cell (the bottom mirrored, as the from-below sweep sees it); starts at 0. */
  readonly under: Float32Array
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
    const shared = { by: this.tool, marks: this.flags }
    this.above = new CutGrid(stock.length, stock.width, cell, {
      ...shared,
      h: this.top,
      opposite: this.under,
    })
    this.below = new CutGrid(stock.length, stock.width, cell, {
      ...shared,
      h: this.under,
      opposite: this.top,
    })
    this.tilesU = Math.ceil(this.nu / SIM_TILE)
    this.tilesV = Math.ceil(this.nv / SIM_TILE)
    this.dirty = new Uint8Array(this.tilesU * this.tilesV)
    this.reset()
  }

  /** The material bottom of cell `k` (mm, stock frame); the column is empty when `top ≤ bot`. */
  bot(k: number): number {
    return -this.under[k]! || 0
  }

  /** Back to raw stock: every tile dirty. */
  reset(): void {
    this.top.fill(this.stock.thickness)
    this.under.fill(0)
    this.tool.fill(0)
    this.flags.fill(0)
    this.removedVolume = 0
    this.revision++
    this.dirtyList.length = 0
    for (let t = 0; t < this.dirty.length; t++) {
      this.dirty[t] = 1
      this.dirtyList.push(t)
    }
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
    const overlap =
      Math.max(a[0], b[0]) + R > 0 &&
      Math.min(a[0], b[0]) - R < this.nu * this.cell &&
      Math.max(a[1], b[1]) + R > 0 &&
      Math.min(a[1], b[1]) - R < this.nv * this.cell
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
