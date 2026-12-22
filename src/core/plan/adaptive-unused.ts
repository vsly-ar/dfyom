/**
 * DF1161: `plan.adaptiveUnused`, the note that a flat pocket set to adaptive clearing is cut by
 * offset rings throughout, and why: what the generator found (its fallback), or what kept the
 * request from asking for it (workholding, earlier cuts). A pocket cut adaptively in part is not
 * named, nor a sloped floor (its levels choose for themselves). Needs the toolpath (current in
 * the cache) and the 2D port. Doc: docs/plans/proposal-adaptive-clearing.md#partly-cleared-pockets-df1161
 */
import type { Region2dPort } from '../geometry/2d/port'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { AdaptiveFallback, Toolpath } from '../toolpath/model'
import type { SingleRequest } from '../toolpath/request'
import { roomForAdaptive } from '../toolpath/requests/pocket'
import type { PlanWarning } from './checks'
import type { PlanOperationInput } from './inputs'
import { aidName, planOpLabel } from './labels'
import type { LoadedPlan } from './plan'

type Reason = AdaptiveFallback | 'workholding' | 'cleared'

const WHY: Record<Reason, string> = {
  narrow: 'the tool has too little room to turn in it (a slot under about two diameters, a neck)',
  boundary: 'its corners are too sharp for the load limit',
  stalled: 'its passes would leave material',
  workholding: 'the clearing goes round the workholding there',
  cleared: 'earlier cuts left a rest it cannot follow',
}

/** Whether a request clears a pocket by rings although its feeds are rated adaptive. */
const ringsAsked = (r: SingleRequest): boolean =>
  r.kind === 'regionPocket' &&
  r.inputs[0]?.cutting.adaptive !== undefined &&
  r.inputs.every((i) => i.strategy.clearing !== 'adaptive')

/** Whether the tool has room to turn in every region a pocket's request clears. */
const fits = (r: SingleRequest, port: Region2dPort): boolean =>
  r.kind !== 'regionPocket' ||
  r.inputs.every((i) =>
    roomForAdaptive(port, i.operation.region, i.tool.diameter / 2, i.strategy.finishAllowance),
  )

export function adaptiveUnusedFindings(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  current: (input: PlanOperationInput) => Toolpath | undefined,
  port: Region2dPort,
): PlanWarning[] {
  const out: PlanWarning[] = []
  for (const input of inputs) {
    if (input.kind !== 'pocket' || input.strategy.kind !== 'pocket') continue
    if (input.strategy.clearing !== 'adaptive') continue
    if (input.operations.some((o) => o.kind === 'pocket' && o.slope !== undefined)) continue
    const tp = current(input)
    if (tp === undefined) continue
    let reason: Reason | undefined =
      tp.adaptiveUnused === true ? (tp.adaptiveFallbacks?.[0] ?? 'narrow') : undefined
    if (reason === undefined) {
      // a request that fails is reported where it is generated
      const request = toGeneratorInputs(input, port)
      if (request.isErr()) continue
      const r = request.unwrap()
      const parts: readonly SingleRequest[] = r.kind === 'group' ? r.parts : [r]
      const rings = parts.find(ringsAsked)
      if (rings === undefined) continue
      reason = !fits(rings, port)
        ? 'narrow'
        : (rings.unmachined?.length ?? 0) > 0
          ? 'workholding'
          : 'cleared'
    }
    const name = planOpLabel(plan.dto.design.part, {
      designOperationIds: input.operations.map((o) => o.id),
      ...aidName(plan.dto, input.planOperationId),
    })
    out.push({
      code: 'plan.adaptiveUnused',
      severity: 'info',
      message: `${name} is set to adaptive clearing but cleared by offset rings at the slot values: ${WHY[reason]}`,
      planOperationId: input.planOperationId,
      field: 'clearing',
      rule: reason,
      params: { setupId: input.setup.id },
    })
  }
  return out
}
