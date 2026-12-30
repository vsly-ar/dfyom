// Above the sidebar's scroller while connected, with Connection folded and in a run too: soft and
// hard limits a work area calibration left off (DF1680), with the way out. Nothing moves until they
// are written back or kept. Or limits that are off and were on before (DF1682), with the same two
// ways out: a notice only.
// Doc: docs/modes/run.md#limits-left-off-df1680, docs/modes/run.md#limits-found-off-df1682
import { useState } from 'react'
import type { SettingsWriteOutcome } from '../../../../core/run/grbl/settings-write'
import type { RunStatus } from '../../../../core/run/service'
import { SEEK_SETTINGS } from '../../../../core/run/work-area-seek'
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
  const found = useRun((s) => (isConnected(s.status) ? s.status.limitsOff : undefined))
  // the settings can't be written in a run
  const running = useRun((s) => s.status.job !== undefined)
  const store = useRunStore()
  const { bridge } = useShell()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [notOn, setNotOn] = useState<string[]>([])
  if (pending === undefined && found === undefined) return null
  const call = async (command: string, args: object) => {
    setBusy(true)
    setError(undefined)
    setNotOn([])
    const r = await bridge.call(command, args)
    setBusy(false)
    if (!r.ok) setError(r.error)
    else store.getState().clearActionError()
    return r
  }
  const restore = (keep: boolean) => call('run.workArea.restoreSettings', { keep })
  const turnOn = async (settings: NonNullable<RunStatus['limitsOff']>['settings']) => {
    const changes = Object.entries(settings).map(([n, value]) => ({ n: +n, value }))
    const r = await call('run.settings.write', { changes })
    if (!r.ok) return
    const { results } = r.value as SettingsWriteOutcome
    setNotOn(
      results
        .filter((x) => x.status !== 'written')
        .map((x) => c.limitsNotOn(`$${x.n}=${x.to}`, x.error?.text)),
    )
  }
  const names = SEEK_SETTINGS.filter((k) => found?.settings[k] !== undefined).map(
    (k) => c.limitsFoundNames[k],
  )
  const title = pending === undefined ? c.limitsFound : c.limitsOff
  return (
    <div
      className={styles['settingsWarning']}
      role="alert"
      data-limits-off={pending === undefined ? 'found' : 'left'}
    >
      <Icon name="warning" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={runMessages.about(title)}
          info={runTip('workArea', pending === undefined ? c.limitsFoundHint : c.limitsOffHint)}
        >
          {title}
        </LabelInfo>
        <p className={styles['mono']}>{(pending?.lines ?? names).join(' · ')}</p>
        <div className={styles['buttons']}>
          {running ? null : (
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void (pending === undefined && found !== undefined
                  ? turnOn(found.settings)
                  : restore(false))
              }
            >
              {pending === undefined ? c.limitsTurnOn : c.limitsRestore}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void restore(true)}>
            {c.limitsKeep}
          </Button>
        </div>
        {error === undefined ? null : <ErrorMessage error={error} />}
        {notOn.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
    </div>
  )
}
