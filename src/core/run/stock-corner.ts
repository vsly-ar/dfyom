/**
 * Stock placement from Run (hardening DF198, slice SP4): where the setup's stock corner sits on the
 * machine once X/Y zero is set, as the setup's `placement` measures it (mm from the travel's left
 * and front ends), and how far it is from the planned placement. G54 is the machine position of
 * the setup's work zero, so the stock corner sits at `G54 − zero` and
 * `placement = G54 − zero − travelMin` (`travelMin`: envelope.ts `travelRange`, `−travel` or 0 on
 * a forced-origin axis homing to −).
 * Hardening DF620: `followedPlacement`, the placement after X and/or Y zero is set (only those
 * axes change); the zero is measured as the placement checks measure it (`cornerZero`: a tilted
 * setup's from the posed stock's low side, `placementZero`).
 * Doc: docs/modes/stock-placement.md#how-it-is-set, #ui-sketch, #the-stock-follows-the-zero-df620
 *
 * Pure. Headless.
 */
import type { Region2dPort } from '../geometry/2d/port'
import { setupZero } from '../plan/alignment'
import type { LoadedPlan } from '../plan/plan'
import type { PlacementDTO, PlanDTO, SetupDTO } from '../plan/plan.dto'
import { placementZero } from '../plan/tiling'
import { travelRange, type TravelFrame } from './grbl/envelope'
import type { OperationRecord } from './operation-record'
import { isRunPlan } from './plan-hash'

/** The stock corner from the travel's left (`x`) and front (`y`) ends, mm. */
export interface StockCorner {
  readonly x: number
  readonly y: number
}

/** A difference over this (mm) on a placed axis is worth saying (stock-placement.md § UI sketch). */
export const PLACEMENT_TOLERANCE_MM = 0.5
/**
 * DF1630: a corner this far (mm) from where the stock was last known is said before a start: more
 * than the same corner touched again, less than an edge touched without the radius of a 6 mm tool.
 */
export const PLACEMENT_JUMP_MM = 2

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
 * DF620: the setup's work zero (setup frame, mm) from the corner the placement measures to: the
 * up face's front-left corner, a tilted setup's posed stock's low side (`placementZero`), so the
 * corner Run measures is the one Plan's reach checks use.
 */
export function cornerZero(
  plan: LoadedPlan,
  setup: SetupDTO,
  port?: Region2dPort,
): [number, number] {
  const z = placementZero(plan, setup, setupZero(plan, setup, port))
  return [z[0], z[1]]
}

/** The travel's left (X) and front (Y) ends in machine coordinates (`travelRange`'s minimum). */
export function travelMins(env: TravelFrame): [number, number] {
  return [travelRange(env, 0)[0], travelRange(env, 1)[0]]
}

/** The stock corner of a work zero `zero` at G54 `g54` (X, Y): `G54 − zero − travelMin`. */
export function cornerAt(
  g54: readonly [number, number],
  zero: readonly [number, number],
  travelMin: readonly [number, number],
): StockCorner {
  return { x: r3(g54[0] - zero[0] - travelMin[0]), y: r3(g54[1] - zero[1] - travelMin[1]) }
}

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
  return cornerAt([gx, gy], zero, travelMins(env))
}

/**
 * DF620: the placement once `axes` were zeroed with the stock corner at `corner`: those axes take
 * the corner's value, the other keeps `current` (absent stays absent).
 */
export function followedPlacement(
  corner: StockCorner,
  axes: readonly ('x' | 'y')[],
  current: PlacementDTO | undefined,
): PlacementDTO {
  const next: { x?: number; y?: number } = {}
  for (const axis of ['x', 'y'] as const) {
    const v = axes.includes(axis) ? corner[axis] : current?.[axis]
    if (v !== undefined) next[axis] = v
  }
  return next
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

/**
 * DF1630: the stock corner the last run of `setup` cut at, by the zero it ran with; undefined when
 * it cut nothing, was of another setup or machine (`serial`), or the setup is tilted (the record
 * has the zero from the setup frame's corner, not the posed stock's).
 */
export function lastCutCorner(
  record: OperationRecord | undefined,
  plan: PlanDTO,
  setup: SetupDTO,
  serial: boolean,
  travelMin: readonly [number, number],
): StockCorner | undefined {
  if (record?.workZero === undefined || record.zeroAt === undefined) return undefined
  if (record.plan?.setupId !== setup.id || !isRunPlan(plan, record.plan.planId)) return undefined
  if ((record.real === true) !== serial || setup.plane !== undefined) return undefined
  const cut = record.operations.some((e) =>
    ['done', 'stopped', 'completedStopped'].includes(e.status),
  )
  return cut
    ? cornerAt([record.workZero[0], record.workZero[1]], record.zeroAt, travelMin)
    : undefined
}

/** Where the stock was before a zero moved its placement, per axis; absent: not known. */
export type KnownCorner = Readonly<Partial<Record<'x' | 'y', number>>>

/**
 * DF1630: the axes on which `corner` is far from where the stock was last known: from the placement
 * before the zero moved it (`moved`), on an axis the plan does not place from the `last` run. None
 * once a run cut at `corner` (the stock is there), nor on an axis `placementDrift` tells about.
 */
export function placementJumps(
  corner: StockCorner,
  placement: PlacementDTO | undefined,
  moved: { readonly axes: readonly ('x' | 'y')[]; readonly known: KnownCorner } | undefined,
  last: StockCorner | undefined,
): PlacementDrift[] {
  const off = placementDrift(corner, placement).map((d) => d.axis)
  return (['x', 'y'] as const).flatMap((axis) => {
    if (off.includes(axis)) return []
    const known = moved?.axes.includes(axis)
      ? moved.known[axis]
      : placement?.[axis] === undefined
        ? last?.[axis]
        : undefined
    if (known === undefined) return []
    if (last !== undefined && Math.abs(corner[axis] - last[axis]) <= PLACEMENT_TOLERANCE_MM)
      return []
    const by = r3(corner[axis] - known)
    return Math.abs(by) >= PLACEMENT_JUMP_MM ? [{ axis, by }] : []
  })
}
