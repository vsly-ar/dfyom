// Hardening DF198 BH3: the On the machine group's "Pick from bed holes" panel. Three modes: a
// stock hole over a bed hole (both axes), an edge against a column or row of bolts (that axis), a
// corner into two bolts (both axes); the stock hole typed or taken from a hole an earlier setup
// cut; the stand-off defaulting to the bolt head's radius. The panel shows the placement and the
// reach it gives, previews them in the Plan view while open (`onPreview`), and Apply stores the
// numbers (one `plan.setup.update`; the pick itself is not stored, BQ7 (a)).
// Doc: docs/modes/bed-hole-pattern.md#3-pick-the-placement-from-the-holes, #ui-sketch
import { useEffect, useId, useMemo, useState } from 'react'
import { fieldContext } from '../../../../core/design/operation'
import type { PlacementAxis, SetupReach } from '../../../../core/plan/placement'
import { placementReach } from '../../../../core/plan/placement'
import {
  CORNER_EDGES,
  edgePlacement,
  holeOverPlacement,
  PICK_CORNERS,
  PICK_EDGES,
  type PickCorner,
  type PickEdge,
} from '../../../../core/plan/placement-pick'
import type { PlacementDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { Quantity } from '../../../../core/quantity/quantity'
import { formatHeight, planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import { Button, Field, Icon, Info, QuantityInput, SegmentedControl, Select } from '../../ui'
import { defaultUnit } from '../design/model'
import { nearestHole, type PlacementBed } from './bed-pick'
import type { BedPickMemory } from './plan-store'
import { reachLine } from './Placement'
import styles from './BedPick.module.css'

const m = planMessages.bedPick

export type PickMode = 'hole' | 'edge' | 'corner'
const MODES: readonly PickMode[] = ['hole', 'edge', 'corner']

/** A length in mm as a quantity in the document's units, without rounding it away. */
function lengthOf(mm: number | undefined, units: UnitSystem): Quantity | undefined {
  if (mm === undefined) return undefined
  const text = units === 'inch' ? `${+(mm / 25.4).toFixed(4)} in` : `${+mm.toFixed(3)} mm`
  return Quantity.parse(text, fieldContext('length', units)).mapOr(undefined, (q) => q)
}

/** The value without its unit ("14" of "14 mm"), for the tuple-like readouts. */
const bare = (text: string) => text.replace(/ (mm|in)$/, '')

/** The default line of an edge: the first column/row for left/front, the last for right/back. */
function defaultLine(bed: PlacementBed, edge: PickEdge): string {
  const lines = edge === 'left' || edge === 'right' ? bed.columns : bed.rows
  const line = edge === 'left' || edge === 'front' ? lines[0] : lines.at(-1)
  return line?.label ?? ''
}

export function BedPick({
  bed,
  placement,
  stock,
  units,
  memory,
  onPreview,
  onApply,
  onCancel,
}: {
  bed: PlacementBed
  /** The stored placement (the axes a pick leaves alone keep it). */
  placement: PlacementDTO | undefined
  /** The stock's size along the setup frame's X and Y. */
  stock: readonly [number, number]
  units: UnitSystem
  /** The last applied pick of this setup. */
  memory: BedPickMemory | undefined
  /** The picked placement while it is complete, else undefined (the stored one is drawn). */
  onPreview: (placement: PlacementDTO | undefined, pick?: BedPickMemory) => void
  onApply: (placement: PlacementDTO, memory: BedPickMemory) => void
  onCancel: () => void
}): React.JSX.Element {
  const titleId = useId()
  const L = (mm: number) => formatHeight(mm, units)
  const [mode, setMode] = useState<PickMode>('hole')
  const [point, setPoint] = useState<readonly [number | undefined, number | undefined]>(
    () => memory?.point ?? bed.stockHoles[0]?.at ?? [undefined, undefined],
  )
  const [hole, setHole] = useState<string>(() => {
    const p = memory?.point ?? bed.stockHoles[0]?.at
    const near =
      placement?.x !== undefined && placement.y !== undefined
        ? nearestHole(bed.holes, placement.x + (p?.[0] ?? 0), placement.y + (p?.[1] ?? 0))
        : undefined
    return (near ?? bed.holes[0]!).label
  })
  const [edge, setEdge] = useState<PickEdge>('left')
  const [line, setLine] = useState<string>(() => defaultLine(bed, 'left'))
  const [corner, setCorner] = useState<PickCorner>('frontLeft')
  const [column, setColumn] = useState<string>(() => defaultLine(bed, 'left'))
  const [row, setRow] = useState<string>(() => defaultLine(bed, 'front'))
  const [standOff, setStandOff] = useState<number>(memory?.standOff ?? bed.standOff)

  const lineAt = (axis: PlacementAxis, label: string) =>
    (axis === 'x' ? bed.columns : bed.rows).find((l) => l.label === label)?.at
  /** The pick's placement (only the axes it sets); undefined while incomplete. */
  const picked = useMemo((): PlacementDTO | undefined => {
    if (mode === 'hole') {
      const h = bed.holes.find((x) => x.label === hole)
      const [u, v] = point
      if (h === undefined || u === undefined || v === undefined) return undefined
      return holeOverPlacement(h, [u, v])
    }
    if (mode === 'edge') {
      const axis = edge === 'left' || edge === 'right' ? 'x' : 'y'
      const at = lineAt(axis, line)
      return at === undefined ? undefined : { [axis]: edgePlacement(edge, at, standOff, stock) }
    }
    const [ex, ey] = CORNER_EDGES[corner]
    const cx = lineAt('x', column)
    const cy = lineAt('y', row)
    if (cx === undefined || cy === undefined) return undefined
    return { x: edgePlacement(ex, cx, standOff, stock), y: edgePlacement(ey, cy, standOff, stock) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lineAt reads bed only
  }, [mode, bed, hole, point, edge, line, corner, column, row, standOff, stock])
  const shown: PlacementDTO | undefined =
    picked === undefined ? undefined : { ...placement, ...picked }
  const used: BedPickMemory =
    mode === 'hole'
      ? point[0] === undefined || point[1] === undefined
        ? {}
        : { point: [point[0], point[1]] }
      : { standOff }
  useEffect(() => {
    onPreview(shown, used)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by value: the shown numbers
  }, [shown?.x, shown?.y, used.point?.[0], used.point?.[1], used.standOff])
  useEffect(() => () => onPreview(undefined), [onPreview])

  const reach: SetupReach = {}
  for (const axis of ['x', 'y'] as const) {
    const p = shown?.[axis]
    if (p !== undefined) reach[axis] = placementReach(bed.ranges[axis], p)
  }
  const lineOptions = (axis: PlacementAxis) =>
    (axis === 'x' ? bed.columns : bed.rows).map((l) => ({
      value: l.label,
      label: m.line(l.label, axis.toUpperCase(), L(l.at)),
    }))
  const standOffField = (
    <QuantityInput
      label={m.standOff}
      stepKind="xy"
      kind="length"
      defaultUnit={defaultUnit('length', units)}
      value={lengthOf(standOff, units)}
      info={planTip('placement', m.info.standOff)}
      onCommit={(q) => setStandOff(q === undefined ? bed.standOff : q.canonical)}
    />
  )
  const sourceValue = bed.stockHoles.findIndex(
    (h) =>
      Math.abs(h.at[0] - (point[0] ?? NaN)) < 1e-6 && Math.abs(h.at[1] - (point[1] ?? NaN)) < 1e-6,
  )
  return (
    <div className={styles['panel']} role="group" aria-labelledby={titleId} data-bed-pick="">
      <div className={styles['head']}>
        <span id={titleId} className={styles['title']}>
          {m.title}
        </span>
        <Info label={m.about} align="end">
          {planTip('bedPick', m.info.panel)}
        </Info>
      </div>
      <Field label={m.mode} kind="toggle" info={m.tips.mode}>
        <SegmentedControl<PickMode>
          label={m.mode}
          size="sm"
          options={MODES.map((v) => ({ value: v, label: m.modes[v], fullLabel: m.modesFull[v] }))}
          value={mode}
          onValueChange={setMode}
        />
      </Field>
      {mode === 'hole' ? (
        <>
          {bed.stockHoles.length > 0 ? (
            <Field label={m.pointFrom} info={planTip('bedPick', m.info.pointFrom)}>
              <Select
                options={[
                  { value: 'typed', label: m.pointTyped },
                  ...bed.stockHoles.map((h, i) => ({
                    value: String(i),
                    label: m.hole(h.name, bare(L(h.at[0])), L(h.at[1])),
                  })),
                ]}
                value={sourceValue < 0 ? 'typed' : String(sourceValue)}
                onValueChange={(v) => {
                  const h = v === 'typed' ? undefined : bed.stockHoles[Number(v)]
                  if (h !== undefined) setPoint(h.at)
                }}
              />
            </Field>
          ) : null}
          <div className={styles['pair']}>
            {([0, 1] as const).map((i) => (
              <QuantityInput
                key={i}
                label={i === 0 ? m.pointX : m.pointY}
                stepKind="xy"
                stepUncapped
                kind="length"
                optional
                defaultUnit={defaultUnit('length', units)}
                value={lengthOf(point[i], units)}
                info={planTip('bedPick', m.info.point)}
                onCommit={(q) =>
                  setPoint((p) => (i === 0 ? [q?.canonical, p[1]] : [p[0], q?.canonical]))
                }
              />
            ))}
          </div>
          <Field label={m.bedHole} info={m.tips.bedHole}>
            <Select
              options={bed.holes.map((h) => ({
                value: h.label,
                label: m.hole(h.label, bare(L(h.x)), L(h.y)),
              }))}
              value={hole}
              onValueChange={setHole}
            />
          </Field>
          <p className={styles['readout']}>
            <span className={styles['key']}>{m.bedHoleSize}</span>
            <span>{m.bedHoleValue(L(bed.holeDiameter), bed.thread)}</span>
          </p>
        </>
      ) : mode === 'edge' ? (
        <>
          <div className={styles['pair']}>
            <Field label={m.edge} info={m.tips.edge}>
              <Select<PickEdge>
                options={PICK_EDGES.map((e) => ({ value: e, label: m.edges[e] }))}
                value={edge}
                onValueChange={(e) => {
                  setEdge(e)
                  setLine(defaultLine(bed, e))
                }}
              />
            </Field>
            <Field
              label={edge === 'left' || edge === 'right' ? m.column : m.row}
              info={m.tips.line}
            >
              <Select
                options={lineOptions(edge === 'left' || edge === 'right' ? 'x' : 'y')}
                value={line}
                onValueChange={setLine}
              />
            </Field>
          </div>
          {standOffField}
        </>
      ) : (
        <>
          <Field label={m.corner} info={m.tips.corner}>
            <Select<PickCorner>
              options={PICK_CORNERS.map((c) => ({ value: c, label: m.corners[c] }))}
              value={corner}
              onValueChange={(c) => {
                setCorner(c)
                const [ex, ey] = CORNER_EDGES[c]
                setColumn(defaultLine(bed, ex))
                setRow(defaultLine(bed, ey))
              }}
            />
          </Field>
          <div className={styles['pair']}>
            <Field label={m.column} info={m.tips.line}>
              <Select options={lineOptions('x')} value={column} onValueChange={setColumn} />
            </Field>
            <Field label={m.row} info={m.tips.line}>
              <Select options={lineOptions('y')} value={row} onValueChange={setRow} />
            </Field>
          </div>
          {standOffField}
        </>
      )}
      <dl className={styles['result']} aria-live="polite">
        <div>
          <dt>{m.placement}</dt>
          <dd data-bed-pick-placement="">
            {shown === undefined
              ? m.incomplete
              : m
                  .placementValue(
                    shown.x === undefined ? undefined : L(shown.x),
                    shown.y === undefined ? undefined : L(shown.y),
                  )
                  .replace(/-/g, '−')}
          </dd>
        </div>
        {shown === undefined ? null : (
          <div>
            <dt>{m.reach}</dt>
            <dd>{reachLine(reach, stock, units)}</dd>
          </div>
        )}
      </dl>
      <div className={styles['actions']}>
        <Button
          size="sm"
          variant="primary"
          icon={<Icon name="check" />}
          disabled={picked === undefined}
          onClick={() => {
            if (picked === undefined) return
            onApply(picked, used)
          }}
        >
          {m.apply}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {m.cancel}
        </Button>
      </div>
    </div>
  )
}
