/**
 * `plan.facingClosed` (DF998, info): a facing that stops at a side of the part frame, so its
 * overshoot is not cut there and its tool leaves the frame's corners round; the rule is the reason
 * (`FacingClosed`). Doc: docs/plans/proposal-stock-and-part.md#a-facing-and-the-hold-of-the-other-face-df998
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { FacingClosed } from '../toolpath/requests/waste'
import type { PlanWarning } from './checks'
import { evaluateOperation } from './evaluate'
import type { LoadedPlan } from './plan'
import { planFacingClosed } from './pocket-opening'

const WHY: Record<FacingClosed['reason'], (profile: string) => string> = {
  order: (p) => `${p}, whose tabs or skin hold the part, is not cut after it`,
  depth: () => 'it reaches the tabs or skin that hold the part',
  region: (p) => `it covers only a part of the frame over the tabs or skin of ${p}`,
  otherFace: (p) => `${p} holds the part from a side face or a plane`,
  earlier: () => 'what earlier runs cut there is not known',
}

export function facingFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  if (port === undefined) return []
  return plan.operations.flatMap((op) =>
    op.designOperationIds.flatMap((id): PlanWarning[] => {
      const d = plan.part.operations.find((o) => o.id === id)
      if (d?.kind !== 'facing') return []
      const closed = planFacingClosed(plan, id, port)
      if (closed === undefined) return []
      const { strategy } = evaluateOperation(plan, op, undefined, undefined, undefined, port)
      const overshoot = strategy.kind === 'facing' ? strategy.overshoot : 0
      const { reason, profile } = closed
      return [
        {
          code: 'plan.facingClosed',
          severity: 'info',
          planOperationId: op.id,
          field: 'strategy.overshoot',
          rule: reason,
          message:
            `${id} stops at the part frame, without its overshoot, and leaves the frame's corners ` +
            `round: ${WHY[reason](profile ?? '')}`,
          params: { operation: id, overshoot, ...(profile === undefined ? {} : { profile }) },
        },
      ]
    }),
  )
}
