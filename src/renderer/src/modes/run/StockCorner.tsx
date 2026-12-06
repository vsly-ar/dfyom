// Hardening DF198 SP4: under the Position table, once X/Y zero is set for a plan setup, where the
// stock sits on the machine ("Stock corner at X … Y … from the travel's left/front ends"), the
// setup's planned placement, and "Save as the setup's placement" (one `plan.setup.update
// { placement }`) while the plan is editable (draft, settled design; SQ5) and the setup is no tile
// copy. A placed axis off by more than 0.5 mm turns the lines into an info notice; the pre-flight
// still decides what may run. DF228 RL4: label rows and chips, the sentences behind (i)
// (docs/modes/run-layout.md#42-run-inventory). DF198 BH5: a drift names the bed bolts it brings
// closer to the cut (docs/modes/bed-hole-pattern.md#4-bolts-on-the-holes-as-obstacles).
// Doc: docs/modes/stock-placement.md#ui-sketch
import { useId, useState } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages, runTip } from '../../messages/run'
import { useCall } from '../../shell/hooks'
import { Button, ErrorMessage, Info, LabelInfo, StatusChip, Tooltip } from '../../ui'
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
  const saveWhy = useId()
  const { corner, setup, drift } = sc
  const unit = runMessages.dro.units[units]
  const L = (mm: number) => formatLength(mm, units)
  const p = setup.placement
  const same =
    p?.x !== undefined &&
    p.y !== undefined &&
    Math.abs(p.x - corner.x) < SAME_MM &&
    Math.abs(p.y - corner.y) < SAME_MM
  // DF228 RL4: label rows with the explanation behind the (i), a drift as a warning chip with its
  // sentence behind its (i) (docs/modes/run-layout.md#42-run-inventory)
  const lines = (
    <>
      <p className={styles['labelInfo']} data-stock-corner-at="">
        <span>{m.at(L(corner.x), L(corner.y), unit)}</span>
        <Info label={runMessages.about(m.group)} align="start" testId="stock-corner-info">
          {runTip('stockCorner', m.info.at)}
        </Info>
      </p>
      <p className={styles['labelInfo']} data-stock-corner-planned="">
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
      {lines}
      {drift.length === 0 ? null : (
        <div role="status" className={styles['stockDrift']}>
          {drift.map((d) => {
            const hint = m.driftHint(
              d.axis,
              d.by > 0,
              L(Math.abs(d.by)),
              unit,
              setup.tile !== undefined,
            )
            // BH5: the bed bolts it brings closer to the cut, named
            const text =
              d.bolts.length === 0
                ? hint
                : `${hint} ${m.driftBoltsHint(d.bolts, L(Math.abs(d.by)), unit)}`
            return (
              <p key={d.axis} className={styles['labelInfo']} data-stock-corner-drift={d.axis}>
                <StatusChip tone="warning">
                  {m.driftShort(d.axis, L(Math.abs(d.by)), unit)}
                </StatusChip>
                {d.bolts.length === 0 ? null : (
                  <span data-stock-corner-bolts="">{m.driftBoltsShort(d.bolts)}</span>
                )}
                <span className={styles['srOnly']}>{text}</span>
                <Info
                  label={runMessages.about(m.driftShort(d.axis, L(Math.abs(d.by)), unit))}
                  align="start"
                >
                  {runTip('stockCorner', text)}
                </Info>
              </p>
            )
          })}
        </div>
      )}
      {same ? (
        <p className={styles['labelInfo']}>{m.saved}</p>
      ) : sc.editable ? (
        <div className={styles['buttons']}>
          <Tooltip content={m.save} line={runMessages.controlTips.savePlacement} side="top">
            <Button size="sm" aria-describedby={saveWhy} onClick={() => void save()}>
              {m.save}
            </Button>
          </Tooltip>
          <span id={saveWhy} hidden>
            {m.saveHint}
          </span>
        </div>
      ) : (
        <LabelInfo
          label={runMessages.about(sc.copy ? m.tileCopyShort : m.notEditableShort)}
          info={runTip('stockCorner', sc.copy ? m.info.tileCopy : m.info.notEditable)}
        >
          {sc.copy ? m.tileCopyShort : m.notEditableShort}
        </LabelInfo>
      )}
      {failed === undefined ? null : <ErrorMessage error={failed} />}
    </section>
  )
}
