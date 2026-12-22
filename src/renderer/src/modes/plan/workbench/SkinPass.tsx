// The dock's skin pass (Passes tab): the tool that cuts the onion skins (the profile's, or one of
// its own) and its cut: direction, entry, ramp angle, breakthrough as the strategy field group,
// each default resolved by the machining view's `<op>_skin` row of `plan.operation.list`.
// Doc: docs/modes/onion-skin.md#plan
import type { ComponentProps } from 'react'
import type { PlanWarning } from '../../../../../core/plan/checks'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import { fieldsOf } from '../../../../../core/plan/passes/fields'
import type { FlatOperation } from '../../../../../core/plan/passes/persisted'
import { skinPlanOperationId } from '../../../../../core/plan/passes/skin'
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
import { roughPassArgs, roughPassValues } from './workbench-model'
import styles from './Workbench.module.css'

const w = planMessages.workbench
const PROFILES = '__profiles'
const END_MILLS = new Set(['flatEndMill', 'bullNoseEndMill'])

export function SkinPass({
  plan,
  op,
  view,
  pass,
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
  op: FlatOperation
  view: PlanOperationView
  pass: PassDTO
  units: UnitSystem
  readOnly: boolean
  title: string
  findings: readonly PlanWarning[]
  onPasses: (passes: readonly PassArg[]) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
  passInfo?: ComponentProps<typeof StrategyGroup>['passInfo']
  paramViews?: ComponentProps<typeof StrategyGroup>['paramViews']
}): React.JSX.Element {
  const target = op.tileOf ?? op.id
  // none while the pass is off: stored values only, then
  const skin = usePlanData(plan.id)?.operations?.find((o) => o.id === skinPlanOperationId(target))
  const tools = useLibraryItems('tool')
  const copy = plan.snapshots.find((s) => s.id === pass.tool)
  const current = copy?.kind === 'tool' ? copy.libraryItemId : undefined
  const options = [
    { value: PROFILES, label: w.skinToolProfile },
    ...(tools ?? [])
      .filter((t) => END_MILLS.has(String(t['type'])))
      .map((t) => ({ value: t.id, label: t.name })),
  ]
  // a copied tool no longer in the library keeps its name
  if (pass.tool !== undefined && !options.some((o) => o.value === current))
    options.push({
      value: current ?? pass.tool,
      label: String((copy?.values as { name?: unknown } | undefined)?.name ?? pass.tool),
    })
  return (
    <div className={styles['roughPass']}>
      <Slot field="passes.skin.tool">
        <Field label={w.skinTool} info={w.tips.skinTool}>
          <Select
            aria-label={w.skinTool}
            options={options}
            value={pass.tool === undefined ? PROFILES : (current ?? pass.tool)}
            disabled={readOnly}
            onValueChange={(v) => onPasses([{ id: pass.id, tool: v === PROFILES ? null : v }])}
          />
        </Field>
      </Slot>
      {pass.tool === undefined ? null : (
        <Slot field="passes.skin.stickout">
          <StickoutField
            plan={plan}
            toolId={pass.tool}
            units={units}
            readOnly={readOnly}
            messages={fieldMessages(findings, 'passes.skin.stickout', units)}
            onSet={(stickout) => onPasses([{ id: pass.id, stickout }])}
          />
        </Slot>
      )}
      <PassZRef
        plan={plan}
        target={target}
        type="skin"
        units={units}
        readOnly={readOnly}
        findings={findings}
      />
      <StrategyGroup
        plan={plan}
        op={{
          ...op,
          ...(pass.tool === undefined ? {} : { tool: pass.tool }),
          strategy: roughPassValues(pass, target) as StrategyDTO,
        }}
        view={{
          ...(skin ?? { ...view, strategy: {}, throughDepth: null }),
          kind: view.kind,
          designOperationIds: view.designOperationIds,
        }}
        units={units}
        readOnly={readOnly}
        findings={[]}
        passKeys={fieldsOf('skin', view.kind)}
        title={title}
        onUpdate={(args) => {
          const edits = roughPassArgs(
            pass,
            target,
            (args as { strategy?: Record<string, string | null> }).strategy ?? {},
          )
          if (edits.length > 0) onPasses(edits)
        }}
        onCancelGesture={onCancelGesture}
        passInfo={passInfo}
        paramViews={paramViews}
      />
    </div>
  )
}
