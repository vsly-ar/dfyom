// DF1131: "Z from" and the touch-off spot of the tool run a pass with its own tool starts (a slope
// finish, a roughing, a decoration, a skin pass), beside that pass's tool: ZRefFields for the
// pass's machining operation (`<op>_slope`), whose choice is stored on the pass. Nothing while the
// pass starts no run. Doc: docs/modes/z-reference.md#a-run-that-starts-with-a-passs-own-tool-df1131
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PassType } from '../../../../core/plan/passes/model'
import { machiningDTO, passPlanOperationId } from '../../../../core/plan/passes/roughing'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { Slot } from './field-slot'
import { toolFacts } from './ToolChanges'
import { ZRefFields } from './ZRefFields'

export function PassZRef({
  plan,
  target,
  type,
  tool,
  units,
  readOnly,
  findings,
}: {
  plan: PlanDTO
  /** The stored plan operation the pass cuts. */
  target: string
  type: PassType
  /** The pass's own tool: a floor pass is a tool run only with one. */
  tool?: string | undefined
  units: UnitSystem
  readOnly: boolean
  /** The operation's findings (`passes.<type>.zRef` ones are the run's). */
  findings: readonly PlanWarning[]
}): React.JSX.Element | null {
  const id = passPlanOperationId(target, { type, tool })
  const op = machiningDTO(plan)
    .setups.flatMap((s) => s.operations)
    .find((o) => o.id === id)
  if (op === undefined) return null
  const field = `passes.${type}.zRef`
  return (
    <Slot field={field}>
      <ZRefFields
        plan={plan}
        op={op}
        tool={toolFacts(plan, op.tool, units).name}
        units={units}
        readOnly={readOnly}
        findings={findings.flatMap((f) => (f.field === field ? [{ ...f, field: 'zRef' }] : []))}
      />
    </Slot>
  )
}
