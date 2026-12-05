/**
 * Stock placement from Run (hardening DF198, slice SP4): where the setup's stock corner sits on the
 * machine once X/Y zero is set, as the setup's `placement` measures it (mm from the travel's left
 * and front ends), and how far it is from the planned placement. G54 is the machine position of
 * the setup's work zero, so the stock corner sits at `G54 − zero` and
 * `placement = G54 − zero − travelMin` (`travelMin`: envelope.ts `travelRange`, `−travel` or 0 on
 * a forced-origin axis homing to −).
 * Doc: docs/modes/stock-placement.md#how-it-is-set, #ui-sketch
 *
 * Pure. Headless.
 */
import type { PlacementDTO } from '../plan/plan.dto'
import { travelRange, type TravelFrame } from './grbl/envelope'

/** The stock corner from the travel's left (`x`) and front (`y`) ends, mm. */
export interface StockCorner {
  readonly x: number
  readonly y: number
}

/** A difference over this (mm) on a placed axis is worth saying (stock-placement.md § UI sketch). */
export const PLACEMENT_TOLERANCE_MM = 0.5

/** What `stockCorner` reads of the run status. */
export interface StockCornerStatus {
  readonly connection: { readonly state: string }
  readonly homed: boolean
  /** G54 in machine coordinates (mm). */
  readonly workZero: readonly [number, number, number]
  readonly envelope?: TravelFrame | undefined
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000 || 0

/**
 * The stock corner of a setup whose work zero lies at `zero` (setup frame, mm) once X/Y zero is
 * set: connected, homed (the machine position is known), the envelope reported and G54 X or Y
 * moved off the home corner's 0. Undefined otherwise. Rounded to 0.001 mm.
 */
export function stockCorner(
  status: StockCornerStatus,
  zero: readonly [number, number],
): StockCorner | undefined {
  const env = status.envelope
  if (status.connection.state !== 'open' || !status.homed || env === undefined) return undefined
  const [gx, gy] = status.workZero
  if (gx === 0 && gy === 0) return undefined
  return {
    x: r3(gx - zero[0] - travelRange(env, 0)[0]),
    y: r3(gy - zero[1] - travelRange(env, 1)[0]),
  }
}

/** One placed axis whose stock sits more than the tolerance off the planned placement. */
export interface PlacementDrift {
  readonly axis: 'x' | 'y'
  /** Measured − planned (mm): > 0 further right (X) or further back (Y). */
  readonly by: number
}

/**
 * The placed axes where `corner` differs from `placement` by more than `tolerance` (mm); empty
 * when the setup is not placed or the stock sits where planned.
 */
export function placementDrift(
  corner: StockCorner,
  placement: PlacementDTO | undefined,
  tolerance = PLACEMENT_TOLERANCE_MM,
): PlacementDrift[] {
  const out: PlacementDrift[] = []
  for (const axis of ['x', 'y'] as const) {
    const p = placement?.[axis]
    if (p === undefined) continue
    const by = r3(corner[axis] - p)
    if (Math.abs(by) > tolerance) out.push({ axis, by })
  }
  return out
}
