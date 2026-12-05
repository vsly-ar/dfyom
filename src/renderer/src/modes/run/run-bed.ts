// Hardening DF198 BH2: the run scene's bed holes in the machine frame: each hole of the pattern
// inside the controller's travel at `travelMin + hole` (machine coordinates, `travelRange`, so the
// homing corner and a forced origin are the envelope's), into work coordinates as the travel box
// is (less the work zero), on the spoilboard top; not drawn through a simulated stock. Pure.
// Doc: docs/modes/bed-hole-pattern.md#2-see-the-bed, docs/modes/stock-placement.md#model
import { travelRange, type TravelFrame } from '../../../../core/run/grbl/envelope'
import type { BedOverlay } from '../../viewport/BedLayer'
import type { MachineBedHoles } from './plan-info'

const EPS = 1e-6

/**
 * The holes of `bed` on a machine with the travel frame `env` and the work zero `workZero`
 * (machine coordinates of G54's origin), drawn at work Z `z`; undefined without a pattern, without
 * an envelope or with no hole inside the travel.
 */
export function runBedOverlay(
  bed: MachineBedHoles | undefined,
  env: TravelFrame | undefined,
  workZero: readonly number[],
  z: number,
  /** False while a simulated stock is drawn: the rings depth-tested only (BH2 follow-up). */
  through = true,
): BedOverlay | undefined {
  if (bed === undefined || env === undefined) return undefined
  const x0 = travelRange(env, 0)[0]
  const y0 = travelRange(env, 1)[0]
  const tx = env.travel[0]
  const ty = env.travel[1]
  const holes = bed.holes
    .filter((h) => h.x >= -EPS && h.x <= tx + EPS && h.y >= -EPS && h.y <= ty + EPS)
    .map((h) => [x0 + h.x - (workZero[0] ?? 0), y0 + h.y - (workZero[1] ?? 0)] as const)
  if (holes.length === 0) return undefined
  return { holes, radius: bed.diameter / 2, z, lines: [], ...(through ? {} : { through: false }) }
}
