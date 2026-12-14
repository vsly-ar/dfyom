// A laser beside the spindle, in Run (DF234 LZ3): the head-change dialog with its power checklist,
// the "Laser power off" line before spindle runs, laser mode found at the connection ("Switch to
// spindle mode", "Keep") and the spindle's settings a laser run left to restore. The rules are
// main's and the host's; these only show them. Doc: docs/modes/run-laser.md
import { useState } from 'react'
import type { HostStatus } from '../../../../core/run/host/protocol'
import type { RunStatus } from '../../../../core/run/service'
import type { SettingChange } from '../../../../core/run/grbl/settings-write'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages, runTip } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import { Button, Checkbox, ConfirmDialog, Dialog, ErrorMessage, Icon, LabelInfo } from '../../ui'
import { activeJob, isConnected } from './machine-state'
import { useRun, useRunStore } from './run-store'
import { RunDialogFooter } from './RunStop'
import styles from './Run.module.css'

const m = runMessages.laser

export type HeadChangeView = NonNullable<NonNullable<HostStatus['job']>['headChange']>

/** The head a change goes to, in words: "laser IR 2 W", "spindle". */
export const headOf = (c: HeadChangeView): string =>
  c.to === 'spindle' ? m.spindle : m.laserNamed(c.name)

/** `$32=1 · $30=1000 · $31=0`, each on one piece. */
function SettingLines({ lines }: { lines: readonly string[] }): React.JSX.Element | null {
  if (lines.length === 0) return null
  return <p className={`${styles['mono']} ${styles['hint']}`}>{lines.join(' · ')}</p>
}

/**
 * The run waits at a head change: the other device's supply ticked off, then the switch. No key
 * confirms it, and the tick is asked at every change (the dialog is keyed by the wait).
 */
export function HeadChangeDialog({
  change,
  open,
  busy,
  error,
  onLater,
  onOpen,
  onConfirm,
}: {
  change: HeadChangeView
  open: boolean
  busy: boolean
  error: AppErrorData | undefined
  onLater: () => void
  onOpen: () => void
  onConfirm: (powerOff: boolean) => void
}): React.JSX.Element {
  const [ticked, setTicked] = useState(false)
  /** An error from before this dialog's own click is not about it. */
  const [tried, setTried] = useState(false)
  const toLaser = change.to === 'laser'
  const switching = change.stage === 'switching' || busy
  const asked = change.powerCheck
  return (
    <Dialog
      open={open}
      primaryKey={false}
      initialFocus="dialog"
      onOpenChange={(o) => (o ? onOpen() : onLater())}
      title={m.title(change.n, headOf(change))}
      description={m.description}
      about={{ label: m.info, more: { article: 'laser-head', anchor: 'in-run' } }}
      footer={
        <RunDialogFooter>
          <Button onClick={onLater}>{runMessages.toolChange.later}</Button>
          <Button
            variant="primary"
            icon={<Icon name="run" />}
            disabled={switching || (asked && !ticked)}
            onClick={() => {
              setTried(true)
              onConfirm(ticked)
            }}
          >
            {switching ? m.switching : toLaser ? m.toLaser : m.toSpindle}
          </Button>
        </RunDialogFooter>
      }
    >
      <div className={styles['headChange']} data-head-change={change.stage}>
        {asked ? (
          <LabelInfo
            as="span"
            label={runMessages.about(toLaser ? m.spindleOff : m.laserOff)}
            info={runTip('laser', toLaser ? m.spindleOffHint : m.laserOffHint)}
          >
            <Checkbox
              label={toLaser ? m.spindleOff : m.laserOff}
              checked={ticked}
              disabled={switching}
              onCheckedChange={(c) => setTicked(c === true)}
            />
          </LabelInfo>
        ) : null}
        {/* to the laser: what is written now; back: what is in the controller again */}
        <LabelInfo
          as="span"
          label={runMessages.about(m.settings)}
          info={runTip('laser', toLaser ? m.writesHint : m.restoredHint)}
        >
          {toLaser ? m.writes : m.restored}
        </LabelInfo>
        <SettingLines lines={change.settings} />
        {error === undefined || !tried ? null : <ErrorMessage error={error} />}
      </div>
    </Dialog>
  )
}

/**
 * Why no spindle program starts: laser mode (DF770, the simulation too), or the spindle's settings
 * still to restore. The connection's notice has the way out.
 */
export const laserGate = (s: RunStatus): string | null =>
  s.pendingHeadRestore !== undefined
    ? runMessages.preflight.headRestore
    : s.laserMode === true
      ? runMessages.preflight.laserMode
      : null

/** Whether a spindle start must remind of the laser's supply (docs/modes/run-laser.md#the-dialog). */
export const laserPowerAsked = (s: RunStatus): boolean => s.laser?.powerCheck === true

/** "Laser power off", before a spindle start on a machine whose laser may share its signal. */
export function LaserPowerLine({ status }: { status: RunStatus }): React.JSX.Element | null {
  if (!laserPowerAsked(status)) return null
  return (
    <span data-laser-power="">
      <LabelInfo
        as="span"
        label={runMessages.about(m.laserOff)}
        info={runTip('laser', m.laserOffHint)}
      >
        {m.laserOff}
      </LabelInfo>
    </span>
  )
}

/** The same as a row of the pre-flight's facts. */
export function LaserPowerRow({ status }: { status: RunStatus }): React.JSX.Element | null {
  if (!laserPowerAsked(status)) return null
  return (
    <>
      <dt>{m.laser}</dt>
      <dd>
        <LaserPowerLine status={status} />
      </dd>
    </>
  )
}

/** A gCode file that looks like a laser job while the controller is in spindle mode (§ Files). */
export function LaserFileNotice(): React.JSX.Element {
  return (
    <div className={styles['notice']} data-tone="warning" role="note" data-laser-file="">
      <Icon name="warning" />
      <div>
        <LabelInfo label={runMessages.about(m.file)} info={runTip('laser', m.fileHint)}>
          {m.file}
        </LabelInfo>
      </div>
    </div>
  )
}

/**
 * Under an open connection, between runs: laser mode (`$32=1`) with the way out, or the spindle's
 * settings a laser run left. Nothing here is written without a click.
 */
export function LaserConnectionNotices(): React.JSX.Element | null {
  const status = useRun((s) => s.status)
  if (!isConnected(status) || activeJob(status) !== undefined) return null
  if (status.pendingHeadRestore !== undefined)
    return <PendingRestore lines={status.pendingHeadRestore.lines} />
  if (status.laserMode === true) return <LaserMode />
  if (status.headRestored !== undefined && status.headRestored.length > 0)
    return (
      <div role="status" data-head-restored="">
        <LabelInfo
          label={runMessages.about(m.restoredShort)}
          info={runTip('laser', m.restoredAtConnectHint(status.headRestored))}
        >
          {m.restoredShort}
        </LabelInfo>
      </div>
    )
  return null
}

function LaserMode(): React.JSX.Element {
  const { bridge } = useShell()
  const [kept, setKept] = useState(false)
  const [changes, setChanges] = useState<readonly SettingChange[] | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const { laserModeShort: title, laserMode: text } = runMessages.serial
  /** What would be written, asked now: the machine or the controller may have changed. */
  const ask = async () => {
    setError(undefined)
    const r = await bridge.call('run.settings.check', {})
    if (!r.ok) return setError(r.error)
    setChanges((r.value as { spindleMode?: SettingChange[] }).spindleMode)
  }
  const write = async () => {
    if (changes === undefined) return
    setBusy(true)
    const r = await bridge.call('run.settings.write', { changes })
    setBusy(false)
    if (!r.ok) setError(r.error)
  }
  return (
    <div
      className={styles['settingsWarning']}
      role={kept ? 'note' : 'alert'}
      data-laser-mode={kept ? 'kept' : 'ask'}
    >
      <Icon name="warning" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={runMessages.about(title)}
          info={runTip('laser', text)}
        >
          {title}
        </LabelInfo>
        <span className={styles['srOnly']}>{text}</span>
        <div className={styles['buttons']}>
          <Button size="sm" disabled={busy} onClick={() => void ask()}>
            {m.toSpindleMode}
          </Button>
          {kept ? null : (
            <Button size="sm" variant="ghost" onClick={() => setKept(true)}>
              {m.keep}
            </Button>
          )}
        </div>
        {error === undefined ? null : <ErrorMessage error={error} />}
      </div>
      <ConfirmDialog
        open={changes !== undefined}
        onOpenChange={(o) => {
          if (!o) setChanges(undefined)
        }}
        title={m.toSpindleModeTitle}
        description={m.toSpindleModeDescription}
        extra={<SettingLines lines={(changes ?? []).map((c) => `$${c.n}=${c.value}`)} />}
        destructive={false}
        confirmLabel={m.toSpindleMode}
        onConfirm={() => void write()}
      />
    </div>
  )
}

function PendingRestore({ lines }: { lines: readonly string[] }): React.JSX.Element {
  const store = useRunStore()
  const { bridge } = useShell()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const idle = useRun((s) => s.status.state === 'Idle' || s.status.state.startsWith('Alarm'))
  const answer = async (keep: boolean) => {
    setBusy(true)
    setError(undefined)
    const r = await bridge.call('run.head.restore', { keep })
    setBusy(false)
    if (!r.ok) setError(r.error)
    else store.getState().clearActionError()
  }
  return (
    <div className={styles['settingsWarning']} role="alert" data-head-pending="">
      <Icon name="warning" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={runMessages.about(m.pending)}
          info={runTip('laser', m.pendingHint)}
        >
          {m.pending}
        </LabelInfo>
        <SettingLines lines={lines} />
        <div className={styles['buttons']}>
          <Button size="sm" disabled={busy || !idle} onClick={() => void answer(false)}>
            {m.restore}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(true)}>
            {m.keep}
          </Button>
        </div>
        {error === undefined ? null : <ErrorMessage error={error} />}
      </div>
    </div>
  )
}
