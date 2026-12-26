/**
 * DF1451: the copies of the parts a plan cuts together. Each planned part keeps out of the others'
 * frames (`operationFrames`) and of their copies beside those frames, as it does of the copies of a
 * part left out (`design.others`, DIR1). Read from the plan's own copy of each part, so a copy
 * switched off in the plan stays kept, and from the operations as the plan has them.
 * Doc: docs/plans/proposal-stock-and-part.md#copies-outside-the-frame-dir1
 */
import { boxesOutside, copiesOutside, outermost } from '../design/copies-outside'
import { frameFromDTO, type PartFrame } from '../design/operation'
import { frameRectOf, type StockRect } from '../design/shared-stock'
import type { Region2dPort } from '../geometry/2d/port'
import { portMemo } from '../geometry/2d/traps'
import { operationFrames, type LoadedPlan } from './plan'
import { frameOfRect, partIndexOf } from './plan-parts'
import { planGeometry } from './through'
import { withoutHolding } from './unheld'

const memo = portMemo<LoadedPlan, readonly (readonly StockRect[])[]>()

/** The boxes (stock coordinates, mm) of each planned part's copies; none in a plan of one part. */
export function plannedCopies(
  plan: LoadedPlan,
  port?: Region2dPort,
): readonly (readonly StockRect[])[] {
  const { parts } = plan.dto.design
  if (parts === undefined) return []
  const view = withoutHolding(plan)
  return memo(view, port, () => {
    const snapshots = Object.fromEntries(view.dto.snapshots.map((s) => [s.id, s]))
    const geometry = [...planGeometry(view, port).values()]
    const stock = {
      length: view.stock.length.canonical,
      width: view.stock.width.canonical,
      thickness: view.stock.thickness.canonical,
    }
    return parts.map(({ taken }, i) => {
      if (taken.frame === undefined) return []
      const own = geometry.filter((g) => partIndexOf(g.id) === i)
      return outermost([
        ...copiesOutside({ snapshots }, taken, port),
        ...boxesOutside(view.part.operations, own, stock, frameRectOf(taken, view.stock)),
      ])
    })
  })
}

/**
 * The frame of the part design operation `id` belongs to, and every rectangle its toolpath keeps
 * out of: the other parts' frames and copies, planned or left out.
 */
export function keepOutFrames(
  plan: LoadedPlan,
  id: string,
  port?: Region2dPort,
): { readonly frame?: PartFrame; readonly others: readonly PartFrame[] } {
  const { others, ...own } = operationFrames(plan, id)
  const copies = copyFrames(plan, port).filter((_, i) => i !== partIndexOf(id))
  return { ...own, others: [...others, ...copies.flat()] }
}

const frames = new WeakMap<object, readonly (readonly PartFrame[])[]>()

/** `plannedCopies` as part frames, made once per plan. */
function copyFrames(plan: LoadedPlan, port?: Region2dPort): readonly (readonly PartFrame[])[] {
  const copies = plannedCopies(plan, port)
  const known = frames.get(copies)
  if (known !== undefined) return known
  const made = copies.map((rects) =>
    rects.flatMap((r) =>
      frameFromDTO(frameOfRect(r)).mapOr<PartFrame[]>([], (f) => (f === undefined ? [] : [f])),
    ),
  )
  frames.set(copies, made)
  return made
}
