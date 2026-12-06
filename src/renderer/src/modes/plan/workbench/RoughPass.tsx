// PW8: the dock's roughing pass (Passes tab): its own tool (a library end mill; Auto chooses again
// by the core's rule, the largest that fits) and the stock it leaves, radial and axial (absent =
// the defaults: the operation's finishing allowance, 0 / a through profile's skin). Its clearing values (direction,
// entry, …) keep their defaults here; plan.operation.update sets them.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
import type { PassArg } from '../../../../../core/plan/passes/edit'
import type { PassDTO, PlanDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { Quantity } from '../../../../../core/quantity/quantity'
import { planMessages } from '../../../messages/plan'
import { Field, FieldIcon, QuantityInput, Select } from '../../../ui'
import { defaultUnit } from '../../design/model'
import { useLibraryItems } from '../usePlan'
import styles from './Workbench.module.css'

const w = planMessages.workbench
const AUTO = '__auto'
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
  pass,
  units,
  readOnly,
  onPasses,
}: {
  plan: PlanDTO
  pass: PassDTO
  units: UnitSystem
  readOnly: boolean
  onPasses: (passes: readonly PassArg[]) => void
}): React.JSX.Element {
  const tools = useLibraryItems('tool')
  const copy = plan.snapshots.find((s) => s.id === pass.tool)
  const current = copy?.kind === 'tool' ? copy.libraryItemId : undefined
  const options = [
    { value: AUTO, label: w.roughAuto },
    ...(tools ?? [])
      .filter((t) => END_MILLS.has(String(t['type'])))
      .map((t) => ({ value: t.id, label: t.name })),
  ]
  const known = current !== undefined && options.some((o) => o.value === current)
  const stock = (key: 'stockRadial' | 'stockAxial', label: string, info: string) => (
    <QuantityInput
      label={label}
      kind="length"
      defaultUnit={defaultUnit('length', units)}
      value={stockValue(pass, key, units)}
      optional
      stepKind="fit"
      stepKey={`plan.strategy.${key}`}
      placeholder={w.roughDefault}
      illustration={<FieldIcon name="allowance" />}
      info={info}
      readOnly={readOnly}
      onCommit={(q) => onPasses([{ id: pass.id, params: { [key]: q?.source ?? null } }])}
    />
  )
  return (
    <div className={styles['roughPass']}>
      <Field label={w.roughTool} info={w.roughToolHint}>
        <Select
          aria-label={w.roughTool}
          options={options}
          value={known ? current : AUTO}
          disabled={readOnly}
          onValueChange={(v) => onPasses([{ id: pass.id, tool: v === AUTO ? null : v }])}
        />
      </Field>
      {stock('stockRadial', w.stockRadial, w.stockRadialHint)}
      {stock('stockAxial', w.stockAxial, w.stockAxialHint)}
    </div>
  )
}
