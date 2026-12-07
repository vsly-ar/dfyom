// Bed holes › Grid 1 › Measure (hardening DF198 BH7), Run's Machine settings only: "Use current
// position" takes the spindle's X/Y (from the travel's left/front ends) as the grid's first hole;
// "Check a far hole" compares the spindle over a hole of the first row or column with the typed
// pitch: the hole and how far off it is, the pitch that fits (Use), the columns or rows it needs,
// and the skew across the line as a chip ("Square", "Skewed 0.25 mm"). Labels, values and chips;
// the sentences are (i)s and tooltips. Both refused unhomed (a chip and its (i)).
// Doc: docs/modes/bed-hole-pattern.md#1-define-the-pattern-library-and-run,
// docs/modes/bed-hole-pattern.md#implementation-notes-bh7
import { useId, useState } from 'react'
import { BED_LABEL_TOLERANCE, BED_LIMITS } from '../../../core/library/bed'
import type { BedDTO } from '../../../core/library/bed.dto'
import type { UnitSystem } from '../../../core/project/document'
import { checkFarHole, type FarHoleCheck } from '../../../core/run/bed-measure'
import { libraryMessages } from '../messages/library'
import { Button, Info, StatusChip, Tooltip } from '../ui'
import type { PreviewHole } from './BedPreview'
import { qdto, quantityOf } from './form'
import { PositionGate, type BedPosition } from './PositionGate'
import styles from './BedHoles.module.css'
import formStyles from './LibraryForm.module.css'

const B = libraryMessages.machine.bed
const M = B.measure
type Grid = BedDTO['grids'][number]

/** A length in the library's units to 0.001 mm (0.0001 in): measured values keep their digits. */
function lengthText(mm: number, units: UnitSystem): string {
  const v = units === 'inch' ? mm / 25.4 : mm
  const s = String(Number(v.toFixed(units === 'inch' ? 4 : 3)))
  return s === '-0' ? '0' : s
}
const unitOf = (units: UnitSystem) => (units === 'inch' ? 'in' : 'mm')

/** The grid in mm, when every value loads. */
function gridMm(g: Grid) {
  const n = (i: 0 | 1, k: 'at' | 'pitch') => quantityOf(g[k][i])?.canonical
  const at = [n(0, 'at'), n(1, 'at')]
  const pitch = [n(0, 'pitch'), n(1, 'pitch')]
  if (at.some((v) => v === undefined) || pitch.some((v) => v === undefined || v <= 0))
    return undefined
  return {
    at: at as [number, number],
    pitch: pitch as [number, number],
    count: g.count,
  }
}

export function BedMeasure({
  grid,
  holes,
  units,
  position,
  onChange,
}: {
  grid: Grid
  /** The draft pattern's holes (labels). */
  holes: readonly PreviewHole[]
  units: UnitSystem
  position: BedPosition
  onChange: (grid: Grid) => void
}): React.JSX.Element {
  // the spot the last Check took; the result follows the draft (a used pitch then reads 0 off)
  const [checked, setChecked] = useState<readonly [number, number] | undefined>(undefined)
  const reasonId = useId()
  const at = position.at
  const mm = gridMm(grid)
  const check = checked === undefined || mm === undefined ? undefined : checkFarHole(mm, checked)
  const len = (v: number) => qdto('length', lengthText(v, units), units)
  const blocked = at === undefined
  return (
    <div role="group" aria-label={M.title} className={styles['measure']} data-bed-measure="">
      <p className={formStyles['gate']}>
        <span className={styles['listLabel']}>{M.title}</span>
        <Info label={libraryMessages.machine.about(M.title)} align="start">
          {M.titleHint}
        </Info>
      </p>
      <div className={formStyles['actions']}>
        {/* DF229 HL7: name and one line in the shared Tooltip; blocked, the reason chip says why */}
        <Tooltip content={M.use} line={libraryMessages.controlTips.bedUse}>
          <Button
            size="sm"
            aria-label={M.useName}
            disabled={blocked}
            aria-describedby={blocked ? reasonId : undefined}
            onClick={() => {
              if (at !== undefined) onChange({ ...grid, at: [len(at[0]), len(at[1])] })
            }}
          >
            {M.use}
          </Button>
        </Tooltip>
        <Tooltip content={M.check} line={libraryMessages.controlTips.bedCheck}>
          <Button
            size="sm"
            disabled={blocked || mm === undefined}
            aria-describedby={blocked ? reasonId : undefined}
            onClick={() => setChecked(at)}
          >
            {M.check}
          </Button>
        </Tooltip>
      </div>
      {blocked && position.reason !== undefined ? (
        <PositionGate id={reasonId} reason={position.reason} short={position.short} />
      ) : null}
      {check === undefined ? null : (
        <FarHole
          check={check}
          mm={mm!}
          holes={holes}
          units={units}
          onUsePitch={(axis, v) => {
            const p = len(v)
            onChange({ ...grid, pitch: axis === 'x' ? [p, grid.pitch[1]] : [grid.pitch[0], p] })
          }}
          onUseCount={(axis, n) =>
            onChange({
              ...grid,
              count: axis === 'x' ? [n, grid.count[1]] : [grid.count[0], n],
            })
          }
        />
      )}
    </div>
  )
}

function FarHole({
  check,
  mm,
  holes,
  units,
  onUsePitch,
  onUseCount,
}: {
  check: FarHoleCheck
  mm: NonNullable<ReturnType<typeof gridMm>>
  holes: readonly PreviewHole[]
  units: UnitSystem
  onUsePitch: (axis: 'x' | 'y', v: number) => void
  onUseCount: (axis: 'x' | 'y', n: number) => void
}): React.JSX.Element {
  const unit = unitOf(units)
  const f = (v: number) => lengthText(v, units)
  if (!check.ok) {
    const first = check.why === 'first'
    return (
      <PositionGate
        reason={first ? M.firstHint : M.offLineHint}
        short={{ label: first ? M.firstShort : M.offLineShort, tone: 'neutral' }}
        data-bed-check={check.why}
      />
    )
  }
  const i = check.axis === 'x' ? 0 : 1
  const axis = check.axis.toUpperCase()
  // the hole the check took: where the typed pitch puts it, by its label
  const ex = mm.at[0] + (i === 0 ? check.index * mm.pitch[0] : 0)
  const ey = mm.at[1] + (i === 1 ? check.index * mm.pitch[1] : 0)
  const label = holes.find(
    (h) => Math.abs(h.x - ex) <= BED_LABEL_TOLERANCE && Math.abs(h.y - ey) <= BED_LABEL_TOLERANCE,
  )?.label
  const fit = f(check.pitchFit)
  const typed = f(mm.pitch[i])
  const skew = f(Math.abs(check.skew))
  const span = f(check.index * check.pitchFit)
  const count = check.countFit
  const chip = check.skewed ? M.skewed(skew, unit) : M.square
  return (
    <div className={styles['measureResult']} data-bed-check="ok">
      <div className={styles['listRow']}>
        <span className={styles['listLabel']}>{M.farHole}</span>
        <span className={styles['listValue']}>{M.farHoleValue(label, check.index)}</span>
      </div>
      <div className={styles['listRow']}>
        <span className={styles['listLabel']}>{M.off}</span>
        <span className={styles['listValue']}>
          {M.offValue(f(check.off[0]), f(check.off[1]), unit)}
        </span>
      </div>
      <div className={styles['listRow']}>
        <span className={styles['listLabel']}>{M.pitchFit}</span>
        <span className={styles['listValue']} data-bed-pitch-fit="">
          {M.pitchFitValue(axis, fit, unit)}
        </span>
        {fit === typed ? null : (
          <Button
            size="sm"
            aria-label={M.applyFitName(axis, fit, unit)}
            onClick={() => onUsePitch(check.axis, check.pitchFit)}
          >
            {M.applyFit}
          </Button>
        )}
      </div>
      {count === undefined || count > BED_LIMITS.count ? null : (
        <div className={formStyles['actions']}>
          <Button size="sm" onClick={() => onUseCount(check.axis, count)}>
            {M.applyCount(count, check.axis)}
          </Button>
        </div>
      )}
      <p className={formStyles['gate']} data-bed-skew={check.skewed ? 'skewed' : 'square'}>
        <StatusChip tone={check.skewed ? 'warning' : 'success'}>{chip}</StatusChip>
        <Info label={libraryMessages.machine.about(chip)} align="start">
          {check.skewed
            ? M.skewHint(skew, unit, check.axis === 'x' ? 'row' : 'column', span)
            : M.squareHint(skew, unit)}
        </Info>
      </p>
    </div>
  )
}
