/**
 * Bed bolts in Run (hardening DF198 BH5): a bolt in a bed hole (a `screw` with `hole`) stays in its
 * hole when the stock sits elsewhere than planned, so Run places it from the hole's machine
 * position once the machine is homed, not through G54 (BQ6 (a)); every other item still follows
 * the work zero. The setup frame relates to the machine as the tool marker does (setup = WPos +
 * the setup's work zero, WPos = MPos − (MPos − WPos), so a `G92` is included): the setup frame's
 * origin lies at `(MPos − WPos) − zero` in machine coordinates, and in the placement frame
 * (from the travel's left/front ends) at `runPlacement = (MPos − WPos) − zero − travelMin`. A bolt
 * resolved with that placement sits at `hole − runPlacement`, which is `travelMin + hole` in the
 * machine frame: where the bolt really is. Also what SP4's drift notice says about the bolts.
 * Doc: docs/modes/bed-hole-pattern.md#run-bolts-at-the-hole-not-at-the-zero, #implementation-notes-bh5
 *
 * Pure and headless.
 */
import type { SetupDTO } from '../plan/plan.dto'
import type { ResolvedItem } from '../plan/workholding/items'
import {
  setupWorkholding,
  type SetupWorkholding,
  type WorkholdingPlan,
} from '../plan/workholding/setup'
import type { Vec3 } from '../toolpath/model'
import { travelRange, type TravelFrame } from './grbl/envelope'
import type { PlacementDrift, StockCorner } from './stock-corner'

/** What `runPlacement` reads of the run status. */
export interface RunPlacementStatus {
  readonly connection: { readonly state: string }
  readonly homed: boolean
  readonly mpos: Vec3 | readonly number[]
  readonly wpos: Vec3 | readonly number[]
  readonly envelope?: TravelFrame | undefined
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000 || 0

/**
 * Where the setup frame's origin sits on the machine, from the travel's left (`x`) and front
 * (`y`) ends, by the last report: `(MPos − WPos) − zero − travelMin` (the tool marker's frame).
 * Undefined until the machine position is known (connected, homed, the envelope reported).
 * Rounded to 0.001 mm (the report's resolution), so equal reports give equal values.
 */
export function runPlacement(
  status: RunPlacementStatus,
  zero: readonly [number, number],
): StockCorner | undefined {
  const env = status.envelope
  if (status.connection.state !== 'open' || !status.homed || env === undefined) return undefined
  const off = (i: 0 | 1) => (status.mpos[i] ?? 0) - (status.wpos[i] ?? 0)
  return {
    x: r3(off(0) - zero[0] - travelRange(env, 0)[0]),
    y: r3(off(1) - zero[1] - travelRange(env, 1)[0]),
  }
}

/** Whether the setup has a bolt in a bed hole. */
export const hasBedBolts = (setup: Pick<SetupDTO, 'workholding'>): boolean =>
  (setup.workholding ?? []).some((i) => i.kind === 'screw' && i.hole !== undefined)

/** The last machine-frame copy per setup (one entry: the placement changes with G54 only). */
const copies = new WeakMap<SetupDTO, { key: string; setup: SetupDTO }>()

/**
 * The setup's workholding as Run places it: with `at` (the machine's `runPlacement`), each bed
 * bolt at its hole's machine position and every other item as entered (they follow the work zero
 * through the scene's and the guard's frame); without it (not homed), as Plan places it (BH4:
 * through the planned placement; unplaced, no obstacle). Memoised like `setupWorkholding`.
 */
export function runWorkholding(
  setup: SetupDTO,
  plan: WorkholdingPlan,
  at: StockCorner | undefined,
): SetupWorkholding {
  if (at === undefined || !hasBedBolts(setup)) return setupWorkholding(setup, plan)
  const key = `${at.x},${at.y}`
  let copy = copies.get(setup)
  if (copy?.key !== key) {
    copy = { key, setup: { ...setup, placement: { x: at.x, y: at.y } } }
    copies.set(setup, copy)
  }
  return setupWorkholding(copy.setup, plan)
}

/** A bed bolt with a position: its hole and where it sits on the stock (setup frame, mm). */
export interface PlacedBedBolt {
  readonly hole: string
  readonly center: readonly [number, number]
}

/** The bed bolts of resolved items that have a position (placed), in item order. */
export function placedBedBolts(items: readonly ResolvedItem[]): PlacedBedBolt[] {
  const out: PlacedBedBolt[] = []
  for (const i of items)
    if (i.kind === 'screw' && i.bed !== undefined && i.center !== undefined)
      out.push({ hole: i.bed.hole, center: i.center })
  return out
}

/**
 * SP4's drift notice, the bolts it affects (bed-hole-pattern.md § 4, Run): a stock that sits
 * `by` further along an axis than planned moves under the bolts, so on the stock every bolt is
 * `by` the other way. The bolts on the far side of the stock's middle (`size / 2` along the axis)
 * then come closer to the cut: those with their planned position past the middle in the drift's
 * direction (`by > 0`: right of or behind the middle). Their holes, in item order.
 */
export function driftBolts(
  drift: PlacementDrift,
  bolts: readonly PlacedBedBolt[],
  stock: { readonly length: number; readonly width: number },
): string[] {
  const i = drift.axis === 'x' ? 0 : 1
  const middle = (drift.axis === 'x' ? stock.length : stock.width) / 2
  return bolts
    .filter((b) => (drift.by > 0 ? b.center[i] > middle : b.center[i] < middle))
    .map((b) => b.hole)
}

/** Bed hole labels in reading order: column letters, then the row number ("B2, B10, O2"). */
export function sortHoleLabels(labels: readonly string[]): string[] {
  const parse = (l: string) => {
    const m = /^([A-Z]+)(\d+)$/.exec(l)
    return m === null ? { col: l, row: 0 } : { col: m[1]!, row: Number(m[2]) }
  }
  return [...new Set(labels)].sort((a, b) => {
    const pa = parse(a)
    const pb = parse(b)
    if (pa.col !== pb.col) return pa.col.length - pb.col.length || (pa.col < pb.col ? -1 : 1)
    return pa.row - pb.row
  })
}
