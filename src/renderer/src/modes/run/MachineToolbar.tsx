// The machine group of the main toolbar, in every mode while a connection is open: the machine
// state badge, the "Simulation · 10×" chip (DF227 SM1, the virtual machine), Feed hold while streaming, Resume while held (a run,
// or this window's Probe Z, DF82, also when the machine's hold button or safety door held it;
// disabled while decelerating or while the door is open), and
// the Stop control (never confirmed, above every overlay). `Escape` holds the feed whenever a job
// streams, wherever the focus is. Also mounts the run dialogs, so waits and failures show in any
// mode. DF210: while a tool or setup change waits, the badge is a button that opens its dialog
// again (in Run mode). DF205: the probe beep. DF243: "Spindle off" next to Resume while a run is
// held (a toggle; Resume starts the spindle and waits for its spin-up first), and "Stop spindle on
// feed hold" pressing it once per hold. DF360: the connection chip is capped at the simulation
// chip's width (a serial port's short name, the path in its tooltip), so Stop keeps its place at
// 1024 px. Hardening DF634 (UX audit 2026-12-12 M8): a chip text longer than the cap drops the
// word, not the factor ("⏵ 100×", the whole text its tooltip and, off screen, its name).
// Hardening DF997: while the probe input reads closed, the tone's mute (docs/modes/run-probing.md#probe-tone-df205-df986).
// Doc: docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/run.md#tool-and-setup-change-dialogs-df206,
// docs/modes/run.md#spindle-stop-during-a-feed-hold-df243
import { useEffect, useId, useRef } from 'react'
import { runMessages } from '../../messages/run'
import {
  Icon,
  Button,
  IconButton,
  MachineStateBadge,
  StatusChip,
  Tooltip,
  TruncatedText,
} from '../../ui'
import {
  activeJob,
  canResume,
  connectionLost,
  holdSpindleAutoDue,
  holdSpindleView,
  isHeld,
  machineView,
  serialPortName,
} from './machine-state'
import { useRun, useRunStore, waitKey, type RunStore, isStarting } from './run-store'
import type { RunStatus } from '../../../../core/run/service'
import { useSettings, useShell } from '../../shell/ShellContext'
import { probeSounds, useProbeBeep } from './probe-beep'
import { RunDialogs } from './RunDialogs'
import { RunReset } from './RunReset'
import { RunStop } from './RunStop'
import { SimDialogTag } from './Simulation'
import styles from './Run.module.css'

const m = runMessages.controls

/**
 * DF243: "Stop spindle on feed hold": once per hold, when the held run stands still with the
 * spindle turning. Every window may send it; the host stops a stopped spindle never twice.
 */
function useHoldSpindleAuto(status: RunStatus, store: RunStore): void {
  const on = useSettings((s) => s.settings.holdSpindleStop)
  const done = useRef(false)
  const inHold = status.state.startsWith('Hold')
  const due = on && holdSpindleAutoDue(status)
  useEffect(() => {
    // a new hold may stop it again; a start by hand in this hold is left alone
    if (!inHold) done.current = false
    else if (status.holdSpindle !== undefined) done.current = true
  }, [inHold, status.holdSpindle])
  useEffect(() => {
    if (!due || done.current) return
    done.current = true
    void store.getState().holdSpindle(true, { auto: true })
  }, [due, store])
}

export function MachineToolbar({
  reset = false,
}: {
  /** DF1674 RS1: Reset (immediate) beside Stop: Run's navigator, which holds it, is closed. */
  reset?: boolean
} = {}): React.JSX.Element {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const job = activeJob(status)
  const streaming = job?.phase === 'streaming'
  // Resume: a held run, or this window's Probe Z held without one (DF82), whoever held it (the
  // machine's hold button or safety door too); disabled while the machine still decelerates
  // (Hold:1: a cycle start then would be lost) or the door is open (GRBL ignores it then)
  const probeHeld = useRun((s) => s.probeJobId !== undefined)
  const held = job?.phase === 'held' || (probeHeld && job?.phase !== 'streaming' && isHeld(status))
  const spindle = holdSpindleView(status)
  const spindleWhy = useId()
  // DF243: Resume waits while the spindle spins up again (the host's restore is under way)
  const resumable = canResume(status) && status.holdSpindle !== 'starting'
  useHoldSpindleAuto(status, store)

  // Escape = feed hold while streaming (decision 11), Stop before the first line; it also closes the top overlay, so no
  // preventDefault. The window's capture phase, listening from the start (alpha UXR9): neither a
  // focused control nor a key recorder or menu opened later can swallow it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = store.getState()
      if (e.key !== 'Escape') return
      const active = activeJob(s.status)
      if (active?.phase === 'streaming') void s.hold()
      // DF1731: a start still being prepared or checked has nothing to hold: it is stopped
      else if (active === undefined && isStarting(s.starting)) void s.stop()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [store])

  // DF234 LZ4: a test fire is a feed move: a jog cancel would not end it, Esc stops the run
  const firing = job?.headChange?.steps?.running === 'testFire'
  useEffect(() => {
    if (!firing) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void store.getState().stop()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [firing, store])

  const setupChange = useRun((s) => s.setupChange !== undefined)
  // alpha UXR5: "Connection lost" stays until connected again or "The machine is stopped"
  const stopped = useRun(
    (s) => s.recoveryUi?.safe === true && s.recoveryUi.jobId === s.status.lastRun?.jobId,
  )
  const lost = connectionLost(status) && !stopped
  const view = machineView(status, { setupChange, lost })
  const open = status.connection.state !== 'closed'
  const { ui, settings } = useShell()
  useProbeBeep()
  const toneMuted = useSettings((s) => s.settings.probeToneMuted)
  // DF210: the badge of a waiting tool or setup change brings its dialog back
  // alpha UXR6: an alarm's badge leads to the Homing section, where the way out is
  const alarm = view.state === 'alarm' && !lost
  const reopen = alarm
    ? () => store.getState().showHoming(true)
    : view.state !== 'action'
      ? undefined
      : (job?.phase === 'toolChange' || job?.phase === 'headChange') &&
          waitKey(status) !== undefined
        ? () => store.getState().dismissWait(undefined)
        : setupChange && job === undefined
          ? () => store.getState().setSetupChangeOpen(true)
          : undefined
  const badge = <MachineStateBadge state={view.state} label={view.label} />
  return (
    <>
      {open || lost ? (
        <div className={styles['machine']} role="group" aria-label={runMessages.machineRegion}>
          <span aria-live="polite" className={styles['machineState']}>
            {reopen === undefined ? (
              badge
            ) : (
              <Tooltip content={alarm ? m.showAlarm : m.showChange}>
                <button
                  type="button"
                  className={styles['badgeButton']}
                  aria-label={(alarm ? m.showAlarmLabel : m.showChangeLabel)(view.label)}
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
          {/* in every state of the run: held, waiting or moving, it is no cut */}
          {job?.airPass === undefined ? null : (
            <StatusChip tone="info">{runMessages.airPass.name}</StatusChip>
          )}
          {status.connection.target === 'virtual' ? (
            <VirtualChip scale={runMessages.timeScale(status.connection.timeScale)} />
          ) : status.connection.target === 'serial' && status.connection.port !== undefined ? (
            // DF360: the port's short name, capped like the simulation chip; the path in its tooltip
            <span className={styles['serialChip']}>
              <TruncatedText
                full={runMessages.serialChip(status.connection.port.path)}
                side="bottom"
              >
                {runMessages.serialChip(serialPortName(status.connection.port.path))}
              </TruncatedText>
            </span>
          ) : null}
          {streaming ? (
            <Tooltip content={m.feedHold} shortcut={m.feedHoldShortcut}>
              <Button
                size="lg"
                // alpha UXR9: above every overlay like Stop; Resume is not (it starts motion)
                className={styles['aboveOverlays']}
                data-safety=""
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
          {spindle.shown ? (
            <Tooltip
              content={m.holdSpindle}
              line={
                spindle.gate ??
                (spindle.pressed
                  ? runMessages.controlTips.holdSpindleOn
                  : runMessages.controlTips.holdSpindle)
              }
            >
              <Button
                size="lg"
                className={styles['holdSpindle']}
                icon={<Icon name="spindle-off" />}
                aria-pressed={spindle.pressed}
                aria-disabled={spindle.gate !== null}
                aria-describedby={spindle.gate === null ? undefined : spindleWhy}
                aria-busy={status.holdSpindle === 'starting'}
                onClick={() => {
                  if (spindle.gate === null) void store.getState().holdSpindle(!spindle.pressed)
                }}
              >
                {m.holdSpindle}
              </Button>
            </Tooltip>
          ) : null}
          {spindle.shown && spindle.gate !== null ? (
            <span id={spindleWhy} hidden>
              {spindle.gate}
            </span>
          ) : null}
          {probeSounds(status) ? (
            <IconButton
              size="lg"
              label={m.muteProbeTone}
              line={runMessages.controlTips.muteProbeTone}
              icon={<Icon name="sound-off" />}
              pressed={toneMuted}
              onClick={() => settings.getState().update({ probeToneMuted: !toneMuted })}
            />
          ) : null}
          {/* without a connection no Stop reaches the machine */}
          {open ? <RunStop /> : null}
          {reset ? <RunReset large /> : null}
        </div>
      ) : null}
      {/* DF227 SM1: the run dialogs carry "Simulated" beside their titles while simulating */}
      <SimDialogTag>
        <RunDialogs />
      </SimDialogTag>
    </>
  )
}

/** The simulation chip's cap in characters (`.virtualChip`'s 16ch: "Simulation · Max"). */
const VIRTUAL_CHIP_CHARS = 16

/**
 * DF227 SM1: "Simulation · 10×"; DF634: a longer text ("Simulation · 100×") shows the simulation
 * icon and the factor, the word kept off screen so the chip still reads the whole text.
 */
export function VirtualChip({ scale }: { scale: string }): React.JSX.Element {
  const full = runMessages.virtualChip(scale)
  if (full.length <= VIRTUAL_CHIP_CHARS)
    return (
      <span className={styles['virtualChip']}>
        <TruncatedText>{full}</TruncatedText>
      </span>
    )
  return (
    <span className={styles['virtualChip']} data-short="">
      <Icon name="simulate" />
      <span className={styles['srOnly']}>{full.slice(0, full.length - scale.length)}</span>
      <TruncatedText full={full}>{scale}</TruncatedText>
    </span>
  )
}
