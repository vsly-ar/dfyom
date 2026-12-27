/**
 * UXP13, QL3: which design item a plan operation cuts, and which plan operation cuts a design
 * operation, by id: the way from Plan to Design and back. Ids are resolved through the part they
 * belong to (`idsByPart`), so a plan of several parts names each part's own operation.
 * Doc: docs/conventions/ui.md#between-design-and-plan-uxp13
 */
import { copySource } from '../design/clones/copies'
import type { ProjectDoc } from '../project/document'
import type { PlanDTO } from './plan.dto'
import { idsByPart } from './plan-parts'

/** An item of a design part: an operation's or a feature's id. */
export interface DesignItem {
  readonly partId: string
  readonly id: string
}

/**
 * The design item to edit for operation `id` of `plan`'s own part copy: the operation, or the
 * feature that owns it; for an operation repeated by a Clones, its source's. Undefined once the
 * design no longer has it.
 */
export function designItemOf(
  doc: Pick<ProjectDoc, 'parts'>,
  plan: Pick<PlanDTO, 'design'>,
  id: string,
): DesignItem | undefined {
  const [own] = idsByPart(plan, [id])
  const merged = own?.ids[0]
  if (own === undefined || merged === undefined) return undefined
  const part = Object.hasOwn(doc.parts, own.partId) ? doc.parts[own.partId] : undefined
  const op = part?.operations.find((o) => o.id === (copySource(merged) ?? merged))
  if (part === undefined || op === undefined) return undefined
  const feature = part.features?.find((f) => f.id === op.featureId)
  return { partId: own.partId, id: feature?.id ?? op.id }
}

/**
 * By design operation id of part `partId`: the first plan operation, in machining order, that cuts
 * it. Alignment aids cut no design operation.
 */
export function planOperationsByDesign(
  plan: Pick<PlanDTO, 'design' | 'setups'>,
  partId: string,
): Map<string, string> {
  const out = new Map<string, string>()
  for (const o of plan.setups.flatMap((s) => s.operations)) {
    if (o.aid !== undefined) continue
    const own = idsByPart(plan, o.designOperationIds).find((p) => p.partId === partId)
    for (const id of own?.ids ?? []) if (!out.has(id)) out.set(id, o.id)
  }
  return out
}
