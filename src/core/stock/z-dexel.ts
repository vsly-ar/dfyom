/**
 * The Z-dexel kernel (stock model SM-5): the Z family of the truth. Per Z ray of the stock
 * footprint (one grid, cell (i, j) centred at ((i + ½)·cell, (j + ½)·cell) of the stock frame) the
 * material is a list of intervals: the ray's carved intervals (`IntervalPool`, the X/Y families
 * of SM-6 cut a Z ray in the middle) clipped from above by the `+z` sweep surface and from below
 * by the `−z` one. A tool move from above or below lowers its side's surface with the exact
 * per-ray kernel (`CutGrid`: every tool profile of `toolProfile`, lines, level arcs by the shared
 * arc bounds, helices and drill cycles), so the ±z sweeps cost what the cut maps cost and the ±z
 * height fields are the cut maps' numbers. Both sides sit on the same rays: the `−z` grid is the
 * stock grid read from below (its corner shifted when the width is not a whole number of cells).
 * Doc: docs/architecture/stock-model.md#the-z-dexel-kernel-sm-5
 *
 * Pure, headless.
 */
import { isBar, seedRawSurface } from '../geometry/stock-shape'
import { fail, Ok, type AppResult } from '../../shared/result'
import { chainBounds, type Region } from '../geometry/2d/model'
import { regionContains } from '../geometry/2d/measure'
import type { Vec3 } from '../geometry/model'
import type { Move } from '../toolpath/model'
import { CutGrid, cutGridSize } from '../toolpath/simulate'
import type { ToolProfile } from '../toolpath/tool-profile'
import { IntervalPool, type IntervalPoolState } from './intervals'
import {
  faceSetupFrame,
  sameFrame,
  type HeightField,
  type HeightFieldMode,
  type Interval,
  type RayAxis,
  type RayFamily,
  type SetupFrame,
  type SnapshotKey,
  type StockBox,
  type StockModel,
  type StockSnapshot,
} from './query'

/** The two sides of the Z family: swept from above (`+z` setups) and from below (`−z`). */
export type ZSide = '+z' | '-z'

/**
 * The frames sweeps arrive in. `face`: each side's moves in its face frame (`faceFrame`: from
 * below u = x, v = W − y, w = −z; 0 at the stock face), the offline cut maps' numbers (Plan's
 * in-process stock, "As cut so far"); `stock`: the stock frame with the tool's axis flipped from
 * below (z′ = −z), Run's executed motion (`ColumnMap`).
 */
export type SweepFrames = 'face' | 'stock'

export interface ZDexelOptions {
  /** Default `face`. */
  readonly frames?: SweepFrames
  readonly key?: SnapshotKey
  /** Run's column map lays its own arrays (float32): the `+z` and `−z` surfaces. */
  readonly surfaces?: { readonly above: Float32Array; readonly below: Float32Array }
  /** The last owner per ray, shared by both sides (Run's tool bytes); default one per side. */
  readonly by?: Uint8Array
  /** Finding bits per ray (`CutGrid.marks`). */
  readonly marks?: Uint8Array
}

/** The `−z` grid's corner along v: 0 when the width is a whole number of cells. */
export function belowOrigin(width: number, cell: number, nv: number): number {
  return Math.abs(width / cell - nv) < 1e-9 ? 0 : width - nv * cell
}

/** A ±z map as the kernel derives it: the material's top per cell in its face frame. */
export interface ZFaceMap {
  readonly direction: ZSide
  readonly cell: number
  readonly nu: number
  readonly nv: number
  readonly origin: readonly [number, number]
  /** As `CutMap.h`: 0 the stock face, −thickness cut through (clamped there). */
  readonly h: Float32Array
  /** As `CutMap.by`: the owner that last lowered each cell, 0 never. */
  readonly by: Uint16Array
}

/** An as-cut removal stamped into a side (`AsCutStamp`'s geometry, its face frame). */
export interface ZStamp {
  readonly direction: ZSide
  readonly region: Region | 'face'
  readonly floor: number
}

/** The kernel's state at an operation boundary. */
export interface ZDexelSnapshot extends StockSnapshot {
  readonly frames: SweepFrames
  readonly above: Float64Array<ArrayBuffer> | Float32Array<ArrayBuffer>
  readonly below: Float64Array<ArrayBuffer> | Float32Array<ArrayBuffer>
  readonly byAbove: Uint16Array<ArrayBuffer> | Uint8Array<ArrayBuffer>
  readonly byBelow: Uint16Array<ArrayBuffer> | Uint8Array<ArrayBuffer>
  readonly used: readonly ZSide[]
  readonly pool: IntervalPoolState
}

export class ZDexel implements StockModel {
  readonly families: readonly RayFamily[]
  readonly nu: number
  readonly nv: number
  readonly frames: SweepFrames
  /** The `+z` side's surface (`CutGrid.h`, the face frame's or the stock frame's z). */
  readonly above: CutGrid
  /** The `−z` side's surface (face frames: rows of the `−z` face frame; stock: z′ = −z). */
  readonly below: CutGrid
  /** The `−z` face frame's grid corner (`HeightField.origin`). */
  readonly belowCorner: readonly [number, number]
  key: SnapshotKey | undefined
  private pool: IntervalPool
  /** The sides a sweep or a setup used, in order of first use (the cut maps there are). */
  private readonly usedSides: ZSide[] = []

  constructor(
    readonly stock: StockBox,
    readonly cell: number,
    opts: ZDexelOptions = {},
  ) {
    ;[this.nu, this.nv] = cutGridSize(stock.length, stock.width, cell)
    this.families = [{ axis: 'z', cell, nu: this.nu, nv: this.nv }]
    this.frames = opts.frames ?? 'face'
    this.key = opts.key
    const o = belowOrigin(stock.width, cell, this.nv)
    this.belowCorner = [0, o]
    const shared = { by: opts.by, marks: opts.marks }
    const s = opts.surfaces
    if (this.frames === 'face') {
      this.above = new CutGrid(stock.length, stock.width, cell, defined({ ...shared, h: s?.above }))
      this.below = new CutGrid(stock.length, stock.width, cell, {
        ...defined({ ...shared, h: s?.below }),
        origin: [0, o],
      })
    } else {
      // Run: each side bounded by the other (its removals booked above the opposite surface)
      const above = s?.above ?? new Float32Array(this.nu * this.nv).fill(stock.thickness)
      const below = s?.below ?? new Float32Array(this.nu * this.nv)
      this.above = new CutGrid(stock.length, stock.width, cell, {
        h: above,
        opposite: below,
        ...defined(shared),
      })
      this.below = new CutGrid(stock.length, stock.width, cell, {
        h: below,
        opposite: above,
        ...defined(shared),
      })
    }
    this.pool = new IntervalPool(this.nu * this.nv, 0, stock.thickness)
    this.layRaw()
  }

  /** DF1532: both surfaces at the raw stock's own (a round bar's; a block's are the box's faces). */
  layRaw(): void {
    if (!isBar(this.stock)) return
    seedRawSurface('+z', this.stock, this.above, this.above.h)
    seedRawSurface('-z', this.stock, this.below, this.below.h)
    // the stock frame's z runs from the bottom; from below z′ = −z is 0 at the underside too
    if (this.frames === 'stock')
      for (let k = 0; k < this.above.h.length; k++)
        this.above.h[k] = this.above.h[k]! + this.stock.thickness
  }

  /** A model laid from a snapshot (its arrays copied). */
  static from(s: ZDexelSnapshot): ZDexel {
    const m = new ZDexel(s.stock, s.cell, {
      frames: s.frames,
      ...(s.key === undefined ? {} : { key: s.key }),
    })
    m.restore(s)
    return m
  }

  /** Back to `s`'s material (the same stock, cell and frames). */
  restore(s: ZDexelSnapshot): void {
    this.above.h.set(s.above)
    this.below.h.set(s.below)
    this.above.by.set(s.byAbove)
    if (this.below.by !== this.above.by) this.below.by.set(s.byBelow)
    this.usedSides.length = 0
    this.usedSides.push(...s.used)
    this.pool = IntervalPool.from(s.pool)
    this.key = s.key
  }

  snapshot(): ZDexelSnapshot {
    const above = this.above.h.slice()
    const below = this.below.h.slice()
    const byAbove = this.above.by.slice()
    const byBelow = this.below.by === this.above.by ? byAbove : this.below.by.slice()
    const pool = this.pool.state()
    const bytes =
      above.byteLength +
      below.byteLength +
      byAbove.byteLength +
      (byBelow === byAbove ? 0 : byBelow.byteLength) +
      pool.data.byteLength +
      (pool.start?.byteLength ?? 0) +
      (pool.count?.byteLength ?? 0) +
      (pool.room?.byteLength ?? 0)
    return {
      key: this.key,
      stock: this.stock,
      cell: this.cell,
      frames: this.frames,
      bytes,
      above,
      below,
      byAbove,
      byBelow,
      used: [...this.usedSides],
      pool,
    }
  }

  /** Bytes the model holds (surfaces, owners, carved intervals). */
  get bytes(): number {
    const by =
      this.above.by.byteLength + (this.below.by === this.above.by ? 0 : this.below.by.byteLength)
    return this.above.h.byteLength + this.below.h.byteLength + by + this.pool.bytes
  }

  /** The sides used so far, in order of first use. */
  get used(): readonly ZSide[] {
    return this.usedSides
  }

  /** Marks a side used (a setup there, even one that cuts nothing: its map exists). */
  use(side: ZSide): void {
    if (!this.usedSides.includes(side)) this.usedSides.push(side)
  }

  /** The side's sweep grid. */
  grid(side: ZSide): CutGrid {
    return side === '+z' ? this.above : this.below
  }

  /** The side a frame sweeps from (the ±z face frames); undefined for any other frame. */
  sideOf(frame: SetupFrame): ZSide | undefined {
    for (const side of ['+z', '-z'] as const)
      if (sameFrame(frame, faceSetupFrame(side, this.stock))) return side
    return undefined
  }

  sweep(
    frame: SetupFrame,
    profile: ToolProfile,
    from: Vec3 | undefined,
    moves: readonly Move[],
  ): AppResult<Vec3 | undefined> {
    const side = this.sideOf(frame)
    if (side === undefined)
      return fail('input.malformed', 'the Z-dexel sweeps only from the ±z faces', {
        where: 'ZDexel.sweep',
        issues: [{ path: ['frame'], rule: 'unsupportedFrame', message: 'a ±z face frame (SM-6)' }],
      })
    this.use(side)
    return Ok(this.grid(side).cut(profile, from, moves))
  }

  /** Ray k's index in the `−z` surface (face frames: the face frame's rows run the other way). */
  belowIndex(k: number): number {
    if (this.frames === 'stock') return k
    const i = k % this.nu
    return (this.nv - 1 - (k - i) / this.nu) * this.nu + i
  }

  /** Ray k's `+z` clip (stock frame; below the stock's bottom once cut through). */
  top(k: number): number {
    const h = this.above.h[k]!
    return this.frames === 'face' ? this.stock.thickness + h : h
  }

  /** Ray k's `−z` clip (stock frame). */
  bottom(k: number): number {
    return -this.below.h[this.belowIndex(k)]! || 0
  }

  /**
   * Removes `[lo, hi]` (stock-frame z) from ray (i, j) (a cut from the side, SM-6's X and Y
   * families; the ±z sweeps clip the ends). Returns the length removed from the material.
   */
  carve(i: number, j: number, lo: number, hi: number): number {
    if (!(i >= 0 && i < this.nu && j >= 0 && j < this.nv)) return 0
    const k = j * this.nu + i
    const b = this.bottom(k)
    const t = this.top(k)
    const before = this.pool.length(k, b, t)
    this.pool.subtract(k, lo, hi)
    return before - this.pool.length(k, b, t)
  }

  /**
   * Removes `[lo, hi]` from ray (i, j) without booking it (SM-6's sweeps from the side: their
   * tool envelopes cross the Z rays). The ray must exist.
   */
  remove(i: number, j: number, lo: number, hi: number): void {
    this.pool.subtract(j * this.nu + i, lo, hi)
  }

  /** `remove` of ray k = j · nu + i. */
  removeAt(k: number, lo: number, hi: number): void {
    this.pool.subtract(k, lo, hi)
  }

  /** Some Z ray was carved (a cut from the side, SM-6). */
  get carved(): boolean {
    return this.pool.carved
  }

  intervals(axis: RayAxis, i: number, j: number): readonly Interval[] {
    if (axis !== 'z' || !(i >= 0 && i < this.nu && j >= 0 && j < this.nv)) return []
    const k = j * this.nu + i
    return this.pool.get(k, this.bottom(k), this.top(k))
  }

  materialAlong(origin: Vec3, dir: Vec3): readonly Interval[] | undefined {
    if (dir[0] !== 0 || dir[1] !== 0 || dir[2] === 0) return undefined
    return this.intervals('z', Math.floor(origin[0] / this.cell), Math.floor(origin[1] / this.cell))
  }

  /**
   * The ±z face frames' `sample` fields: per cell of the face frame's grid (`−z`: on the rays,
   * `belowCorner`) the side's surface, clamped at the far face (float32, as the cut maps). Raw:
   * face frames, a side not used; stock frames, a surface still at the face everywhere.
   */
  heightField(
    frame: SetupFrame,
    opts: { readonly mode: HeightFieldMode },
  ): HeightField | undefined {
    if (opts.mode !== 'sample') return undefined
    const side = this.sideOf(frame)
    if (side === undefined) return undefined
    const { nu, nv, cell } = this
    const origin = side === '+z' ? ([0, 0] as const) : this.belowCorner
    const h = this.faceHeights(side)
    const raw =
      !isBar(this.stock) &&
      !this.pool.carved &&
      (this.frames === 'face' ? !this.usedSides.includes(side) : h.every((v) => v === 0))
    return { frame, cell, nu, nv, origin, h: raw ? new Float32Array(nu * nv) : h, raw }
  }

  /**
   * The side's surface in its face frame, clamped at the far face (float32, face-frame rows). A ray
   * carved from the side (SM-6) reads its material's end instead: the highest exit from above, the
   * lowest entry from below, the far face when nothing is left.
   */
  private faceHeights(side: ZSide): Float32Array {
    const { nu, nv } = this
    const T = this.stock.thickness
    const floor = -T
    const g = this.grid(side).h
    const h = new Float32Array(nu * nv)
    if (this.frames === 'face') for (let k = 0; k < h.length; k++) h[k] = Math.max(floor, g[k]!)
    else
      for (let j = 0; j < nv; j++)
        for (let i = 0; i < nu; i++) {
          const k = j * nu + i
          // stock frames: the top less T; the bottom's rows mirrored into the face frame
          const v = side === '+z' ? g[k]! - T : g[(nv - 1 - j) * nu + i]!
          h[k] = Math.max(floor, v)
        }
    if (!this.pool.carved) return h
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        // ray (i, j); its cell in the side's face frame (the bottom's rows run the other way)
        const k = j * nu + i
        if (!this.pool.carvedRay(k)) continue
        const at = side === '+z' ? k : (nv - 1 - j) * nu + i
        const ivs = this.pool.get(k, this.bottom(k), this.top(k))
        h[at] =
          ivs.length === 0
            ? floor
            : Math.max(floor, side === '+z' ? ivs.at(-1)![1] - T : -ivs[0]![0])
      }
    return h
  }

  /** The ±z maps the used sides hold (face frames), as the offline cut maps lay them out. */
  faceMaps(): ZFaceMap[] {
    return this.usedSides.map((side) => {
      const g = this.grid(side)
      return {
        direction: side,
        cell: this.cell,
        nu: this.nu,
        nv: this.nv,
        origin: side === '+z' ? [0, 0] : this.belowCorner,
        h: this.faceHeights(side),
        by: Uint16Array.from(g.by),
      }
    })
  }

  volume(): number {
    const { cell, nu, nv } = this
    const { length: L, width: W } = this.stock
    let v = 0
    for (let j = 0; j < nv; j++) {
      // a border ray stands for the part of its cell inside the stock
      const dy = Math.min(cell, W - j * cell)
      for (let i = 0; i < nu; i++) {
        const k = j * nu + i
        const len = this.pool.length(k, this.bottom(k), this.top(k))
        if (len > 0) v += len * Math.min(cell, L - i * cell) * dy
      }
    }
    return v
  }

  /**
   * Lowers a side's surface to `floor` (its face frame, never below the far face) wherever the
   * ray's position lies in the stamp's region (C4's as-cut removals): a stamp only lowers. The
   * comparison is the cut map's (float32, clamped), so a stamped map is the stamped cut map's
   * bytes. Face frames only.
   */
  stamp(st: ZStamp): void {
    if (this.frames !== 'face') return
    stampSurface(
      this.grid(st.direction),
      this.stock.thickness,
      st.direction === '+z' ? [0, 0] : this.belowCorner,
      st,
    )
  }
}

/**
 * Lowers a face's surface `grid` (its face frame, corner `origin`, the stock `T` thick along its
 * axis) to the stamp's floor wherever a cell centre lies in its region: `ZDexel.stamp`'s rule,
 * also for a face's own surface alone (SM-9's holder check).
 */
export function stampSurface(
  grid: CutGrid,
  T: number,
  origin: readonly [number, number],
  st: Omit<ZStamp, 'direction'>,
): void {
  const floor = Math.max(-T, st.floor)
  const h = grid.h
  const { nu, nv, cell: c } = grid
  const [ou, ov] = origin
  let i0 = 0
  let i1 = nu - 1
  let j0 = 0
  let j1 = nv - 1
  const region = st.region
  if (region !== 'face') {
    const lo: [number, number] = [Infinity, Infinity]
    const hi: [number, number] = [-Infinity, -Infinity]
    for (const p of region.pieces) {
      const b = chainBounds(p.outer.elements)
      if (b === undefined) continue
      lo[0] = Math.min(lo[0], b.min[0])
      lo[1] = Math.min(lo[1], b.min[1])
      hi[0] = Math.max(hi[0], b.max[0])
      hi[1] = Math.max(hi[1], b.max[1])
    }
    if (!(lo[0] <= hi[0] && lo[1] <= hi[1])) return
    i0 = Math.max(0, Math.floor((lo[0] - ou) / c - 0.5))
    i1 = Math.min(nu - 1, Math.ceil((hi[0] - ou) / c - 0.5))
    j0 = Math.max(0, Math.floor((lo[1] - ov) / c - 0.5))
    j1 = Math.min(nv - 1, Math.ceil((hi[1] - ov) / c - 0.5))
  }
  const f32 = new Float32Array(1)
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const k = j * nu + i
      f32[0] = Math.max(-T, h[k]!)
      if (f32[0] <= floor) continue
      if (region !== 'face' && !regionContains(region, [(i + 0.5) * c + ou, (j + 0.5) * c + ov]))
        continue
      h[k] = floor
    }
}

/** The options without undefined members (`exactOptionalPropertyTypes`). */
function defined<T extends object>(o: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as never
}
