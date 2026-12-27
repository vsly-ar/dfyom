/**
 * The X and Y families of the tri-dexel truth (stock model SM-6): per ray of the family's grid
 * (`RayFamily`: x rays over (y, z), y rays over (z, x), centred at (k + ½)·cell) the material is
 * the ray's carved intervals (`IntervalPool`: cuts across the ray, from setups whose tool axis is
 * not the family's) clipped by the two surfaces its own faces' setups leave: a `±x` (`±y`) setup's
 * move lowers its face's surface with `CutGrid`'s exact per-ray arithmetic, as the Z family's ±z
 * sweeps do. Each surface is a `CutGrid` in its face frame (`faceFrame`), its grid shifted where
 * the face's axes run against the stock's, so every cell sits on a ray.
 * Doc: docs/architecture/stock-model.md#the-tri-dexel-sm-6
 *
 * Pure, headless.
 */
import { seedRawSurface } from '../geometry/stock-shape'
import { localStock, type Direction } from '../geometry/face'
import type { Move } from '../toolpath/model'
import { CutGrid, cutGridSize } from '../toolpath/simulate'
import type { ToolProfile } from '../toolpath/tool-profile'
import type { Vec3 } from '../toolpath/model'
import { CROSS_AXES, faceAxes, type CrossTarget, type FrameAxes } from './cross-sweep'
import { IntervalPool, type IntervalPoolState } from './intervals'
import type { Interval, RayAxis, StockBox } from './query'
import { belowOrigin } from './z-dexel'

const SIZE = ['length', 'width', 'thickness'] as const

/** A side family's state at an operation boundary. */
export interface SideFamilySnapshot {
  readonly plus: Float32Array<ArrayBuffer>
  readonly minus: Float32Array<ArrayBuffer>
  readonly by: Uint16Array<ArrayBuffer>
  readonly used: readonly Direction[]
  readonly pool: IntervalPoolState
}

/** One face's surface: its grid and how a ray's index maps onto it. */
interface Face {
  readonly direction: Direction
  readonly grid: CutGrid
  readonly axes: FrameAxes
  /** Per ray: its cell in the face grid. */
  readonly cellOf: Int32Array
}

export class SideFamily implements CrossTarget {
  readonly nu: number
  readonly nv: number
  /** The family's extent along its axis (mm). */
  readonly size: number
  readonly plus: Face
  readonly minus: Face
  private pool: IntervalPool
  private readonly usedSides: Direction[] = []
  private readonly by: Uint16Array

  constructor(
    readonly axis: Exclude<RayAxis, 'z'>,
    readonly stock: StockBox,
    readonly cell: number,
  ) {
    const [p, q] = CROSS_AXES[axis]
    const sizes = [stock.length, stock.width, stock.thickness]
    ;[this.nu, this.nv] = cutGridSize(sizes[p]!, sizes[q]!, cell)
    this.size = stock[axis === 'x' ? 'length' : 'width']
    const n = this.nu * this.nv
    this.by = new Uint16Array(this.faceCells(`+${axis}`))
    this.plus = this.face(`+${axis}`)
    this.minus = this.face(`-${axis}`)
    if (this.plus.grid.nu * this.plus.grid.nv !== n) throw new Error('side family grid mismatch')
    this.pool = new IntervalPool(n, 0, this.size)
    // DF1532: a round bar's rays start and end at its surface; those beside it are empty
    for (const f of [this.plus, this.minus]) seedRawSurface(f.direction, stock, f.grid, f.grid.h)
  }

  private faceCells(d: Direction): number {
    const f = localStock(d, this.stock)
    const [nu, nv] = cutGridSize(f.length, f.width, this.cell)
    return nu * nv
  }

  /** A face's grid on the family's rays (its corner shifted where its axes run backwards). */
  private face(d: Direction): Face {
    const local = localStock(d, this.stock)
    const axes = faceAxes(d, this.stock)
    const c = this.cell
    const [nfu, nfv] = cutGridSize(local.length, local.width, c)
    const corner = (g: 0 | 1, n: number) =>
      axes.sign[g] > 0 ? 0 : belowOrigin(this.stock[SIZE[axes.axis[g]]!], c, n)
    const grid = new CutGrid(local.length, local.width, c, {
      h: new Float32Array(nfu * nfv),
      by: this.by,
      origin: [corner(0, nfu), corner(1, nfv)],
    })
    const [p] = CROSS_AXES[this.axis]
    const cellOf = new Int32Array(this.nu * this.nv)
    // ray (i, j): stock index i along axis p, j along q; the face's u and v pick them
    const uOfI = axes.axis[0] === p
    const vOfI = axes.axis[1] === p
    const along = (k: number, n: number, sign: number) => (sign > 0 ? k : n - 1 - k)
    for (let j = 0; j < this.nv; j++)
      for (let i = 0; i < this.nu; i++) {
        const u = along(uOfI ? i : j, nfu, axes.sign[0])
        const v = along(vOfI ? i : j, nfv, axes.sign[1])
        cellOf[j * this.nu + i] = v * nfu + u
      }
    return { direction: d, grid, axes, cellOf }
  }

  /** The face of a direction (`+axis` or `−axis`). */
  faceOf(d: Direction): Face {
    return d[0] === '+' ? this.plus : this.minus
  }

  get used(): readonly Direction[] {
    return this.usedSides
  }

  use(d: Direction): void {
    if (!this.usedSides.includes(d)) this.usedSides.push(d)
  }

  /** Some ray was carved by a cut across it. */
  get carved(): boolean {
    return this.pool.carved
  }

  /** Sweeps moves of a setup on one of the family's faces (its face frame) into its surface. */
  sweep(d: Direction, p: ToolProfile, from: Vec3 | undefined, moves: readonly Move[]) {
    this.use(d)
    return this.faceOf(d).grid.cut(p, from, moves)
  }

  remove(i: number, j: number, lo: number, hi: number): void {
    this.pool.subtract(j * this.nu + i, lo, hi)
  }

  removeAt(k: number, lo: number, hi: number): void {
    this.pool.subtract(k, lo, hi)
  }

  /** Ray k's clip from the `+` face (stock coordinate along the axis). */
  high(k: number): number {
    return this.size + this.plus.grid.h[this.plus.cellOf[k]!]!
  }

  /** Ray k's clip from the `−` face. */
  low(k: number): number {
    return -this.minus.grid.h[this.minus.cellOf[k]!]! || 0
  }

  intervals(i: number, j: number): readonly Interval[] {
    if (!(i >= 0 && i < this.nu && j >= 0 && j < this.nv)) return []
    const k = j * this.nu + i
    return this.pool.get(k, this.low(k), this.high(k))
  }

  /** The total length of ray k's material. */
  length(k: number): number {
    return this.pool.length(k, this.low(k), this.high(k))
  }

  /** The material's volume as this family sees it (a border ray stands for its cell's part inside). */
  volume(): number {
    const [p, q] = CROSS_AXES[this.axis]
    const sizes = [this.stock.length, this.stock.width, this.stock.thickness]
    const c = this.cell
    let v = 0
    for (let j = 0; j < this.nv; j++) {
      const dq = Math.min(c, sizes[q]! - j * c)
      for (let i = 0; i < this.nu; i++) {
        const len = this.length(j * this.nu + i)
        if (len > 0) v += len * Math.min(c, sizes[p]! - i * c) * dq
      }
    }
    return v
  }

  get bytes(): number {
    return (
      this.plus.grid.h.byteLength +
      this.minus.grid.h.byteLength +
      this.by.byteLength +
      this.plus.cellOf.byteLength +
      this.minus.cellOf.byteLength +
      this.pool.bytes
    )
  }

  snapshot(): SideFamilySnapshot {
    return {
      plus: (this.plus.grid.h as Float32Array<ArrayBuffer>).slice(),
      minus: (this.minus.grid.h as Float32Array<ArrayBuffer>).slice(),
      by: this.by.slice(),
      used: [...this.usedSides],
      pool: this.pool.state(),
    }
  }

  static bytesOf(s: SideFamilySnapshot): number {
    const p = s.pool
    return (
      s.plus.byteLength +
      s.minus.byteLength +
      s.by.byteLength +
      p.data.byteLength +
      (p.start?.byteLength ?? 0) +
      (p.count?.byteLength ?? 0) +
      (p.room?.byteLength ?? 0)
    )
  }

  restore(s: SideFamilySnapshot): void {
    this.plus.grid.h.set(s.plus)
    this.minus.grid.h.set(s.minus)
    this.by.set(s.by)
    this.usedSides.length = 0
    this.usedSides.push(...s.used)
    this.pool = IntervalPool.from(s.pool)
  }
}
