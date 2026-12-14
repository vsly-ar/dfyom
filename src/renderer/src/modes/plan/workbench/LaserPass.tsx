// The dock's laser mark pass (Passes tab, DF234 LZ4): a preset of the machine's laser and the
// values it runs with: power, speed, passes, focus step. An entered value wins over the preset's;
// without either there is no value, never a made-up one.
// Doc: docs/modes/alignment.md#laser-witness-marks
import type { PlanWarning } from '../../../../../core/plan/checks'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import type { PassDTO, PlanDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import type { QuantityDTO } from '../../../../../core/quantity/quantity.dto'
import { planMessages } from '../../../messages/plan'
import { Field, InspectorGroup, Select } from '../../../ui'
import { quantityOf } from '../../design/model'
import { machineValues } from '../snapshot-values'
import { Slot } from '../field-slot'
import { fieldMessages } from '../fieldMessages'
import { StrategyNumber, StrategyQuantity } from '../StrategyGroup'
import styles from './Workbench.module.css'

const s = planMessages.inspector.strategy
const w = planMessages.workbench
const NONE = '__none'

export function LaserPass({
  plan,
  pass,
  units,
  readOnly,
  title,
  findings,
  onPasses,
  onCancelGesture,
}: {
  plan: PlanDTO
  pass: PassDTO
  units: UnitSystem
  readOnly: boolean
  title: string
  findings: readonly PlanWarning[]
  onPasses: (passes: readonly PassArg[]) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element {
  const presets = machineValues(plan)?.laser?.presets ?? []
  const own = pass.params
  const preset = presets.find((p) => p.name === own.laserPreset)
  const set = (key: string, value: string | null) =>
    onPasses([{ id: pass.id, params: { [key]: value } }])
  const canonical = (q: QuantityDTO | undefined) =>
    q === undefined ? undefined : quantityOf(q)?.canonical
  const options = [
    { value: NONE, label: w.laserNoPreset },
    ...presets.map((p) => ({ value: p.name, label: p.name })),
  ]
  // a preset the machine copy no longer has keeps its name (its finding says so)
  if (own.laserPreset !== undefined && preset === undefined)
    options.push({ value: own.laserPreset, label: own.laserPreset })
  const share = canonical(preset?.power)
  const common = { readOnly, onCancelGesture } as const
  const number = (key: 'power' | 'passes', resolved: number | undefined) => (
    <Slot field={`strategy.${key}`}>
      <StrategyNumber
        strategyKey={key}
        label={s.labels[key]}
        stored={own[key]}
        resolved={resolved}
        findings={fieldMessages(findings, `strategy.${key}`, units)}
        onSet={(v) => set(key, v)}
        {...common}
      />
    </Slot>
  )
  const quantity = (key: 'speed' | 'zStepPerPass', resolved: number | undefined) => (
    <Slot field={`strategy.${key}`}>
      <StrategyQuantity
        strategyKey={key}
        label={s.labels[key]}
        stored={own[key]}
        resolved={resolved}
        units={units}
        findings={fieldMessages(findings, `strategy.${key}`, units)}
        onSet={(v) => set(key, v)}
        {...common}
      />
    </Slot>
  )
  return (
    <div className={styles['roughPass']}>
      <InspectorGroup title={title}>
        <Slot field="strategy.laserPreset">
          <Field
            label={s.labels.laserPreset}
            info={s.tips.laserPreset}
            messages={fieldMessages(findings, 'strategy.laserPreset', units)}
            readOnly={readOnly}
          >
            <Select
              aria-label={s.labels.laserPreset}
              options={options}
              value={own.laserPreset ?? NONE}
              disabled={readOnly || options.length === 1}
              onValueChange={(v) => set('laserPreset', v === NONE ? null : v)}
            />
          </Field>
        </Slot>
        {number('power', share === undefined ? undefined : share * 100)}
        {quantity('speed', canonical(preset?.speed))}
        {number('passes', preset?.passes ?? 1)}
        {quantity('zStepPerPass', canonical(preset?.zStepPerPass) ?? 0)}
      </InspectorGroup>
    </div>
  )
}
