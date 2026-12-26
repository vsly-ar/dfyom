// Hardening DF1216: what the program does not reach from the tool change the run waits at, at the
// Z zero (or the X/Y zero) set in the wait: how far it goes, by how much too far and the fix, an
// alert among the tool-change dialog's notices. Continue is off while it shows.
// Doc: docs/modes/run.md#the-travel-after-a-tool-change-df1216
import type { RunStatus } from '../../../../core/run/service'
import type { UnitSystem } from '../../../../core/project/document'
import { runMessages, runTip } from '../../messages/run'
import { Icon, LabelInfo } from '../../ui'
import { formatLength, withMinus } from './machine-state'
import styles from './Run.module.css'

export type ZeroMisses = NonNullable<NonNullable<RunStatus['job']>['zeroMisses']>

/** One miss in a line, in the project's unit; the missing length rounded up. */
export function missLine(miss: ZeroMisses[number], units: UnitSystem): string {
  const m = runMessages.toolChange.travel
  const { ends, ways } = runMessages.preflight.refusal
  const unit = runMessages.dro.units[units]
  const by = formatLength(Math.ceil(miss.by * 100 - 1e-4) / 100, units)
  const at = withMinus(formatLength(miss.at, units))
  const { axis, end } = miss
  if (end === 'both') return m.tooLong(axis.toUpperCase(), by, unit)
  const low = end === 'low'
  if (axis !== 'z')
    return m.side(axis.toUpperCase(), by, unit, ends[axis][low ? 0 : 1], ways[axis][low ? 1 : 0])
  return low ? m.deep(at, by, unit) : m.high(at, by, unit)
}

export function ToolChangeTravel({
  misses,
  units,
  id,
}: {
  misses: ZeroMisses
  units: UnitSystem
  id: string
}): React.JSX.Element {
  const m = runMessages.toolChange.travel
  const area = misses.some((x) => x.workArea === true)
  return (
    <div
      id={id}
      role="alert"
      className={styles['notice']}
      data-tone="danger"
      data-tool-change-travel=""
    >
      <Icon name="error" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={m.about}
          info={runTip('toolLength', area ? m.helpArea : m.help)}
        >
          <strong>{area ? m.titleArea : m.title}</strong>
        </LabelInfo>
        <ul className={styles['refusalAxes']}>
          {misses.map((x) => (
            <li key={x.axis}>{missLine(x, units)}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** DF1217: the zero just set lies far from where the last tool's and the stickouts put it. */
export function ZeroOffNote({
  off,
  units,
}: {
  off: NonNullable<NonNullable<RunStatus['job']>['zeroOff']>
  units: UnitSystem
}): React.JSX.Element {
  const m = runMessages.toolChange.zeroOff
  const by = formatLength(Math.abs(off.by), units)
  return (
    <div role="status" className={styles['notice']} data-tone="warning" data-zero-off="">
      <Icon name="warning" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={m.about}
          info={{ what: m.help, more: { article: 'tool-change' } }}
        >
          <strong>{m.title}</strong>
        </LabelInfo>
        <p>{m.line(by, runMessages.dro.units[units], off.by > 0, off.than)}</p>
      </div>
    </div>
  )
}
