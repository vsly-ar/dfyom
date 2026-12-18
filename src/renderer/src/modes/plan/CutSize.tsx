// FR1: the walls pass's Cut size line under Size adjustment (docs/modes/fits.md#ui): each size
// across the walls as it is cut (the middle of its written limits + the adjustment) with its
// limits, and "Measured…", which asks for the measured and the wanted size and adds their
// difference (wanted − measured) to the adjustment already there. The design keeps its size.
import { useState } from 'react'
import type { OperationDTO } from '../../../../core/design/part.dto'
import { cutSizeRows, type CutSizeRow } from '../../../../core/plan/fits'
import type { UnitSystem } from '../../../../core/project/document'
import type { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { planMessages } from '../../messages/plan'
import { Button, Field, FieldIcon, Icon, Popover, QuantityInput } from '../../ui'
import { defaultUnit, quantityOf } from '../design/model'
import { strategyQuantity } from './model'
import styles from './Plan.module.css'

const m = planMessages.inspector.strategy.cutSize

/** A length in the project's units, trimmed (mm 3 places, inch 4). */
export function lengthText(mm: number, units: UnitSystem): string {
  const v = units === 'mm' ? mm : mm / 25.4
  const s = String(+v.toFixed(units === 'mm' ? 3 : 4))
  return units === 'mm' ? s : `${s}″`
}

function rowText(r: CutSizeRow, units: UnitSystem): string {
  const sign = r.key === 'diameter' ? 'Ø ' : `${m.keys[r.key]} `
  return `${sign}${lengthText(r.cut, units)}`
}

/** The adjustment that makes `measured` come out `wanted`, added to `current` (mm, 3 places). */
export function measuredAdjustment(current: number, wanted: number, measured: number): number {
  return Math.round((current + wanted - measured) * 1e4) / 1e4
}

export function CutSizeLine({
  design,
  adjustment,
  units,
  readOnly,
  onSet,
  onCancelGesture,
}: {
  /** The plan operation's design operation (a pocket or a profile). */
  design: OperationDTO | undefined
  /** The stored size adjustment; absent = 0. */
  adjustment: QuantityDTO | undefined
  units: UnitSystem
  readOnly: boolean
  onSet: (source: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element | null {
  const rows = cutSizeRows(design, adjustment)
  const current = adjustment === undefined ? 0 : (quantityOf(adjustment)?.canonical ?? 0)
  const named = design?.kind !== undefined && rows.length === 0
  if (rows.length === 0 && !named) return null
  return (
    <Field label={m.label} kind="toggle" readOnly info={m.tip}>
      {/* a toggle Field keeps its control at its own width; the read-out and Measured… fill the
          property grid's value column instead and wrap there (CI 50267978460: "Measured…" ended
          8 px past the 24 rem inspector) */}
      <div className={styles['cutSize']} data-testid="cut-size" style={{ flex: '1 1 auto' }}>
        <span className={styles['cutSizeValues']}>
          {rows.length === 0 ? (
            <span>{current === 0 ? m.drawn : m.named(signed(current / 2, units))}</span>
          ) : (
            rows.map((r) => (
              <span key={r.key} className={styles['cutSizeRow']}>
                <span className={styles['cutSizeValue']}>{rowText(r, units)}</span>
                {r.limits !== undefined ? (
                  <span className={styles['cutSizeLimits']}>
                    {m.limits(lengthText(r.limits[0], units), lengthText(r.limits[1], units))}
                  </span>
                ) : null}
              </span>
            ))
          )}
        </span>
        {readOnly ? null : (
          <Measured
            rows={rows}
            current={current}
            units={units}
            onSet={onSet}
            onCancelGesture={onCancelGesture}
          />
        )}
      </div>
    </Field>
  )
}

function Measured({
  rows,
  current,
  units,
  onSet,
  onCancelGesture,
}: {
  rows: readonly CutSizeRow[]
  current: number
  units: UnitSystem
  onSet: (source: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  // the wanted size defaults to the first size's middle of its limits (its cut size at 0)
  const first = rows[0]
  const [wanted, setWanted] = useState<Quantity | undefined>()
  const [measured, setMeasured] = useState<Quantity | undefined>()
  const unit = defaultUnit('length', units)
  const wantedShown =
    wanted ??
    (first === undefined
      ? undefined
      : strategyQuantity('sizeAdjustment', first.cut - current, units))
  const next =
    wantedShown === undefined || measured === undefined
      ? undefined
      : measuredAdjustment(current, wantedShown.canonical, measured.canonical)
  const apply = () => {
    if (next === undefined) return
    onSet(units === 'mm' ? `${next} mm` : `${+(next / 25.4).toFixed(5)} in`)
    setOpen(false)
    setMeasured(undefined)
    setWanted(undefined)
  }
  return (
    <Popover
      label={m.measured}
      title={m.measured}
      side="bottom"
      align="end"
      open={open}
      onOpenChange={setOpen}
      content={
        <div className={styles['measuredForm']} data-testid="measured-form">
          <QuantityInput
            label={m.measuredSize}
            kind="length"
            defaultUnit={unit}
            value={measured}
            stepKind="tolerance"
            stepKey="plan.measured"
            illustration={<FieldIcon name="diameter" />}
            onCommit={(q) => setMeasured(q)}
            onCancelGesture={onCancelGesture}
          />
          <QuantityInput
            label={m.wantedSize}
            kind="length"
            defaultUnit={unit}
            value={wantedShown}
            stepKind="tolerance"
            stepKey="plan.wanted"
            illustration={<FieldIcon name="diameter" />}
            onCommit={(q) => setWanted(q)}
            onCancelGesture={onCancelGesture}
          />
          <div className={styles['measuredActions']}>
            <span className={styles['muted']}>
              {next === undefined ? '' : m.result(signed(next, units))}
            </span>
            <Button
              size="sm"
              variant="primary"
              icon={<Icon name="check" />}
              onClick={apply}
              disabled={next === undefined}
            >
              {m.apply}
            </Button>
          </div>
        </div>
      }
    >
      <Button size="sm">{m.measuredButton}</Button>
    </Popover>
  )
}

function signed(mm: number, units: UnitSystem): string {
  const t = lengthText(Math.abs(mm), units)
  return `${mm < 0 ? '−' : '+'}${t}${units === 'mm' ? ' mm' : ''}`
}
