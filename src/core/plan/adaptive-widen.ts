/**
 * AC7b (ACQ13): `plan.adaptiveWiden`, the finding of an adaptive roughing profile whose slot was
 * widened into the offcut but is cut by its offset passes all the same: the widened band left the
 * tool too little room to turn somewhere (the clearing's fallback). It names what narrowed the
 * band (the workholding items, the part's other operations, the alignment aids), or the slot's own
 * shape when nothing did. Needs the toolpath (current in the cache) and the 2D port.
 * Doc: docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes
 */
import type { Region2dPort } from '../geometry/2d/port'
import { isRegion2dTrap } from '../geometry/2d/traps'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import type { SingleRequest } from '../toolpath/request'
import type { WidenKept } from '../toolpath/widen-slot'
import { trapFinding, type PlanWarning } from './checks'
import type { PlanOperationInput } from './inputs'
import { aidName, planOperationLabel, planOpLabel } from './labels'
import type { LoadedPlan } from './plan'
import { setupWorkholding } from './workholding/setup'

/** The names of `kept`, joined ("Toe clamp 1, Hole 2 and Registration hole 1"). */
function keptNames(plan: LoadedPlan, setupId: string, kept: readonly WidenKept[]): string {
  const setup = plan.setups.find((s) => s.id === setupId)
  const items = setup === undefined ? [] : setupWorkholding(setup, plan).items
  const names = [
    ...new Set(
      kept.map((k) =>
        k.kind === 'item'
          ? (items.find((i) => i.id === k.id)?.name ?? 'an item')
          : k.kind === 'aid'
            ? (aidName(plan.dto, k.id).aid?.name ?? 'an aid')
            : planOperationLabel(plan.dto.design.part, [k.id]),
      ),
    ),
  ]
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`
}

export function widenFindings(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  current: (input: PlanOperationInput) => Toolpath | undefined,
  port: Region2dPort,
): PlanWarning[] {
  const out: PlanWarning[] = []
  for (const input of inputs) {
    if (input.kind !== 'profile' || input.strategy.kind !== 'profile') continue
    if (input.strategy.clearing !== 'adaptive') continue
    const tp = current(input)
    if (tp?.adaptiveFallbacks === undefined) continue
    const request = toGeneratorInputs(input, port)
    if (request.isErr()) {
      // DF630: a 2D-library trap is reported, never read as "nothing widened"
      if (isRegion2dTrap(request.unwrapErr()))
        out.push(trapFinding(request.unwrapErr(), input.planOperationId))
      continue
    }
    const r = request.unwrap()
    const parts: readonly SingleRequest[] = r.kind === 'group' ? r.parts : [r]
    const widened = parts.filter((p) => p.widen !== undefined)
    if (widened.length === 0) continue
    const kept = widened.flatMap((p) => p.widen!.kept)
    const name = planOpLabel(plan.dto.design.part, {
      designOperationIds: input.operations.map((o) => o.id),
      ...aidName(plan.dto, input.planOperationId),
    })
    const why =
      kept.length === 0
        ? 'the slot is too narrow in places to widen it for adaptive clearing'
        : `${keptNames(plan, input.setup.id, kept)} ${kept.length === 1 ? 'leaves' : 'leave'} too little room to widen it for adaptive clearing`
    out.push({
      code: 'plan.adaptiveWiden',
      severity: 'warning',
      message: `${name} roughs its slot by offset passes: ${why}`,
      planOperationId: input.planOperationId,
      rule: 'fallback',
      params: {
        setupId: input.setup.id,
        kept: kept.map((k) => `${k.kind}:${k.id}`).join(','),
        fallbacks: [...new Set(tp.adaptiveFallbacks)].join(','),
      },
    })
  }
  return out
}
