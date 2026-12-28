// The setup inspector's Tiling section (DF184): shown when the stock is longer than the machine
// travel on X or Y, or the setup is tiled. "Tile this setup" / "Update tiling" / "Remove tiling"
// are one `plan.setup.update { tiling }` each.
// Doc: docs/modes/tiling.md#ui
import { useId, useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { TILING, type TileAxis, type TileDTO } from '../../../../core/plan/tiling.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { Quantity } from '../../../../core/quantity/quantity'
import { formatHeight, planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import {
  Button,
  Checkbox,
  Field,
  Icon,
  Info,
  InfoSlot,
  InspectorGroup,
  LabelInfo,
  QuantityInput,
  SegmentedControl,
  useInfoSlotHost,
  tipArticle,
  type HelpTip,
} from '../../ui'
import { TileSketch, type TileSketchInput } from '../../explain'
import { explainMessages } from '../../messages/explain'
import { defaultUnit } from '../design/model'
import { Slot } from './field-slot'
import styles from './Plan.module.css'

const m = planMessages.tiling

type Aids = NonNullable<TileDTO['aids']>

/**
 * Hardening DF198 BH6: the push in bed hole pitches ("Push 7 holes × 20 mm · overlap 50 mm (45 mm
 * entered)"), or under one pitch; nothing without a pattern or for a push that is no whole pitch.
 * Doc: docs/modes/bed-hole-pattern.md#5-tile-pushes-in-whole-pitches
 */
function pitchLine(
  tile: TileDTO,
  pitch: number | undefined,
  units: UnitSystem,
): React.JSX.Element | null {
  if (pitch === undefined) return null
  const step = tile.window - tile.overlap
  if (step < pitch - 1e-6)
    return (
      <span className={styles['noteLine']} data-tile-pitch="under">
        {m.underPitch(formatHeight(pitch, units))}
      </span>
    )
  const holes = Math.round(step / pitch)
  if (Math.abs(holes * pitch - step) > 1e-6) return null
  return (
    <span className={styles['noteLine']} data-tile-pitch="">
      {m.pitch(holes, formatHeight(pitch, units))}
      {tile.asked === undefined
        ? ''
        : ` · ${m.pitchOverlap(formatHeight(tile.overlap, units), formatHeight(tile.asked, units))}`}
    </span>
  )
}

const mm = (v: number): Quantity | undefined =>
  Quantity.parse(String(v), { kind: 'length', defaultUnit: 'mm' }).mapOr(undefined, (q) => q)

export function Tiling({
  setup,
  units,
  readOnly,
  warnings,
  pitch,
  onUpdate,
}: {
  setup: SetupDTO
  units: UnitSystem
  readOnly: boolean
  /** BH6: the machine's bed hole pitch along X and Y (mm), absent without a pattern. */
  pitch?: { readonly x?: number | undefined; readonly y?: number | undefined } | undefined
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
  // BH6: the overlap entered (the pitch rounding may have grown the one in use)
  const [overlap, setOverlap] = useState(() => mm(tile?.asked ?? tile?.overlap ?? TILING.overlap))
  const [margin, setMargin] = useState(() => mm(tile?.margin ?? TILING.margin))
  const [seam, setSeam] = useState(() => mm(tile?.seam ?? TILING.seam))
  const [aids, setAids] = useState<Aids>(tile?.aids ?? 'marks')
  const islandsInfo = useId()
  // RL10: the tiles' sketch opens in a slot at the group's top (info-tips.md#active-i)
  const host = useInfoSlotHost()
  const tilesInfo = (text: string, input: TileSketchInput) => (
    <InfoSlot value={host.el}>
      <Info
        label={planMessages.about(m.group)}
        align="start"
        infoId="plan.tiles"
        active={[
          {
            kind: 'sketch',
            label: explainMessages.views.tiles,
            render: () => <TileSketch input={input} units={units} />,
          },
        ]}
      >
        {planTip('tiling', text)}
      </Info>
    </InfoSlot>
  )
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
  const length = (
    label: string,
    value: Quantity | undefined,
    set: (q: Quantity) => void,
    tip: HelpTip,
  ) => (
    <QuantityInput
      label={label}
      info={tip}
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
      {host.slot}
      {tile === undefined ? (
        // RL10: the lengths as a label, the sentence behind the active (i) with the tiles' sketch
        (() => {
          const args = [
            String(over!.params['axis']).toUpperCase(),
            formatHeight(Number(over!.params['size']), units),
            formatHeight(Number(over!.params['travel']), units),
          ] as const
          return (
            <p className={styles['reason']}>
              <span className={styles['muted']}>{m.intro(...args)}</span>
              {tilesInfo(m.introHint(...args), {
                length: Number(over!.params['size']),
                axis: args[0],
                travel: Number(over!.params['travel']),
                overlap: overlap?.canonical ?? TILING.overlap,
                margin: margin?.canonical ?? TILING.margin,
              })}
            </p>
          )
        })()
      ) : (
        <p className={styles['note']} data-tile-readout="">
          {m.tiled(
            tile.index + 1,
            tile.count,
            formatHeight(tile.window, units),
            formatHeight(tile.window - tile.overlap, units),
          )}
          {pitchLine(tile, pitch?.[tile.axis], units)}
          {tilesInfo(m.tiledHint, {
            length: (tile.count - 1) * (tile.window - tile.overlap) + tile.window,
            axis: tile.axis.toUpperCase(),
            tiles: { window: tile.window, step: tile.window - tile.overlap, count: tile.count },
            index: tile.index,
          })}
        </p>
      )}
      {tile !== undefined && tile.index > 0 ? (
        <LabelInfo label={planMessages.about(m.copy)} info={planTip('tileCopies', m.copyHint)}>
          {m.copy}
        </LabelInfo>
      ) : null}
      {zero === undefined || fixAt.length !== 2 || fixAt.some((v) => !Number.isFinite(v)) ? null : (
        <div data-tile-zero="">
          <LabelInfo
            label={planMessages.about(m.zeroOutside)}
            info={planTip(
              'tileZero',
              m.zeroOutsideHint(formatHeight(fixAt[0]!, units), formatHeight(fixAt[1]!, units)),
            )}
          >
            {m.zeroOutside}
          </LabelInfo>
          {readOnly ? null : (
            <Button
              onClick={() => onUpdate({ zero: { at: [`${fixAt[0]} mm`, `${fixAt[1]} mm`] } })}
            >
              {m.zeroFix}
            </Button>
          )}
        </div>
      )}
      <Field label={m.axis} kind="toggle" readOnly={readOnly} info={m.tips.axis}>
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
      {length(m.overlap, overlap, setOverlap, m.tips.overlap)}
      {length(m.margin, margin, setMargin, m.tips.margin)}
      {length(m.seam, seam, setSeam, m.tips.seam)}
      <Field label={m.aids} kind="toggle" readOnly={readOnly} info={m.tips.aids}>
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
        // RL10: a short label, what it does behind the (i) and in its description
        <span className={styles['checkInfo']} data-help-article={tipArticle(m.tips.aids)}>
          <Checkbox
            label={m.islands}
            checked={islands}
            disabled={readOnly}
            aria-describedby={islandsInfo}
            onCheckedChange={(c) => setIslands(c === true)}
          />
          <Info label={planMessages.about(m.islands)} id={islandsInfo} align="start">
            {planTip('tiling', m.islandsHint)}
          </Info>
        </span>
      ) : null}
      {readOnly ? null : (
        <div className={styles['actions']}>
          {/* DF1638: where "Tile the setup" of a finding leads */}
          <Slot field="tiling">
            <Button
              variant="primary"
              icon={<Icon name="split" />}
              onClick={() => onUpdate({ tiling })}
            >
              {tile === undefined ? m.tile : m.update}
            </Button>
          </Slot>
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
