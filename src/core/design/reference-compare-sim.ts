/**
 * The simulated stock against the design (hardening DF227 SM7): the plan's part, rasterised on
 * the simulated stock's own grid (its cell centres, the stock frame), gives per column the
 * designed top and bottom; the column map minus them is the deviation the Simulation tab colours
 * live and `design.reference.compare { source: { kind: 'simulation' } }` reduces to deviation's
 * statistics and regions (`comparePlanMaps`, the same threshold, domain and edge band).
 * Doc: docs/modes/run-simulation.md#compare-with-the-design, #implementation-sm7
 *
 * Pure and headless. Deviation = simulated − designed, per surface: positive = material left
 * (under-cut), negative = cut too deep (over-cut). The bottom counts as `under` (= −bottom), so
 * the sign reads the same from below.
 */
import { localStock, type Direction, type StockSize } from '../geometry/face'
import type { CutMap } from '../toolpath/simulate'
import { cutGridSize } from '../toolpath/simulate'
import { heightMap, type ReferenceMap } from './reference-compare'
import { DOMAIN_GROW_MM, inAid, type PlannedAid } from './reference-compare-plan'

/**
 * The design per column of the simulated stock's grid (stock frame: origin at the stock's
 * lower-left-bottom corner, mm): `top` its highest surface, `under` −its lowest; NaN where the
 * column misses the part.
 */
export interface DesignColumns {
  readonly stock: StockSize
  readonly cell: number
  readonly nu: number
  readonly nv: number
  readonly top: Float32Array
  readonly under: Float32Array
}

/** The simulated stock's column map as the compare reads it (the machine host's `simStock { map }`). */
export interface SimulatedColumns {
  readonly stock: StockSize
  readonly cell: number
  readonly nu: number
  readonly nv: number
  /** Material top per cell (stock frame, mm). */
  readonly top: Float32Array
  /** −material bottom per cell. */
  readonly under: Float32Array
  /** The plan-wide index of the tool that last cut each cell (0 = raw). */
  readonly tool: Uint8Array
}

/** A column is empty (a through cut) when its top is at or below its bottom. */
const EMPTY_EPS = 1e-6

/**
 * The part's triangles (`positions` and `indices` in the part frame, where the stock spans
 * [0, L] × [0, W] × [−T, 0]) on the simulated stock's grid of `cell`.
 */
export function designColumns(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  stock: StockSize,
  cell: number,
): DesignColumns {
  const [nu, nv] = cutGridSize(stock.length, stock.width, cell)
  const corner = (t: number, k: number, q: number[]) => {
    const v = indices[3 * t + k]!
    q[0] = positions[3 * v]!
    q[1] = positions[3 * v + 1]!
    q[2] = positions[3 * v + 2]!
  }
  const count = indices.length / 3
  const T = stock.thickness
  const up = heightMap(count, corner, (p) => [p[0], p[1], p[2] + T], nu, nv, cell, -Infinity)
  const down = heightMap(count, corner, (p) => [p[0], p[1], -(p[2] + T)], nu, nv, cell, -Infinity)
  const top = new Float32Array(nu * nv)
  const under = new Float32Array(nu * nv)
  for (let c = 0; c < top.length; c++) {
    top[c] = up.tri[c]! >= 0 ? up.h[c]! : NaN
    under[c] = down.tri[c]! >= 0 ? down.h[c]! : NaN
  }
  return { stock, cell, nu, nv, top, under }
}

/** A design column the compare leaves out: outside the part (grown by `DOMAIN_GROW_MM`). */
export const DESIGN_OUTSIDE = -1e6
/** A design cell in the edge band (a design step over the threshold to a neighbour). */
export const DESIGN_BAND = -2e6
/**
 * DF1608: a compared column off the part holds this less the height the plan's tabs may stand in
 * it: there is no surface to measure from, so what stands in it higher than that is left over.
 */
export const DESIGN_EMPTY = -1e4

/** What a plan leaves off its design on purpose (DF1608), for the colours. */
export interface PlannedOff {
  /** The tallest tab (mm; 0: none). */
  readonly tabHeight: number
  readonly aids: readonly PlannedAid[]
}

/**
 * The window's design texture (SM7's Deviation colours): per cell the design's top and under
 * (RG, as the height texture), or `DESIGN_OUTSIDE` / `DESIGN_BAND` where deviation.md leaves the
 * cell out: outside the part's columns grown by 1 mm, or in the edge band of that surface (any
 * of its 8 neighbours more than `threshold` away; an empty column counts as the far face), and
 * `DESIGN_EMPTY` less the tab height in a compared column off the part. An alignment aid's cells
 * are band too: on the face it is cut into, there is nothing to compare.
 */
export function designTexture(
  d: DesignColumns,
  threshold: number,
  planned?: PlannedOff,
): Float32Array {
  const { nu, nv } = d
  const n = nu * nv
  const out = new Float32Array(2 * n)
  const domain = grownDomain(d)
  const T = d.stock.thickness
  const tabHeight = planned?.tabHeight ?? 0
  // an empty design column: its top at the stock's bottom, its bottom at the stock's top
  const sides = [
    { at: 0, h: d.top, empty: 0, direction: '+z' },
    { at: 1, h: d.under, empty: -T, direction: '-z' },
  ]
  for (const s of sides) {
    const aids = (planned?.aids ?? []).filter((a) => a.direction === s.direction)
    const ref = (c: number) => (Number.isNaN(s.h[c]!) ? s.empty : s.h[c]!)
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const c = j * nu + i
        if (domain[c] === 0) {
          out[2 * c + s.at] = DESIGN_OUTSIDE
          continue
        }
        const r = ref(c)
        let band =
          aids.length > 0 &&
          aids.some((a) => inAid(a, [(i + 0.5) * d.cell, (j + 0.5) * d.cell], d.cell))
        for (let dj = -1; dj <= 1 && !band; dj++)
          for (let di = -1; di <= 1 && !band; di++) {
            const ii = i + di
            const jj = j + dj
            if (ii < 0 || jj < 0 || ii >= nu || jj >= nv) continue
            if (Math.abs(ref(jj * nu + ii) - r) > threshold) band = true
          }
        out[2 * c + s.at] = band
          ? DESIGN_BAND
          : Number.isNaN(s.h[c]!)
            ? DESIGN_EMPTY - tabHeight
            : r
      }
  }
  return out
}

/** The columns with the part in them, grown by `DOMAIN_GROW_MM` (as `comparePlanMaps`). */
function grownDomain(d: DesignColumns): Uint8Array {
  const { nu, nv, cell } = d
  const grow = Math.ceil(DOMAIN_GROW_MM / cell - 1e-9)
  const domain = new Uint8Array(nu * nv)
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      if (Number.isNaN(d.top[j * nu + i]!)) continue
      for (let jj = Math.max(0, j - grow); jj <= Math.min(nv - 1, j + grow); jj++)
        domain.fill(1, jj * nu + Math.max(0, i - grow), jj * nu + Math.min(nu - 1, i + grow) + 1)
    }
  return domain
}

/**
 * The maps `comparePlanMaps` subtracts, for the `±z` `directions` (others are skipped: the
 * column map has no side faces): the simulated stock as the cut map (`by` = the plan-wide tool
 * index) and the design as the reference map, in each direction's face frame. A `−z` face frame
 * runs `v` from the stock's back (`faceFrame`), so its rows are the stock frame's reversed; on a
 * grid that does not divide the width exactly its region bounds are within one cell. An empty
 * column reads the far face from both sides, as `comparePlanMaps`' through columns.
 */
export function simulationCompareMaps(
  sim: SimulatedColumns,
  design: DesignColumns,
  directions: readonly Direction[],
): { readonly cut: CutMap[]; readonly reference: ReferenceMap[] } {
  const { nu, nv, cell } = sim
  const n = nu * nv
  const T = localStock('+z', sim.stock).thickness
  const cut: CutMap[] = []
  const reference: ReferenceMap[] = []
  for (const direction of directions) {
    if (direction !== '+z' && direction !== '-z') continue
    const fromBelow = direction === '-z'
    const h = new Float32Array(n)
    const ref = new Float32Array(n)
    const by = new Uint16Array(n)
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const c = j * nu + i
        const f = fromBelow ? (nv - 1 - j) * nu + i : c
        const empty = sim.top[c]! + sim.under[c]! <= EMPTY_EPS
        h[f] = empty ? -T : fromBelow ? sim.under[c]! : sim.top[c]! - T
        const r = fromBelow ? design.under[c]! : design.top[c]!
        ref[f] = Number.isNaN(r) ? NaN : fromBelow ? r : r - T
        by[f] = sim.tool[c]!
      }
    cut.push({ direction, cell, nu, nv, h, by })
    reference.push({ direction, cell, nu, nv, h: ref })
  }
  return { cut, reference }
}
