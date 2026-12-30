// Under an open connection: soft and hard limits a work area calibration left off (DF1680), with
// the way out. Nothing moves until they are written back or kept.
// Doc: docs/modes/run.md#limits-left-off-df1680
import { useState } from 'react'
import type { RunStatus } from '../../../../core/run/service'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages, runTip } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import { Button, ErrorMessage, Icon, LabelInfo } from '../../ui'
import { isConnected } from './machine-state'
import { useRun, useRunStore } from './run-store'
import styles from './Run.module.css'

const c = runMessages.workArea.calibrate

/** Why nothing starts while the limits are off after a calibration. */
export const limitsGate = (s: RunStatus): string | null =>
  s.pendingRestore === undefined ? null : runMessages.preflight.limitsRestore

export function LimitsNotice(): React.JSX.Element | null {
  const pending = useRun((s) => (isConnected(s.status) ? s.status.pendingRestore : undefined))
  const store = useRunStore()
  const { bridge } = useShell()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  if (pending === undefined) return null
  const answer = async (keep: boolean) => {
    setBusy(true)
    setError(undefined)
    const r = await bridge.call('run.workArea.restoreSettings', { keep })
    setBusy(false)
    if (!r.ok) setError(r.error)
    else store.getState().clearActionError()
  }
  return (
    <div className={styles['settingsWarning']} role="alert" data-limits-off="">
      <Icon name="warning" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={runMessages.about(c.limitsOff)}
          info={runTip('workArea', c.limitsOffHint)}
        >
          {c.limitsOff}
        </LabelInfo>
        <p className={styles['mono']}>{pending.lines.join(' · ')}</p>
        <div className={styles['buttons']}>
          <Button size="sm" disabled={busy} onClick={() => void answer(false)}>
            {c.limitsRestore}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(true)}>
            {c.limitsKeep}
          </Button>
        </div>
        {error === undefined ? null : <ErrorMessage error={error} />}
      </div>
    </div>
  )
}
