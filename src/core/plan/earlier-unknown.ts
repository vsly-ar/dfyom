/**
 * DF1317: a setup whose program counts on an earlier one that cannot be generated: what that one
 * leaves is not known, so the material check takes its metal as still there and says so.
 * Doc: docs/modes/safe-links.md#material-check-df224 (Earlier setup not known)
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { ProjectDoc } from '../project/document'
import type { PlanWarning } from './checks'
import type { ToolpathCache } from '../toolpath/cache'
import { planOperationInputs, setupTilt, type PlanOperationInput } from './inputs'
import { planOpLabel } from './labels'
import { readsEarlier } from './material-check'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { setupDirection } from './setups'

/** What the check of a setup reads of its place: its face and tilt. */
const placeOf = (plan: LoadedPlan, setup: SetupDTO) => ({
  direction: setupDirection(setup),
  tilt: setupTilt(setup, plan),
})

/** The setups before `setup` whose cuts its material check reads. */
export const setupsRead = (plan: LoadedPlan, setup: SetupDTO): SetupDTO[] =>
  plan.setups
    .slice(
      0,
      Math.max(
        0,
        plan.setups.findIndex((s) => s.id === setup.id),
      ),
    )
    .filter((s) => readsEarlier(placeOf(plan, setup), placeOf(plan, s)))

/**
 * The operations `setup` counts on that cannot be generated: their values do not resolve, or
 * (DF1335) their last generation failed; one not generated yet is none of them. `inputs`: the
 * whole plan's, when all of it resolves.
 */
export function unknownBefore(
  doc: ProjectDoc,
  plan: LoadedPlan,
  setup: SetupDTO,
  inputs: readonly PlanOperationInput[] | undefined,
  cache: ToolpathCache | undefined,
  port?: Region2dPort,
): string[] {
  const failed = (i: PlanOperationInput) => cache?.failed(i.inputHash) === true
  const all = new Map(inputs?.map((i) => [i.planOperationId, i]))
  return setupsRead(plan, setup).flatMap((s) =>
    s.operations.flatMap((o) => {
      if (inputs !== undefined) {
        const own = all.get(o.id)
        return own !== undefined && failed(own) ? [o.id] : []
      }
      const own = planOperationInputs(doc, plan.dto.id, [o.id], port)
      return own.mapOr(true, (is) => is.some(failed)) ? [o.id] : []
    }),
  )
}

/** What the check does without the earlier operations `missing`, that cannot be generated. */
export function earlierUnknownText(plan: LoadedPlan, missing: readonly string[]): string {
  const names = plan.setups.flatMap((s) => {
    const own = s.operations.filter((o) => missing.includes(o.id))
    return own.length === 0
      ? []
      : [`${own.map((o) => planOpLabel(plan.dto.design.part, o)).join(', ')} in ${s.name}`]
  })
  return `${names.join(' and ')} cannot be generated, so the material check takes its metal as still there`
}

/** The warning on `setup`, in Plan and in its export. */
export const earlierUnknownFinding = (
  plan: LoadedPlan,
  setup: SetupDTO,
  missing: readonly string[],
): PlanWarning => ({
  code: 'plan.check',
  severity: 'warning',
  message: `${setup.name}: ${earlierUnknownText(plan, missing)}. Fix it to have what it leaves checked too`,
  rule: 'earlierUnknown',
  params: { setupId: setup.id, operations: missing.join(',') },
})
