/**
 * `StockQuery` over today's one-interval Z-dexels (stock model SM-4): the offline cut maps of
 * `simulateHeightmap` (`CutGrid`'s output, T2: Plan's in-process display, Run's "As cut so far")
 * and Run's column map (`ColumnMap`, the simulated stock). Both hold per Z ray a material top and
 * bottom; reading them through one interface is the first step to the multi-interval Z family
 * (SM-5) and the tri-dexel truth (SM-6). No behaviour change: the views hand out the maps' own
 * numbers. Doc: docs/architecture/stock-model.md#the-read-interface-stockquery
 *
 * Pure, headless.
 */
import type { Direction } from '../geometry/face'
import type { Vec3 } from '../geometry/model'
import { cutGridSize, SIMULATE_CELL } from '../toolpath/simulate'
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
  type StockQuery,
} from './query'

/** A face's cut map as `simulateHeightmap` returns it (`CutMap`): heights in its face frame. */
export interface FaceMap {
  readonly direction: Direction
  readonly cell: number
  readonly nu: number
  readonly nv: number
  readonly h: Float32Array | Float64Array
}

/** A column map's heights (`ColumnMap`, `SimStart` on its grid): stock frame, mm. */
export interface ZColumns {
  readonly stock: StockBox
  readonly cell: number
  readonly nu: number
  readonly nv: number
  /** Material top per ray. */
  readonly top: Float32Array
  /** −material bottom per ray (the bottom as a sweep from below sees it). */
  readonly under: Float32Array
}

/** The one-interval Z family: per ray k (`j·nu + i`) a top and a bottom; empty where top ≤ bottom. */
abstract class ZDexel implements StockQuery {
  readonly families: readonly RayFamily[]

  constructor(
    readonly stock: StockBox,
    readonly cell: number,
    readonly nu: number,
    readonly nv: number,
    readonly key: SnapshotKey | undefined,
  ) {
    this.families = [{ axis: 'z', cell, nu, nv }]
  }

  /** Material top of ray k (stock frame). */
  protected abstract top(k: number): number
  /** Material bottom of ray k (stock frame). */
  protected abstract bottom(k: number): number
  /** The height field of the top (`+z`) or bottom (`−z`) face frame. */
  protected abstract field(side: '+z' | '-z', frame: SetupFrame): HeightField

  intervals(axis: RayAxis, i: number, j: number): readonly Interval[] {
    if (axis !== 'z' || !(i >= 0 && i < this.nu && j >= 0 && j < this.nv)) return []
    const k = j * this.nu + i
    const lo = this.bottom(k)
    const hi = this.top(k)
    return hi > lo ? [[lo, hi]] : []
  }

  materialAlong(origin: Vec3, dir: Vec3): readonly Interval[] | undefined {
    if (dir[0] !== 0 || dir[1] !== 0 || dir[2] === 0) return undefined
    return this.intervals('z', Math.floor(origin[0] / this.cell), Math.floor(origin[1] / this.cell))
  }

  heightField(
    frame: SetupFrame,
    opts: { readonly mode: HeightFieldMode },
  ): HeightField | undefined {
    if (opts.mode !== 'sample') return undefined
    for (const side of ['+z', '-z'] as const)
      if (sameFrame(frame, faceSetupFrame(side, this.stock))) return this.field(side, frame)
    return undefined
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
        const len = this.top(k) - this.bottom(k)
        if (len > 0) v += len * Math.min(cell, L - i * cell) * dy
      }
    }
    return v
  }
}

/** A field of zeros: nothing cut along the frame's axis. */
function rawField(frame: SetupFrame, cell: number, nu: number, nv: number): HeightField {
  return { frame, cell, nu, nv, h: new Float32Array(nu * nv), raw: true }
}

/**
 * The cut maps of `simulateHeightmap` (after `stampAsCut`) as a `StockQuery`: the Z family on the
 * `+z` map's grid; a ray's top is T + the `+z` height, its bottom −the `−z` height of the mirrored
 * row (`columnsOf`'s rule: the bottom face frame runs the other way). A face without a map is raw.
 * The face maps' heights are the `sample` height fields of the ±z face frames, as they are (not
 * copied). Side maps (±x, ±y) are not part of the Z family (drawn as not cut, as before).
 * `cell`: the maps' cell when there are none (default `SIMULATE_CELL`).
 */
export function cutMapsStock(
  maps: readonly FaceMap[],
  stock: StockBox,
  opts: { readonly key?: SnapshotKey; readonly cell?: number } = {},
): StockQuery {
  const above = maps.find((m) => m.direction === '+z')
  const below = maps.find((m) => m.direction === '-z')
  const cell = above?.cell ?? below?.cell ?? opts.cell ?? SIMULATE_CELL
  const [nu, nv] = cutGridSize(stock.length, stock.width, cell)
  return new (class extends ZDexel {
    protected top(k: number): number {
      return above === undefined ? stock.thickness : stock.thickness + above.h[k]!
    }
    protected bottom(k: number): number {
      if (below === undefined) return 0
      const i = k % nu
      const j = (k - i) / nu
      return -below.h[(nv - 1 - j) * nu + i]! || 0
    }
    protected field(side: '+z' | '-z', frame: SetupFrame): HeightField {
      const m = side === '+z' ? above : below
      return m === undefined
        ? rawField(frame, cell, nu, nv)
        : { frame, cell: m.cell, nu: m.nu, nv: m.nv, h: m.h, raw: false }
    }
  })(stock, cell, nu, nv, opts.key)
}

/**
 * Run's column map (`ColumnMap`, or a `SimStart` on its grid) as a `StockQuery`: the Z family on
 * its own grid. Its height fields are computed: `+z` the top − T, `−z` the `under` heights in the
 * bottom face frame (rows mirrored, the inverse of `columnsOf`).
 */
export function columnsStock(c: ZColumns, key?: SnapshotKey): StockQuery {
  const { nu, nv, cell, stock } = c
  return new (class extends ZDexel {
    protected top(k: number): number {
      return c.top[k]!
    }
    protected bottom(k: number): number {
      return -c.under[k]! || 0
    }
    protected field(side: '+z' | '-z', frame: SetupFrame): HeightField {
      const h = new Float64Array(nu * nv)
      let raw = true
      for (let j = 0; j < nv; j++)
        for (let i = 0; i < nu; i++) {
          const k = j * nu + i
          const v = side === '+z' ? c.top[k]! - stock.thickness : c.under[(nv - 1 - j) * nu + i]!
          h[k] = v
          if (v !== 0) raw = false
        }
      return { frame, cell, nu, nv, h, raw }
    }
  })(stock, cell, nu, nv, key)
}
