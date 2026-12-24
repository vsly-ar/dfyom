/**
 * DF1161, DF1325: `plan.adaptiveUnused`, the note that a flat pocket or a profile set to adaptive
 * clearing is cut by offset passes throughout, and why: what the generator found (its fallback), or what kept the
 * request from asking for it (workholding, earlier cuts). A pocket cut adaptively in part is not
 * named, nor a sloped floor (its levels choose for themselves). Needs the toolpath (current in
 * the cache) and the 2D port. Doc: docs/plans/proposal-adaptive-clearing.md#partly-cleared-pockets-df1161
 * and #slots-that-fall-back-whole-df1325
 */
import type { Region2dPort } from '../geometry/2d/port'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { AdaptiveFallback, Toolpath } from '../toolpath/model'
import { slotBand, type RegionProfileInput } from '../toolpath/region-profile'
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

/**
 * Whether a request clears a pocket by rings although its feeds are rated adaptive, or a profile
 * by the clipped passes of its rest.
 */
const ringsAsked = (r: SingleRequest): boolean =>
  r.kind === 'regionPocket'
    ? r.inputs[0]?.cutting.adaptive !== undefined &&
      r.inputs.every((i) => i.strategy.clearing !== 'adaptive')
    : r.kind === 'regionProfile' && r.inputs.some((i) => i.operation.restAfter !== undefined)

/** Whether the tool has room to turn in every region a pocket's request clears. */
const fits = (r: SingleRequest, port: Region2dPort): boolean =>
  r.kind !== 'regionPocket' ||
  r.inputs.every((i) =>
    roomForAdaptive(port, i.operation.region, i.tool.diameter / 2, i.strategy.finishAllowance),
  )

/**
 * DF1325: a slot width (mm, rounded up to 0.1) in which the tool has room to turn all along a
 * profile that fell back as too narrow: undefined where that is not certain (an opening too
 * small for it) or its slot is as wide already.
 */
export function turningSlot(i: RegionProfileInput, port: Region2dPort): number | undefined {
  const { operation: op, tool } = i
  const a = i.strategy.finishAllowance
  // what `slotBand` adds past the slot, and the allowance on both walls
  const least = 2 * tool.diameter + (op.closed && op.side !== 'on' ? a : 2 * a)
  // past the exact width, where the tool's centre has just no room left
  const slotWidth = Math.ceil(least * 10 + 1e-3) / 10
  if (slotWidth <= op.slotWidth) return undefined
  return port
    .normalise(op.closed ? [op.chain] : [])
    .andThen((loop) => slotBand(port, { ...op, slotWidth }, loop, a))
    .mapOr(false, (band) => roomForAdaptive(port, band, tool.diameter / 2, a))
    ? slotWidth
    : undefined
}

/** The widest `turningSlot` of the profiles in a request; undefined unless each has one. */
function slotFor(parts: readonly SingleRequest[], port: Region2dPort): number | undefined {
  const inputs = parts.flatMap((r) => (r.kind === 'regionProfile' ? r.inputs : []))
  const widths = inputs.map((i) => turningSlot(i, port))
  return widths.length === 0 || widths.includes(undefined)
    ? undefined
    : Math.max(...widths.map((w) => w ?? 0))
}

export function adaptiveUnusedFindings(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  current: (input: PlanOperationInput) => Toolpath | undefined,
  port: Region2dPort,
): PlanWarning[] {
  const out: PlanWarning[] = []
  for (const input of inputs) {
    const s = input.strategy
    if ((s.kind !== 'pocket' && s.kind !== 'profile') || input.kind !== s.kind) continue
    if (s.clearing !== 'adaptive') continue
    const profile = s.kind === 'profile'
    if (input.operations.some((o) => o.kind === 'pocket' && o.slope !== undefined)) continue
    const tp = current(input)
    if (tp === undefined) continue
    let reason: Reason | undefined =
      tp.adaptiveUnused === true ? (tp.adaptiveFallbacks?.[0] ?? 'narrow') : undefined
    // only its generator can keep a roughing profile from adaptive
    if (
      profile &&
      reason === undefined &&
      input.operations.every((o) => o.kind === 'profile' && o.roughing === true)
    )
      continue
    let slot: number | undefined
    if (reason === undefined || profile) {
      // a request that fails is reported where it is generated
      const request = toGeneratorInputs(input, port)
      if (request.isErr()) continue
      const r = request.unwrap()
      const parts: readonly SingleRequest[] = r.kind === 'group' ? r.parts : [r]
      // AC7b: a widened slot has its own warning
      if (parts.some((p) => p.widen !== undefined)) continue
      if (reason === 'narrow') slot = slotFor(parts, port)
      if (reason === undefined) {
        const rings = parts.find(ringsAsked)
        if (rings === undefined) continue
        reason = !fits(rings, port)
          ? 'narrow'
          : (rings.unmachined?.length ?? 0) > 0
            ? 'workholding'
            : 'cleared'
      }
    }
    const name = planOpLabel(plan.dto.design.part, {
      designOperationIds: input.operations.map((o) => o.id),
      ...aidName(plan.dto, input.planOperationId),
    })
    out.push({
      code: 'plan.adaptiveUnused',
      severity: 'info',
      message:
        `${name} is set to adaptive clearing but ${profile ? 'cut by offset passes' : 'cleared by offset rings'} at the slot values: ${WHY[reason]}` +
        (slot === undefined ? '' : `; a slot ${slot} mm wide has room`),
      planOperationId: input.planOperationId,
      field: 'clearing',
      rule: reason,
      params: {
        setupId: input.setup.id,
        // the pass the clearing is set on (the roughing's names itself in the field)
        pass: profile ? 'profile' : 'clear',
        ...(slot === undefined ? {} : { slot }),
      },
    })
  }
  return out
}
