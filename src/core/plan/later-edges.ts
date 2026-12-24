/**
 * The edges of a setup's chamfers and fillets that a later operation makes (DF1337): it cuts the
 * face the edge lies on down to it, so until then its metal stands over the edge.
 * Doc: docs/modes/safe-links.md#material-check-df224
 */
import type { Vec3 } from '../geometry/model'
import { surfaceParts } from '../geometry/surface-shape'
import type { EdgePlace, UncutEdges } from '../toolpath/material-check'
import { toWcs, zeroZ, type SetupWcs } from '../toolpath/wcs'
import { cutTest } from './cut'
import type { PlanOperationInput } from './inputs'
import { planOpLabel } from './labels'
import type { LoadedPlan } from './plan'
import { stepdownOf } from './standing-material'

/** Places along an edge this far apart (mm), and as far from its ends. */
const APART = 1
/** The metal over a place is read this far into the part (mm): a cell wholly past the edge. */
const INSIDE = 0.75

/** Per index of `all` (a setup's operations or sections in machining order): those edges. */
export function laterEdges(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  wcs: SetupWcs,
): ReadonlyMap<number, UncutEdges> {
  const out = new Map<number, UncutEdges>()
  const first = all[0]
  if (first === undefined || first.setup.tilt !== undefined) return out
  const isCut = cutTest(plan.dto.design.part)
  const at = plan.setups.findIndex((s) => s.id === first.setup.id)
  const setupsAfter = plan.setups.slice(at + 1).flatMap((s) => s.operations)
  const has = (input: PlanOperationInput, id: string) => input.operations.some((o) => o.id === id)
  /** The operation that makes the face `id` owns, when nothing of it is cut before the `i`th. */
  const later = (id: string, i: number): string | undefined => {
    const own = all.flatMap((x, k) => (has(x, id) ? [{ x, k }] : []))
    if (own.some(({ x, k }) => k <= i || x.cut === true)) return undefined
    const op =
      own.length > 0
        ? plan.setups[at]?.operations.find((o) => o.id === own[0]!.x.planOperationId)
        : setupsAfter.find((o) => o.designOperationIds.includes(id) && !isCut(o))
    return op === undefined ? undefined : planOpLabel(plan.dto.design.part, op)
  }
  const z0 = zeroZ(first.setup.zero)
  for (const [i, input] of all.entries()) {
    if (input.kind !== 'chamfer' || input.edges === undefined || input.cut === true) continue
    if (input.strategy.kind !== 'chamfer') continue
    const places: EdgePlace[] = []
    for (const run of [...input.edges.values()].flat()) {
      const owner = surfaceParts(run.face).owner
      const name = owner === undefined ? undefined : later(owner, i)
      if (name === undefined) continue
      const points = run.points.map((p): Vec3 => {
        const [x, y] = toWcs([p[0], p[1]], wcs)
        return [x, y, p[2] - z0]
      })
      places.push(...placesAlong(points, name))
    }
    if (places.length === 0) continue
    out.set(i, { places, planned: Math.max(input.strategy.cutDepth, stepdownOf(input)) })
  }
  return out
}

/** Places along an edge, the part on its right (`PartEdge.points`: the air is on its left). */
function placesAlong(points: readonly Vec3[], later: string): EdgePlace[] {
  const out: EdgePlace[] = []
  let next = APART
  let done = 0
  for (let k = 0; k + 1 < points.length; k++) {
    const [a, b] = [points[k]!, points[k + 1]!]
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
    const l = Math.hypot(dx, dy)
    for (; next <= done + l && l > 0; next += APART) {
      const u = (next - done) / l
      const at: Vec3 = [a[0] + dx * u, a[1] + dy * u, a[2] + (b[2] - a[2]) * u]
      const into = [at[0] + (dy / l) * INSIDE, at[1] - (dx / l) * INSIDE] as const
      out.push({ at, into, later })
    }
    done += l
  }
  return out
}
