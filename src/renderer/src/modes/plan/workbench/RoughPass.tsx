// PW8: the dock's roughing pass (Passes tab): its own tool (a library end mill; Auto chooses again
// by the core's rule, the largest that fits) and the stock it leaves, radial and axial (absent =
// the defaults: the operation's finishing allowance, 0 / a through profile's skin), then its
// clearing values (direction, entry, helix Ø, ramp angle, corner radius, breakthrough) as the
// Clearing pass's field group (StrategyGroup with the Clearing keys), each default resolved for
// the roughing tool: the machining view's `<op>_rough` row of `plan.operation.list`. Its feeds
// (level, speed, feeds, stepdown, stepover) are the Feeds group's while it is shown (DF959,
// DecorFeeds.tsx). Findings about its fields show on them.
// DF601: a loop chamfer's roughing (a bevel's terraces) takes a flat end mill and leaves stock on
// the bevel only (`stockAxial`); it has no clearing values.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
import type { ComponentProps } from 'react'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import type { FlatOperation } from '../../../../../core/plan/passes/persisted'
import { fieldsOf } from '../../../../../core/plan/passes/fields'
import type { PlanWarning } from '../../../../../core/plan/checks'
import { roughPlanOperationId } from '../../../../../core/plan/passes/roughing'
import type { PassDTO, PlanDTO, StrategyDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { Quantity } from '../../../../../core/quantity/quantity'
import { planMessages } from '../../../messages/plan'
import { Field, FieldIcon, QuantityInput, Select } from '../../../ui'
import { defaultUnit } from '../../design/model'
import { fieldMessages } from '../fieldMessages'
import { Slot } from '../field-slot'
import type { PlanOperationView } from '../model'
import { usePlanData } from '../plan-store'
import { PassZRef } from '../PassZRef'
import { StickoutField } from '../StickoutField'
import { StrategyGroup } from '../StrategyGroup'
import { useLibraryItems } from '../usePlan'
import { roughClearingKeys, roughPassArgs, roughPassValues } from './workbench-model'
import styles from './Workbench.module.css'

const w = planMessages.workbench
const AUTO = '__auto'
/** A roughing pass's findings on its operation (`ownerFindings`). */
const PREFIX = 'passes.rough.'
const END_MILLS = new Set(['flatEndMill', 'bullNoseEndMill'])

/** A stored stock value as the field's quantity (its source as entered). */
function stockValue(
  pass: PassDTO,
  key: 'stockRadial' | 'stockAxial',
  units: UnitSystem,
): Quantity | undefined {
  const dto = pass.params[key] as { source?: string } | undefined
  if (dto?.source === undefined) return undefined
  const q = Quantity.parse(dto.source, {
    kind: 'length',
    defaultUnit: defaultUnit('length', units),
  })
  return q.isOk() ? q.unwrap() : undefined
}

export function RoughPass({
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
  /** The roughed operation (the selected one). */
  op: FlatOperation
  /** Its row of `plan.operation.list`. */
  view: PlanOperationView
  pass: PassDTO
  units: UnitSystem
  readOnly: boolean
  /** The clearing group's title (the Clearing pass's name). */
  title: string
  findings: readonly PlanWarning[]
  onPasses: (passes: readonly PassArg[]) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
  /** PW16: the pass's (i) and its fields' sketches (learning.tsx), for its field group. */
  passInfo?: ComponentProps<typeof StrategyGroup>['passInfo']
  paramViews?: ComponentProps<typeof StrategyGroup>['paramViews']
}): React.JSX.Element {
  const target = op.tileOf ?? op.id
  // the roughing operation's row (machining view): defaults resolved for the roughing tool; none
  // while the pass is off or has no tool (stored values only, then)
  const rough = usePlanData(plan.id)?.operations?.find((o) => o.id === roughPlanOperationId(target))
  const roughView: PlanOperationView = {
    ...(rough ?? { ...view, strategy: {}, throughDepth: null }),
    // the target's design operation, so a through cut offers Breakthrough and Cut depth
    kind: view.kind,
    designOperationIds: view.designOperationIds,
  }
  const roughOp: FlatOperation = {
    ...op,
    ...(pass.tool === undefined ? {} : { tool: pass.tool }),
    strategy: roughPassValues(pass, target) as StrategyDTO,
  }
  // the operation's `passes.rough.<field>` findings as the group's `strategy.<field>`
  const about = findings.flatMap((f) =>
    f.field?.startsWith(PREFIX) === true
      ? [{ ...f, field: `strategy.${f.field.slice(PREFIX.length)}` }]
      : [],
  )
  const tools = useLibraryItems('tool')
  const own = fieldsOf('rough', view.kind) as readonly string[]
  const clearing = roughClearingKeys(view.kind)
  const mills = view.kind === 'chamfer' ? new Set(['flatEndMill']) : END_MILLS
  const copy = plan.snapshots.find((s) => s.id === pass.tool)
  const current = copy?.kind === 'tool' ? copy.libraryItemId : undefined
  const options = [
    { value: AUTO, label: w.roughAuto },
    ...(tools ?? [])
      .filter((t) => mills.has(String(t['type'])))
      .map((t) => ({ value: t.id, label: t.name })),
  ]
  const known = current !== undefined && options.some((o) => o.value === current)
  const stock = (key: 'stockRadial' | 'stockAxial', label: string) => (
    <Slot field={`strategy.${key}`}>
      <QuantityInput
        label={label}
        messages={fieldMessages(about, `strategy.${key}`, units)}
        kind="length"
        defaultUnit={defaultUnit('length', units)}
        value={stockValue(pass, key, units)}
        optional
        stepKind="fit"
        stepKey={`plan.strategy.${key}`}
        placeholder={w.roughDefault}
        illustration={<FieldIcon name="allowance" />}
        info={planMessages.inspector.strategy.tips[key]}
        readOnly={readOnly}
        onCommit={(q) => onPasses([{ id: pass.id, params: { [key]: q?.source ?? null } }])}
      />
    </Slot>
  )
  const fields = (
    <>
      <Slot field="passes.rough.tool">
        <Field
          label={w.roughTool}
          info={w.tips.roughTool}
          messages={fieldMessages(about, 'strategy.tool', units)}
        >
          <Select
            aria-label={w.roughTool}
            options={options}
            value={known ? current : AUTO}
            disabled={readOnly}
            onValueChange={(v) => onPasses([{ id: pass.id, tool: v === AUTO ? null : v }])}
          />
        </Field>
      </Slot>
      {pass.tool === undefined ? null : (
        <Slot field="passes.rough.stickout">
          <StickoutField
            plan={plan}
            toolId={pass.tool}
            units={units}
            readOnly={readOnly}
            messages={fieldMessages(about, 'strategy.stickout', units)}
            onSet={(stickout) => onPasses([{ id: pass.id, stickout }])}
          />
        </Slot>
      )}
      <PassZRef
        plan={plan}
        target={target}
        type="rough"
        units={units}
        readOnly={readOnly}
        findings={findings}
      />
      {own.includes('stockRadial') ? stock('stockRadial', w.stockRadial) : null}
      {own.includes('stockAxial')
        ? stock('stockAxial', view.kind === 'chamfer' ? w.stockBevel : w.stockAxial)
        : null}
    </>
  )
  // U9: the pass's own fields first in its group, under the pass's title (not above it)
  return (
    <div className={styles['roughPass']}>
      {clearing.length === 0 ? (
        fields
      ) : (
        <StrategyGroup
          lead={fields}
          plan={plan}
          op={roughOp}
          view={roughView}
          units={units}
          readOnly={readOnly}
          findings={about}
          passKeys={clearing}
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
      )}
    </div>
  )
}
