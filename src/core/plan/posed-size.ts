/**
 * The stock as it stands on the machine for a setup (stock model SM-10d): the posed stock's
 * corners in the machine frame, with the fixture under it, for the travel, placement and Z
 * headroom checks. An axis setup's is its turned stock box (`setupStockSize`); a tilted setup's
 * is its stock box seen in the setup frame (the frame's u, v, w are the machine's X, Y, Z), its
 * Z on the fixture's height. A rotary setup's swing is the same check later.
 * Doc: docs/architecture/stock-model.md#sm-10d-implemented
 *
 * Pure, headless.
 */
import { planeGeometry } from '../design/plane'
import { tiltGeometry } from '../geometry/plane'
import type { Stock } from '../library/stock'
import { Quantity } from '../quantity/quantity'
import { stockInFrame } from '../stock/frames'
import { tiltedFrame } from '../stock/simulate-stock'
import { simulateTilt } from '../toolpath/simulate'
import type { AxisSizes } from './checks'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { setupRotation, setupStockSize } from './setups'

export interface PosedSize extends AxisSizes {
  /**
   * A tilted setup: mm from the table to its work zero's Z0 (the fixture and the material below
   * the plane), what the Z headroom counts as the stock's thickness; and whether the fixture's
   * height is known (unknown counts as 0).
   */
  readonly tilted?: { readonly belowZ0: number; readonly fixtureKnown: boolean }
}

/** The fixture's height of a tilted setup (mm); undefined when not set. */
export function setupFixtureHeight(setup: Pick<SetupDTO, 'fixtureHeight'>): number | undefined {
  if (setup.fixtureHeight === undefined) return undefined
  return Quantity.fromDTO(setup.fixtureHeight).mapOr(undefined, (q) => q.canonical)
}

/** See the module doc. */
export function setupPosedSize(
  plan: { readonly stock: Stock; readonly part: Pick<LoadedPlan['part'], 'planes'> },
  setup: SetupDTO,
): PosedSize {
  const plane = plan.part.planes?.find((p) => p.id === setup.plane)
  if (setup.plane === undefined || plane === undefined) return setupStockSize(plan.stock, setup)
  const box = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const tilt = tiltGeometry(planeGeometry(plane), box)
  const frame = tiltedFrame(
    simulateTilt(tilt),
    { rotation: setupRotation(setup), zero: [0, 0] },
    box,
  )
  const b = stockInFrame(frame, box)
  const fixture = setupFixtureHeight(setup)
  const name = (axis: string) => `${axis} extent on the fixture`
  return {
    x: [name('X'), b.hi[0] - b.lo[0]],
    y: [name('Y'), b.hi[1] - b.lo[1]],
    z: [name('Z'), b.hi[2] - b.lo[2] + (fixture ?? 0)],
    tilted: { belowZ0: -b.lo[2] + (fixture ?? 0), fixtureKnown: fixture !== undefined },
  }
}
