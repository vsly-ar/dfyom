/**
 * Run's live tilted setup (stock model STQ10, docs/architecture/stock-model.md#tilted-playback-and-run-live-stq10):
 * the simulated stock passes between Run's column map (the axis setups' live model, a top and a
 * bottom per column) and the tri-dexel truth a tilted setup is cut into (`PosedStockRun`). At the
 * setup change to a tilted setup the columns become a truth (`columnsToTruth`: each family's rays
 * keep the material between a column's bottom and top); at the next setup change the truth goes
 * back into the columns (`truthToColumns`: a column's top lowered to the highest material along
 * its Z ray, its bottom raised to the lowest, never the other way). An overhang the tilt leaves
 * reads as its top (conservative, as "As cut so far" reads the truth).
 *
 * Pure and headless.
 */
import type { StockBox } from '../../stock/query'
import { TriDexel } from '../../stock/tri-dexel'
import type { ColumnMap } from './column-map'

/** A run of indices [i0, i1] (inclusive) where `inside` is false, for each such run. */
function gaps(n: number, inside: (i: number) => boolean, each: (i0: number, i1: number) => void) {
  let start = -1
  for (let i = 0; i <= n; i++) {
    const empty = i < n && !inside(i)
    if (empty && start < 0) start = i
    else if (!empty && start >= 0) {
      each(start, i - 1)
      start = -1
    }
  }
}

/**
 * The column map's stock as a tri-dexel truth at `cell` (all three families): a ray of any family
 * keeps the material where its point lies between the bottom and the top of the column under it
 * (the column map sampled at each ray's cell centre).
 */
export function columnsToTruth(map: ColumnMap, cell: number): TriDexel {
  const stock: StockBox = map.stock
  const truth = new TriDexel(stock, cell, { families: 'xyz' })
  const { nu, nv } = truth.z
  const T = stock.thickness
  // the column under each Z ray's centre
  const top = new Float64Array(nu * nv)
  const bot = new Float64Array(nu * nv)
  const mc = map.cell
  for (let j = 0; j < nv; j++) {
    const mj = Math.min(map.nv - 1, Math.floor(((j + 0.5) * cell) / mc))
    for (let i = 0; i < nu; i++) {
      const mi = Math.min(map.nu - 1, Math.floor(((i + 0.5) * cell) / mc))
      const k = mj * map.nu + mi
      top[j * nu + i] = map.top[k]!
      bot[j * nu + i] = map.bot(k)
    }
  }
  for (let k = 0; k < nu * nv; k++) {
    const t = top[k]!
    const b = bot[k]!
    if (t <= b) truth.z.removeAt(k, 0, T)
    else {
      if (t < T) truth.z.removeAt(k, t, T)
      if (b > 0) truth.z.removeAt(k, 0, b)
    }
  }
  const x = truth.x!
  const y = truth.y!
  // x rays over (y, z): along x the columns of row j; y rays over (z, x): along y those of column i
  for (let kz = 0; kz < x.nv; kz++) {
    const z = (kz + 0.5) * cell
    for (let j = 0; j < Math.min(x.nu, nv); j++)
      gaps(
        nu,
        (i) => bot[j * nu + i]! < z && z < top[j * nu + i]!,
        (i0, i1) => x.remove(j, kz, i0 * cell, Math.min(stock.length, (i1 + 1) * cell)),
      )
    for (let i = 0; i < Math.min(y.nv, nu); i++)
      gaps(
        nv,
        (j) => bot[j * nu + i]! < z && z < top[j * nu + i]!,
        (j0, j1) => y.remove(kz, i, j0 * cell, Math.min(stock.width, (j1 + 1) * cell)),
      )
  }
  return truth
}

/**
 * The truth's cut carried into the column map: per column the Z ray over its centre, the top
 * lowered to the ray's highest material and the bottom raised to its lowest (an empty ray empties
 * the column); never raised or lowered the other way. Every tile is marked for the windows.
 */
export function truthToColumns(truth: TriDexel, map: ColumnMap): void {
  truth.flush()
  const c = truth.cell
  const { nu, nv } = truth.z
  for (let mj = 0; mj < map.nv; mj++) {
    const j = Math.min(nv - 1, Math.floor(((mj + 0.5) * map.cell) / c))
    for (let mi = 0; mi < map.nu; mi++) {
      const i = Math.min(nu - 1, Math.floor(((mi + 0.5) * map.cell) / c))
      const runs = truth.intervals('z', i, j)
      const k = mj * map.nu + mi
      if (runs.length === 0) {
        const b = map.bot(k)
        map.top[k] = b
        continue
      }
      const hi = runs[runs.length - 1]![1]
      const lo = runs[0]![0]
      if (hi < map.top[k]!) map.top[k] = hi
      if (lo > map.bot(k)) map.under[k] = -lo
    }
  }
  map.markAll()
}
