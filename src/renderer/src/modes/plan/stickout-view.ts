// What Plan and Run show of a tool's stickout (hardening DF945): the value and the (i)'s reason.
// Pure. Doc: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import { planOpLabel } from '../../../../core/plan/labels'
import { focusCountsFrom, laserOnly, zeroToolOf } from '../../../../core/plan/laser-marks'
import type { LoadedPlan } from '../../../../core/plan/plan'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { toolStickout, type PlanStickout } from '../../../../core/plan/stickout'
import { stickoutReason } from '../../../../core/plan/workholding/findings'
import type { UnitSystem } from '../../../../core/project/document'
import { stickoutMessages as m, stickoutValue } from '../../messages/stickout'

/** What decides the recommended stickout, in one sentence. */
export function stickoutWhy(plan: LoadedPlan, s: PlanStickout, port?: Region2dPort): string {
  if (s.limit !== 'need') return m.why[s.limit]
  const { cause } = s.need
  const op = plan.setups.flatMap((x) => x.operations).find((o) => o.id === cause.planOperationId)
  if (op === undefined) return m.what
  const reason = stickoutReason(plan, op, cause, port)
  return reason.kind === 'workholding' && reason.itemName !== undefined
    ? m.why.workholding(reason.part ?? 'nut', reason.itemName)
    : m.why.cut(planOpLabel(plan.dto.design.part, op))
}

/** The (i) of a tool's stickout: set or not, what decides it, the tool's range. */
export function stickoutInfo(
  plan: LoadedPlan,
  s: PlanStickout,
  units: UnitSystem,
  opts: { readonly exact?: boolean; readonly port?: Region2dPort | undefined } = {},
): string {
  const v = (mm: number) => stickoutValue(mm, units)
  return [
    ...(opts.exact === true ? [m.exact] : []),
    ...(s.source === 'set' ? [m.set(v(s.recommended))] : []),
    stickoutWhy(plan, s, opts.port),
    m.range(v(s.range.min), v(s.range.max)),
  ].join(' ')
}

/** The first tool of a setup's program, as Run names it before Start. */
export function firstToolStickout(
  plan: LoadedPlan,
  setup: SetupDTO,
  first: string | undefined,
  port?: Region2dPort,
): { readonly stickout: number; readonly exact: boolean } | undefined {
  if (laserOnly(setup)) {
    const zero = zeroToolOf(plan, setup, port)?.tool
    return zero === undefined || zero.zeroing === 'leg' || zero.stickout === undefined
      ? undefined
      : { stickout: zero.stickout, exact: true }
  }
  if (first === undefined) return undefined
  return toolStickout(plan, first, port).mapOr<
    { readonly stickout: number; readonly exact: boolean } | undefined
  >(undefined, (s) => ({
    stickout: s.stickout,
    exact: focusCountsFrom(plan, first, s.stickout, port),
  }))
}
