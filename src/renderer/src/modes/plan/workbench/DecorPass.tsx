// PW14: the dock's decorative pass (Passes tab: texture, raster, crosshatch): its own tool (the
// library tools of its types; Auto chooses again by the core's rule, a ball nearest Ø 6) and its
// params as a field group (StrategyGroup with the pass type's keys), each default resolved for the
// pass's tool: the machining view's `<op>_<type>` row of `plan.operation.list`. Its findings are
// the operation's `passes.<type>.<field>` ones.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14
import type { ComponentProps } from 'react'
import type { PlanWarning } from '../../../../../core/plan/checks'
import { DECOR_TOOLS } from '../../../../../core/plan/passes/decor'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import type { DecorType } from '../../../../../core/plan/passes/model'
import { targetOf, type FlatOperation } from '../../../../../core/plan/passes/persisted'
import { decorPlanOperationId } from '../../../../../core/plan/passes/roughing'
import type { PassDTO, PlanDTO, StrategyDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import { Field, Select } from '../../../ui'
import { fieldMessages } from '../fieldMessages'
import type { PlanOperationView } from '../model'
import { usePlanData } from '../plan-store'
import { Slot } from '../field-slot'
import { PassZRef } from '../PassZRef'
import { StickoutField } from '../StickoutField'
import { StrategyGroup } from '../StrategyGroup'
import { useLibraryItems } from '../usePlan'
import { passKeys } from './workbench-model'
import styles from './Workbench.module.css'

const w = planMessages.workbench
const AUTO = '__auto'

export function DecorPass({
  plan,
  op,
  view,
  pass,
  type,
  units,
  readOnly,
  title,
  findings,
  onPasses,
  onCancelGesture,
  passInfo,
  paramViews,
}: {
  plan: PlanDTO
  /** The decorated operation (the selected one). */
  op: FlatOperation
  /** Its row of `plan.operation.list`. */
  view: PlanOperationView
  pass: PassDTO
  type: DecorType
  units: UnitSystem
  readOnly: boolean
  title: string
  findings: readonly PlanWarning[]
  onPasses: (passes: readonly PassArg[]) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
  /** PW16: the pass's (i) and its fields' sketches (learning.tsx), for its field group. */
  passInfo?: ComponentProps<typeof StrategyGroup>['passInfo']
  paramViews?: ComponentProps<typeof StrategyGroup>['paramViews']
}): React.JSX.Element {
  const target = op.tileOf ?? op.id
  // the decorative operation's row: defaults resolved for its tool (none while off or toolless)
  const row = usePlanData(plan.id)?.operations?.find(
    (o) => o.id === decorPlanOperationId(target, type),
  )
  const decorView: PlanOperationView = {
    ...(row ?? { ...view, strategy: {}, throughDepth: null }),
    kind: view.kind,
    designOperationIds: view.designOperationIds,
  }
  const decorOp: FlatOperation = {
    ...op,
    ...(pass.tool === undefined ? {} : { tool: pass.tool }),
    strategy: { ...pass.params, ...targetOf(pass, target)?.overrides } as StrategyDTO,
  }
  // the operation's `passes.<type>.<field>` findings as the group's `strategy.<field>`
  const prefix = `passes.${type}.`
  const own = findings.flatMap((f) =>
    f.field?.startsWith(prefix) === true
      ? [{ ...f, field: `strategy.${f.field.slice(prefix.length)}` }]
      : [],
  )
  const tools = useLibraryItems('tool')
  const copy = plan.snapshots.find((s) => s.id === pass.tool)
  const current = copy?.kind === 'tool' ? copy.libraryItemId : undefined
  const allowed: readonly string[] = DECOR_TOOLS[type]
  const options = [
    { value: AUTO, label: w.decorAuto },
    ...(tools ?? [])
      .filter((t) => allowed.includes(String(t['type'])))
      .map((t) => ({ value: t.id, label: t.name })),
  ]
  const known = current !== undefined && options.some((o) => o.value === current)
  return (
    <div className={styles['roughPass']} data-decor={type}>
      <StrategyGroup
        // U9: the pass's own tool first in its group, under the pass's title
        lead={
          <>
            <Slot field={`passes.${type}.tool`}>
              <Field
                label={w.decorTool}
                info={w.tips.decorTool}
                messages={fieldMessages(own, 'strategy.tool', units)}
              >
                <Select
                  aria-label={w.decorTool}
                  options={options}
                  value={known ? current : AUTO}
                  disabled={readOnly}
                  onValueChange={(v) => onPasses([{ id: pass.id, tool: v === AUTO ? null : v }])}
                />
              </Field>
            </Slot>
            {pass.tool === undefined ? null : (
              <Slot field={`passes.${type}.stickout`}>
                <StickoutField
                  plan={plan}
                  toolId={pass.tool}
                  units={units}
                  readOnly={readOnly}
                  messages={fieldMessages(own, 'strategy.stickout', units)}
                  onSet={(stickout) => onPasses([{ id: pass.id, stickout }])}
                />
              </Slot>
            )}
            <PassZRef
              plan={plan}
              target={target}
              type={type}
              units={units}
              readOnly={readOnly}
              findings={findings}
            />
          </>
        }
        plan={plan}
        op={decorOp}
        view={decorView}
        units={units}
        readOnly={readOnly}
        findings={own}
        passKeys={passKeys(type, view.kind)}
        slope={type === 'slope'}
        title={title}
        onUpdate={(args) => {
          const params = (args as { strategy?: Record<string, string | null> }).strategy ?? {}
          if (Object.keys(params).length > 0) onPasses([{ id: pass.id, params }])
        }}
        onCancelGesture={onCancelGesture}
        passInfo={passInfo}
        paramViews={paramViews}
      />
    </div>
  )
}
