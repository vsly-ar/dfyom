/**
 * The order parts are freed in (OSQ7): each skin pass's targets by the area their profile encloses,
 * smallest first, and a setup's skin passes by their largest. What lies inside an outline encloses
 * less than it, so an opening is always cut before the part around it comes loose; and a small part,
 * the first to move, is cut while the sheet is still stiff.
 * Doc: docs/modes/onion-skin.md#plan
 */
import { partFromDTO } from '../../design/operation'
import { placeShape } from '../../design/placement'
import type { Region2dPort } from '../../geometry/2d/port'
import { signedArea } from '../../geometry/2d/model'
import type { PassDTO, PlanDTO } from '../plan.dto'

/** Sorts the skin passes of `plan` and their targets. Mutates `plan`. */
export function orderSkins(plan: PlanDTO, port: Region2dPort | undefined): void {
  const several = plan.setups.some(
    (s) => s.passes.filter((p) => p.type === 'skin').flatMap((p) => p.targets).length > 1,
  )
  if (!several || port === undefined) return
  const part = partFromDTO(plan.design.part).ok()
  if (part.isNone()) return
  const { operations, shapes } = part.unwrap()
  const area = new Map<string, number>()
  for (const o of operations) {
    if (o.kind !== 'profile' || o.skin === undefined) continue
    const placed = placeShape(port, o.shape, shapes).ok()
    // a shape that does not resolve stays last (the plan has its own finding for it)
    const outline = placed.isNone() ? undefined : placed.unwrap().outline
    area.set(
      o.id,
      outline?.kind === 'region'
        ? outline.region.pieces.reduce((a, p) => a + Math.abs(signedArea(p.outer)), 0)
        : Infinity,
    )
  }
  for (const s of plan.setups) {
    if (!s.passes.some((p) => p.type === 'skin')) continue
    const byId = new Map(s.operations.map((o) => [o.id, o]))
    const size = (op: string) =>
      Math.max(0, ...(byId.get(op)?.designOperationIds ?? []).map((d) => area.get(d) ?? 0))
    const largest = (p: PassDTO) => Math.max(...p.targets.map((t) => size(t.op)))
    for (const p of s.passes)
      if (p.type === 'skin') p.targets = [...p.targets].sort((a, b) => size(a.op) - size(b.op))
    s.passes = [
      ...s.passes.filter((p) => p.type !== 'skin'),
      ...s.passes.filter((p) => p.type === 'skin').sort((a, b) => largest(a) - largest(b)),
    ]
  }
}
