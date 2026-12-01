// The setup inspector's Tiling section (DF184): shown when the stock is longer than the machine
// travel on X or Y, or the setup is tiled. "Tile this setup" / "Update tiling" / "Remove tiling"
// are one `plan.setup.update { tiling }` each.
// Doc: docs/modes/tiling.md#ui
import { useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { TILING, type TileAxis } from '../../../../core/plan/tiling.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { Quantity } from '../../../../core/quantity/quantity'
import { formatHeight, planMessages } from '../../messages/plan'
import { Button, Field, Icon, InspectorGroup, QuantityInput, SegmentedControl } from '../../ui'
import { defaultUnit } from '../design/model'
import styles from './Plan.module.css'

const m = planMessages.tiling

export function Tiling({
  setup,
  units,
  readOnly,
  warnings,
  onUpdate,
}: {
  setup: SetupDTO
  units: UnitSystem
  readOnly: boolean
  /** The setup's findings: `plan.machine` `travel` on X or Y shows the section. */
  warnings: readonly PlanWarning[]
  onUpdate: (args: object) => void
}): React.JSX.Element | null {
  const over = warnings.find(
    (w) =>
      w.code === 'plan.machine' &&
      w.rule === 'travel' &&
      (w.params['axis'] === 'x' || w.params['axis'] === 'y'),
  )
  const tile = setup.tile
  const [axis, setAxis] = useState<TileAxis>(
    tile?.axis ?? (over?.params['axis'] === 'x' ? 'x' : 'y'),
  )
  const [overlap, setOverlap] = useState<Quantity | undefined>(() =>
    Quantity.parse(String(tile?.overlap ?? TILING.overlap), {
      kind: 'length',
      defaultUnit: 'mm',
    }).mapOr(undefined, (q) => q),
  )
  if (tile === undefined && over === undefined) return null
  const tiling = { axis, ...(overlap === undefined ? {} : { overlap: overlap.source }) }
  return (
    <InspectorGroup title={m.group}>
      {tile === undefined ? (
        <p className={styles['note']}>
          {m.intro(
            String(over!.params['axis']).toUpperCase(),
            formatHeight(Number(over!.params['size']), units),
            formatHeight(Number(over!.params['travel']), units),
          )}
        </p>
      ) : (
        <p className={styles['note']} data-tile-readout="">
          {m.tiled(
            tile.index + 1,
            tile.count,
            formatHeight(tile.window, units),
            formatHeight(tile.window - tile.overlap, units),
          )}
          {tile.index > 0 ? ` ${m.copy}` : ''}
        </p>
      )}
      <Field label={m.axis} kind="toggle" readOnly={readOnly}>
        <SegmentedControl<TileAxis>
          label={m.axis}
          options={[
            { value: 'x', label: 'X' },
            { value: 'y', label: 'Y' },
          ]}
          value={axis}
          disabled={readOnly}
          onValueChange={setAxis}
        />
      </Field>
      <QuantityInput
        label={m.overlap}
        stepKind="xy"
        kind="length"
        defaultUnit={defaultUnit('length', units)}
        value={overlap}
        readOnly={readOnly}
        onCommit={(q) => setOverlap(q)}
      />
      {readOnly ? null : (
        <div className={styles['actions']}>
          <Button
            variant="primary"
            icon={<Icon name="split" />}
            onClick={() => onUpdate({ tiling })}
          >
            {tile === undefined ? m.tile : m.update}
          </Button>
          {tile === undefined ? null : (
            <Button variant="ghost" onClick={() => onUpdate({ tiling: null })}>
              {m.remove}
            </Button>
          )}
        </div>
      )}
    </InspectorGroup>
  )
}
