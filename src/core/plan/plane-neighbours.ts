/**
 * DF1452: a cut on a user plane that enters another part on the stock (its frame or a copy beside
 * it, planned or left out) is refused before anything is generated. The cut is the design's own,
 * down to its floor along the plane's normal: there is no waste reach to take back, and the
 * overcut check cannot see it, as the evaluated part has the same cut in it.
 * Doc: docs/plans/proposal-stock-and-part.md#a-user-plane-cut-into-another-part-df1452
 */
import { cutEnters } from '../design/frame-findings'
import { frameRectOf, type StockRect } from '../design/shared-stock'
import type { Region2dPort } from '../geometry/2d/port'
import type { PlanWarning } from './checks'
import type { LoadedPlan } from './plan'
import { partIndexOf } from './plan-parts'
import { plannedCopies } from './planned-copies'
import { planGeometry } from './through'

interface Other {
  readonly id: string
  readonly name: string
  readonly rects: readonly StockRect[]
}

/** The parts on the stock with their places; `planned`: how many of them the plan cuts. */
export function placesOnStock(
  plan: LoadedPlan,
  port: Region2dPort | undefined,
): { readonly parts: readonly Other[]; readonly planned: number } {
  const copies = plannedCopies(plan, port)
  // a part without a frame has no place of its own (`dfm.partsOverlap` says so)
  const rects = (frame: Parameters<typeof frameRectOf>[0]['frame']): readonly StockRect[] =>
    frame === undefined ? [] : [frameRectOf({ frame }, plan.stock)]
  const planned = (plan.dto.design.parts ?? []).map(({ id, taken }, i) => ({
    id,
    name: taken.name,
    rects: [...rects(taken.frame), ...(copies[i] ?? [])],
  }))
  // a left-out part's copies are entries of their own (DIR1)
  const others = (plan.dto.design.others ?? []).map((o) => ({
    id: o.id,
    name: o.name,
    rects: rects(o.frame),
  }))
  return { parts: [...planned, ...others], planned: planned.length }
}

/** One error per operation on a user plane and other part it cuts into. */
export function planeNeighbourFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  const { design } = plan.dto
  if (design.parts === undefined && design.others === undefined) return []
  if ((design.part.planes ?? []).length === 0) return []
  const geometry = planGeometry(plan, port)
  const stock = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const { parts, planned } = placesOnStock(plan, port)
  const out: PlanWarning[] = []
  for (const op of plan.operations) {
    const said = new Set<string>()
    for (const id of op.designOperationIds) {
      const g = geometry.get(id)
      if (g?.plane === undefined) continue
      for (const [i, other] of parts.entries()) {
        if (said.has(other.id) || (i < planned && i === partIndexOf(id))) continue
        if (!other.rects.some((r) => cutEnters(g, stock, r, port))) continue
        said.add(other.id)
        out.push({
          code: 'plan.check',
          severity: 'error',
          message: `it cuts into ${other.name}, another part on this stock: move the parts apart or change the plane`,
          planOperationId: op.id,
          rule: 'planeCutsOtherPart',
          params: { operation: id, part: other.id, partName: other.name },
        })
      }
    }
  }
  return out
}
