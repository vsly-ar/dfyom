// Hardening DF198 SP4: under the Position table, once X/Y zero is set for a plan setup, where the
// stock sits on the machine ("Stock corner at X … Y … from the travel's left/front ends"), the
// setup's planned placement, and "Save as the setup's placement" (one `plan.setup.update
// { placement }`) while the plan is editable (draft, settled design; SQ5) and the setup is no tile
// copy. A placed axis off by more than 0.5 mm turns the lines into an info notice; the pre-flight
// still decides what may run.
// Doc: docs/modes/stock-placement.md#ui-sketch
import { useState } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages } from '../../messages/run'
import { useCall } from '../../shell/hooks'
import { Button, ErrorMessage, Icon } from '../../ui'
import { formatLength } from './machine-state'
import { useStockCorner, type RunStockCorner } from './useStockCorner'
import styles from './Run.module.css'

const m = runMessages.stockCorner

/** Within this (mm) the stored placement counts as the measured corner: nothing to save. */
const SAME_MM = 0.0005

export function StockCornerLine({ units }: { units: UnitSystem }): React.JSX.Element | null {
  const sc = useStockCorner()
  const call = useCall()
  if (sc === undefined) return null
  return (
    <StockCornerView
      value={sc}
      units={units}
      onSave={async () => {
        const r = await call('plan.setup.update', {
          planId: sc.plan.id,
          setupId: sc.setup.id,
          placement: { x: `${sc.corner.x} mm`, y: `${sc.corner.y} mm` },
        })
        return r.ok ? undefined : r.error
      }}
    />
  )
}

/** The lines and the save button for a measured corner (props only). */
export function StockCornerView({
  value,
  units,
  onSave,
}: {
  value: RunStockCorner
  units: UnitSystem
  /** Stores the corner as the setup's placement; resolves the error when refused. */
  onSave: () => Promise<AppErrorData | undefined>
}): React.JSX.Element {
  const sc = value
  const [failed, setFailed] = useState<AppErrorData | undefined>(undefined)
  const { corner, setup, drift } = sc
  const unit = runMessages.dro.units[units]
  const L = (mm: number) => formatLength(mm, units)
  const p = setup.placement
  const same =
    p?.x !== undefined &&
    p.y !== undefined &&
    Math.abs(p.x - corner.x) < SAME_MM &&
    Math.abs(p.y - corner.y) < SAME_MM
  const lines = (
    <>
      <p className={styles['hint']} data-stock-corner-at="">
        {m.at(L(corner.x), L(corner.y), unit)}
      </p>
      <p className={styles['hint']} data-stock-corner-planned="">
        {m.planned(
          p?.x === undefined ? undefined : L(p.x),
          p?.y === undefined ? undefined : L(p.y),
          unit,
        )}
      </p>
    </>
  )
  const save = async () => setFailed(await onSave())
  return (
    <section className={styles['stockCorner']} aria-label={m.group} data-stock-corner="">
      {drift.length === 0 ? (
        lines
      ) : (
        <div className={styles['notice']} role="status">
          <Icon name="info" />
          <div>
            {lines}
            {drift.map((d) => (
              <p key={d.axis} className={styles['why']} data-stock-corner-drift={d.axis}>
                {m.drift(d.axis, d.by > 0, L(Math.abs(d.by)), unit, setup.tile !== undefined)}
              </p>
            ))}
          </div>
        </div>
      )}
      {same ? (
        <p className={styles['hint']}>{m.saved}</p>
      ) : sc.editable ? (
        <div className={styles['buttons']}>
          <Button size="sm" title={m.saveHint} onClick={() => void save()}>
            {m.save}
          </Button>
        </div>
      ) : (
        <p className={styles['hint']}>{sc.copy ? m.tileCopy : m.notEditable}</p>
      )}
      {failed === undefined ? null : <ErrorMessage error={failed} />}
    </section>
  )
}
