// The machine group of the main toolbar, in every mode while a connection is open: the machine
// state badge, the "Simulation · 10×" chip (DF227 SM1, the virtual machine), Feed hold while streaming, Resume while held (a run,
// or this window's Probe Z, DF82, also when the machine's hold button or safety door held it;
// disabled while decelerating or while the door is open), and
// the Stop control (never confirmed, above every overlay). `Escape` holds the feed whenever a job
// streams, wherever the focus is. Also mounts the run dialogs, so waits and failures show in any
// mode. DF210: while a tool or setup change waits, the badge is a button that opens its dialog
// again (in Run mode). DF205: the probe beep. Doc: docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/run.md#tool-and-setup-change-dialogs-df206
import { useEffect } from 'react'
import { runMessages } from '../../messages/run'
import { Icon, Button, MachineStateBadge, Tooltip } from '../../ui'
import { activeJob, canResume, isHeld, machineView } from './machine-state'
import { useRun, useRunStore, waitKey } from './run-store'
import { useShell } from '../../shell/ShellContext'
import { useProbeBeep } from './probe-beep'
import { RunDialogs } from './RunDialogs'
import { RunStop } from './RunStop'
import { SkipDialog } from './RunSkip'
import { SimDialogTag } from './Simulation'
import styles from './Run.module.css'

const m = runMessages.controls

export function MachineToolbar(): React.JSX.Element {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const job = activeJob(status)
  const streaming = job?.phase === 'streaming'
  // Resume: a held run, or this window's Probe Z held without one (DF82), whoever held it (the
  // machine's hold button or safety door too); disabled while the machine still decelerates
  // (Hold:1: a cycle start then would be lost) or the door is open (GRBL ignores it then)
  const probeHeld = useRun((s) => s.probeJobId !== undefined)
  const held = job?.phase === 'held' || (probeHeld && job?.phase !== 'streaming' && isHeld(status))
  const resumable = canResume(status)

  // Escape = feed hold while streaming (decision 11); it also closes the top overlay, so no
  // preventDefault. Capture phase: a focused control cannot swallow it.
  useEffect(() => {
    if (!streaming) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void store.getState().hold()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [streaming, store])

  const setupChange = useRun((s) => s.setupChange !== undefined)
  const view = machineView(status, { setupChange })
  const open = status.connection.state !== 'closed'
  const { ui } = useShell()
  useProbeBeep()
  // DF210: the badge of a waiting tool or setup change brings its dialog back
  const reopen =
    view.state !== 'action'
      ? undefined
      : job?.phase === 'toolChange' && waitKey(status) !== undefined
        ? () => store.getState().dismissWait(undefined)
        : setupChange && job === undefined
          ? () => store.getState().setSetupChangeOpen(true)
          : undefined
  const badge = <MachineStateBadge state={view.state} label={view.label} />
  return (
    <>
      {open ? (
        <div className={styles['machine']} role="group" aria-label={runMessages.machineRegion}>
          <span aria-live="polite" className={styles['machineState']}>
            {reopen === undefined ? (
              badge
            ) : (
              <Tooltip content={m.showChange}>
                <button
                  type="button"
                  className={styles['badgeButton']}
                  aria-label={m.showChangeLabel(view.label)}
                  onClick={() => {
                    ui.getState().setMode('run')
                    reopen()
                  }}
                >
                  {badge}
                </button>
              </Tooltip>
            )}
          </span>
          {status.connection.target === 'virtual' ? (
            <span className={styles['virtualChip']}>
              {runMessages.virtualChip(runMessages.timeScale(status.connection.timeScale))}
            </span>
          ) : status.connection.target === 'serial' && status.connection.port !== undefined ? (
            <span className={styles['serialChip']}>
              {runMessages.serialChip(status.connection.port.path)}
            </span>
          ) : null}
          {streaming ? (
            <Tooltip content={m.feedHold} shortcut={m.feedHoldShortcut}>
              <Button
                size="lg"
                icon={<Icon name="pause" />}
                aria-keyshortcuts="Escape"
                onClick={() => void store.getState().hold()}
              >
                {m.feedHold}
              </Button>
            </Tooltip>
          ) : null}
          {held ? (
            <Button
              size="lg"
              variant="primary"
              icon={<Icon name="play" />}
              disabled={!resumable}
              onClick={() => void store.getState().resume()}
            >
              {m.resume}
            </Button>
          ) : null}
          <RunStop />
        </div>
      ) : null}
      {/* DF227 SM1: the run dialogs carry "Simulated" beside their titles while simulating */}
      <SimDialogTag>
        <RunDialogs />
        <SkipDialog />
      </SimDialogTag>
    </>
  )
}
