// The work zero is not where the run cut (DF1234): by how much on which axes, and both zeros. In the
// recovery panel's zero step, and as a note in the pre-flight of a start that goes on with a
// stopped run's piece (it never blocks).
// Doc: docs/modes/run-recovery.md#a-work-zero-moved-since-the-stop-hardening-df1234
import type { ReactNode } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { ZeroMoved } from '../../../../core/run/zero-moved'
import { runMessages, runTip } from '../../messages/run'
import { Icon, LabelInfo } from '../../ui'
import { formatLength, withMinus } from './machine-state'
import type { PreflightCheck } from './run-store'
import styles from './Run.module.css'

const m = runMessages.recovery.zero
const AXES = ['x', 'y', 'z'] as const

export function ZeroDiffers({
  moved,
  now,
  units,
  axes = AXES,
  children,
}: {
  moved: ZeroMoved
  now: readonly number[]
  units: UnitSystem
  /** The axes compared. */
  axes?: readonly (typeof AXES)[number][]
  children?: ReactNode
}): React.JSX.Element {
  const unit = runMessages.dro.units[units]
  const at = (v: readonly number[]) =>
    axes.map((a) => `${a.toUpperCase()} ${formatLength(v[AXES.indexOf(a)] ?? 0, units)}`).join(' ')
  const by = axes.flatMap((a) => {
    const d = moved[a]
    if (d === undefined) return []
    return [`${a.toUpperCase()} ${d > 0 ? '+' : ''}${withMinus(formatLength(d, units))}`]
  })
  return (
    <div className={styles['notice']} data-tone="warning" role="note" data-zero-moved="">
      <Icon name="warning" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={m.info}
          info={runTip('resumeCheck', moved.inRun === true ? m.movedInRunHint : m.differsHint)}
        >
          <strong>{moved.inRun === true ? m.movedInRun : m.differs}</strong>
        </LabelInfo>
        {by.length === 0 ? null : (
          <p className={styles['why']}>{m.movedBy(by.join(' · '), unit)}</p>
        )}
        <p className={styles['why']}>{m.differsValues(at(now), `${at(moved.run)} ${unit}`)}</p>
        {children}
      </div>
    </div>
  )
}

/** The pre-flight's note: X and Y (Z is set at every tool). */
export function PreflightZeroMoved({
  check,
  now,
  units,
}: {
  check: PreflightCheck | undefined
  now: readonly number[]
  units: UnitSystem
}): React.JSX.Element | null {
  if (check?.state !== 'done' || check.zeroMoved === undefined) return null
  return <ZeroDiffers moved={check.zeroMoved} now={now} units={units} axes={['x', 'y']} />
}
