/**
 * The step a plan selection stands for (hardening DF1125): the plan operations cut at the end of
 * the selected operation or setup, in machining order, for the part drawn in Plan's 3D view. An
 * operation counts as cut from its last pass that shapes the part (decorative, skin and laser
 * passes, which run last, do not hold it back). Operations marked cut are always cut.
 * Doc: docs/plans/proposal-part-at-step.md#what-each-selection-shows
 */
import { cutTest } from './cut'
import { isDecorType, isLaserType } from './passes/model'
import { orderedPasses } from './passes/persisted'
import type { PlanDTO, PlanOperationDTO, SetupDTO } from './plan.dto'

export interface PlanStep {
  readonly planOperationIds: ReadonlySet<string>
  /** Their design operations: what `partAtStep` cuts. */
  readonly designOperationIds: readonly string[]
}

/** The setup's operations by the place of their last shaping pass. */
function inMachiningOrder(setup: SetupDTO): PlanOperationDTO[] {
  const end = new Map<string, number>()
  orderedPasses(setup).forEach((p, i) => {
    if (!p.enabled || p.type === 'skin' || isDecorType(p.type) || isLaserType(p.type)) return
    for (const t of p.targets) end.set(t.op, i)
  })
  // one without such a pass (an aid, a tile copy, all switched off) follows the one before it
  let last = -1
  const keyed = setup.operations.map((op) => {
    const at = end.get(op.id) ?? last
    last = Math.max(last, at)
    return { op, at }
  })
  return keyed.sort((a, b) => a.at - b.at).map((k) => k.op)
}

/**
 * The step at the end of `selected` (a plan operation or a setup): every operation up to it,
 * earlier setups included, and every one marked cut. An operation marked cut was cut before the
 * rest, so its step is the marked ones. Undefined for the plan, nothing or an unknown id: the
 * finished part.
 */
export function planStep(plan: PlanDTO, selected: string | null): PlanStep | undefined {
  if (selected === null) return undefined
  const isCut = cutTest(plan.design.part)
  const upTo: PlanOperationDTO[] = []
  let found = false
  for (const setup of plan.setups) {
    const ops = inMachiningOrder(setup)
    const at = ops.findIndex((o) => o.id === selected)
    found = at >= 0 || setup.id === selected
    upTo.push(...(at < 0 ? ops : ops.slice(0, at + 1)))
    if (found) break
  }
  if (!found) return undefined
  const all = plan.setups.flatMap((s) => s.operations)
  const chosen = all.find((o) => o.id === selected)
  const cut = all.filter(isCut)
  const done = chosen !== undefined && isCut(chosen) ? cut : [...cut, ...upTo]
  return {
    planOperationIds: new Set(done.map((o) => o.id)),
    designOperationIds: [...new Set(done.flatMap((o) => o.designOperationIds))],
  }
}

/** The steps a walk through the list comes to next: the next and the previous one. */
export function neighbourSteps(plan: PlanDTO, selected: string | null): PlanStep[] {
  const ids = plan.setups.some((s) => s.id === selected)
    ? plan.setups.map((s) => s.id)
    : plan.setups.flatMap((s) => inMachiningOrder(s).map((o) => o.id))
  const at = ids.findIndex((id) => id === selected)
  if (at < 0) return []
  return [ids[at + 1], ids[at - 1]].flatMap((id) => {
    const step = id === undefined ? undefined : planStep(plan, id)
    return step === undefined ? [] : [step]
  })
}
