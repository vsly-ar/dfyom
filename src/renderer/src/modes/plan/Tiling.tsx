// The setup inspector's Tiling section (DF184): shown when the stock is longer than the machine
// travel on X or Y, or the setup is tiled. "Tile this setup" / "Update tiling" / "Remove tiling"
// are one `plan.setup.update { tiling }` each.
// Doc: docs/modes/tiling.md#ui
import { useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { TILING, type TileAxis, type TileDTO } from '../../../../core/plan/tiling.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { Quantity } from '../../../../core/quantity/quantity'
import { formatHeight, planMessages } from '../../messages/plan'
import {
  Button,
  Checkbox,
  Field,
  Icon,
  InspectorGroup,
  QuantityInput,
  SegmentedControl,
} from '../../ui'
import { defaultUnit } from '../design/model'
import styles from './Plan.module.css'

const m = planMessages.tiling

type Aids = NonNullable<TileDTO['aids']>

const mm = (v: number): Quantity | undefined =>
  Quantity.parse(String(v), { kind: 'length', defaultUnit: 'mm' }).mapOr(undefined, (q) => q)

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
  // TG #559: a zero the tile does not reach, with its one-click fix (`plan.tiling`
  // `zeroOutsideReach`, docs/modes/tiling.md#run-t5)
  const zero = warnings.find((w) => w.code === 'plan.tiling' && w.rule === 'zeroOutsideReach')
  const fixAt = String(zero?.params['fixAt'] ?? '')
    .split(',')
    .map(Number)
  const tile = setup.tile
  const [axis, setAxis] = useState<TileAxis>(
    tile?.axis ?? (over?.params['axis'] === 'x' ? 'x' : 'y'),
  )
  const [overlap, setOverlap] = useState(() => mm(tile?.overlap ?? TILING.overlap))
  const [margin, setMargin] = useState(() => mm(tile?.margin ?? TILING.margin))
  const [seam, setSeam] = useState(() => mm(tile?.seam ?? TILING.seam))
  const [aids, setAids] = useState<Aids>(tile?.aids ?? 'marks')
  const [islands, setIslands] = useState(tile?.islands !== false)
  if (tile === undefined && over === undefined) return null
  const tiling = {
    axis,
    ...(overlap === undefined ? {} : { overlap: overlap.source }),
    ...(margin === undefined ? {} : { margin: margin.source }),
    ...(seam === undefined ? {} : { seam: seam.source }),
    aids,
    islands,
  }
  const length = (label: string, value: Quantity | undefined, set: (q: Quantity) => void) => (
    <QuantityInput
      label={label}
      stepKind="xy"
      kind="length"
      defaultUnit={defaultUnit('length', units)}
      value={value}
      readOnly={readOnly}
      onCommit={set}
    />
  )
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
      {zero === undefined || fixAt.length !== 2 || fixAt.some((v) => !Number.isFinite(v)) ? null : (
        <div data-tile-zero="">
          <p className={styles['note']}>
            {m.zeroOutside(formatHeight(fixAt[0]!, units), formatHeight(fixAt[1]!, units))}
          </p>
          {readOnly ? null : (
            <Button
              onClick={() => onUpdate({ zero: { at: [`${fixAt[0]} mm`, `${fixAt[1]} mm`] } })}
            >
              {m.zeroFix}
            </Button>
          )}
        </div>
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
      {length(m.overlap, overlap, setOverlap)}
      {length(m.margin, margin, setMargin)}
      {length(m.seam, seam, setSeam)}
      <Field label={m.aids} kind="toggle" readOnly={readOnly}>
        <SegmentedControl<Aids>
          label={m.aids}
          options={[
            { value: 'marks', label: m.marks },
            { value: 'holes', label: m.holes },
          ]}
          value={aids}
          disabled={readOnly}
          onValueChange={setAids}
        />
      </Field>
      {aids === 'marks' ? (
        <Checkbox
          label={m.islands}
          checked={islands}
          disabled={readOnly}
          onCheckedChange={(c) => setIslands(c === true)}
        />
      ) : null}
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
