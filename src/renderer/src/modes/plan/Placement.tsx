// Hardening DF198 SP4: the setup inspector's On the machine group, below Work zero: the setup's
// rotation on the table (DF893 PR5, from Links and heights), then where the
// stock sits on the machine per axis (Stock left edge, Stock front edge; blank = anywhere), the
// reach on the stock it gives ("X −22.8 – 277.2 mm (right 10.8 mm out) · Y anywhere"), Clear and
// "Take from Run" (enabled while Run, connected and homed with this plan and setup, has X/Y zero
// set). Each change is one `plan.setup.update { placement }`. A tile copy shows its values
// read-only (they follow tile 1). DF198 BH3, with a bed hole pattern on the plan's machine: the
// fields' one-hole steppers (◀ ▶), the match readout ("On the bed: stock hole (14, 13) over B2")
// and "Pick from bed holes…" (`BedPick`).
// Doc: docs/modes/stock-placement.md#ui-sketch, docs/conventions/inspector-layout.md#per-inspector-target-layout,
// docs/modes/bed-hole-pattern.md#3-pick-the-placement-from-the-holes
import { useId, useState } from 'react'
import type { BedMatch } from '../../../../core/plan/placement-pick'
import { fieldContext } from '../../../../core/design/operation'
import type { PlacementAxis, SetupReach } from '../../../../core/plan/placement'
import type { PlacementDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { Quantity } from '../../../../core/quantity/quantity'
import type { StockCorner } from '../../../../core/run/stock-corner'
import { formatHeight, planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import {
  Button,
  Icon,
  IconButton,
  Info,
  InspectorGroup,
  LabelInfo,
  QuantityInput,
  type FieldMessage,
  Tooltip,
} from '../../ui'
import { defaultUnit } from '../design/model'
import { placementMatch, type PlacementBed } from './bed-pick'
import { BedPick } from './BedPick'
import pick from './BedPick.module.css'
import type { BedPickMemory } from './plan-store'
import styles from './Plan.module.css'

const m = planMessages.placement
const bm = planMessages.bedPick
const r3 = (v: number) => Math.round(v * 1000) / 1000 || 0

/** The match readout's value (bed-hole-pattern.md § 3), in the document's units. */
export function matchText(
  match: BedMatch | undefined,
  standOff: number,
  units: UnitSystem,
): string {
  if (match === undefined) return bm.noMatch
  const L = (mm: number) => formatHeight(mm, units)
  const bare = (mm: number) => L(mm).replace(/ (mm|in)$/, '')
  if (match.hole !== undefined)
    return bm.matchHole(bare(match.hole.u), bare(match.hole.v), match.hole.label)
  const edge = (e: NonNullable<BedMatch['x']>, kind: 'column' | 'row') =>
    bm.matchEdge(
      e.edge,
      kind,
      e.line,
      Math.abs(e.standOff - standOff) < 1e-6 ? undefined : L(e.standOff),
    )
  return [
    ...(match.x === undefined ? [] : [edge(match.x, 'column')]),
    ...(match.y === undefined ? [] : [edge(match.y, 'row')]),
  ].join(' · ')
}

const EPS = 1e-6

/** A length in mm as a quantity in the document's units, without rounding it away. */
function lengthOf(mm: number | undefined, units: UnitSystem): Quantity | undefined {
  if (mm === undefined) return undefined
  const text = units === 'inch' ? `${+(mm / 25.4).toFixed(4)} in` : `${+mm.toFixed(3)} mm`
  return Quantity.parse(text, fieldContext('length', units)).mapOr(undefined, (q) => q)
}

const SIDES: Record<PlacementAxis, readonly [string, string]> = {
  x: ['left', 'right'],
  y: ['front', 'back'],
}

/**
 * The reach on the stock as one line: per axis its stretch and the stock beyond it, or
 * "anywhere" on an unplaced axis. Pure.
 */
export function reachLine(
  reach: SetupReach,
  stock: readonly [number, number] | undefined,
  units: UnitSystem,
): string {
  const L = (mm: number) => formatHeight(mm, units)
  const parts = (['x', 'y'] as const).map((axis, i) => {
    const A = axis.toUpperCase()
    const r = reach[axis]
    if (r === undefined) return m.reachAnywhere(A)
    const [lo, hi] = r
    // the unit once, after the stretch ("X −22.8 – 277.2 mm")
    const text = m.reachAxis(A, L(lo).replace(/ (mm|in)$/, ''), L(hi))
    const size = stock?.[i]
    if (size === undefined) return text
    const out: string[] = []
    if (lo > EPS) out.push(m.reachSide(SIDES[axis][0], L(Math.min(lo, size))))
    if (hi < size - EPS) out.push(m.reachSide(SIDES[axis][1], L(Math.min(size - hi, size))))
    return out.length === 0 ? text : `${text} ${m.reachOut(out)}`
  })
  return parts.join(' · ').replace(/-/g, '−')
}

const noPreview = (): void => undefined

export function Placement({
  setup,
  units,
  readOnly,
  hasMachine,
  reach,
  stock,
  run,
  messages = {},
  bed,
  memory,
  onPreview,
  onRemember,
  onUpdate,
  rotation,
}: {
  setup: SetupDTO
  units: UnitSystem
  readOnly: boolean
  /** The plan has a machine copy (else the reach is not known). */
  hasMachine: boolean
  /** The reach per placed axis (setup frame, mm; `setupReach`). */
  reach: SetupReach
  /** The stock's size along the setup's X and Y (the setup frame), for the out-of-reach strips. */
  stock: readonly [number, number] | undefined
  /** The stock corner Run measured for this setup; undefined: "Take from Run" is disabled. */
  run: StockCorner | undefined
  /** Errors of the last update per axis (`placement.x`, `placement.y`). */
  messages?: Partial<Record<PlacementAxis, readonly FieldMessage[]>>
  /** BH3: the plan machine's bed hole pattern (`placementBed`); undefined: none, nothing shown. */
  bed?: PlacementBed | undefined
  /** BH3: the last applied pick of this setup (the readout names it while it matches). */
  memory?: BedPickMemory | undefined
  /** BH3: the pick panel's placement to draw in the Plan view; undefined ends the preview. */
  onPreview?: (placement: PlacementDTO | undefined, pick?: BedPickMemory) => void
  /** BH3: an applied pick (not stored in the plan). */
  onRemember?: (memory: BedPickMemory) => void
  onUpdate: (args: object) => void
  /** DF893 PR5: the setup's rotation on the table, first in the group. */
  rotation?: React.ReactNode
}): React.JSX.Element {
  const runWhy = useId()
  const [picking, setPicking] = useState(false)
  const copy = (setup.tile?.index ?? 0) > 0
  const locked = readOnly || copy
  const placement = setup.placement
  const placed = placement?.x !== undefined || placement?.y !== undefined
  const field = (axis: PlacementAxis) => (
    <QuantityInput
      label={axis === 'x' ? m.x : m.y}
      stepKind="xy"
      stepUncapped
      kind="length"
      optional
      placeholder={m.anywhere}
      defaultUnit={defaultUnit('length', units)}
      value={lengthOf(placement?.[axis], units)}
      info={planTip('placement', axis === 'x' ? m.xHint : m.yHint)}
      readOnly={locked}
      messages={messages[axis] ?? []}
      onCommit={(q) => onUpdate({ placement: { [axis]: q?.source ?? null } })}
    />
  )
  const pitch = (axis: PlacementAxis) =>
    locked || placement?.[axis] === undefined ? undefined : bed?.pitch[axis]
  const stepper = (axis: PlacementAxis, dir: -1 | 1) => {
    const step = pitch(axis)
    if (step === undefined) return null
    return (
      <IconButton
        label={bm.step[axis][dir < 0 ? 'down' : 'up']}
        icon={<Icon name="chevron-down" rotate={dir < 0 ? 90 : 270} />}
        onClick={() =>
          onUpdate({ placement: { [axis]: `${r3(placement![axis]! + dir * step)} mm` } })
        }
      />
    )
  }
  const stepped = (axis: PlacementAxis) =>
    pitch(axis) === undefined ? (
      field(axis)
    ) : (
      <div className={pick['stepField']} data-placement-steppers={axis}>
        {stepper(axis, -1)}
        {field(axis)}
        {stepper(axis, 1)}
      </div>
    )
  const match =
    bed === undefined || stock === undefined || !placed
      ? undefined
      : placementMatch(bed, placement, stock, memory)
  return (
    <InspectorGroup title={m.group} info={planTip('placement', m.info)}>
      {rotation}
      {stepped('x')}
      {stepped('y')}
      {hasMachine ? (
        <p className={styles['muted']} data-placement-reach="">
          {`${m.reachLabel}: ${reachLine(reach, stock, units)}`}
        </p>
      ) : (
        // RL10: the value, its sentence behind the (i)
        <LabelInfo
          label={planMessages.about(m.reachLabel)}
          info={planTip('reach', m.noMachineHint)}
        >
          <span data-placement-reach="">{`${m.reachLabel}: ${m.noMachine}`}</span>
        </LabelInfo>
      )}
      {bed !== undefined && placed ? (
        <p
          className={pick['match']}
          data-matched={match === undefined ? 'false' : 'true'}
          data-placement-match=""
        >
          <span>{bm.match}</span>
          <span>{matchText(match, bed.standOff, units)}</span>
        </p>
      ) : null}
      {copy ? (
        <LabelInfo
          label={planMessages.about(m.tileCopy)}
          info={planTip('tileCopies', m.tileCopyHint)}
        >
          {m.tileCopy}
        </LabelInfo>
      ) : null}
      {picking && bed !== undefined && stock !== undefined && !locked ? (
        <BedPick
          bed={bed}
          placement={placement}
          stock={stock}
          units={units}
          memory={memory}
          onPreview={onPreview ?? noPreview}
          onApply={(p, used) => {
            onUpdate({
              placement: Object.fromEntries(
                Object.entries(p).map(([axis, mm]) => [axis, `${mm} mm`]),
              ),
            })
            onRemember?.({ ...memory, ...used })
            setPicking(false)
          }}
          onCancel={() => setPicking(false)}
        />
      ) : null}
      {locked ? null : (
        <div className={styles['placementActions']}>
          {bed !== undefined && stock !== undefined && !picking ? (
            <Tooltip content={bm.open} line={bm.openHint}>
              <Button size="sm" onClick={() => setPicking(true)}>
                {bm.open}
              </Button>
            </Tooltip>
          ) : null}
          {run === undefined ? (
            <Button size="sm" disabled aria-describedby={runWhy}>
              {m.takeFromRun}
            </Button>
          ) : (
            <Tooltip
              content={m.takeFromRun}
              line={m.takeFromRunHint(formatHeight(run.x, units), formatHeight(run.y, units))}
            >
              <Button
                size="sm"
                onClick={() => onUpdate({ placement: { x: `${run.x} mm`, y: `${run.y} mm` } })}
              >
                {m.takeFromRun}
              </Button>
            </Tooltip>
          )}
          {/* RL10: why it waits is its (i) and the button's description */}
          {run === undefined ? (
            <Info label={planMessages.about(m.takeFromRunAbout)} id={runWhy} align="start">
              {planTip('takeFromRun', m.takeFromRunOffHint)}
            </Info>
          ) : null}
          {placed ? (
            <Tooltip content={m.clear} line={m.clearHint}>
              <Button size="sm" variant="ghost" onClick={() => onUpdate({ placement: null })}>
                {m.clear}
              </Button>
            </Tooltip>
          ) : null}
        </div>
      )}
    </InspectorGroup>
  )
}
