// The dock's laser passes (Passes tab, DF234 LZ4, LZ6): a preset of the machine's laser and the
// values the mark, line or fill runs with: power, speed, passes, focus step; a fill's lines
// (interval, angle, overscan, both ways, outline). An entered value wins over the preset's; power
// and speed have no value without either, never a made-up one.
// Doc: docs/modes/laser-passes.md#parameters, docs/modes/alignment.md#laser-witness-marks
import type { ComponentProps } from 'react'
import type { PlanWarning } from '../../../../../core/plan/checks'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import { LASER_OVERSCAN } from '../../../../../core/plan/laser-work'
import type { LaserWorkType } from '../../../../../core/plan/passes/model'
import type { PassDTO, PlanDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import type { QuantityDTO } from '../../../../../core/quantity/quantity.dto'
import { planMessages } from '../../../messages/plan'
import { Field, InspectorGroup, SegmentedControl, Select } from '../../../ui'
import type { HelpTip } from '../../../ui/info/help-tip'
import { quantityOf } from '../../design/model'
import { machineValues } from '../snapshot-values'
import { Slot } from '../field-slot'
import { fieldMessages } from '../fieldMessages'
import { StrategyNumber, StrategyQuantity, type StrategyGroup } from '../StrategyGroup'
import styles from './Workbench.module.css'

const s = planMessages.inspector.strategy
const w = planMessages.workbench
const NONE = '__none'

export function LaserPass({
  plan,
  type,
  pass,
  units,
  readOnly,
  title,
  findings,
  onPasses,
  onCancelGesture,
  passInfo,
}: {
  plan: PlanDTO
  type: LaserWorkType | 'laserMark'
  pass: PassDTO
  units: UnitSystem
  readOnly: boolean
  title: string
  findings: readonly PlanWarning[]
  onPasses: (passes: readonly PassArg[]) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
  /** The pass's (i): its motion and article (learning.tsx). */
  passInfo?: ComponentProps<typeof StrategyGroup>['passInfo']
}): React.JSX.Element {
  const laser = machineValues(plan)?.laser
  const presets = laser?.presets ?? []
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
  const quantity = (
    key: 'speed' | 'zStepPerPass' | 'lineInterval' | 'angle' | 'overscan',
    resolved: number | undefined,
    tip?: HelpTip,
  ) => (
    <Slot field={`strategy.${key}`}>
      <StrategyQuantity
        strategyKey={key}
        label={s.labels[key]}
        stored={own[key]}
        resolved={resolved}
        units={units}
        info={tip}
        findings={fieldMessages(findings, `strategy.${key}`, units)}
        onSet={(v) => set(key, v)}
        {...common}
      />
    </Slot>
  )
  const toggle = (key: 'bothWays' | 'outline' | 'toolOut', unset: 'on' | 'off', tip: HelpTip) => (
    <Slot field={`strategy.${key}`}>
      <Field
        label={s.labels[key]}
        kind="toggle"
        info={tip}
        messages={fieldMessages(findings, `strategy.${key}`, units)}
        readOnly={readOnly}
      >
        <SegmentedControl<string>
          label={s.labels[key]}
          options={(['off', 'on'] as const).map((v) => ({ value: v, label: s.choices[key]![v]! }))}
          value={own[key] ?? unset}
          disabled={readOnly}
          // the default is no value of its own
          onValueChange={(v) => {
            if (v !== (own[key] ?? unset)) set(key, v === unset ? null : v)
          }}
        />
      </Field>
    </Slot>
  )
  return (
    <div className={styles['roughPass']}>
      <InspectorGroup
        title={title}
        {...(passInfo === undefined
          ? {}
          : {
              info: passInfo.tip,
              infoLabel: passInfo.label,
              views: passInfo.views,
              viewsId: passInfo.id,
            })}
      >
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
        {type === 'laserFill' ? (
          <>
            {quantity(
              'lineInterval',
              canonical(preset?.lineInterval) ?? canonical(laser?.spotSize),
            )}
            {quantity('angle', canonical(preset?.angle) ?? 0, w.laserTips.angle)}
            {quantity('overscan', LASER_OVERSCAN)}
            {toggle('bothWays', 'on', w.laserTips.bothWays)}
            {toggle('outline', 'off', s.tips.outline)}
          </>
        ) : null}
        {type === 'laserMark' ? null : toggle('toolOut', 'off', s.tips.toolOut)}
      </InspectorGroup>
    </div>
  )
}
