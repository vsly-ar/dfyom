/**
 * Two stock truths compared ray by ray (stock model SM-10d): what the virtual machine cut against
 * what Plan predicted. Per ray of every family both hold, the length where one has material and
 * the other none (the symmetric difference of their intervals). Equal **within a cell** when no ray
 * differs by more than `tol` (default one cell); otherwise the verification's finding `offPlan`
 * (a wrong angle, a wrong zero, a skipped operation). Doc: docs/architecture/stock-model.md#sm-10d-implemented
 *
 * Pure, headless.
 */
import type { Vec3 } from '../../geometry/model'
import { CROSS_AXES } from '../../stock/cross-sweep'
import type { Interval, RayAxis, StockQuery } from '../../stock/query'

export interface TruthDifference {
  /** No ray differs by more than the tolerance. */
  readonly equal: boolean
  /** mm: the largest difference along one ray. */
  readonly max: number
  /** Rays that differ by more than the tolerance. */
  readonly rays: number
  /** mm³: the differing volume, the mean over the families compared. */
  readonly volume: number
  /** Stock frame: the middle of the worst ray's differing span (absent: none differs). */
  readonly at?: Vec3
}

const length = (ivs: readonly Interval[]): number => ivs.reduce((s, [lo, hi]) => s + hi - lo, 0)

/** The length of the material both interval lists hold. */
function overlap(a: readonly Interval[], b: readonly Interval[]): number {
  let s = 0
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i]![0], b[j]![0])
    const hi = Math.min(a[i]![1], b[j]![1])
    if (hi > lo) s += hi - lo
    if (a[i]![1] < b[j]![1]) i++
    else j++
  }
  return s
}

/** The first span where exactly one list holds material (its middle along the ray). */
function firstDiffering(a: readonly Interval[], b: readonly Interval[]): number {
  const edges = [...a.flat(), ...b.flat()].sort((x, y) => x - y)
  const inside = (ivs: readonly Interval[], t: number) => ivs.some(([lo, hi]) => t > lo && t < hi)
  let best = 0
  let mid = edges[0] ?? 0
  for (let k = 0; k + 1 < edges.length; k++) {
    const t = (edges[k]! + edges[k + 1]!) / 2
    const w = edges[k + 1]! - edges[k]!
    if (inside(a, t) !== inside(b, t) && w > best) {
      best = w
      mid = t
    }
  }
  return mid
}

/** `run` against `plan` (one stock, one cell): see the module doc. */
export function truthDifference(
  plan: StockQuery,
  run: StockQuery,
  tol = plan.cell,
): TruthDifference {
  const c = plan.cell
  let max = 0
  let rays = 0
  let total = 0
  let families = 0
  let worst:
    | { axis: RayAxis; i: number; j: number; a: readonly Interval[]; b: readonly Interval[] }
    | undefined
  for (const f of plan.families) {
    const g = run.families.find((x) => x.axis === f.axis)
    if (g === undefined || g.nu !== f.nu || g.nv !== f.nv) continue
    families++
    for (let j = 0; j < f.nv; j++)
      for (let i = 0; i < f.nu; i++) {
        const a = plan.intervals(f.axis, i, j)
        const b = run.intervals(f.axis, i, j)
        if (a.length === 0 && b.length === 0) continue
        const d = length(a) + length(b) - 2 * overlap(a, b)
        if (d <= 1e-9) continue
        total += d
        if (d > tol) rays++
        if (d > max) {
          max = d
          worst = { axis: f.axis, i, j, a, b }
        }
      }
  }
  const out = {
    equal: rays === 0,
    max,
    rays,
    volume: families === 0 ? 0 : (total * c * c) / families,
  }
  if (worst === undefined) return out
  const [p, q] = CROSS_AXES[worst.axis]
  const at: [number, number, number] = [0, 0, 0]
  at[p] = (worst.i + 0.5) * c
  at[q] = (worst.j + 0.5) * c
  at[['x', 'y', 'z'].indexOf(worst.axis)] = firstDiffering(worst.a, worst.b)
  return { ...out, at }
}
