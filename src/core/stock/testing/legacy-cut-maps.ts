/**
 * Test-only: the pre-SM-5 path of the in-process stock and "As cut so far", kept as the reference
 * the Z-dexel kernel is checked against byte for byte (stock model SM-5's guard,
 * docs/architecture/stock-model.md#byte-equality): `simulateHeightmap`'s ±z cut maps (still
 * deviation's, unchanged), the as-cut stamps lowered into the maps (`stampAsCut` as it was), and
 * the maps read as a `StockQuery`'s ±z face height fields (`cutMapsStock` as it was: the −z map on
 * its own face-frame grid, read with the rows mirrored).
 *
 * Headless.
 */
import type { StockSize } from '../../geometry/face'
import { chainBounds, type Region } from '../../geometry/2d/model'
import { regionContains } from '../../geometry/2d/measure'
import type { Vec3 } from '../../geometry/model'
import { cutGridSize, type CutMap } from '../../toolpath/simulate'
import {
  faceSetupFrame,
  sameFrame,
  type HeightField,
  type Interval,
  type RayAxis,
  type SetupFrame,
  type StockQuery,
} from '../query'

/** An as-cut stamp (`AsCutStamp`'s geometry). */
export interface LegacyStamp {
  readonly direction: '+z' | '-z'
  readonly region: Region | 'face'
  readonly floor: number
}

/** `maps` with every stamp lowered in (copied), as `stampAsCut` did before SM-5. */
export function legacyStampAsCut(
  maps: readonly CutMap[],
  stamps: readonly LegacyStamp[],
  stock: StockSize,
): CutMap[] {
  if (stamps.length === 0) return [...maps]
  return maps.map((m) => {
    const own = stamps.filter((st) => st.direction === m.direction)
    if (own.length === 0) return m
    const h = Float32Array.from(m.h)
    const c = m.cell
    for (const st of own) {
      const floor = Math.max(-stock.thickness, st.floor)
      let i0 = 0
      let i1 = m.nu - 1
      let j0 = 0
      let j1 = m.nv - 1
      if (st.region !== 'face') {
        const lo: [number, number] = [Infinity, Infinity]
        const hi: [number, number] = [-Infinity, -Infinity]
        for (const p of st.region.pieces) {
          const b = chainBounds(p.outer.elements)
          if (b === undefined) continue
          lo[0] = Math.min(lo[0], b.min[0])
          lo[1] = Math.min(lo[1], b.min[1])
          hi[0] = Math.max(hi[0], b.max[0])
          hi[1] = Math.max(hi[1], b.max[1])
        }
        if (!(lo[0] <= hi[0] && lo[1] <= hi[1])) continue
        i0 = Math.max(0, Math.floor(lo[0] / c - 0.5))
        i1 = Math.min(m.nu - 1, Math.ceil(hi[0] / c - 0.5))
        j0 = Math.max(0, Math.floor(lo[1] / c - 0.5))
        j1 = Math.min(m.nv - 1, Math.ceil(hi[1] / c - 0.5))
      }
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const k = j * m.nu + i
          if (h[k]! <= floor) continue
          if (st.region !== 'face' && !regionContains(st.region, [(i + 0.5) * c, (j + 0.5) * c]))
            continue
          h[k] = floor
        }
    }
    return { ...m, h }
  })
}

/** The cut maps as a `StockQuery`, as `cutMapsStock` read them before SM-5. */
export function legacyCutMapsStock(
  maps: readonly CutMap[],
  stock: StockSize,
  cell = maps[0]?.cell ?? 0.5,
): StockQuery {
  const above = maps.find((m) => m.direction === '+z')
  const below = maps.find((m) => m.direction === '-z')
  const [nu, nv] = cutGridSize(stock.length, stock.width, cell)
  const top = (k: number) => (above === undefined ? stock.thickness : stock.thickness + above.h[k]!)
  const bottom = (k: number) => {
    if (below === undefined) return 0
    const i = k % nu
    const j = (k - i) / nu
    return -below.h[(nv - 1 - j) * nu + i]! || 0
  }
  const field = (side: '+z' | '-z', frame: SetupFrame): HeightField => {
    const m = side === '+z' ? above : below
    return m === undefined
      ? { frame, cell, nu, nv, origin: [0, 0], h: new Float32Array(nu * nv), raw: true }
      : { frame, cell: m.cell, nu: m.nu, nv: m.nv, origin: [0, 0], h: m.h, raw: false }
  }
  const intervals = (axis: RayAxis, i: number, j: number): readonly Interval[] => {
    if (axis !== 'z' || !(i >= 0 && i < nu && j >= 0 && j < nv)) return []
    const k = j * nu + i
    return top(k) > bottom(k) ? [[bottom(k), top(k)]] : []
  }
  return {
    key: undefined,
    stock,
    cell,
    families: [{ axis: 'z', cell, nu, nv }],
    intervals,
    materialAlong: (o: Vec3, d: Vec3) =>
      d[0] !== 0 || d[1] !== 0 || d[2] === 0
        ? undefined
        : intervals('z', Math.floor(o[0] / cell), Math.floor(o[1] / cell)),
    heightField(frame, opts) {
      if (opts.mode !== 'sample') return undefined
      for (const side of ['+z', '-z'] as const)
        if (sameFrame(frame, faceSetupFrame(side, stock))) return field(side, frame)
      return undefined
    },
    volume() {
      let v = 0
      for (let j = 0; j < nv; j++)
        for (let i = 0; i < nu; i++) {
          const len = top(j * nu + i) - bottom(j * nu + i)
          if (len > 0)
            v +=
              len * Math.min(cell, stock.length - i * cell) * Math.min(cell, stock.width - j * cell)
        }
      return v
    },
  }
}
