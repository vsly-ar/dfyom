// Hardening DF198 SP4: the plan viewport's travel and reach outline of a placed setup, in its WCS
// (the setup frame less the work zero) on the up face: on each placed axis the travel's two ends
// (solid, as Run's travel box) and, where a marked work area narrows it, the reach's ends (dashed,
// as Run's work area), across the other axis's travel when it is placed too, else across the stock
// and a little beyond; and the stock past the reach as tinted bands, so the strip the machine
// cannot reach shows. Pure.
// Doc: docs/modes/stock-placement.md#ui-sketch
import type { Machine } from '../../../../core/library/machine'
import { PLACEMENT_AXES, type PlacementAxis } from '../../../../core/plan/placement'
import type { PlacementDTO } from '../../../../core/plan/plan.dto'
import type { Option } from '../../../../shared/result'
import type { ReachOverlay, ReachSegment } from '../../viewport/ReachLayer'
import type { TileBand } from '../../viewport/TileLayer'

/** How far an outline on an unplaced axis runs past the stock (mm). */
export const REACH_OVERRUN = 10

const EPS = 1e-6

/**
 * The outline of `placement` on `machine` around a stock of `stock` (setup frame `[L, W]`) with
 * the work zero at `zero`; undefined when the setup is not placed or the plan has no machine.
 */
export function reachOutline(
  placement: PlacementDTO | undefined,
  machine: Option<Machine>,
  stock: readonly [number, number],
  zero: readonly [number, number],
): ReachOverlay | undefined {
  if (placement === undefined || machine.isNone()) return undefined
  const m = machine.unwrap()
  const axes = PLACEMENT_AXES.filter((a) => placement[a] !== undefined)
  if (axes.length === 0) return undefined
  const idx = (a: PlacementAxis) => (a === 'x' ? 0 : 1)
  /** Per axis in the setup frame: the travel, the reach (`usableRange`), or the stock overrun. */
  const travel = (a: PlacementAxis): [number, number] => {
    const p = placement[a]
    if (p === undefined) return [-REACH_OVERRUN, stock[idx(a)]! + REACH_OVERRUN]
    return [-p, m.travel[a].canonical - p]
  }
  const reach = (a: PlacementAxis): [number, number] | undefined => {
    const p = placement[a]
    if (p === undefined) return undefined
    const [lo, hi] = m.usableRange(a)
    return [lo - p, hi - p]
  }
  const wcs = (a: PlacementAxis, v: number) => v - zero[idx(a)]! || 0
  /** A line at `at` on axis `a`, across the other axis's `span` (WCS). */
  const line = (a: PlacementAxis, at: number, span: readonly [number, number]): ReachSegment => {
    const o: PlacementAxis = a === 'x' ? 'y' : 'x'
    const p0 = [0, 0] as [number, number]
    const p1 = [0, 0] as [number, number]
    p0[idx(a)] = p1[idx(a)] = wcs(a, at)
    p0[idx(o)] = wcs(o, span[0])
    p1[idx(o)] = wcs(o, span[1])
    return [p0, p1]
  }
  const travelLines: ReachSegment[] = []
  const reachLines: ReachSegment[] = []
  for (const a of axes) {
    const o: PlacementAxis = a === 'x' ? 'y' : 'x'
    const span = travel(o)
    const t = travel(a)
    const r = reach(a)!
    travelLines.push(line(a, t[0], span), line(a, t[1], span))
    if (r[0] > t[0] + EPS) reachLines.push(line(a, r[0], span))
    if (r[1] < t[1] - EPS) reachLines.push(line(a, r[1], span))
  }
  // the stock past the reach: X strips over the whole width, Y strips within X's reach
  const [L, W] = stock
  const rx = reach('x') ?? [0, L]
  const ry = reach('y') ?? [0, W]
  const x0 = Math.max(0, rx[0])
  const x1 = Math.min(L, rx[1])
  const bands: [number, number, number, number][] = []
  if (rx[0] > EPS) bands.push([0, 0, Math.min(L, rx[0]), W])
  if (rx[1] < L - EPS) bands.push([Math.max(0, rx[1]), 0, L, W])
  if (x1 > x0 + EPS) {
    if (ry[0] > EPS) bands.push([x0, 0, x1, Math.min(W, ry[0])])
    if (ry[1] < W - EPS) bands.push([x0, Math.max(0, ry[1]), x1, W])
  }
  const out: TileBand[] = bands
    .filter(([a, b, c, d]) => c > a + EPS && d > b + EPS)
    .map(([a, b, c, d]) => [wcs('x', a), wcs('y', b), wcs('x', c), wcs('y', d)])
  return { travel: travelLines, reach: reachLines, out }
}
