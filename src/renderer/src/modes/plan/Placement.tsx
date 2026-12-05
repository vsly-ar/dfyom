// Hardening DF198 SP4: the setup inspector's On the machine group, below Work zero: where the
// stock sits on the machine per axis (Stock left edge, Stock front edge; blank = anywhere), the
// reach on the stock it gives ("X −22.8 – 277.2 mm (right 10.8 mm out) · Y anywhere"), Clear and
// "Take from Run" (enabled while Run, connected and homed with this plan and setup, has X/Y zero
// set). Each change is one `plan.setup.update { placement }`. A tile copy shows its values
// read-only (they follow tile 1).
// Doc: docs/modes/stock-placement.md#ui-sketch, docs/conventions/inspector-layout.md#per-inspector-target-layout
import { useId } from 'react'
import { fieldContext } from '../../../../core/design/operation'
import type { PlacementAxis, SetupReach } from '../../../../core/plan/placement'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { Quantity } from '../../../../core/quantity/quantity'
import type { StockCorner } from '../../../../core/run/stock-corner'
import { formatHeight, planMessages } from '../../messages/plan'
import { Button, InspectorGroup, QuantityInput, type FieldMessage } from '../../ui'
import { defaultUnit } from '../design/model'
import styles from './Plan.module.css'

const m = planMessages.placement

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

export function Placement({
  setup,
  units,
  readOnly,
  hasMachine,
  reach,
  stock,
  run,
  messages = {},
  onUpdate,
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
  onUpdate: (args: object) => void
}): React.JSX.Element {
  const runWhy = useId()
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
      info={axis === 'x' ? m.xInfo : m.yInfo}
      readOnly={locked}
      messages={messages[axis] ?? []}
      onCommit={(q) => onUpdate({ placement: { [axis]: q?.source ?? null } })}
    />
  )
  return (
    <InspectorGroup title={m.group} info={m.info}>
      {field('x')}
      {field('y')}
      <p className={styles['muted']} data-placement-reach="">
        {hasMachine ? `${m.reachLabel}: ${reachLine(reach, stock, units)}` : m.noMachine}
      </p>
      {copy ? <p className={styles['muted']}>{m.tileCopy}</p> : null}
      {locked ? null : (
        <div className={styles['placementActions']}>
          <Button
            size="sm"
            disabled={run === undefined}
            {...(run === undefined
              ? { 'aria-describedby': runWhy }
              : {
                  title: m.takeFromRunHint(formatHeight(run.x, units), formatHeight(run.y, units)),
                })}
            onClick={() =>
              run === undefined
                ? undefined
                : onUpdate({ placement: { x: `${run.x} mm`, y: `${run.y} mm` } })
            }
          >
            {m.takeFromRun}
          </Button>
          {placed ? (
            <Button
              size="sm"
              variant="ghost"
              title={m.clearHint}
              onClick={() => onUpdate({ placement: null })}
            >
              {m.clear}
            </Button>
          ) : null}
        </div>
      )}
      {locked || run !== undefined ? null : (
        <p id={runWhy} className={styles['muted']}>
          {m.takeFromRunOff}
        </p>
      )}
    </InspectorGroup>
  )
}
