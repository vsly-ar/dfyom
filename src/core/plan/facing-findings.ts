/**
 * `plan.facingClosed` (DF998, info): a facing that stops at a side of the part frame, so its
 * overshoot is not cut there and its tool leaves the frame's corners round; the rule is the reason
 * (`FacingClosed`). Doc: docs/plans/proposal-stock-and-part.md#a-facing-and-the-hold-of-the-other-face-df998
 */
import { flooredPlanOperation, floorPlanOperationId } from './passes/floor-tool'
import type { Region2dPort } from '../geometry/2d/port'
import { Quantity } from '../quantity/quantity'
import type { FacingClosed } from '../toolpath/requests/waste'
import type { PlanWarning } from './checks'
import { evaluateOperation } from './evaluate'
import { faceStays, toolFinishStepover } from './passes/facing-finish'
import { isDecorType, isLaserWorkType } from './passes/model'
import { settingsOf } from './passes/persisted'
import type { LoadedPlan } from './plan'
import { planFacingClosed } from './pocket-opening'
import { METALS } from './strategy'
import { setupWorkholding } from './workholding/setup'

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

/**
 * `plan.facingFinish` (DF988, info): a metal facing whose face stays and whose last level is cut
 * both ways, at the patterns' defaults (DF1002: the floor pass's, else the clearing's): plans
 * made before DF988. A pattern the user set, a
 * decorative pass on the face and a facing around workholding (cut in rings) are left alone.
 * Doc: docs/modes/plan-v0.1.md#a-face-that-stays-df988
 */
export function facingFinishFindings(plan: LoadedPlan): PlanWarning[] {
  if (!METALS.has(plan.stock.material.class)) return []
  const all = plan.dto.design.part.operations
  return plan.setups.flatMap((setup) => {
    const own = plan.operations.filter(
      (o) =>
        setup.operations.some((x) => x.id === o.id) && flooredPlanOperation(o.id) === undefined,
    )
    const faced = own.filter((o) =>
      faceStays(
        all.find((d) => d.id === o.designOperationIds[0]),
        all,
      ),
    )
    if (faced.length === 0 || setupWorkholding(setup, plan).prisms.length > 0) return []
    return faced.flatMap((op): PlanWarning[] => {
      // in the machining view a decorative or laser pass cuts an operation of its own
      const over = setup.passes.some(
        (p) =>
          p.enabled &&
          (isDecorType(p.type) || isLaserWorkType(p.type)) &&
          p.targets.some((t) => t.op === op.id || t.op === `${op.id}_${p.type}`),
      )
      if (over) return []
      // a pattern the user chose, for the levels or the floor level (DF1002)
      // FP1: a floor pass with a tool of its own cuts the floor level
      const last = plan.operations.find((o) => o.id === floorPlanOperationId(op.id)) ?? op
      const chosen = settingsOf(plan.dto, last).strategy
      if (chosen.pattern !== undefined || chosen.floorPattern !== undefined) return []
      const { strategy, passFeeds } = evaluateOperation(plan, last)
      if (strategy.kind !== 'facing' || (strategy.floorPattern ?? strategy.pattern) !== 'zigzag')
        return []
      const cut = passFeeds.find((p) => p.pass === 'floor') ?? passFeeds[0]
      const stepover = cut?.fields.stepover.mapOr(undefined, (v) => v.value)
      const own = toolFinishStepover(plan.dto, last.tool, plan.units)
      const finish =
        own === undefined ? stepover : Quantity.fromDTO(own).mapOr(stepover, (q) => q.canonical)
      if (stepover === undefined || finish === undefined) return []
      const id = op.designOperationIds[0]!
      return [
        {
          code: 'plan.facingFinish',
          severity: 'info',
          planOperationId: op.id,
          field: 'strategy.pattern',
          rule: 'bothWays',
          message:
            `the last level of ${id} is cut both ways, rows up to ${num(stepover)} mm apart: ` +
            `in metal the face may come out rough. Finish it one way: a floor pass with ` +
            `floorPattern oneWay and stepover ${num(finish)} mm`,
          params: { operation: id, finish, stepover },
        },
      ]
    })
  })
}

const num = (v: number) => String(Math.round(v * 1000) / 1000)
