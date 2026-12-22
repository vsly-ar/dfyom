/**
 * DF1207: which flat pockets a sloped one is cut out of. A slope that falls into a pocket cut
 * before it is cleared from there (DF1110), so that pocket must be whole by then: with its walls
 * still to come, the wall allowance stands along the slope and closes it again. A shared pass may
 * therefore not put a sloped operation between the passes of such a neighbour (`splitBySlope`).
 * Doc: docs/modes/sloped-floor.md#beside-an-earlier-cut-df1110
 */
import { toGeometryInput } from '../design/geometry-input'
import type { Operation, Part } from '../design/operation'
import { outline } from '../design/placed'
import { Stock } from '../library/stock'
import { operationApproaches } from './order'
import type { PassDTO, PlanDTO, PlanOperationDTO } from './plan.dto'

/** Bounds this close (mm) touch. */
const TOUCH = 0.05

const slopeOf = (o: Operation) => (o.kind === 'pocket' || o.kind === 'facing' ? o.slope : undefined)
const isFlat = (o: Operation) =>
  (o.kind === 'pocket' || (o.kind === 'facing' && o.region !== undefined)) && o.slope === undefined

/**
 * Per sloped plan operation, the flat pockets and region facings of its approach whose outline's
 * bounds touch its own; all of them where the outlines are unknown. Empty without a slope.
 */
export function slopeNeighbours(
  plan: Pick<PlanDTO, 'design' | 'snapshots'>,
  planOps: readonly PlanOperationDTO[],
  part: Part,
): ReadonlyMap<string, ReadonlySet<string>> {
  const out = new Map<string, Set<string>>()
  if (!part.operations.some((o) => slopeOf(o) !== undefined)) return out
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const approach = operationApproaches(planOps, part)
  const copy = plan.snapshots.find((s) => s.id === plan.design.part.stock)?.values
  const input =
    copy?.kind === 'stock'
      ? Stock.fromDTO(copy).andThen((s) => toGeometryInput(part, s))
      : undefined
  const bounds = new Map(
    input === undefined || input.isErr()
      ? []
      : input.unwrap().operations.map((g) => [g.id, outline(g, input.unwrap().stock)] as const),
  )
  const touch = (a: string, b: string): boolean => {
    const x = bounds.get(a)
    const y = bounds.get(b)
    if (x === undefined || y === undefined) return true
    return [0, 1].every((k) => x.min[k]! <= y.max[k]! + TOUCH && y.min[k]! <= x.max[k]! + TOUCH)
  }
  const designs = (p: PlanOperationDTO, is: (o: Operation) => boolean) =>
    p.designOperationIds.filter((d) => {
      const o = byId.get(d)
      return o !== undefined && is(o)
    })
  for (const s of planOps) {
    const slopes = designs(s, (o) => slopeOf(o) !== undefined)
    if (slopes.length === 0) continue
    const beside = planOps.filter(
      (f) =>
        f.id !== s.id &&
        approach.get(f.id) === approach.get(s.id) &&
        designs(f, isFlat).some((d) => slopes.some((q) => touch(q, d))),
    )
    if (beside.length > 0) out.set(s.id, new Set(beside.map((f) => f.id)))
  }
  return out
}

/**
 * The pairs (sloped operation, neighbour) of `passes`, in machining order, where the sloped
 * operation starts after the neighbour has and before the neighbour is whole.
 */
export function splitBySlope(
  passes: readonly PassDTO[],
  beside: ReadonlyMap<string, Iterable<string>> | undefined,
): ReadonlySet<string> {
  const out = new Set<string>()
  if (beside === undefined || beside.size === 0) return out
  const cuts = passes.filter((p) => p.enabled && p.type !== 'skin')
  // (within a shared pass the targets are cut in their order)
  const at = cuts.flatMap((p) => p.targets.map((t) => t.op))
  for (const [s, flats] of beside) {
    const first = at.indexOf(s)
    if (first < 0) continue
    for (const f of flats) {
      const from = at.indexOf(f)
      if (from >= 0 && from < first && at.lastIndexOf(f) > first) out.add(`${s} ${f}`)
    }
  }
  return out
}
