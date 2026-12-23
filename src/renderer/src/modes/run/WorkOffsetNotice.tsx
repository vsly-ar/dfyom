// Hardening DF1205: a `G92` or tool length offset the controller still has: its values and Clear.
// Zeroing, probing and starting wait for it. In the Run navigator and in the tool-change and
// setup-change dialogs, which cover the navigator.
// Doc: docs/modes/run-machine.md#leftover-offsets-df1205
import type { UnitSystem } from '../../../../core/project/document'
import type { RunStatus } from '../../../../core/run/service'
import { runMessages, runTip } from '../../messages/run'
import { Button, Icon, LabelInfo } from '../../ui'
import { formatLength, isConnected, withMinus } from './machine-state'
import styles from './Run.module.css'

const AXES = ['X', 'Y', 'Z'] as const

/** `X 5.00 Z −3.20 mm`: the axes that are not zero. */
export function offsetText(v: readonly [number, number, number], units: UnitSystem): string {
  const parts = AXES.flatMap((a, i) => {
    const x = v[i] ?? 0
    return Math.abs(x) > 5e-4 ? [`${a} ${withMinus(formatLength(x, units))}`] : []
  })
  return `${parts.join(' ')} ${runMessages.dro.units[units]}`
}

export function WorkOffsetNotice({
  status,
  units,
  busy,
  onClear,
  id,
}: {
  status: RunStatus
  units: UnitSystem
  busy: boolean
  onClear: () => void
  id?: string
}): React.JSX.Element | null {
  const m = runMessages.workOffset
  const o = status.workOffset
  if (o === undefined || !isConnected(status)) return null
  return (
    <div
      {...(id === undefined ? {} : { id })}
      role="alert"
      className={styles['notice']}
      data-tone="warning"
      data-work-offset=""
    >
      <Icon name="warning" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={m.about}
          info={runTip('leftoverOffset', m.info)}
        >
          <strong>{m.title}</strong>
        </LabelInfo>
        {o.g92 === undefined ? null : (
          <p className={styles['hint']}>
            {m.g92}: {offsetText(o.g92, units)}
          </p>
        )}
        {o.toolLength === undefined ? null : (
          <p className={styles['hint']}>
            {m.toolLength}: {offsetText(o.toolLength, units)}
          </p>
        )}
        <div className={styles['buttons']}>
          <Button disabled={busy || status.state !== 'Idle'} onClick={onClear}>
            {m.clear}
          </Button>
        </div>
      </div>
    </div>
  )
}
