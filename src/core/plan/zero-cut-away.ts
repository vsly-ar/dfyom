/**
 * A setup's work zero on stock an earlier setup cut away (hardening DF952): the zero lies on an
 * edge of the raw stock, and the stock side that makes the edge has nothing left to touch off on
 * when the setup starts. Only what is known: a zero off the stock's edges, on an alignment point,
 * a tilted setup or an uncertain face (`FlatPatches.stockFace`) gives no finding. Pure.
 * Doc: docs/modes/alignment.md#validity-already-cut-and-reachable
 */
import {
  DIRECTION_LABEL,
  faceFrame,
  localStock,
  oppositeDirection,
  type Direction,
} from '../geometry/face'
import { line, regionArea, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import type { FlatPatches } from '../geometry/flat-patch'
import type { Vec2, Vec3 } from '../geometry/model'
import { setupOrientation } from '../toolpath/wcs'
import { setupAlignment } from './alignment'
import { designIdOf } from './as-cut'
import type { PlanWarning } from './checks'
import { planOperationLabel } from './labels'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { setupDirection, setupRotation } from './setups'

/** Within this (mm) the zero is on the stock's edge. */
const ON_EPS = 1e-6
/** A side stands where a patch at least this wide (mm) is left to touch. */
const USABLE = 1
/** The corner stands while a side reaches this close to it (mm): a chamfered edge is no finding. */
const CORNER = 5

/** "Profile 1", "Profile 1 and Pocket 2": the operations as messages name them. */
export const takenByText = (plan: LoadedPlan, ids: readonly string[]): string =>
  ids.map((id) => planOperationLabel(plan.dto.design.part, [designIdOf(id)])).join(' and ')

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** The band of `side`'s face next to its edge with the face of `beside` (face frame). */
function edgeBand(side: Direction, beside: Direction, stock: LoadedStock): Region {
  const f = faceFrame(side, stock)
  const n = faceFrame(beside, stock).n
  const size = localStock(side, stock)
  const alongU = dot(n, f.u) !== 0
  const full = alongU ? size.length : size.width
  const [lo, hi] = dot(n, alongU ? f.u : f.v) > 0 ? [full - CORNER, full] : [0, CORNER]
  const p: Vec2[] = alongU
    ? [
        [lo, 0],
        [hi, 0],
        [hi, size.width],
        [lo, size.width],
      ]
    : [
        [0, lo],
        [size.length, lo],
        [size.length, hi],
        [0, hi],
      ]
  return {
    pieces: [{ outer: { elements: p.map((a, i) => line(a, p[(i + 1) % 4]!)) }, holes: [] }],
  }
}

type LoadedStock = Parameters<typeof localStock>[1]

/** The finding of one setup as it starts; `patches` hold every cut before it, all six faces. */
export function zeroCutAway(
  plan: LoadedPlan,
  setup: SetupDTO,
  stock: LoadedStock,
  patches: FlatPatches,
  port: Region2dPort,
): PlanWarning | undefined {
  if (setup.plane !== undefined) return undefined
  const a = setupAlignment(plan, setup, port)
  // a zero on an alignment point is sighted there; whether it exists has its own rules
  if (a.zeroPoint !== undefined) return undefined
  const o = setupOrientation(setupDirection(setup), setupRotation(setup), stock)
  const sideAt = (at: number, size: number, low: Direction): Direction | undefined =>
    Math.abs(at) <= ON_EPS
      ? low
      : Math.abs(at - size) <= ON_EPS
        ? oppositeDirection(low)
        : undefined
  const sides = [
    { axis: 'x', side: sideAt(a.zero[0], o.size[0], oppositeDirection(o.right)) },
    { axis: 'y', side: sideAt(a.zero[1], o.size[1], o.front) },
  ] as const
  /** Whether nothing wide enough is left of `region`; unknown (a failed offset) is no. */
  const gone = (region: Region): boolean =>
    regionArea(region) <= 0 ||
    port.offset(region, -USABLE / 2).mapOr(false, (r) => regionArea(r) <= 0)

  const lost: { axis: string; side: Direction; by: readonly string[] }[] = []
  for (const { axis, side } of sides) {
    if (side === undefined) continue
    const left = patches.stockFace(side)
    if (left !== undefined && left.takenBy.length > 0 && gone(left.patch))
      lost.push({ axis, side, by: left.takenBy })
  }
  const found = (axes: string, what: string, by: readonly string[], fix: string): PlanWarning => ({
    code: 'plan.alignment',
    field: 'alignment',
    severity: 'warning',
    rule: 'zeroCutAway',
    message: `${setup.name} is zeroed on ${what}, which ${takenByText(plan, by)} cut away in an earlier setup: ${fix}`,
    params: { setupId: setup.id, axes, by: by.join(',') },
  })
  const order = `machine ${setup.name} before it, or move the work zero to an edge that still stands`
  if (lost.length > 0)
    return found(
      lost.map((l) => l.axis).join(''),
      lost
        .map((l) => `the stock's ${DIRECTION_LABEL[l.side]} side (${l.axis.toUpperCase()})`)
        .join(' and '),
      [...new Set(lost.flatMap((l) => l.by))],
      order,
    )
  // both sides stand somewhere, but not at the corner they share
  const [x, y] = [sides[0].side, sides[1].side]
  if (x === undefined || y === undefined) return undefined
  // named as the app names corners: top or bottom, front or back, left or right
  const corner = [x, y]
    .sort((p, q) => q.charCodeAt(1) - p.charCodeAt(1))
    .map((d) => DIRECTION_LABEL[d])
    .join(' ')
  for (const [side, beside] of [
    [x, y],
    [y, x],
  ] as const) {
    const left = patches.stockFace(side)
    if (left === undefined || left.takenBy.length === 0) continue
    const near = port.intersect(left.patch, edgeBand(side, beside, stock))
    if (near.isOk() && gone(near.unwrap()))
      return found(
        'corner',
        `the stock's ${corner} corner`,
        left.takenBy,
        `touch off X and Y apart, on what still stands of the two sides, or machine ${setup.name} before it`,
      )
  }
  return undefined
}
